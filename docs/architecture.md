# Architecture

This document describes the system as it is built. Where something was considered and left
out, the reason is given.

## Overview

```mermaid
flowchart TB
  browser[Browser] -->|"same-origin requests (cookies + CSRF header)"| frontend["Next.js frontend (Vercel)"]
  frontend -->|"/api/* rewrite"| backend
  browser -->|"file uploads go direct, with a short-lived upload ticket"| backend
  subgraph backend["FastAPI backend (Render, one instance)"]
    http["HTTP layer: app/api"]
    services["services: app/services"]
    agentmod["agent: app/agents"]
    toolsmod["analytical tools: app/tools"]
    worker["worker thread: app/workers"]
  end
  backend --> pg[("PostgreSQL (Supabase)")]
  backend --> s3[("S3-compatible object storage")]
  backend --> groq["Groq API (LLM)"]
```

The backend is a **modular monolith**: one deployable process with clear internal boundaries.
There is no message broker, no separate worker service and no cache server, because the
free-tier target offers a single small instance and none of those would earn their keep at
this scale. The boundaries are drawn so each part can be moved out later (see
[Scaling path](#scaling-path)).

## Repository layout

```text
backend/
  app/
    main.py            application factory, request middleware, CORS
    cli.py             command-line interface: one analysis of a local file
    api/               routes and request dependencies (auth, CSRF, rate limits, pagination)
    core/              settings, database, security primitives, logging, errors, rate limiter
    models/            SQLAlchemy models
    schemas/           Pydantic request/response and report schemas
    services/          business logic: auth, usage, datasets, analyses, reports, storage
    exports/           reports as Markdown, PDF, Excel and CSV files
    agents/            LangGraph workflow, model gateway, prompts, evidence, verification
    tools/             deterministic pandas analytics (no LLM calls)
    workers/           background job runner
    utils/             upload validation, column types, DataFrame helpers
  migrations/          Alembic migrations
  tests/               pytest suite
  scripts/             measurements of the figures and of the figure check; smoke and memory
                       tests of a running deployment
frontend/              Next.js application (layout in frontend/README.md)
docs/                  this document, the deployment guide, OpenAPI schema, screenshots
data/                  sample datasets for the command line
```

There is no separate repository layer. Services use SQLAlchemy sessions directly; with nine
tables and queries that are each used once, a repository per model would be indirection
without a second caller.

## Request flow

1. The browser only ever talks to the frontend's origin. Next.js rewrites `/api/*` to the
   backend, so session cookies are first-party and no cross-site cookie configuration is
   needed.
2. `app/main.py` middleware assigns a request id, stops reading a body at the size limit
   (`app/core/body_limit.py`), adds security headers, converts unexpected exceptions into a
   generic 500, and writes one structured log line per request.
3. Route dependencies authenticate the session cookie, check the CSRF header on state-changing
   requests, and apply per-user rate limits.
4. Routes call services. Every service function that reads a user-owned resource takes the
   user id and filters on it; a resource owned by someone else is reported as 404.

File uploads are the one exception to step 1. The frontend host's proxy is not documented to
accept large request bodies, so the browser asks for a five-minute **upload ticket** and sends
the file straight to the backend with it. The ticket is signed, names one user, and is
accepted by the upload route only.

## Data model

| Table | Purpose |
| --- | --- |
| `users` | Account. Password stored as an Argon2id hash. |
| `user_sessions` | Server-side sessions. Stores a SHA-256 digest of the token, never the token. |
| `datasets` | Uploaded table: metadata, storage key, and the profile computed at ingest. |
| `analyses` | A conversation about one dataset, and the job state of its latest turn. |
| `analysis_messages` | User questions and assistant summaries, per turn. |
| `analysis_events` | Progress events written by the worker and polled by the client. |
| `reports` | One structured report per completed turn (JSON). |
| `usage_records` | One row per turn: outcome, model calls, tool calls, tokens, duration. |
| `model_calls` | One row per request to the model: model, outcome, tokens, duration. Counts towards the allowance all users share. |

All user-owned tables cascade from `users`. Deleting a dataset sets `analyses.dataset_id` to
null and keeps the analysis and its reports, which carry a snapshot of the dataset name.
Usage records deliberately do not reference analyses, so quota history survives deletions.

Indexes cover the queries that exist: listings by `(user_id, created_at)`, the job queue by
`(status, queued_at)`, event polling by `(analysis_id, id)`, and the count of model requests by
`created_at`.

## Datasets

`app/utils/file_validation.py` turns an upload into a typed DataFrame:

- The format is decided from the extension **and** confirmed against the file's leading bytes.
- `.xlsx` archives are inspected before opening (entry count, total uncompressed size,
  compression ratio).
- CSV encoding and delimiter are detected. A file that is not UTF-8 is read in the Windows code
  page that turns its words into possible ones (`app/utils/text_encoding.py`): the code pages
  differ in a few letters only, so statistics on a table with short names often pick the wrong
  one. The list of missing-value markers is explicit, because pandas' default treats `NA` as
  missing and would silently drop a region coded "NA".
- Rows with more values than the header are read only if the extra values are empty. pandas would
  take the first column for row labels, and every value would get the wrong name.
- Text columns that are really numbers (`$1,200.50`, `1.200,50 €`, `45%`, `(300)`) or dates are
  converted, and each conversion is recorded as a note the user can see. `Jan-23` is a month, as
  Excel writes it, and labels without a year (`January`, `10:30`) stay text. Decimal commas and the
  order of day and month are decided for a whole column, never cell by cell
  (`app/utils/column_types.py`): from the values that allow only one reading, then from the other
  columns, then by convention, with a note that asks the user to check. This matters because the
  figure check compares a report with the computed values, so it cannot notice a misread file.
- Columns are counted before pandas sees the file; row and cell limits are enforced during parsing.

The result is stored as **Parquet** in object storage under an application-generated key
(`datasets/<user id>/<dataset id>.parquet`). Parquet is typed and several times smaller than
CSV, and it loads without re-running inference. A profile (column kinds, statistics, quality
score and issues) is computed once and stored with the row.

A small in-process LRU cache keeps recently used DataFrames parsed, bounded by memory. Cached
frames are shared and treated as read-only; any tool that needs to change data works on a
copy.

DuckDB was considered for larger files and left out: within the documented limits pandas
answers every tool call in well under a second, and a second query engine would double the
surface to test.

## The analysis agent

The core is a ReAct loop (`agent ⇄ tools`): the model asks for computations and reads their
results until it has enough. Four stages surround it.

```mermaid
flowchart LR
  start([START]) --> plan[plan] --> agent[agent]
  agent <--> tools[tools]
  agent --> verify[verify]
  verify -->|evidence missing| agent
  verify --> report[report] --> ground[ground]
  ground -->|"fix: figures that do not agree"| report
  ground --> finish([END])
```

| Node | What it does | Uses the LLM |
| --- | --- | --- |
| `plan` | States the steps and selects which tools the run needs. | yes |
| `agent` | Reads the transcript and either requests tool calls or says it is done. | yes |
| `tools` | Validates and executes the requested calls against the dataset. | no |
| `verify` | Checks that results were actually computed; sends the agent back once if not. | no |
| `report` | Writes a structured report draft that cites evidence ids. | yes |
| `ground` | Fills in the key metrics and compares every other figure with the results it cites. | no |

**Tools compute, the model narrates.** The sixteen tools in `app/tools` are plain functions
from a DataFrame and validated arguments to a `ToolResult` (summary, scalars, table, chart).
The model never sees a file path or dataset id: the executor binds every call to the one
DataFrame the analysis was authorised for. Charts and tables in a report are taken from tool
results on the server; the model only chooses which charts to show.

**Names and dates in a tool call.** Prompts show long column names shortened to 60 characters,
and each one is different, so the model can tell twenty survey questions apart. Before a call
runs, `app/agents/column_names.py` turns the names and values the model was shown back into those
of the file. A filter value that does not occur in its column is mentioned in the result. In a
filter or a comparison, a date without a time means the whole day, `2025-03` the whole month.

**The evidence ledger.** Every tool call becomes an evidence record (`E1`, `E2`, …). The
report cites these ids, and the stored report includes the records as its methodology
section, so each figure can be traced to the computation that produced it.

**The figure check.** The model does not type key metrics: it names a cell (evidence id, field,
row), and the server copies and formats the value. The figures in the text are compared by three
modules in `app/agents`:

- `facts.py` lists what the results say: each computed value with its unit, group, period, measure
  and kind of statistic, and whether it is a change.
- `claims.py` reads the prose with fixed rules: the figures, and what each clause says about them,
  such as "Europe", "Q2 2025", "fell" or "the highest".
- `verification.py` looks for a fact in the results the section cites that has the figure's value at
  the precision shown and contradicts nothing in its clause. A rank is judged here: the fact is
  compared with the same statistic for the other groups or periods of its result.

The result is *checked*, *not checked* (the value exists, but the sentence leaves out a group or
period it needs, or nothing comparable was cited) or *mismatch*, each with a reason in words.
Mismatches are sent back to the model once, with their reasons. Those that remain are listed in the
report, which is then marked *partially verified*.

Fixed rules were chosen over a second model call because they cost no model quota, give the same
answer every time, and can be measured: `scripts/check_verification.py` plants mistakes in reports
of the real model and fails when more get through than allowed, and
`scripts/check_rank_wordings.py` reads hand-written sentences about ranks and fails when one is
read differently than recorded. What the check does and does not guarantee is stated in
[SECURITY.md](../SECURITY.md#limits-of-verification).

**Bounded execution.** A run is limited by a cap on agent rounds, a cap on tool calls, a cap
on calls per batch, LangGraph's recursion limit as a backstop, and a wall-clock deadline.
Cancellation and the deadline are checked before every model request and tool execution.

**Token budgeting.** Groq's free tier rejects any single request above 8,000 tokens and allows
8,000 tokens per minute. Three things keep runs inside that: the planner chooses a subset of
tools so only their schemas are sent; tool schemas are compacted; and older tool results are
re-rendered with fewer table rows when a request would exceed the budget (the full results
stay in the ledger). A `run_batch` tool lets models without parallel tool calling request
several results in one step. A 429 from the provider is treated as an expected event: the
gateway waits for the interval the provider asks for, tells the user it is waiting, and
retries within the deadline.

**Conversations.** A follow-up question starts a new turn on the same analysis. Earlier
questions and their answer summaries are passed in as context. This state lives in the
application's own tables; LangGraph checkpointing is not used, because a turn is short and is
simply re-run if the process dies.

## Background jobs

Analyses never run inside an HTTP request.

- **Queue**: the `analyses` table. Creating a turn sets `status = 'queued'`.
- **Admission**: the limits are checked while the account's row is locked, so two requests at once
  cannot both pass. A turn is also refused when the model requests left for the whole site
  (`DAILY_MODEL_CALL_LIMIT`, counted in `model_calls`) would not cover the turns in progress and
  this one. The interface shows this before a question is sent.
- **Claim**: a worker takes the oldest queued row with a conditional `UPDATE … WHERE status =
  'queued'`, so two workers cannot take the same job. The claim writes a token to the row.
- **Progress**: the worker inserts `analysis_events` rows; the client polls
  `GET /analyses/{id}/events?after=<id>`. Polling was chosen over server-sent events because
  it passes through the frontend proxy and survives instance restarts without special
  handling.
- **Lease** (`app/workers/lease.py`): a thread refreshes the job's heartbeat every 20 seconds,
  however long a model call takes. Everything a worker writes requires its own claim token, so a
  worker that lost the job cannot overwrite the result of the one that has it.
- **Recovery**: a job without a heartbeat for two minutes is requeued once, then failed with a clear
  message. On an orderly shutdown, as in a deploy, the worker hands its job back to the queue at once.
- **Clean-up**: progress events are deleted after 30 days.

The worker is a thread inside the API process. All coordination goes through the database, so
the same class can run as a separate process, or several, without code changes.

## Reports and exports

A report is stored as validated JSON (`ReportContent`). The API serves it as-is; the frontend
renders the key metrics, findings, charts and the methodology from it, and marks each key
metric with the result of its check and the evidence record it came from. Reports written before
version 1.3 have no result per figure and are shown without marks. Exports are generated on
request from the same structure: Markdown, PDF (fpdf2 with bundled DejaVu fonts for Unicode;
charts drawn as vector graphics), Excel (a summary sheet plus one sheet per evidence table)
and CSV (one evidence table).

## Observability

- One JSON log line per request with request id, method, path, status, duration and user id.
  Bodies, cookies and query strings are never logged.
- Worker logs carry the analysis id and end with outcome, duration, model calls, tool calls
  and tokens.
- `usage_records` holds the same per-turn metrics for quotas and for answering "how long do
  analyses take, and how often do they fail?" with a SQL query. `model_calls` does so per request.
- `GET /health` (liveness) and `GET /ready` (database, storage, model key), also under
  `/api/v1`.
- Sentry is initialised when `SENTRY_DSN` is set. HTTP bodies, local variables, LLM prompts and
  replies, database query values, user details and cookies are excluded. Request headers that
  carry credentials or the visitor's address (including the proxy's `x-awa-client-ip`) are sent
  as `[Filtered]`.

## Scaling path

Each step is a configuration or deployment change, not a redesign.

| Limit reached | Change |
| --- | --- |
| Analyses queue up | Raise `WORKER_CONCURRENCY`; then run the worker as its own service. |
| Model rate limits | Move to Groq's paid tier and raise `LLM_REQUEST_TOKEN_BUDGET`. |
| Memory on large files | Larger instance; raise `MAX_ROWS`, `MAX_UPLOAD_MB`, `FRAME_CACHE_MB`. |
| More than one API instance | Replace the in-memory rate limiter with a Redis-backed one behind the same `check` interface. Nothing else holds per-process state. |
| Storage or database quota | Any S3-compatible store and any PostgreSQL work unchanged. |
