# Architecture

AI Workflow Assistant is a FastAPI backend (`backend/`) and a Next.js frontend (`frontend/`). This page
explains the parts of the backend and how they work together. Workflows have a
[page of their own](workflows.md), and the layout of the frontend is in
[frontend/README.md](../frontend/README.md).

## Contents

- [Overview](#overview)
- [The path of a request](#the-path-of-a-request)
- [Data model](#data-model)
- [Datasets](#datasets)
- [The analysis agent](#the-analysis-agent)
- [The figure check](#the-figure-check)
- [Background jobs](#background-jobs)
- [Workflows and connections](#workflows-and-connections)
- [Reports and exports](#reports-and-exports)
- [Observability](#observability)
- [Extending the code](#extending-the-code)
- [Scaling](#scaling)
- [Design choices](#design-choices)
- [Repository layout](#repository-layout)

## Overview

```mermaid
flowchart TB
  browser[Browser] -->|"pages and /api, one origin"| frontend["Next.js frontend<br/>(Vercel)"]
  frontend -->|"rewrites /api/*"| api
  browser -->|"file uploads, with a ticket"| api
  subgraph backend["FastAPI backend, one process (Render)"]
    api["Routes<br/>app/api"] --> services["Services<br/>app/services"]
    workers["Worker threads<br/>app/workers"] --> agent["Analysis agent<br/>app/agents"]
    workers --> flows["Workflow steps<br/>app/workflows"]
    agent --> tools["Analytical tools<br/>app/tools"]
    flows --> tools
    flows --> conns["Connections<br/>app/connections"]
  end
  services --> pg[("PostgreSQL<br/>(Supabase)")]
  workers --> pg
  services --> s3[("S3-compatible<br/>storage")]
  workers --> s3
  agent --> groq["Groq API<br/>language model"]
  workers --> assistant["Workflow assistant<br/>app/assistant"] --> groq
  conns --> outside["Web files, PostgreSQL,<br/>Slack, webhooks, email"]
```

The backend is a modular monolith: one process with internal boundaries. HTTP routes answer requests, and
worker threads in the same process run analyses, workflow steps and requests to the workflow assistant.
Routes and workers meet only in the database, which is also the job queue.

Two rules shape the design:

- **Tools compute, the model narrates.** Every figure comes from pandas code in `app/tools`. The model
  chooses which tools to run and writes the text around the results.
- **Nothing the model writes is executed.** Its tool calls are data, validated against a schema. The
  [threat model](threat-model.md#no-model-controlled-code-execution) has the details.

## The path of a request

1. The browser talks to the origin of the frontend. Next.js rewrites `/api/*` to the backend, so the
   session cookie is a first-party cookie. The rewrite waits up to 120 seconds for the backend.
2. Middleware in `app/main.py` gives the request an id (`X-Request-ID`), limits the size of the body
   while it arrives, adds security headers, turns an unexpected exception into a generic 500, and writes
   one log line.
3. Dependencies of the route read the session cookie, check the CSRF header on requests that change
   something, and apply the rate limit of the user.
4. The route calls a service. A service that reads something a user owns takes the user's id and filters
   by it. Something that belongs to another account gets the same 404 as something that does not exist.

**Uploads go straight to the backend.** The browser first asks for an upload ticket, a signed text that
names one user, is valid for five minutes, and is accepted by the upload route only. An upload without a
session or a valid ticket is refused before its body is read.

**Heavy work takes turns.** One password is hashed and one file is parsed at a time. A short queue holds
the next requests, and beyond it the API answers 503 `server_busy` with `Retry-After`. With the settings
in `render.yaml` this keeps the process within 512 MB.

The endpoints are described in the [API page](api.md).

## Data model

The tables are SQLAlchemy models in `app/models`, with Alembic migrations in `backend/migrations`.
Production uses PostgreSQL; local development can use SQLite.

| Table | One row is |
| --- | --- |
| `users`, `user_sessions` | An account with its password hash, and a signed-in session with the hash of its token |
| `datasets` | An uploaded table: name, storage key, and the profile made at upload. Also a table that a workflow run made |
| `analyses` | A conversation about one dataset, and the job state of its latest turn |
| `analysis_messages`, `analysis_events` | A question or an answer, and one progress event of a turn |
| `reports` | The report of one completed turn, as JSON |
| `analyst_setups` | Saved instructions, a choice of tools and lower limits for the agent |
| `usage_records` | The outcome, duration, tokens and calls of one turn |
| `model_calls` | One request to the model. Counts towards the daily allowance of the whole site |
| `workflows`, `workflow_versions` | A workflow with its draft, and a published definition that never changes |
| `workflow_runs`, `step_runs`, `run_events` | One execution, one step of it, and what happened in order. `step_runs` is also a job queue |
| `run_starts` | One start or retry of a run, for the daily limit |
| `deliveries` | One message of a step: where it went and whether it arrived |
| `connections` | The encrypted sign-in details of a service a user connected |
| `triggers`, `trigger_events` | What starts runs without a person, and the hashes of accepted webhook requests |
| `assistant_messages`, `assistant_asks` | A request to the workflow assistant with its proposal, and one row per request for the daily limit |

Deleting an account deletes every row that belongs to it. One table keeps its rows: `model_calls` loses
the link to the user, so the allowance of the site stays correct.

Some rows outlive what they refer to, on purpose:

- A deleted dataset leaves its analyses and reports, which carry a copy of its name.
- An analysis holds a copy of its set-up, so editing or deleting the set-up does not change a
  conversation.
- `usage_records`, `run_starts` and `assistant_asks` stay when the work is deleted, so deleting does not
  reset a limit.

## Datasets

`app/utils/file_validation.py` turns an upload into a typed table:

1. **Format.** The extension (`.csv`, `.tsv`, `.txt`, `.xlsx` or `.xls`) must agree with the first bytes
   of the file. The entries of an `.xlsx` archive are checked before it is opened.
2. **Reading.** The encoding and the delimiter of a text file are detected. A workbook with several
   sheets is answered with 409 `sheet_selection_required`, and the user picks one. Columns are counted
   before pandas sees the file, and rows and cells while it is read.
3. **Missing values.** Only the markers in a fixed list count as missing. The text `NA` stays a value,
   because it can be the code of a region.
4. **Types.** Text that is really a number (`$1,200.50`, `1.200,50 €`, `45%`, `(300)`) or a date is
   converted. Decimal marks and the order of day and month are decided for a whole column: from values
   that allow one reading, then from the other columns, then by convention. Each conversion leaves a note
   that the user sees, and a convention leaves one that asks the user to check.
5. **Storage.** The table is stored as Parquet under `datasets/<user id>/<dataset id>.parquet`. A profile
   with column kinds, statistics, a quality score and issues is computed once and stored with the row.

The process keeps recently used tables in memory, up to `FRAME_CACHE_MB`. Cached tables are shared and
read-only.

## The analysis agent

An analysis is a LangGraph graph (`app/agents/graph.py`). Its core is a loop: the model asks for
computations and reads the results until it has enough.

```mermaid
flowchart LR
  start([Start]) --> plan --> agent
  agent <--> tools
  agent --> verify
  verify -->|"evidence missing, once"| agent
  verify --> report --> ground
  ground -->|"figures disagree, once"| report
  ground --> finish([End])
```

| Node | What it does | Uses the model |
| --- | --- | --- |
| `plan` | States the steps and chooses the tools for this question. If it fails, a default set of five tools is used | Yes |
| `agent` | Asks for tool calls, or says that it is done | Yes |
| `tools` | Validates each call and runs it on the dataset | No |
| `verify` | Checks that results exist, and sends the agent back once if none do | No |
| `report` | Writes a structured report that cites the results | Yes |
| `ground` | Fills in the key metrics and runs the [figure check](#the-figure-check) | No |

**The sixteen tools** are plain functions from a table and validated arguments to a `ToolResult`: a
summary, named values, a table and sometimes a chart.

| Area | Tools |
| --- | --- |
| Business metrics | `aggregate`, `pivot`, `rate_metric`, `segment` |
| Time | `time_series`, `compare_periods`, `time_anomalies` |
| Statistics | `column_statistics`, `value_counts`, `distribution`, `correlation`, `scatter`, `compare_groups`, `outliers` |
| Data | `data_quality`, `filter_rows` |

The executor binds every call to the one table the analysis was started for. The model sees no file path
and no dataset id. Charts come from tool results, and the model only chooses which of them to show.

**Evidence.** Every tool call becomes a record with an id (`E1`, `E2`, …). The report cites these ids and
includes the records as its methodology, so each figure leads to the computation behind it.

**Names and dates.** Prompts show long column names shortened to 60 characters, each one different, and
`column_names.py` turns them back before a call runs. In a filter, a date without a time means the whole
day and `2025-03` the whole month. A filter value that does not occur in its column is noted in the
result.

**Limits of a turn.** A turn has at most 5 agent rounds, 16 tool calls and 7 minutes, and normally makes
at most 8 requests to the model. Cancellation and the deadline are checked before every model request and
every tool.

**Size of a request.** Groq's free tier refuses a request above 8,000 tokens. So the plan selects the
tools whose schemas are sent, and older results are shown with fewer table rows when a request would
exceed `LLM_REQUEST_TOKEN_BUDGET`. The full results stay in the evidence. When the provider answers 429,
the gateway waits for the time the provider names, tells the user, and tries again within the deadline.

**Follow-up questions** start a new turn of the same analysis. Up to three earlier questions and the
summaries of their answers are sent along.

**Set-ups.** A user can save instructions, a choice of tools and lower limits. A set-up can only narrow:
a tool it leaves out is refused, and a limit counts where it is lower than the server's. Its instructions
are sent in a block of their own beside the question, and the system prompts are the same for every
analysis. It does not choose the model, and the figure check does not read it.

## The figure check

The model does not type key metrics. It names an evidence record, a field and a row, and the server
copies the value. The figures in the text are compared with the results by three modules in `app/agents`:

| Module | What it does |
| --- | --- |
| `facts.py` | Lists what the results say: each value with its unit, group, period, measure, kind of statistic, and whether it is a change |
| `claims.py` | Reads the sentences with fixed rules: the figures, and what is said about each, such as "Europe", "Q2 2025", "fell" or "the highest" |
| `verification.py` | Looks in the cited results for a fact with that value, to the precision shown, that contradicts nothing in the sentence |

Each figure gets one of three results, with a reason in words:

| Result | Meaning |
| --- | --- |
| `checked` | A cited result has this value, and nothing the sentence says about it contradicts that result |
| `not_checked` | The sentence leaves out the group or period that is needed, or no comparable result was cited |
| `mismatch` | The figure contradicts the results |

Mismatches are sent back to the model once, with their reasons. Those that remain are listed in the
limitations of the report, and its status is `partially_verified` instead of `verified`.

The check is code and not a second model, so it costs no quota, gives the same answer every time and can
be measured. `scripts/check_verification.py` and `scripts/check_rank_wordings.py` do that; the results
are in [Measurements](development.md#measurements). What the check cannot see is listed in the
[threat model](threat-model.md#limits-of-the-figure-check).

## Background jobs

An analysis never runs inside an HTTP request. A new turn sets the status of its row in `analyses` to
`queued`. A worker thread sets it to `running` and ends it as `completed`, `failed` or `cancelled`.

- **Admission.** Limits are checked while the row of the account is locked, so two requests at the same
  moment cannot both pass. A turn is refused when the site's model requests for the day would not cover
  it and the turns in progress.
- **Claim.** A worker takes the oldest row with a conditional `UPDATE` and writes a token to it.
  Everything the worker stores later requires that token, so a worker that lost a job cannot overwrite
  the result of another.
- **Heartbeat.** A thread confirms the job every 20 seconds. A job without a heartbeat for two minutes is
  queued once more, and fails if that happens again. An orderly shutdown hands the job back at once.
- **Progress.** The worker writes `analysis_events`, and the page asks for new ones with
  `GET /api/v1/analyses/{id}/events?after=<id>`. Events are deleted after 30 days.

The analysis worker has `WORKER_CONCURRENCY` threads, one by default. A free thread takes an analysis
first, then a request to the workflow assistant, then a workflow step that loads a table. So one job at a
time needs much memory. Workflow steps that need little memory have a
[thread of their own](workflows.md#how-steps-are-carried-out).

## Workflows and connections

Both exist only while `WORKFLOWS_ENABLED` is on. [Workflows](workflows.md) describes what they do. The
code is in `app/workflows`, `app/connections` and `app/assistant`.

The engine (`workflows/engine.py`) changes a run in one transaction: it locks the run, stores the result
of a step, and stores which steps follow. A crash therefore happens before a change or after all of it.
`plan_next` in `workflows/planning.py` decides from the definition and the states of the steps alone, so
it gives the same answer after a restart.

Every connection that a user can direct passes through `connections/network.py`, which looks a name up
once and connects only to public addresses.

## Reports and exports

A report is validated JSON (`ReportContent`), and the page and all exports are made from it. Markdown and
PDF hold the whole report; the PDF draws its charts as vector graphics and brings its fonts. Excel has a
summary sheet and one sheet for each evidence table. CSV holds one evidence table. Exports are made on
request and not stored. Reports written by versions before 1.3 have no result for each figure and are
shown without marks.

## Observability

- **Logs** are JSON lines. A request has its id, method, path, status, duration and user id. A worker
  line has the analysis id and ends with the outcome, duration, model calls, tool calls and tokens. What
  is never logged is listed in the [threat model](threat-model.md#secrets-and-logging).
- **Health.** `GET /health` says that the process runs. `GET /ready` checks the database, the storage,
  whether a model key is set and, with workflows on, the keys for stored sign-in details. It answers 503
  with `"status": "degraded"` when one of them is not `ok`. Both also exist under `/api/v1`.
- **Usage.** The usage page counts `usage_records`, `model_calls`, `workflow_runs` and `step_runs` when
  it is opened. A day is a day in UTC.
- **Errors** go to Sentry when `SENTRY_DSN` is set, without request bodies, local variables, prompts,
  database values, user details or cookies.

## Extending the code

| To add | Change |
| --- | --- |
| An analytical tool | A function in `app/tools` that returns a `ToolResult`, and its `ToolSpec` with an argument schema in `agents/toolkit.py`. The names and help of its fields in the workflow builder are in `workflows/tool_forms.py` |
| Another model provider | A class with the methods of `ModelGateway` in `agents/llm.py` |
| Another storage | A class with the methods of `Storage` in `services/storage_service.py` |
| A kind of workflow step | The definition, its checks, its runner, and the values it offers (`STEP_VALUES` in `workflows/values.py`) |
| A kind of connection | Its details in `connections/details.py`, its test in `connections/checks.py`, and its sender or reader |
| A workflow template | An entry in `workflows/templates.py` |
| An export format | A module in `app/exports`, and the route in `api/v1/reports.py` |

After a change of the API, the OpenAPI file and the types of the frontend are generated again.
[Development](development.md#changes-to-the-api) has the commands.

## Scaling

| Limit reached | Change |
| --- | --- |
| Analyses or workflow steps wait too long | Raise `WORKER_CONCURRENCY`, or run the workers as a process of their own. They coordinate through the database only |
| The model's rate limits | A paid plan at Groq, with a higher `LLM_REQUEST_TOKEN_BUDGET` and `DAILY_MODEL_CALL_LIMIT` |
| Memory on large files | A larger instance, then higher `MAX_ROWS`, `MAX_UPLOAD_MB` and `FRAME_CACHE_MB` |
| One API instance | Put a shared store such as Redis behind `check` in `core/rate_limit.py`. The rate limiter counts per process; the queues for heavy work and the cache may stay per process |
| Storage or database quota | Any S3-compatible storage and any PostgreSQL work with the same settings |

## Design choices

| Choice | Reason |
| --- | --- |
| No message broker and no separate worker service | The free host offers one small instance, and the database already holds the queue |
| Polling for progress, not server-sent events | It passes through the frontend's proxy and survives a restart |
| pandas only, no DuckDB | pandas answers tool calls in well under a second within the row limits, and a second query engine doubles what has to be tested |
| No LangGraph checkpoints | A turn is short and is run again if the process dies |
| No repository layer | Nearly every query is used once, so services use SQLAlchemy sessions directly |
| No notes from one analysis to the next | Text written while reading one dataset would reach the prompts of another |

## Repository layout

```text
backend/app/
  main.py, cli.py  the application, and the analysis of a local file on the command line
  api/             routes, and dependencies for sessions, CSRF and limits
  core/            settings, database, security, logging, errors, limits
  models/          database tables
  schemas/         request, response and report schemas
  services/        business logic
  agents/          analysis agent, prompts, evidence, figure check
  tools/           analytical tools
  workflows/       definition, checks, engine, step runners, triggers
  connections/     sign-in details, and requests to other services
  assistant/       proposals for a workflow draft
  exports/         Markdown, PDF, Excel, CSV
  workers/         job runners
  utils/           file reading, column types, helpers
backend/           also migrations/, scripts/ (measurements, smoke and memory test) and tests/
frontend/          Next.js application
docs/              documentation, OpenAPI file, screenshots
data/              sample datasets
```
