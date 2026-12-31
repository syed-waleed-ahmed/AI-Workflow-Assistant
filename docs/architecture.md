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
    flows["workflows: app/workflows"]
    conns["connections: app/connections"]
    worker["worker threads: app/workers"]
  end
  backend --> pg[("PostgreSQL (Supabase)")]
  backend --> s3[("S3-compatible object storage")]
  backend --> groq["Groq API (LLM)"]
  conns --> outside["services a user connected: files on the web, PostgreSQL, Slack, webhooks, email"]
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
    agents/            LangGraph graph of an analysis, model gateway, prompts, evidence, verification
    tools/             deterministic pandas analytics (no LLM calls)
    workflows/         definition of a workflow, validation, planning, engine, step runners, and
                       the schedules and webhook signatures of triggers
    connections/       encrypted sign-in details, and everything that leaves for a connected service
    assistant/         the assistant of the builder: its edits to a draft, what it must not choose,
                       the dry run of a proposal, and what the model is told
    workers/           background job runners for analyses, for workflow steps and for requests to
                       the assistant
    utils/             upload validation, column types, DataFrame helpers
  migrations/          Alembic migrations
  tests/               pytest suite
  scripts/             measurements of the figures and of the figure check; smoke and memory
                       tests of a running deployment
frontend/              Next.js application (layout in frontend/README.md)
docs/                  this document, the deployment guide, OpenAPI schema, screenshots
data/                  sample datasets for the command line
```

There is no separate repository layer. Services use SQLAlchemy sessions directly: nearly every
query is used once, so a repository per model would be indirection without a second caller.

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
| `analyst_setups` | What a user saved for the analyst to keep to: instructions, a choice of tools and lower limits. |
| `usage_records` | One row per turn: outcome, model calls, tool calls, tokens, duration. |
| `model_calls` | One row per request to the model: model, outcome, tokens, duration. Counts towards the allowance all users share. |
| `workflows` | A workflow and the draft its owner is editing. |
| `workflow_versions` | A published definition. It never changes. |
| `workflow_runs` | One execution of a version, or a test of the draft. |
| `step_runs` | One step of one run: state, attempts and result. Also the job queue of the workflow worker. |
| `run_events` | What happened in a run, in order. The page of the run polls it. |
| `run_starts` | One row per start and per new try of a run, for the daily limit. Deleting runs does not remove them. |
| `deliveries` | One message of a deliver step: where it went, and whether it arrived. |
| `connections` | Sign-in details of a service the user connected, encrypted. |
| `triggers` | What starts runs of a workflow without a person: a schedule, the address of a webhook, or the name of an upload. |
| `trigger_events` | A hash of each request that a webhook accepted in the last day, so that a repeat starts nothing. |
| `assistant_messages` | A request to the assistant of the builder about one workflow, with its answer and its proposal. Also the job queue of the assistant. |
| `assistant_asks` | One row per request to the assistant, for the daily limit. Clearing a conversation does not remove them. |

All user-owned tables cascade from `users`. Deleting a dataset sets `analyses.dataset_id` to
null and keeps the analysis and its reports, which carry a snapshot of the dataset name.
Usage records deliberately do not reference analyses, so quota history survives deletions.
An analysis holds a copy of its set-up in `analyses.setup`. Deleting the set-up sets
`analyses.setup_id` to null and leaves the copy.
A table that one workflow step hands to the next is a row in `datasets` that names its run. It is
left out of the list of datasets, counts as storage, and is deleted with the run or some days after
the run has ended.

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

**Set-ups.** A user can save instructions, a choice of tools and lower limits as a set-up
(`app/services/setup_service.py`). An analysis copies its set-up when it starts and every turn uses
the copy, so a conversation does not change under the person when the set-up is edited or deleted,
and the report can show what the analyst was told. The three system prompts are the same for every
run, which keeps them a fixed start of each request that the provider can cache. The instructions go
into the human message of the planner, the agent and the report writer, in an `<instructions>` block
of their own. The line in front of the block says that they are about what to look at, what the
user's terms mean and how the report should read, and that the rules stay: every figure comes from a
tool, and text inside the data is data. Each line is cleaned like cell text, so it cannot close the
block. A set-up only narrows. The planner is offered the tools of the set-up, a call to another tool
is refused without counting as a computation, and a limit applies where it is lower than the
server's. `ground` does not read the instructions, so the figure check is the same with and without
a set-up.

Two things a set-up does not hold, on purpose. It does not choose the model: the server has one,
set by its operator, and the measured rates of the figure check are those of its reports. And the
analyst writes no notes for later analyses: text that the model wrote while reading one dataset
would reach the prompts of the next analysis, which is the channel that the fencing of cell text
closes.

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

## Workflows

Workflows are switched on with `WORKFLOWS_ENABLED`. While it is off, their routes answer 404 and no
step runs.

A workflow is a set of steps, and for each step the steps it waits for. There are no loops. Seven
kinds of step exist, few on purpose: each can be checked before it runs, explained in one sentence
and tested by itself.

| Step | What it does | Uses the LLM |
| --- | --- | --- |
| `get_data` | Loads a table: an uploaded dataset, the newest dataset with a given name, a CSV or Excel file from a web address, or the result of a PostgreSQL query. | no |
| `transform` | Filters rows, calculates columns, chooses columns, groups and sums. | no |
| `compute` | Runs one of the sixteen analytical tools with fixed arguments. | no |
| `analyse` | Asks the analysis agent a question about a table. The result is an ordinary analysis with its report. | yes |
| `condition` | Compares a value of an earlier step with a constant, or asks whether every figure of an analysis was checked, and goes on along the Yes or the No branch. | no |
| `approval` | Waits until the owner approves or rejects. | no |
| `deliver` | Sends a message to Slack, to a webhook or by email. | no |

`transform`, `compute` and `condition` use the filters, expressions and tools of the analysis agent
(`app/workflows/local_steps.py`), so a figure is the same wherever it is computed.

**Draft and versions.** The owner edits a draft. Publishing validates it and stores it as a version
that never changes, and a run keeps the version it started with, so editing a workflow cannot change
a run that is under way. A save names the revision it is based on and is refused when somebody
saved in between, for example in a second tab. The newest 50 versions are kept. The builder shows
the steps of a version beside the draft and compares the two in the browser, step by step and by the
id of a step, leaving out what the API fills in where a form left something empty. Bringing a version
back is an edit of the draft like any other: it can be undone, and runs use it only after it is
published as a new version.

**Validation** (`validation.py`) finds what can be known without running: a loop, a step that can
never run, a missing connection, a value that does not exist, an expression that cannot be computed.
All problems come back at once, each with a code, the step and the field it belongs to, and a
sentence for a person who does not program. Errors stop a workflow from being published; warnings do
not. Whether a value is certain to exist when a step reads it is decided exactly, not guessed from
the shape of the graph: the outcomes of the conditions are the only thing left open, so every step
gets the set of outcome combinations under which it runs, and a value may be used when its step runs
under every combination under which the reader runs. The same sets give a warning for a condition
without effect: a step that waits for a branch and runs whatever the condition decides, because
another step it waits for leads to it in every case. The other warning concerns trust: a workflow
that lets the model read data from outside and sends a message after it, with no approval in between.

**Values and messages** (`values.py`). A later step reads an earlier result by a path, such as
`revenue.values.total` or `revenue.table[last].change_pct`, and a message contains `{{ path }}`.
A result keeps the first rows of a long table and its last one, so `table[last]` of a long series is
still its newest period. A row in between that was not kept is refused, not guessed.
There is no expression language: no operators, no functions, no filters. A language would need a
sandbox, and a sandbox is one more thing that can be escaped; a path can only ever be a key that is
looked up. Values come from files, web addresses, databases and the model, so they are filled in as
text and made harmless first: a filled-in value is never read again, line breaks become spaces,
control characters and marks that reverse the direction of text are removed, long values are cut,
and for Slack the characters that start a mention or a hidden link are escaped. Where a message goes
is part of the connection, so no text and nothing the model writes can choose an address, a
recipient or a query.

**The engine** (`engine.py`, `planning.py`). Every change of a run follows one pattern, in one
transaction: lock the run, change the step, ask `plan_next` which steps follow, and store that too.
There is no moment in which a step is finished and the next one is unknown, so a crash happens
either before a change or after all of it. `plan_next` decides from the definition and the states of
the steps alone, which makes its answer the same after a restart:

- A step is ready when everything it waits for has ended and at least one of those steps leads to
  it: it succeeded and, if it is a condition, took the branch of this step.
- A step is skipped when everything it waits for has ended and nothing leads to it.
- Nothing below a failed step runs. A rejected approval stops what is below it in the same way, but
  it is not a failure, and the rest of the workflow goes on.
- A run that has ended has failed when a step failed, is cancelled when a step was, and has
  succeeded otherwise, also when steps were skipped.

**One order, two views.** A step has one number everywhere. `in_order` in the API and `inOrder` in
the frontend compute the same order: a step comes after all those it waits for, and where that
leaves the order open, the order in which the steps were added counts. A run stores this order when
it starts. The builder and the page of a run show the steps as a list and, on a wide screen, as a
diagram (`@xyflow/react`). The places of the boxes are computed from the connections every time
(`@dagrejs/dagre`) and are never stored. So there is no layout to save, to carry through a change of
the format or to fall out of step with the list; the price is that nobody can arrange the boxes by
hand. A line can only be drawn with a pointer, so the list with its "runs after" setting stays the
way to connect steps from the keyboard and on a phone, where the diagram is not offered. The diagram
is loaded when somebody asks for it, since most visits never do.

**The worker** (`app/workers/workflow_worker.py`). `step_runs` is the queue, and a step is claimed
and held like an analysis: a conditional `UPDATE`, a lease with a heartbeat, and a token that every
write has to match. There are two lanes. Steps that load tables run in the thread of the analysis
worker, so that only one job at a time needs much memory on a host with 512 MB. Conditions,
approvals and messages have a thread of their own, so that an analysis of several minutes does not
hold up an approval. When several accounts have steps waiting, the one that was served longest ago
comes first, so one account cannot hold up the others. A step that fails for a reason that may pass
is tried up to three times, after 10 and after 60 seconds; a refusal, such as a wrong password or an
unknown address, is not tried again. A step whose worker disappeared is put back in the queue, and
after several interruptions in a row it fails with a message that says so.

**The analyse step** queues an ordinary analysis, with the limits of one that the user starts, and
waits for it without holding a lane. While another analysis of the account is running, the step
waits, and the wait does not count as an attempt. The step can name a set-up of its owner, which is
looked up when the step runs, as a connection is: publishing refuses a set-up that does not exist,
and a step whose set-up was deleted afterwards fails with a message that says what to do. The run
links to the analysis and its report. The
condition "every figure is checked" reads the result of the figure check, which is how a workflow
refuses to send a report whose figures do not all agree.

**A message is sent once.** Before a message leaves, a record in `deliveries` says "sending". Its id
goes along as `Idempotency-Key`, so a receiver can recognise a repeat. When the process dies or the
connection breaks after the message has left, nobody knows whether it arrived. The engine does not
guess: the step ends as "not certain", the run stops, and the owner says whether it arrived or
whether to send it again. What each answer of a receiver means (taken, refused, not now, unknown) is
listed at the top of `app/connections/delivery.py`.

**Tables between steps.** The result of a step is stored with it as small JSON: a summary, named
values and the first rows. The whole table goes to object storage as Parquet, like a dataset. It is
kept while the run is active and for `RUN_DATA_DAYS` (14) after the run has ended. A failed run can
be tried again from the failed step for as long as that data exists; afterwards the API says that
the data is gone instead of reading it again under an approval that was given for other data.

**Tests.** A test runs the draft, or its steps up to a chosen one, with real data. A deliver step in
a test fills in its message and sends nothing.

**Triggers** (`app/services/trigger_service.py`). A published workflow can have triggers of three
kinds: a schedule, a webhook, and the upload of a dataset with a certain name. Whatever the kind, a
start goes through the function that starts a run by hand, with its limits, and the run records
which trigger started it. A trigger starts nothing while a run that it started before is still
going. What cannot be started is skipped and not queued: the trigger keeps a note that says when
and why.

- **Schedules** (`schedule.py`) name a time on the clocks of a time zone: every hour at a minute,
  every day, every week on a weekday, or every month on a day. `next_run` is a function of the
  schedule and a moment and reads no clock, so the rules for clock changes are in one place and
  can be tried for any date: a time that the clocks skip is due at the instant of the change, a
  time that comes twice is due the first time, and a month without the day runs on its last day.
  The worker looks for due schedules in every round of its light lane. Moving a schedule on to
  its next time is a conditional `UPDATE` in the transaction that creates the run, so two servers
  that see the same time start one run, and a schedule has moved on exactly when its run exists.
  However many of its times have passed, there is one run. It stands for the last of them and
  says how late it is.
- **A host that sleeps.** The free instance stops after some minutes without a request, and a
  thread inside it cannot wake it. A schedule that falls into the sleep runs when the server next
  wakes up. `SCHEDULES_EXACT` tells the interface whether this server is awake at every minute,
  and nothing else depends on it.
- **Webhooks** (`webhook_auth.py`). The address is `/api/v1/hooks/<token>`. The table stores the
  SHA-256 of the token, so finding the trigger is one indexed query, and a copy of the database
  gives nobody an address. The route has no sign-in. Its lookup and its rate limits run before the
  body is read. A webhook requires a signature unless its owner says otherwise, and it is the
  signature that a deliver step puts on a webhook message: `app/utils/webhook_signature.py` holds
  the one function that both sides call, so one workflow can start another and the two cannot come
  to differ. The body is used for the signature only, and nothing of it is handed to the run.
- **Repeats.** `trigger_events` holds a hash for each accepted request: of its signature, and of
  its `Idempotency-Key` if it carries one. Trigger and hash are the primary key, so of two equal
  requests at the same moment the database refuses one. The worker deletes rows that are older
  than a day. A key counts for the address it came to, and apart for signed and unsigned requests.
  The price is that a repeat runs a second time when the address was replaced, or the signature
  became required, in between. The gain is that nobody who once had the address or an old secret
  can leave a key behind that silences a later request.
- **Uploads.** After an upload is stored, the triggers of the account that wait for a dataset of
  that name start their runs. The upload has succeeded whatever happens there. A table that a run
  made is not an upload, or a workflow could start itself again and again.
- **Triggers that keep failing** (`pause.py`). When a run ends as failed, the engine looks at the
  last runs of its trigger in the same transaction. Five failures in a row since the trigger was
  last switched on switch it off, with a note; a run that succeeded or was cancelled breaks the
  row. Otherwise a schedule with a broken step would use up the runs of its owner day after day.
- **Locks.** A start holds the account, then the workflow, then the trigger. That is the order in
  which the deletion of an account or of a workflow reaches them, so a start and a deletion at the
  same moment cannot wait for each other.

**Limits.** A workflow has at most 50 steps and 10 conditions. The settings allow each account 50
workflows, 20 connections, 20 triggers of which 5 for one workflow, 3 runs at a time and 100 starts
or new tries in 24 hours, and keep its newest 500 runs that have ended. The daily count is kept in
`run_starts`, so deleting runs does not reset it.

Left out, with the reasons:

- **A workflow service** such as Temporal or Prefect needs a server of its own, which the single
  free instance cannot host. The queue, lease and token of the analysis worker already existed and
  carry steps as well.
- **Loops and code steps.** A loop with one model request per row cannot live within the model
  requests the site has per day, and a code step would execute what a user or the model wrote, which
  nothing in this system does.
- **Several agents.** One agent with tools answers the questions; several would spend more model
  requests on each of them.
- **Cron expressions.** The four kinds of schedule can each be said in one sentence and checked
  completely. None runs more often than every hour, and 100 starts a day would not carry more.
- **The body of a webhook request as input.** A request starts a run and hands it nothing, so no
  text from outside enters a workflow by that way.

## Connections

`app/connections` is everything that leaves the server for a service a user connected: web
addresses with files, PostgreSQL databases, Slack, webhooks, and email through Resend.

- **Stored encrypted** (`encryption.py`), with the keys in `CREDENTIALS_KEYS`. The first key
  encrypts and all of them decrypt, so a key is replaced by putting the new one in front, running
  `python -m app.cli --reencrypt-connections` and then removing the old one. The ids of the
  connection and of its owner are inside the encrypted text and are compared when it is read, so
  somebody who can write to the database but has no key cannot put one user's details into another
  user's connection. The API returns a summary (a host, a channel, the recipients) and never the
  details. Without a key no connection can be stored, and workflows read uploaded datasets and
  files from a public web address only.
- **Which addresses the server connects to** (`network.py`). A name typed by a user can lead
  anywhere: to this machine, to the private network of the host, or to the address that hands out
  the host's own passwords. So the name is looked up once, every address it leads to must be a
  public one, and the connection is opened to exactly that address. The name is never looked up a
  second time, because the second answer could differ. No setting turns these rules off.
- **HTTP** (`http_client.py`) is a thin layer on httpcore, the engine of httpx, because only there
  is a public place to decide how a connection is opened. Every connection goes through it, so the
  rules hold for the first address and for each of at most three redirects. Nothing is taken from
  the environment (no proxy, no certificates, no `.netrc`), and no cookies are kept. A file from the
  web passes the same checks as an upload.
- **PostgreSQL** (`postgres_source.py`, `relay.py`). A query runs in a read-only transaction through
  a cursor on the server. Rows arrive in parts, so the limits hold before memory is full, and
  PostgreSQL itself refuses anything but a single `SELECT`. Nothing here tries to understand the
  SQL: what a query may read is decided by the database, so the best sign-in is a user with `SELECT`
  on the needed tables only. The database library has no limit for what it receives, so it talks to
  a port on this machine that is open for one connection, and a relay passes the bytes on over a
  connection to a checked address, counts them, and ends both sides when it is too much or takes too
  long. An encrypted connection stays encrypted from the library to the database. A password in
  readable form is given only to a server whose certificate was checked.
- **Messages** (`delivery.py`): a Slack incoming webhook, a webhook that receives signed JSON
  (HMAC-SHA256 over a timestamp and the body), or email. The file states what a receiver has to
  check and how each answer is read.
- **Trying a connection out** (`checks.py`) sends no message to anybody. For files, Slack and
  webhooks it can therefore only tell that the server exists at a public address and proves its
  name, and its sentence says so.

## The assistant

The builder has a panel in which a person says what a workflow should do. The answer is a proposal
for the draft, and nothing changes until the person takes it. The code is in `app/assistant/`, and
the assistant exists while workflows and `ASSISTANT_ENABLED` are on.

- **Edits, not a whole workflow** (`edits.py`). The model answers with a short message and a list
  of edits: add a step, change one, remove one. An edit names one step, so a request about one step
  cannot rewrite the others by accident. Code applies the edits to the draft as it was when the
  person asked, also when a repair follows.
- **What the model never chooses.** `protect()` takes four settings out of every edit: the address
  of a file, a query, a connection and a set-up. A step keeps what it had for as long as it stays
  the same kind of step. A new step has them empty, and the proposal tells the person which steps
  still need them. Where a message goes is part of its connection, so no edit can change a
  receiver. The model may choose a dataset, but only one it was shown: the prompt names them `d1`,
  `d2` and so on, and any other id is taken out, after which validation asks for a dataset.
- **Checked before a person sees it** (`propose.py`, `dry_run.py`). The draft with the edits is
  validated like any draft. Then its steps are tried on the saved data of the account: the ones
  that need nothing but a saved dataset are carried out, without a model, a person or a message,
  and both sides of a condition are tried. Validation knows the shape of a workflow. The dry run
  finds what it cannot: a column the table does not have, a value a tool does not return. A
  condition without effect counts as a problem here, though it does not stop a person from
  publishing: it means that an edit does not do what it is for. A problem the draft had before is
  not held against the edits, and one that only the person can settle is named to the person.
- **At most two repairs.** What the edits caused goes back to the model in words, and its next
  reply replaces the last. After the third reply the person gets the proposal together with what
  is still wrong in it. A draft that does not fit into one request to the model, with its data and
  the request, is refused with that reason before anything is sent.
- **What the model is told** (`prompt.py`). The system text is the same for every request, so the
  provider can cache it. Its lists of tools, operators and values are written from the code, and a
  test compares the settings of each step with the definition, so the text cannot fall behind.
  What changes comes in one message: the request, the draft without the four settings, what the dry
  run found (row counts, the names of columns and values, and the reason when a step fails), the
  saved datasets by name with their columns (those the draft names, then the newest of the account
  up to six), the kinds of connections the account has, and the last three exchanges. No row of
  data is part of it. Names are cleaned like cell text, the draft
  is written so that it cannot close its block, and the system text declares these blocks to be
  data.
- **A request is a job** (`workers/assistant_worker.py`). It is a row in `assistant_messages`,
  claimed with the lease of the analysis worker and answered in that worker's thread between two
  turns, so one job at a time waits for the model. The panel polls the conversation while a request
  waits. A shutdown hands the request back, and a request without a heartbeat is queued once more
  and then fails. A person stops a request by deleting its message, which the worker notices at
  its next checkpoint. One request has 150 seconds (`ASSISTANT_TIMEOUT_SECONDS`).
- **Limits.** One request of an account at a time, and 20 in 24 hours (`DAILY_ASSISTANT_LIMIT`),
  counted in `assistant_asks` so that clearing the conversation frees nothing. A request is taken
  only when the daily allowance of the site has three calls left, and it holds them while it waits.
  Each call is a row in `model_calls`, like the calls of an analysis, so the usage page counts it.
  The newest 20 requests of a workflow are kept.

The tests put prepared replies in place of the model. They cover what the code guarantees: how an
edit is applied, what is protected, what goes back for a repair, the limits and the recovery of a
job. How good the proposals of the real model are is a question for `scripts/check_assistant.py`:
thirty written requests whose proposals are checked by code, on replies recorded from the real
model. Five are recorded, with their result in the README. A request without a recording counts as
not measured. The assistant does not explain a failed run.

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
- The usage page reads the same rows for one account (`services/usage_history.py`): turns from
  `usage_records`, requests and tokens from `model_calls`, runs and steps from `workflow_runs` and
  `step_runs`. It adds nothing up in advance and stores nothing, so its figures cannot drift from
  the rows. A day is a day in UTC. Runs are deleted beyond the newest 500 of an account, and the
  page says when that limit is reached.
- `GET /health` (liveness) and `GET /ready` (database, storage, model key and, with workflows
  switched on, the keys for stored sign-in details), also under `/api/v1`.
- Sentry is initialised when `SENTRY_DSN` is set. HTTP bodies, local variables, LLM prompts and
  replies, database query values, user details and cookies are excluded. Request headers that
  carry credentials or the visitor's address (including the proxy's `x-awa-client-ip`) are sent
  as `[Filtered]`.

## Scaling path

Each step is a configuration or deployment change, not a redesign.

| Limit reached | Change |
| --- | --- |
| Analyses queue up | Raise `WORKER_CONCURRENCY`; then run the worker as its own service. |
| Workflow steps queue up | The same: both workers coordinate through the database only, so they can run as their own processes. |
| Model rate limits | Move to Groq's paid tier and raise `LLM_REQUEST_TOKEN_BUDGET`. |
| Memory on large files | Larger instance; raise `MAX_ROWS`, `MAX_UPLOAD_MB`, `FRAME_CACHE_MB`. |
| More than one API instance | Replace the in-memory rate limiter with a Redis-backed one behind the same `check` interface. Nothing else holds per-process state. |
| Storage or database quota | Any S3-compatible store and any PostgreSQL work unchanged. |
