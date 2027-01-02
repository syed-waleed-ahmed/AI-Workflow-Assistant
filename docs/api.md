# API

The backend serves a REST API with JSON bodies under `/api/v1`. The web app uses the same API.

A running server documents itself: `/docs` is an interactive page, `/redoc` a reading page, and
`/openapi.json` the schema. The schema is also in this repository as [`openapi.json`](openapi.json).

## Contents

- [Authentication](#authentication)
- [A first analysis](#a-first-analysis)
- [Routes](#routes)
- [Uploads](#uploads)
- [Work in the background](#work-in-the-background)
- [Webhook requests](#webhook-requests)
- [Errors](#errors)
- [Limits](#limits)
- [Downloads](#downloads)
- [Types for the frontend](#types-for-the-frontend)

## Authentication

There are no API keys. A client signs in like a browser and keeps two cookies:

| Cookie | Content |
| --- | --- |
| `awa_session` | The session token. `HttpOnly`, valid for 7 days (`SESSION_TTL_HOURS`) |
| `awa_csrf` | The CSRF token. A script can read it, and has to repeat it in a header |

`POST /auth/register` and `POST /auth/login` set both. Cross-site request forgery (CSRF) means that another
website makes a browser send a request with the user's cookies. To prevent it, every signed-in request other
than `GET` must carry the header `X-CSRF-Token` with the value of `awa_csrf`. Without it the answer is 403
`csrf_failed`. Registering, signing in and signing out don't need the header.

Three routes work in another way:

- **Uploads** also accept an upload ticket instead of the cookies. `POST /datasets/upload-ticket` returns one
  that is valid for 5 minutes and for this route only. Send it as `Authorization: Bearer <ticket>`. The web app
  uses it to send large files past the proxy of the frontend host.
- **Webhook addresses** need no sign-in. The address is a secret, and a
  [signature](#webhook-requests) proves the sender.
- **Health routes** are public.

On a server with `PROXY_SHARED_SECRET`, signing in and registering work only through the frontend. A direct
request gets 403 `proxy_required`. Use the address of the frontend as the base address there: it forwards
`/api/*`.

## A first analysis

With the backend on port 8000, in the folder `backend/`:

```bash
API=http://localhost:8000/api/v1

# 1. Create an account. curl keeps the cookies in a file.
curl -c cookies.txt "$API/auth/register" -H 'Content-Type: application/json' \
  -d '{"name": "Ada", "email": "ada@example.com", "password": "a-long-passphrase"}'
CSRF=$(awk '$6 == "awa_csrf" { print $7 }' cookies.txt)

# 2. Upload a file. The answer has the id of the dataset.
curl -b cookies.txt -H "X-CSRF-Token: $CSRF" "$API/datasets" -F file=@../data/sample_sales.csv

# 3. Ask a question. The answer is 202 with the id of the analysis.
curl -b cookies.txt -H "X-CSRF-Token: $CSRF" "$API/analyses" -H 'Content-Type: application/json' \
  -d '{"dataset_id": "<dataset id>", "question": "Which region grew the most?"}'

# 4. Ask for the progress until the status is "completed".
curl -b cookies.txt "$API/analyses/<analysis id>/events?after=0"

# 5. Read the analysis. The last message has the report_id. Then download the report.
curl -b cookies.txt "$API/analyses/<analysis id>"
curl -b cookies.txt "$API/reports/<report id>/export?format=pdf" -o report.pdf
```

## Routes

Paths are relative to `/api/v1`. Every route needs a session unless the table says otherwise. A resource of
another account answers 404, like one that doesn't exist.

Lists take `limit` (1 to 100, default 20) and `offset` and return `items` and `total`. The lists of set-ups,
versions, triggers, tools and templates are complete and take neither.

### Health

Public. Both routes also exist without the prefix, as `/health` and `/ready`.

| Route | Purpose | Success |
| --- | --- | --- |
| `GET /health` | The process is up. Returns the version | 200 |
| `GET /ready` | The state of the database, the storage and the model key, and of `credentials_keys` with workflows on. 503 when one of them is not `ok` | 200 |

### Accounts

| Route | Purpose | Success |
| --- | --- | --- |
| `POST /auth/register` | Create an account and start a session. The password needs 10 to 128 characters. Public | 201 |
| `POST /auth/login` | Start a session. Public | 200 |
| `POST /auth/logout` | End the session. Works also when signed out | 204 |
| `GET /auth/me` | The account, and whether the server has workflows, connections and the assistant | 200 |
| `PATCH /users/me` | Change the name | 200 |
| `POST /users/me/password` | Change the password and end every other session | 204 |
| `POST /users/me/delete` | Delete the account with all its data. Needs the password | 204 |
| `GET /users/me/usage` | Usage against the limits of the account | 200 |
| `GET /users/me/usage/history` | What the account did in the last `days` (1 to 90, default 30), by day in UTC | 200 |
| `GET /users/me/usage/history/export` | The same days as a CSV file | 200 |

### Datasets

| Route | Purpose | Success |
| --- | --- | --- |
| `POST /datasets/upload-ticket` | A ticket for direct uploads, valid for 5 minutes | 200 |
| `POST /datasets` | [Upload](#uploads) a file | 201 |
| `GET /datasets` | List the datasets | 200 |
| `GET /datasets/{dataset_id}` | One dataset with the profile of its columns | 200 |
| `GET /datasets/{dataset_id}/preview` | Rows, with `limit` (1 to 200, default 50) and `offset` | 200 |
| `GET /datasets/{dataset_id}/suggestions` | Questions that fit the columns | 200 |
| `PATCH /datasets/{dataset_id}` | Rename | 200 |
| `DELETE /datasets/{dataset_id}` | Delete the dataset and its file. Its reports stay | 204 |

### Analyses

| Route | Purpose | Success |
| --- | --- | --- |
| `POST /analyses` | Ask a question of 3 to 2,000 characters about a dataset (`dataset_id`, `question`, optional `setup_id`) | 202 |
| `GET /analyses` | List the analyses, optionally of one `dataset_id` | 200 |
| `GET /analyses/{analysis_id}` | One analysis with its messages. An answer has a `report_id` | 200 |
| `POST /analyses/{analysis_id}/messages` | Ask a follow-up question | 202 |
| `GET /analyses/{analysis_id}/events` | Status and progress of the current question, newer than `after` | 200 |
| `POST /analyses/{analysis_id}/cancel` | Cancel. A running analysis stops at its next checkpoint | 200 |
| `DELETE /analyses/{analysis_id}` | Delete an analysis with its reports | 204 |

### Reports

| Route | Purpose | Success |
| --- | --- | --- |
| `GET /reports` | List the reports | 200 |
| `GET /reports/{report_id}` | The report as data, with the result of the figure check | 200 |
| `GET /reports/{report_id}/export` | [Download](#downloads) it as a file | 200 |
| `DELETE /reports/{report_id}` | Delete | 204 |

### Set-ups

| Route | Purpose | Success |
| --- | --- | --- |
| `GET /setups` | List the set-ups | 200 |
| `POST /setups` | Create one: instructions of up to 1,200 characters, a choice of tools, lower limits | 201 |
| `GET /setups/options` | The tools and the limits that a set-up can choose from | 200 |
| `GET /setups/{setup_id}` | One set-up | 200 |
| `PUT /setups/{setup_id}` | Replace it as a whole. Analyses keep the copy they started with | 200 |
| `DELETE /setups/{setup_id}` | Delete | 204 |
| `GET /setups/{setup_id}/uses` | The workflows with a step that names it | 200 |

### Workflows

This group and the following ones answer 404 while `WORKFLOWS_ENABLED` is off.
[Workflows](workflows.md) explains the terms.

| Route | Purpose | Success |
| --- | --- | --- |
| `GET /workflows` | List the workflows | 200 |
| `POST /workflows` | Create one. Its steps may be unfinished; `problems` says what is missing | 201 |
| `GET /workflows/tools` | The calculations of a *Compute* step, with their fields | 200 |
| `GET /workflows/templates` | Definitions to start from | 200 |
| `GET /workflows/{workflow_id}` | One workflow with its draft and its problems | 200 |
| `PATCH /workflows/{workflow_id}` | Save the draft. Send the `revision` you read; 409 `workflow_changed` when it is not the newest | 200 |
| `DELETE /workflows/{workflow_id}` | Delete it with its versions and runs. Analyses and reports it made stay | 204 |
| `POST /workflows/{workflow_id}/publish` | Make the draft the version that runs use. 422 `workflow_invalid` with every problem | 200 |
| `GET /workflows/{workflow_id}/versions` | The newest 50 published versions | 200 |
| `GET /workflows/{workflow_id}/versions/{number}` | One version with its steps | 200 |
| `POST /workflows/{workflow_id}/runs` | Run the published version | 202 |
| `POST /workflows/{workflow_id}/test` | Run the draft, or its steps up to `until`, without sending a message | 202 |

### Assistant

Needs `ASSISTANT_ENABLED` as well.

| Route | Purpose | Success |
| --- | --- | --- |
| `GET /workflows/{workflow_id}/assistant` | The conversation about a workflow (the newest 20 requests) and what is left of the daily limit | 200 |
| `POST /workflows/{workflow_id}/assistant` | Ask for a change or a question about the draft, in 3 to 1,000 characters | 202 |
| `DELETE /workflows/{workflow_id}/assistant` | Clear the conversation. A request in progress stays | 204 |
| `GET /workflows/{workflow_id}/assistant/{message_id}` | One request with its answer and proposal | 200 |
| `PATCH /workflows/{workflow_id}/assistant/{message_id}` | Record whether the proposal was `accepted` or `rejected` | 200 |
| `DELETE /workflows/{workflow_id}/assistant/{message_id}` | Remove a request, and stop it if it is in progress | 204 |

A proposal changes nothing by itself. The client saves it with `PATCH /workflows/{workflow_id}`.

### Runs and approvals

| Route | Purpose | Success |
| --- | --- | --- |
| `GET /runs` | List the runs, optionally of one `workflow_id` or `status` | 200 |
| `GET /runs/{run_id}` | One run with its steps and their results | 200 |
| `GET /runs/{run_id}/events` | The state of the run and its steps, and the events newer than `after` | 200 |
| `POST /runs/{run_id}/cancel` | Stop what has not started. A step that is running still ends | 200 |
| `POST /runs/{run_id}/retry` | Run the failed steps and those after them again. `send_again` repeats a message that may have arrived | 202 |
| `POST /runs/{run_id}/steps/{step_run_id}/confirm-delivery` | Say that a message with an unknown outcome has arrived, and go on | 200 |
| `DELETE /runs/{run_id}` | Delete | 204 |
| `GET /approvals` | The approvals that wait for an answer, the oldest first | 200 |
| `POST /approvals/{approval_id}` | Answer with `decision` (`approve` or `reject`) and an optional `comment` | 200 |

### Connections

| Route | Purpose | Success |
| --- | --- | --- |
| `GET /connections` | List the connections, without their details | 200 |
| `POST /connections` | Store sign-in details, encrypted. The kinds are `http`, `postgresql`, `slack`, `webhook` and `email` | 201 |
| `PATCH /connections/{connection_id}` | Rename, or replace the details. New details need every secret again | 200 |
| `DELETE /connections/{connection_id}` | Delete. A step that uses it fails until it gets another one | 204 |
| `GET /connections/{connection_id}/uses` | The workflows that use it | 200 |
| `POST /connections/{connection_id}/test` | Try it out without sending a message. `ok` says whether it worked | 200 |

No answer contains the details. The one exception is a signing secret that the server made for a webhook: it is
in the answer that stores the connection, and never again.

### Triggers

| Route | Purpose | Success |
| --- | --- | --- |
| `GET /workflows/{workflow_id}/triggers` | The triggers of a workflow | 200 |
| `POST /workflows/{workflow_id}/triggers` | Add a `schedule`, a `webhook` or a `dataset` trigger. 409 `not_published` before the first version | 201 |
| `PATCH /triggers/{trigger_id}` | Switch it on or off, or change its settings | 200 |
| `DELETE /triggers/{trigger_id}` | Delete. A run that it started goes on | 204 |
| `POST /triggers/{trigger_id}/rotate` | Give a webhook a new address and signing secret. The old ones stop working at once | 200 |
| `POST /hooks/{token}` | [Start a run](#webhook-requests). No session | 202 |

`address` and `signing_secret` of a webhook are only in the answer that creates or rotates it.

## Uploads

`POST /datasets` takes `multipart/form-data`:

| Field | Meaning |
| --- | --- |
| `file` | A `.csv`, `.tsv`, `.txt`, `.xlsx` or `.xls` file. A `.txt` file is read as separated values. The content has to match the extension |
| `sheet` | The sheet of a workbook. Without it, a workbook with several sheets gets 409 `sheet_selection_required`, and `details.sheets` has their names |
| `name` | The name of the dataset. Without it, the name of the file |

### How a file is read

- **Notation.** Decimal points and decimal commas are both read, and so are dates with the day or the month
  first. The notation is decided for a whole column from all of its values, then from the other columns. A
  column that mixes notations is kept as text.
- **Assumptions.** When nothing in the file settles it, a semicolon-separated file is read with decimal commas
  and day-first dates, and any other file with decimal points and month-first dates. An import note in the
  profile shows an example and asks the user to check.
- **No note.** In a comma-separated file a point is the decimal mark: `1.250` is 1.25. Where quoted values such
  as `"12,50"` show decimal commas, it is 1250.
- **Months.** `Jan-23`, as Excel writes a month, is January 2023. Labels without a year, such as `January`, stay
  text.
- **Encoding.** A CSV file that is not UTF-8 is read in the Windows code page whose words are possible, so names
  such as España, Łódź and Αθήνα keep their letters.
- **Extra values.** A file whose rows have more values than the header is refused, unless the extra values are
  empty.
- **Formulas and macros** are never executed. Only stored values are read.

## Work in the background

Analyses, runs and requests to the assistant take longer than a request. Their routes answer 202 with the new
object, and the client asks again until the work has ended:

| Work | Ask | It has ended when `status` is |
| --- | --- | --- |
| Analysis | `GET /analyses/{analysis_id}/events` | `completed`, `failed` or `cancelled` |
| Run | `GET /runs/{run_id}/events` | `succeeded`, `failed` or `cancelled`. `waiting` means that a person has to answer |
| Assistant | `GET /workflows/{workflow_id}/assistant/{message_id}` | `answered` or `failed` |

Pass the id of the newest event you have as `after`. An answer has at most 200 events.

## Webhook requests

`POST /hooks/{token}` starts the published version of a workflow. A webhook trigger requires a signature
unless its owner has switched that off:

| Header | Value |
| --- | --- |
| `X-Workflow-Timestamp` | The time of signing in seconds since 1970. At most 300 seconds away from the clock of the server |
| `X-Workflow-Signature` | `sha256=` and the HMAC-SHA256, in hex, of the timestamp, a full stop and the body, with the signing secret as the key |
| `Idempotency-Key` | Optional. A name for the request. A repeat within 24 hours starts nothing |

```python
import hashlib, hmac, time

timestamp = str(int(time.time()))
code = hmac.new(secret.encode(), f"{timestamp}.".encode() + body, hashlib.sha256).hexdigest()
headers = {"X-Workflow-Timestamp": timestamp, "X-Workflow-Signature": f"sha256={code}"}
```

A *Deliver* step that sends to a webhook signs its messages in the same way, so one workflow can start another.
The body can have up to 64 KB. It is used for the signature only and is not handed to the run.

| Answer | Meaning |
| --- | --- |
| 202 `{"status": "accepted", "run_id": "..."}` | A run has started |
| 200 `{"status": "duplicate"}` | This request has started a run before. Nothing is started again |
| 401 `signature_invalid` | The signature is missing, malformed, expired or wrong |
| 404 `not_found` | There is no such address, it is switched off, or the server has no workflows |
| 409 `run_active` | The run that this trigger started before is still going |
| 429 | Too many requests, or a limit of the account |

A refused request starts nothing later either. Send it again.

## Errors

Every error has the same shape:

```json
{
  "error": {
    "code": "validation_error",
    "message": "The request is not valid.",
    "request_id": "0f4c3b6f8d3e4c4c9a53b1b7f3a9e0d2",
    "details": [{ "field": "question", "message": "Field required" }]
  }
}
```

- `code` is stable and meant for programs. `message` is safe to show to a person.
- `request_id` is also in the header `X-Request-ID` of every answer, and in the log of the server.
- `details` is present only where the table says so.

The schema describes the answer 422 with the default model of FastAPI (`HTTPValidationError`). The API
answers in the shape above.

| Status | Codes |
| --- | --- |
| 400 | `http_error`: the body of an upload cannot be read |
| 401 | `not_authenticated`, `invalid_credentials`, `invalid_upload_ticket`, `signature_invalid` |
| 403 | `csrf_failed`, `proxy_required` |
| 404 | `not_found` |
| 405 | `method_not_allowed` |
| 409 | `sheet_selection_required` (`details.sheets`), `email_taken`, `analysis_in_progress`, `dataset_deleted`, `workflow_changed`, `not_published`, `too_many_active_runs`, `run_active`, `run_finished`, `run_not_failed`, `run_data_gone`, `already_decided`, `delivery_outcome_unknown`, `outcome_known`, `signing_secret_missing`, `assistant_busy`, `no_proposal` |
| 413 | `payload_too_large`, `file_too_large`, `too_many_rows`, `too_many_columns`, `too_many_cells` |
| 422 | `validation_error` (`details` lists field and message), `workflow_invalid` (`details` has `errors` and `warnings`), `unsupported_file_type`, `invalid_file`, `malformed_file`, `empty_file`, `unknown_sheet`, `evidence_id_required`, `setup_limit`, `connection_kind_fixed`, `not_for_this_kind`, `schedule_unreadable` |
| 429 | `rate_limited`, `daily_limit_reached`, `site_limit_reached`, `daily_run_limit_reached`, `daily_assistant_limit_reached`, `dataset_limit_reached`, `storage_quota_exceeded`, `setup_limit_reached`, `workflow_limit_reached`, `connection_limit_reached`, `trigger_limit_reached` |
| 500 | `internal_error`. The cause is in the log only |
| 503 | `server_busy`, `connections_not_configured`, `signing_secret_unreadable` |

`rate_limited`, `site_limit_reached` and `server_busy` come with the header `Retry-After` in seconds.

## Limits

**Size of a request.** A file can have `MAX_UPLOAD_MB`, and every other body 64 KB. The bytes are counted while
they arrive, whatever `Content-Length` says.

**Requests in a minute:**

| What is counted | Limit | Setting |
| --- | --- | --- |
| Registering and signing in, for each client address | 10 | `RATE_LIMIT_AUTH_PER_MINUTE` |
| Signing in, for each email address | 10 | `RATE_LIMIT_AUTH_PER_MINUTE` |
| All signed-in requests of an account | 240 | `RATE_LIMIT_API_PER_MINUTE` |
| Uploads of an account | 10 | `RATE_LIMIT_UPLOAD_PER_MINUTE` |
| Requests to one webhook address | 30 | `WEBHOOK_REQUESTS_PER_MINUTE` |
| Requests to unknown webhook addresses, for each client address | 20 | fixed |
| Trials of connections by an account | 10 | fixed |

The counters are in the memory of the process, so they hold for one API instance.

**Quotas.** Analyses, runs, requests to the assistant and the number of stored things are limited for each
account, and the requests to the model for all accounts together. [Configuration](configuration.md) has the
settings.

**Parallel work.** One file is parsed and one password is hashed at a time. Others wait, and get 503
`server_busy` when the queue is full or the wait is too long.

## Downloads

`GET /reports/{report_id}/export` takes `format`:

| `format` | Content |
| --- | --- |
| `md` | The report as Markdown |
| `pdf` | The report as PDF, with charts |
| `xlsx` | A workbook with a summary sheet and one sheet for each evidence table |
| `csv` | One evidence table. Name it with `evidence_id`, such as `E1` |

The answer is an attachment with a file name made from the title. In Excel and CSV files, text cells that
begin with `=`, `+`, `-`, `@`, a tab or a carriage return get an apostrophe in front, so that a spreadsheet
program does not run them as formulas.

## Types for the frontend

`docs/openapi.json` is written from the code, and `frontend/src/lib/api/schema.d.ts` is generated from it with
`npm run gen:api`. A backend test fails when the file and the served schema differ.
[Development](development.md#changes-to-the-api) has the commands.
