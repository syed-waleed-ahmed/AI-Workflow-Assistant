# Workflows

A workflow does the same work each time it is started. It loads a table, computes or analyses it, decides
what follows, waits for a person where one is needed, and sends a message. This page explains how to
build one and how the server carries it out.

Workflows, connections and triggers exist only on a server with `WORKFLOWS_ENABLED=true`. Without it
their routes answer 404 and the interface leaves them out.
[Deployment](deployment.md#switch-workflows-on) explains how to switch them on.

## Contents

- [Concepts](#concepts)
- [Steps](#steps)
- [Values of earlier steps](#values-of-earlier-steps)
- [Branches and order](#branches-and-order)
- [Building and testing](#building-and-testing)
- [Checks before publishing](#checks-before-publishing)
- [Versions](#versions)
- [Runs](#runs)
- [Approvals](#approvals)
- [Messages](#messages)
- [Triggers](#triggers)
- [Connections](#connections)
- [The assistant](#the-assistant)
- [Limits](#limits)
- [What is not verified](#what-is-not-verified)
- [What is not built](#what-is-not-built)

## Concepts

| Term | Meaning |
| --- | --- |
| Step | One piece of work of a fixed kind. A step names the steps it waits for |
| Draft | The workflow as its owner edits it |
| Version | A published draft. It never changes, and runs use it |
| Run | One execution of a version, or a test of the draft |
| Trigger | Something that starts runs without a person: a schedule, a web request or an upload |
| Connection | The stored sign-in for another service |

```mermaid
flowchart LR
  draft[Draft] -->|publish| version[Version]
  draft -->|test| test[Test run<br/>sends nothing]
  person[Person] --> version
  trigger[Trigger] --> version
  version -->|starts| run[Run]
```

## Steps

There are seven kinds. Only *Analyse* calls the language model.

| Kind | Name in the builder | What it does |
| --- | --- | --- |
| `get_data` | Get data | Loads a table: a saved dataset, the newest dataset with a given name, a CSV or Excel file from a web address, or the result of a PostgreSQL query |
| `transform` | Transform | Filters rows, calculates columns, chooses columns, groups and sums. Up to 20 operations |
| `compute` | Compute | Runs one of the [sixteen analytical tools](architecture.md#the-analysis-agent) with settings you choose |
| `analyse` | Analyse | Asks the analysis agent a question about a table, with a set-up if you name one. The result is an ordinary analysis with its report |
| `condition` | Condition | Compares a value with a constant, or asks whether every figure of an analysis was checked. Goes on along *Yes* or *No* |
| `approval` | Approval | Waits until the owner approves or rejects |
| `deliver` | Deliver | Sends a message to Slack, to a webhook or by email |

*Transform*, *Compute* and *Analyse* work on the table of a *Get data* or *Transform* step. The table of
a *Compute* step is a summary, so it can be read but not used as data.

A workflow is stored as JSON. These are the first three steps of the template "Check new data before it
is used":

```json
{
  "format": 1,
  "steps": [
    {
      "id": "sales",
      "name": "Sales",
      "type": "get_data",
      "needs": [],
      "config": { "source": "newest_dataset", "name": "sample_sales" }
    },
    {
      "id": "quality",
      "name": "Check the data",
      "type": "compute",
      "needs": [{ "step": "sales" }],
      "config": { "input": "sales", "tool": "data_quality", "args": {} }
    },
    {
      "id": "has_gaps",
      "name": "Rows with a missing value?",
      "type": "condition",
      "needs": [{ "step": "quality" }],
      "config": {
        "check": "value",
        "path": "quality.values.rows_with_missing",
        "operator": "gt",
        "value": 0
      }
    }
  ]
}
```

A step that follows a condition names the branch: `{ "step": "has_gaps", "branch": "yes" }`. Unknown
fields are refused. The full schema is in the [OpenAPI file](openapi.json).

## Values of earlier steps

A condition and the text of a message read earlier results by a path:

| Path | Reads |
| --- | --- |
| `quality.values.rows` | A named value of the step `quality` |
| `by_month.table[last].change_pct` | A cell of its table. The row is `first`, `last` or a number from 1 |

In a message the path stands in double braces: `Revenue was {{ by_month.values.last_value }}.`

| Step | Named values |
| --- | --- |
| *Get data*, *Transform* | `rows`, `columns` |
| *Compute* | Depend on the tool. The builder shows those of the last run |
| *Analyse* | `title`, `summary`, `figures_checked`, `figures_not_checked`, `figures_mismatch` |
| *Condition* | `result` |
| *Approval* | `decided_by`, `comment` |

Rules to know:

- There are no operators, functions or filters. Calculate in a *Transform* or *Compute* step.
- A result keeps the first 50 rows of its table, fewer for a wide table, and the last row. A row in
  between is refused and not guessed.
- Values can be used in the text of an approval, and in the text and the subject of a message. Addresses,
  queries and questions to the agent take none.
- Values are filled in as text. Line breaks become spaces, a value is cut after 2,000 characters, and for
  Slack the characters `&`, `<` and `>` are escaped.

## Branches and order

A step waits for every step in its `needs`. When all of them have ended:

- It runs if at least one of them leads to it. A step leads on when it succeeded and, if it is a
  condition, took the branch of this step.
- It is skipped if none of them leads to it.
- It does not run below a failed step or a rejected approval.

So two branches can meet again in one step. There are no loops.

A step has the same number in the list, in the diagram and in the run: it comes after everything it waits
for, and where that leaves the order open, the step that was added first comes first.

## Building and testing

The builder shows the steps as a list, with the settings of one step beside it. On a wide screen the same
steps can be shown as a canvas, where a line is drawn by dragging from one step to another. The boxes
place themselves. The builder saves by itself and has undo and redo. If the draft was changed in another
tab, the save is refused with 409 `workflow_changed`, and the builder asks which one to keep.

| Builder | Canvas |
| --- | --- |
| ![The builder with the steps of a workflow in a list and the settings of one step beside it](screenshots/workflow-builder.png) | ![The same workflow as boxes and lines, with the settings of the chosen step beside it](screenshots/workflow-canvas.png) |

**Templates.** Six workflows to start from. Each runs on the sample dataset `sample_sales`, which the
Datasets page loads with one click.

| Template | Sends a message |
| --- | --- |
| Alert when monthly revenue drops | After an approval |
| Send a report only when its figures are checked | If every figure is checked, otherwise after an approval |
| Check new data before it is used | No, so it can be published at once |
| Send the totals per region | Yes |
| Find the orders that break a rule | If there is one |
| Look for unusual weeks in new data | If there is one |

**A test** runs the draft, or its steps up to one of them, with real data. *Deliver* fills in its message
and sends nothing, so its connection can still be missing. An analysis and an approval work as in a run,
and a test counts towards the limits like a run.

**Incomplete periods.** A period that the data covers only in part looks like a drop. `time_series` can
leave out such a first or last period (`complete_periods_only`), and `time_anomalies` judges whole
periods only.

## Checks before publishing

Publishing checks the whole draft and reports all problems at once, each with the step and the field. It
finds a loop, a step that can never run, a missing setting or connection, a value that does not exist or
may not exist when the step runs, and an expression that cannot be computed.

Two warnings do not stop publishing:

| Warning | Meaning |
| --- | --- |
| `condition_without_effect` | A step that waits for a branch runs whatever the condition decides |
| `unreviewed_outside_data` | The agent reads data from a web address or a database, and a message follows with no approval in between |

## Versions

Publishing stores the draft as the next version. A run keeps the version it started with, so an edit
never changes a run that is under way. The newest 50 versions are kept. The builder compares a version
with the draft step by step, and can bring one back as the draft. Runs use it after it is published
again.

## Runs

| State of a run | Meaning |
| --- | --- |
| `running` | Steps are running or can start |
| `waiting` | Waits for a person or for an analysis |
| `succeeded` | Everything ended without a failure, also when steps were skipped |
| `failed` | At least one step failed |
| `cancelled` | The run was cancelled, or an approval was rejected, and no step failed |

A step has the states `pending` (waits for other steps), `queued`, `running`, `waiting`, `succeeded`,
`failed`, `skipped` and `cancelled`.

| Run | Diagram of a run |
| --- | --- |
| ![A finished run with the result of every step and its log](screenshots/workflow-run.png) | ![A finished run with a diagram beside its steps, with the branch that was not taken drawn dashed](screenshots/workflow-run-diagram.png) |

**Trying again.** A failed run can be tried again from the step that failed. The finished steps keep
their results. This works as long as the tables of the run exist, 14 days after its end
(`RUN_DATA_DAYS`). After that the API answers 409 `run_data_gone`.

**Cancelling.** Steps that have not started are cancelled. A step that is already running ends with its
real result.

### How steps are carried out

`step_runs` is a job queue in the database, with the claim, heartbeat and recovery of
[background jobs](architecture.md#background-jobs). There are two lanes:

| Lane | Steps | Thread |
| --- | --- | --- |
| Heavy | `get_data`, `transform`, `compute`, `analyse` | That of the analysis worker, so one job at a time needs much memory |
| Light | `condition`, `approval`, `deliver` | Its own, so a long analysis does not hold up an approval |

- Accounts take turns, so one with many steps cannot hold up the others.
- A step that fails for a reason that may pass, such as a server that does not answer, is tried up to
  three times, after about 10 and 60 seconds. A refusal, such as a wrong password, is not tried again.
- An `analyse` step queues an ordinary analysis with the limits of its owner. While another analysis of
  the account runs, the step waits, and the wait does not count as an attempt.

## Approvals

![A step that waits for approval, with its question and the buttons to approve or reject](screenshots/workflow-approval.png)

An approval shows its text with the values filled in. The owner answers on the page of the run or on the
Approvals page, with a comment if they like. An answer is final. Approving leads on. Rejecting stops what
follows, and the run ends as `cancelled` unless a step failed. An approval has no time limit, and a
waiting run does not count towards the runs at the same time.

## Messages

A message goes to the place that its connection names. The author writes the text, and no value and no
model can change the receiver.

**A message is sent once.** Before it leaves, a record says `sending`. If the connection breaks after
that, nobody knows whether the message arrived. The step then fails as not certain, and the owner says
that it arrived or sends it again. The server never repeats such a message by itself.

| Answer of the receiver | What the server does |
| --- | --- |
| 2xx | Sent |
| 408, 425, 429, or 503 with `Retry-After` | Tries again later |
| Other 3xx and 4xx, and 501 | Refused. Redirects are not followed |
| Other 5xx, or a connection that broke later | Not certain. A person decides |
| No connection | Nothing was sent. Tries again later |

**A webhook receives** a POST with a JSON object of `id`, `workflow`, `run_id`, `subject`, `text` and
`sent_at`. It is signed like a request to a webhook trigger, so one workflow can start another:
`X-Workflow-Timestamp` has the time in seconds since 1970, and `X-Workflow-Signature` has `sha256=` and
the HMAC-SHA256, in hex, of that time, a full stop and the exact body, with the signing secret of the
connection as the key. The `Idempotency-Key` is the same as `id` and stays the same when the message is
sent again. A receiver should

- compare the signature in constant time,
- refuse a time that is more than five minutes old, and
- ignore an `Idempotency-Key` it has seen.

## Triggers

![The choice of what starts a run: a schedule, a request to a web address or an upload](screenshots/workflow-trigger.png)

| Trigger | Starts a run |
| --- | --- |
| Schedule | Every hour, day, week or month, at a time on the clocks of a time zone such as `Europe/Rome` |
| Webhook | When a request reaches its address, `POST /api/v1/hooks/<token>` |
| Dataset | When a dataset with exactly this name is uploaded. A table made by a run is not an upload |

A trigger starts the published version, within the limits of a start by hand. It starts nothing while a
run that it started before is still going. A start that is not possible is skipped and not made up for,
and the trigger shows when and why. Five failed runs in a row switch the trigger off until its owner
switches it on again.

**Schedules.** The worker looks for due schedules about every 5 seconds. If several times have passed,
for example because the server slept, one run starts and says how late it is. A time that the clocks skip
is due at the change, a time that comes twice counts once, and a month without the day uses its last day.

**Webhooks.** The address and the signing secret are shown once. Replacing the address makes new ones. A
request has to be signed unless the owner of the trigger switches that off. Then everybody who has the
address can start runs within the limits. The body of a request is used for the signature only: nothing
of it reaches the run. A request that repeats a signature or an `Idempotency-Key` of the last 24 hours
starts nothing. The [API page](api.md) has the headers, an example and the answers.

## Connections

A connection holds the sign-in for one service. Its details are encrypted, and after saving only the
place it leads to is shown. Connections need `CREDENTIALS_KEYS` on the server; without it, workflows read
uploaded datasets and files from public web addresses.

| Kind | Used by | Needs |
| --- | --- | --- |
| `http` | *Get data* from a web address | The host, and a token, a user with a password, or a header. Sent only to this host, over https |
| `postgresql` | *Get data* with a query | Host, database, user, password and the TLS mode: `verified`, `encrypted` (default) or `off` |
| `slack` | *Deliver* | The address of an incoming webhook of Slack |
| `webhook` | *Deliver* | An `https://` address. The server makes a signing secret if you enter none, and shows it once |
| `email` | *Deliver* | An API key of [Resend](https://resend.com), a sender, and up to 10 recipients |

- **Test** sends no message. It tells whether the server can be reached, and for PostgreSQL and Resend
  whether the sign-in is accepted.
- A query is one `SELECT`. Give the connection a database user that may only read the tables it needs.
- `verified` also proves that the database is the right server. Many hosted databases sign their own
  certificates and offer `encrypted` only.
- The server connects to public addresses only. The rules are in the
  [threat model](threat-model.md#workflows-connections-and-triggers).
- Changing the details needs every secret again. Before a connection is deleted, the interface shows the
  workflows that use it.

## The assistant

The builder has a panel where you say what the workflow should do. The answer is a proposal: the steps it
would add, change and remove. The draft changes only when you take the proposal, and Undo takes that
back. The assistant needs `ASSISTANT_ENABLED`, which is on by default, and a model key.

1. The model answers with a message and up to 30 edits. An edit adds, changes or removes one step.
2. The server takes four settings out of every edit: the address of a file, a query, a connection and a
   set-up. You choose these yourself, and the proposal says which steps still need them. A dataset can
   only be one that the model was shown.
3. The server applies the edits to the draft, checks the result like any draft, and tries the steps that
   need only saved data. Both sides of a condition are tried.
4. What the edits caused goes back to the model, at most twice.
5. You see the proposal with everything that is still wrong in it.

The model is sent the names of datasets, columns and values, but no rows. What is sent is listed in the
[threat model](threat-model.md#what-is-sent-to-the-model-provider).

One request is answered at a time, for at most 150 seconds and with at most 3 requests to the model. An
account has 20 requests in 24 hours. The newest 20 messages of a workflow are kept. Deleting a message
stops its request.

## Limits

| Fixed limit | Value |
| --- | --- |
| Steps and conditions in a workflow | 50 and 10 |
| Size of a definition | 200,000 characters |
| Text of a message or an approval | 4,000 characters, and 20,000 with the values filled in |
| Shortest schedule | Every hour |
| Time for a download, a query, a message | 120, 120 and 30 seconds |

The limits of an account are settings. By default it can have 50 workflows, 20 connections and 20
triggers, 5 of them for one workflow. It can have 3 runs at the same time, without those that wait, and
100 starts, tests and retries in 24 hours. Its newest 500 ended runs are kept.
[Configuration](configuration.md) lists the settings.

Analyses in a workflow also count towards the limits for analyses. Tables of runs count as storage of the
account.

## What is not verified

- **The model in a workflow.** Workflows with a real call to the model are not measured. The tests put a
  scripted model in its place, and the browser journey in CI makes no call.
- **Memory.** A workflow run on a server with 512 MB is not measured. The memory test covers sign-ins and
  uploads.
- **Real receivers.** The tests send to servers on the test machine that stand in for Slack, Resend and
  webhooks. No automated check sends a message to the real services.
- **Proposals of the assistant.** 5 of 30 written requests are measured, with `openai/gpt-oss-120b` on 31
  December 2026. Four proposals work and have what was asked, and one request got an answer to a
  question. Five are too few for a rate. Read the steps of a proposal before you take it.
- **Set-ups.** How closely the model follows the instructions of a set-up is not measured.

[Development](development.md#browser-journeys) describes what the browser journey of CI covers, and
[Measurements](development.md#measurements) has the figures.

## What is not built

| Left out | Reason |
| --- | --- |
| Loops | One model request for each row does not fit the model requests the site has in a day |
| Steps that run code | Nothing in this system executes what a user or the model writes |
| Cron expressions | The four schedules can be said in one sentence and checked completely |
| The body of a webhook request as input | No text from outside enters a workflow this way |
| Approval by another person | A workflow belongs to one account |
| A workflow service such as Temporal or Prefect | It needs a server of its own, which the free host does not offer |

The assistant does not explain why a run failed.
