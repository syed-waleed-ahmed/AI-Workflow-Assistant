# Threat model

This page lists what AI Workflow Assistant protects, what it treats as untrusted, the controls with their
tests, and the risks that remain. Report something it misses in private, as the
[security policy](../SECURITY.md) describes.

## Contents

- [System](#system)
- [Authentication and sessions](#authentication-and-sessions)
- [Requests from other sites](#requests-from-other-sites)
- [Separation of accounts](#separation-of-accounts)
- [Uploaded files](#uploaded-files)
- [No model-controlled code execution](#no-model-controlled-code-execution)
- [Prompt injection](#prompt-injection)
- [Limits of the figure check](#limits-of-the-figure-check)
- [Workflows, connections and triggers](#workflows-connections-and-triggers)
- [Exports](#exports)
- [Resource limits](#resource-limits)
- [Transport, headers and errors](#transport-headers-and-errors)
- [Secrets and logging](#secrets-and-logging)
- [Dependencies](#dependencies)
- [What is sent to the model provider](#what-is-sent-to-the-model-provider)
- [What a workflow sends elsewhere](#what-a-workflow-sends-elsewhere)
- [Checklist for operators](#checklist-for-operators)
- [Residual risks](#residual-risks)

## System

```mermaid
flowchart LR
  browser["Browser or script<br/>untrusted"] -->|"1: requests, files"| api["API and workers"]
  api -->|"2: prompts"| model["Groq"]
  model -->|"2: tool calls, text<br/>untrusted"| api
  api -->|"3: fetch, query, message"| services["Services of a user"]
  services -->|"3: files, rows, answers<br/>untrusted"| api
  sender["Sender of a webhook<br/>untrusted"] -->|"4: signed request"| api
  api --> store[("Database and storage")]
```

| Boundary | What crosses it | Main concern |
| --- | --- | --- |
| 1 | Requests and uploaded files | Access to another account, files that exhaust or attack the server |
| 2 | Prompts to the model, tool calls and text from it | Instructions hidden in data, wrong figures, privacy |
| 3 | Addresses, queries and messages that a user chooses, and the answers | Access to internal networks, leaked sign-in details |
| 4 | Requests that start a run | Forged and repeated requests |

**What is protected:** accounts, the datasets and reports of each account, the sign-in details of
connections, the server and its network, the daily allowance of the model, and the correctness of the
figures in a report.

Tests named below are in `backend/tests/` unless a path says otherwise.

## Authentication and sessions

| Threat | Controls |
| --- | --- |
| Passwords leak with the database | Argon2id with the defaults of `argon2-cffi`. A hash is renewed at sign-in when the parameters change |
| Weak passwords | 10 to 128 characters, not only digits, at least four different characters |
| Guessing passwords | 10 attempts a minute for each address and for each account |
| A caller fakes its address to avoid the limit | The address comes from the website's proxy with a shared secret, compared in constant time. With the secret set, signing in and registering work only through the website. See [Addresses of visitors](deployment.md#addresses-of-visitors) |
| Finding out who has an account by signing in | The same message for an unknown email and a wrong password, and a hash is checked in both cases |
| Sessions leak with the database | A session is a random value of 256 bits. Only its SHA-256 is stored |
| A stolen session | Signing out deletes the session on the server. A new password ends every other session. A session ends after 7 days. The cookie is `HttpOnly`, `SameSite=Lax` and, in production, `Secure` |

Changing the password and deleting the account need the current password.

Tests: `test_api_auth.py`, `frontend/src/lib/proxy/headers.test.ts`.

**What remains.** Registering with an email that has an account says so (409 `email_taken`). There is no
check that an email belongs to the person, no reset of a forgotten password and no second factor.

## Requests from other sites

- A request that changes something and is authenticated by the session cookie needs the header
  `X-CSRF-Token` with the value of the `awa_csrf` cookie. A page on another origin can neither read the
  cookie nor set the header.
- Signing out is the only request with the session cookie that changes something and does not ask for the
  header. `SameSite=Lax` keeps the cookie out of such a request from another site, so a forged one ends
  no session on the server.
- Registering and signing in read no session cookie. They accept JSON only, which a page of another site
  cannot send without the permission of CORS.
- CORS allows the origins in `FRONTEND_ORIGINS` to send `POST` without credentials. It exists for direct
  uploads, which use an upload ticket: signed, valid for 5 minutes, for one user and for the upload route
  only.
- The address of a webhook trigger reads no cookie.

Tests: `test_api_auth.py`.

## Separation of accounts

Every query for something that an account owns filters by the id of the signed-in user. Something of
another account gets the same 404 and the same body as an id that does not exist, so ids cannot be
probed. Storage keys contain the user id and are made by the server.

`test_isolation.py` tries every route with an id as the wrong user and without signing in, with all four
export formats. It fails when a route with an id is added and not tried. It also checks that failed
attempts change nothing and that an analysis never reads the data of another account.

Deleting an account deletes its rows and its stored files. The rows that count requests to the model stay
without a link to the account.

## Uploaded files

| Threat | Controls |
| --- | --- |
| A file that is not what it says | The first bytes have to fit the extension. `Content-Type` is not used. `.xlsm` is refused |
| A file name as a path | The name is a label for people and is never part of a path |
| Archives that unpack to a huge size | An `.xlsx` file may have 2,000 entries, 300 MB unpacked and a ratio of 250. This is checked before it is opened |
| XML that expands | `defusedxml` is installed, and openpyxl uses it to refuse entity expansion |
| Formulas and macros | Never executed. Only stored values are read |
| A body that never ends | Bytes are counted while they arrive, whatever `Content-Length` says. An upload without a session or a ticket is refused before its body is read |
| Small files with huge tables | Columns are counted before pandas sees the file. Rows and cells are limited while it is read |
| Many files at once | One file is parsed at a time. 8 more wait for up to 60 seconds, on the disk. After that the answer is 503 |

Tests: `test_file_validation.py`, `test_api_datasets.py`, `test_resource_limits.py`, and a CI job that
checks the memory of the container.

**What remains.** Files are not scanned for malware. They are parsed as data, and the original file is
not kept or served.

## No model-controlled code execution

Nothing that the model writes runs as code or as a query:

- **Tool calls** are checked against Pydantic schemas that forbid unknown fields. No tool takes a path,
  an address, a dataset id or code.
- **Filters** are a column, an operator from a fixed list and a value. Text is matched literally, never
  as a regular expression.
- **Calculated columns** allow numbers, column names and `+ - * /`. The expression is parsed with `ast`
  and computed by walking the tree. Everything else is refused before anything is computed.
- **Edits of the workflow assistant** are checked against a schema and are only a proposal. The trial of
  a proposal uses the same checks as a step that a person wrote.

`eval`, `exec` and `DataFrame.query` are not used in the code. Tests: `test_expressions_security.py`
sends about thirty injection texts through these paths; `test_agent_graph.py`.

## Prompt injection

The text of a cell, a column name or a file can read like an instruction. Three layers protect against
it, the strongest first:

1. **Structure.** The agent's tools only compute, on the one dataset of the analysis. They cannot write,
   send or fetch anything. Injected text can therefore not reach another account, the network or the
   disk. The worst result is a misleading report about the data that carried the text.
2. **Figure check.** Results are computed whatever a cell says. Key metrics are copied from them by the
   server, and other figures are compared with them.
3. **Cleaning.** Text from data is put on one line, shortened, and freed of angle brackets and backticks.
   It stands in a block that the system prompt declares to be data. This lowers the chance that a model
   follows it, and cannot exclude it.

The first two do not depend on how the model behaves.

| Where else text enters a prompt | Controls |
| --- | --- |
| Instructions of a set-up | They come from the owner and reach only the owner's analyses. They are cleaned, stand in their own block, and cannot widen the tools, raise a limit or change the system prompts. The figure check does not read them |
| The workflow assistant | It has no tools and can only propose edits to the draft it was asked about. Code removes the address of a file, a query, a connection and a set-up from every edit, and a dataset can only be one that the prompt named. So injected text cannot choose where data comes from or where a message goes |
| A report in a workflow | A later step can send its title, summary and figure counts to the receiver that the author chose, and to nobody else. Publishing warns when the data comes from a web address or a database and no approval stands before the message |

Tests: `test_agent_graph.py`, `test_verification.py`, `test_setups.py`, `test_assistant.py`,
`test_api_assistant.py`.

**What remains.** A misleading report, or a misleading proposal whose message names other values of the
owner's own tables. Read both before you rely on them.

## Limits of the figure check

The [figure check](architecture.md#the-figure-check) reads sentences with fixed rules, and it has gaps.
The measured rates are in [Measurements](development.md#measurements).

**Not checked at all:**

- Numbers written as words, recommendations and limitations.
- Conclusions. A sentence can draw the wrong lesson from a right figure.
- The reading of the file. If a file was read wrongly, the results are wrong and the report agrees with
  them. Import notes name the columns where the app assumed a notation. A point in a comma-separated file
  is read as the decimal mark, without a note.

**Wrong figures that can pass:**

- The right value of another measure of the same group, such as revenue for profit. About a third of
  these pass.
- A whole number up to 12 that is not a percentage, and a number that repeats one of the question. They
  are *not checked* at worst, never a *mismatch*.
- A rank in words that the rules do not know, such as "led all regions in growth" or "the top performer".
- A rank that the sentence limits or denies: "second-highest", "among the smaller regions", "since
  January", "its highest growth". The figure is judged on the rest of the sentence, without its rank.
- A rank that holds only between two groups that were compared with each other, although a third is
  higher.

**Right figures that can be flagged:**

- A figure without a group of its own is taken for the group named last before it: "North, ahead of East,
  made 4,600".
- A mean that the sentence does not call a mean, in a sentence about a total.
- A rank behind two groups and their two figures, which is given to the nearest figure.

`python -m scripts.check_verification` measures what gets through.
`python -m scripts.check_rank_wordings --verbose` lists each sentence about a rank that is known to be
read wrongly.

## Workflows, connections and triggers

These routes answer 404 until `WORKFLOWS_ENABLED` is on.

### What a workflow can do

A workflow consists of seven fixed kinds of step that its author wrote. The model takes part in the
analysis step only, with the tools of any analysis. It cannot choose an address, a receiver, a connection
or a query. Later steps read earlier results by a path without operators or functions, and a value that
was filled in is never read again.

### Addresses that a user chooses

The server connects to addresses that a user enters. The rules apply to files, databases, webhooks and
every redirect, and no setting turns them off:

- The name is looked up once. Every address it leads to must be public, or the whole name is refused. The
  connection goes to exactly that address. This keeps out the machine itself, private networks, the
  metadata address of cloud hosts (`169.254.169.254`), the platform address of Azure (`168.63.129.16`)
  and IPv6 forms that contain such an address.
- Ports are 80, 443, and 1024 or higher.
- A fetched file follows up to three redirects, and none from https to http. A sign-in is sent only to
  its own host and over https. A message follows no redirect.
- No proxy, certificate or `.netrc` is taken from the environment, and no cookies are kept.
- A name that does not exist and a name that leads inside get the same message.

Tests: `test_connections_network.py`, `test_connections_files.py`.

### What comes back

- A file passes the checks of an upload, and a compressed answer is limited while it is unpacked. A
  download may take 120 seconds.
- A query runs in a read-only transaction through a cursor, so PostgreSQL itself refuses anything but one
  `SELECT`. The answer may have three times the upload limit, one statement 60 seconds and the whole
  query 120 seconds.
- The server does not try to understand the SQL. A connection should use a database user that may only
  read the tables it needs.
- A password in readable form is given only to a server whose certificate was checked. The mode
  `encrypted`, the default, encrypts but does not prove which server answers. `off` does not encrypt.

Tests: `test_connections_postgres.py`, in CI also with a real PostgreSQL.

### Sign-in details

- They are encrypted with Fernet. The keys come from `CREDENTIALS_KEYS` and are not in the database.
- The ids of the connection and of its owner are inside the encrypted text. Somebody who can write to the
  database but has no key cannot move the details of one user into the connection of another.
- The API returns where a connection leads and nothing else. A signing secret that the server made is
  shown once.
- Changing the details needs every secret again.
- Entries are checked: a webhook needs `https://`, Slack needs an address of `hooks.slack.com`, and a
  header that decides how a request is read cannot be used for a sign-in.

Tests: `test_connections_details.py`, `test_api_connections.py`.

### Messages

- The author writes the text. Values that are filled in lose line breaks, control characters and marks
  that reverse the direction of text, and are cut after 2,000 characters. For Slack, `&`, `<` and `>` are
  escaped.
- The receiver is part of the connection, so no text can change it. An email has at most 10 recipients.
- A message to a webhook carries a timestamp, an HMAC-SHA256 signature and an `Idempotency-Key`, so its
  receiver can refuse forged and repeated ones.
- A message is stored before it leaves. If it is not certain that it arrived, only a person can send it
  again.

Tests: `test_workflow_values.py`, `test_connections_delivery.py`, `test_workflow_engine.py`.

### Triggers

- A trigger starts the published version only, with the limits of a start by hand, and nothing while its
  earlier run is active. Five failed runs in a row switch it off. A table made by a run does not count as
  an upload, so a workflow does not start itself through its result.
- The address of a webhook ends in 32 random bytes. It is shown once, only its SHA-256 is stored, and it
  is left out of logs and error reports. An unknown address, one that is switched off and a server
  without workflows give the same 404.
- A request needs a signature unless the owner switches that off. It is compared in constant time, before
  the timestamp is looked at, and a timestamp more than 300 seconds off is refused. The signing secret is
  stored encrypted. Without `CREDENTIALS_KEYS`, only webhooks without a signature can be made.
- An accepted request is remembered for at least 24 hours by its signature and its `Idempotency-Key`, and
  a repeat starts nothing. The key is read only after the signature was accepted, and counts for this
  address only. It is not part of what is signed. A refused request leaves nothing behind.
- The body, up to 64 KB, is used for the signature only.

Tests: `test_trigger_service.py`, `test_api_triggers.py`, `test_webhook_auth.py`.

**What remains.** Without a signature, whoever has the address can start runs within the limits, and only
an `Idempotency-Key` marks a repeat.

## Exports

Values in a dataset can be formulas that attack a spreadsheet program. In Excel and CSV exports, text
that begins with `=`, `+`, `-`, `@`, a tab or a carriage return gets an apostrophe in front. Tests:
`test_reports_and_platform.py`.

## Resource limits

| Limit | Default | Setting |
| --- | --- | --- |
| Size of an upload | 20 MB | `MAX_UPLOAD_MB` |
| Rows, columns, cells of a dataset | 250,000, 200, 5,000,000 | `MAX_ROWS`, `MAX_COLUMNS`, `MAX_CELLS` |
| Datasets and stored data of an account | 25, 100 MB | `MAX_DATASETS_PER_USER`, `USER_STORAGE_QUOTA_MB` |
| Uploads of an account in a minute | 10 | `RATE_LIMIT_UPLOAD_PER_MINUTE` |
| Any other request body | 64 KB | Fixed |
| Signing in and registering in a minute, for each address, and signing in for each account | 10 | `RATE_LIMIT_AUTH_PER_MINUTE` |
| Requests of an account in a minute | 240 | `RATE_LIMIT_API_PER_MINUTE` |
| Passwords hashed at the same time | 1, and 12 wait for up to 15 seconds | Fixed |
| Analyses of an account in 24 hours, at the same time | 10, 1 | `DAILY_ANALYSIS_LIMIT`, `MAX_CONCURRENT_ANALYSES_PER_USER` |
| Time, rounds and tool calls of an analysis | 7 minutes, 5, 16 | `ANALYSIS_TIMEOUT_SECONDS`, `MAX_AGENT_ROUNDS`, `MAX_TOOL_CALLS` |
| Model requests of all accounts in 24 hours | 100 | `DAILY_MODEL_CALL_LIMIT` |
| Set-ups of an account | 20 | `MAX_SETUPS_PER_USER` |
| Workflows and connections of an account | 50, 20 | `MAX_WORKFLOWS_PER_USER`, `MAX_CONNECTIONS_PER_USER` |
| Steps of a workflow | 50 | Fixed |
| Starts, tests and retries of runs in 24 hours | 100 | `DAILY_RUN_LIMIT` |
| Runs of an account at the same time | 3 | `MAX_ACTIVE_RUNS_PER_USER`. Runs that wait do not count |
| Ended runs that are kept, and days for their tables | 500, 14 | `MAX_RUNS_KEPT_PER_USER`, `RUN_DATA_DAYS` |
| Triggers of a workflow, of an account | 5, 20 | `MAX_TRIGGERS_PER_WORKFLOW`, `MAX_TRIGGERS_PER_USER` |
| Shortest schedule | Every hour | Fixed |
| Requests to one webhook address in a minute | 30 | `WEBHOOK_REQUESTS_PER_MINUTE` |
| Requests to unknown webhook addresses in a minute, for each address of a sender | 20 | Fixed |
| Trials of a connection in a minute | 10, for 15 seconds each | Fixed |
| Requests to the assistant in 24 hours, at the same time | 20, 1 | `DAILY_ASSISTANT_LIMIT`, fixed |
| Time and model requests of one request to the assistant | 150 seconds, 3 | `ASSISTANT_TIMEOUT_SECONDS`, fixed |

The public app uses lower limits for uploads and rows, see [Memory](deployment.md#memory). Tests:
`test_resource_limits.py`, `test_api_auth.py`, `test_api_datasets.py`, `test_api_analyses.py`,
`test_api_assistant.py`.

**What remains.** The limits for a minute are counted in the process, which is right for one instance
only. There is no protection against many real addresses or accounts.

## Transport, headers and errors

- Answers of the API carry `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`,
  `Referrer-Policy: no-referrer`, `Cross-Origin-Resource-Policy: same-site`, `Cache-Control: no-store`
  and the content security policy `default-src 'none'; frame-ancestors 'none'`. Production adds HSTS for
  two years, with subdomains.
- `/docs`, `/redoc` and `/openapi.json` are public and carry neither the content security policy nor
  `no-store`.
- The website has a content security policy, `nosniff`, `X-Frame-Options: DENY`,
  `strict-origin-when-cross-origin` and a permissions policy without camera, microphone and location.
- Errors have one shape with a request id. An unexpected error gives a general message, and its stack
  trace is in the log only. The health endpoints say `ok`, `failed` or `not_configured` for each part,
  and the version, and nothing else.

Tests: `test_reports_and_platform.py`.

**What remains.** The content security policy of the website allows inline scripts, because prerendered
pages of Next.js need them. The website never inserts data as HTML (`dangerouslySetInnerHTML` is not
used).

## Secrets and logging

- Settings come from the environment, and `.env` files are not in Git. In production the server does not
  start with the default or a short `SECRET_KEY`, a short `PROXY_SHARED_SECRET`, SQLite or storage on the
  local disk. The message does not quote a value.
- The log has ids, paths, status codes and times. It has no bodies, cookies, query strings or contents of
  datasets.
- Log fields whose names contain `password`, `token`, `secret`, `authorization`, `cookie`, `api_key` or
  `ticket` are redacted. Counts of tokens stay. The token in the address of a webhook trigger is replaced
  by `[redacted]`.
- Error reports to Sentry, if `SENTRY_DSN` is set, leave out bodies, cookies, local variables, prompts
  and replies, database values, user details and headers with credentials or addresses.

Tests: `test_reports_and_platform.py`, `test_api_triggers.py`.

## Dependencies

- CI runs `pip-audit` on the backend requirements and `npm audit` on the production dependencies of the
  frontend, for every change and once a week. A finding fails the run, for npm from the level *high*.
- Backend requirements are pinned to exact versions, and GitHub Actions to commits. Dependabot proposes
  updates.
- The token of CI can read the repository only. The container runs as a user without privileges.

**One advisory is accepted:** `GHSA-rr9w-vmjp-9cg9` (CVE-2026-137940) in Pillow 13.0.0 and earlier, which
has no fixed release. An integer division or modulo in `PIL.ImageMath` can raise a hardware exception.
Pillow is installed by another package, and the backend never calls `ImageMath`. CI ignores this one id.
The exception ends when a fixed release exists.

## What is sent to the model provider

The raw file is never sent. The terms of Groq apply to what is.

| Work | Sent to Groq |
| --- | --- |
| Analysis | The name of the dataset, the numbers of rows, columns and duplicate rows, and up to 40 columns with name, kind, share of missing values, and minimum, maximum and mean, the range of dates, or up to 6 frequent values of up to 24 characters |
| | The question, up to 3 earlier questions of the conversation with the summaries of their answers, and the instructions of the set-up |
| | The results of the tools, with tables of up to 12 rows. `filter_rows` returns single rows, so a question about certain records sends these rows |
| Analysis step of a workflow | The same about its table, also when it comes from a web address or a database |
| Workflow assistant | The request, and up to 3 earlier requests with their answers |
| | The steps of the draft with their texts and values, without the address of a file, a query, a connection and a set-up |
| | What the trial found: numbers of rows, names of columns and values, and the reason why a step fails |
| | Names, numbers of rows and columns with kinds of the datasets in the draft and the newest ones of the account, up to 6, and the kinds of its connections. No rows |

## What a workflow sends elsewhere

- A step that fetches a file or runs a query sends the sign-in of its connection to that server. A query
  also sends its SQL.
- A *Deliver* step sends its message to the receiver of its connection: a Slack channel, the webhook of
  the author, or Resend for an email, with the user's own API key.

## Checklist for operators

1. Set `ENVIRONMENT=production`, so that the checks at the start apply. The container image does this.
2. Use a random `SECRET_KEY`, and a random `PROXY_SHARED_SECRET` that only the API and the website know.
3. Set `FRONTEND_ORIGINS` to the exact address of the website.
4. Keep the storage bucket private, and give the S3 keys to the API only. On Supabase, switch the Data
   API off.
5. Before you switch workflows on, set `CREDENTIALS_KEYS` and keep a copy of the key outside the host.
6. Set `DAILY_MODEL_CALL_LIMIT` to what your model account allows.
7. Turn on the [daily health check](deployment.md#turn-on-the-daily-health-check).
8. Run one API instance, or put a shared store behind the [rate limits](architecture.md#scaling).

## Residual risks

Not implemented:

- **Password reset, verification of emails, a second factor and single sign-on.**
- **Encryption by the application,** except for sign-in details and signing secrets. Datasets, reports
  and tables of runs rely on the encryption of the database and the storage provider.
- **A list of allowed receivers.** A webhook message can go to any public https server that its author
  enters. The limits on runs bound how often.
- **Approval by another person.** A workflow belongs to one account, and its owner approves.
- **A stop for workflows that start each other** through a webhook message and a webhook trigger. The
  limits on runs bound how often.
- **An audit log** of access to accounts and data.
- **Rate limits across several instances.**
- **A strict script policy** on the website.
- **Malware scanning** of uploads.
- **Formal compliance,** such as SOC 2, GDPR tooling or HIPAA. There is no data processing agreement and
  no export of all data of an account.
