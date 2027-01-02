# Configuration

The backend and the frontend are configured through environment variables. For local development, the backend
also reads `backend/.env` and the frontend reads `frontend/.env.local`. A variable of the environment wins over
the file. Start from [`backend/.env.example`](../backend/.env.example) and
[`frontend/.env.example`](../frontend/.env.example), which have the common settings with comments.

Everything has a default that works for local development. Only answers of the model need a key
(`GROQ_API_KEY`).

- "unset" means that the setting has no value and that the feature behind it is off.
- "24 hours" is a moving window, not a calendar day.
- The settings of the backend are defined in
  [`backend/app/core/config.py`](../backend/app/core/config.py). A test compares this page with that class.

## Contents

- [Server and security](#server-and-security)
- [Database](#database)
- [File storage](#file-storage)
- [Language model](#language-model)
- [Sessions](#sessions)
- [Datasets](#datasets)
- [Analyses](#analyses)
- [Workflows](#workflows)
- [Assistant](#assistant)
- [Requests in a minute](#requests-in-a-minute)
- [Checks at the start](#checks-at-the-start)
- [Values for the free server](#values-for-the-free-server)
- [Container image](#container-image)
- [Frontend](#frontend)

## Server and security

| Variable | Default | Effect |
| --- | --- | --- |
| `ENVIRONMENT` | `development` | `development`, `test` or `production`. Production sends cookies over HTTPS only, adds HSTS, and turns on the [checks at the start](#checks-at-the-start) |
| `LOG_LEVEL` | `INFO` | Level of the log, which has one JSON object for each line |
| `SECRET_KEY` | `dev-only-secret-change-me` | Signs upload tickets. Production needs a random value of at least 32 characters |
| `FRONTEND_ORIGINS` | `http://localhost:3000` | Browser origins that may upload files directly to the API (CORS), separated by commas |
| `PROXY_SHARED_SECRET` | unset | A secret that the frontend shares, at least 32 characters in production. With it, the limit for signing in counts the real address of a visitor, and the API refuses to register or sign in anybody who does not come through the frontend |
| `TRUSTED_PROXY_HOPS` | `0` | How many entries of `X-Forwarded-For`, counted from the right, were added by proxies you trust. Used for the limit for each address when a request has no valid stamp of the frontend. `0` uses the address of the connection |
| `SENTRY_DSN` | unset | Address of a Sentry project for unhandled errors. Bodies, cookies, prompts and query values are not sent |

## Database

| Variable | Default | Effect |
| --- | --- | --- |
| `DATABASE_URL` | `sqlite:///./dev.db` | SQLite for development, PostgreSQL for production. `postgres://` and `postgresql://` addresses both work |
| `DB_POOL_SIZE` | `5` | PostgreSQL connections that are kept open. Up to 5 more are opened when needed |

## File storage

| Variable | Default | Effect |
| --- | --- | --- |
| `STORAGE_BACKEND` | `local` | `local` stores datasets on the disk, `s3` in any S3-compatible service |
| `LOCAL_STORAGE_DIR` | `./storage` | Folder for `local` |
| `S3_ENDPOINT_URL` | unset | Address of the service. Required for `s3` |
| `S3_REGION` | `auto` | Region of the service |
| `S3_ACCESS_KEY_ID` | unset | Access key. Required for `s3` |
| `S3_SECRET_ACCESS_KEY` | unset | Secret of the access key. Required for `s3` |
| `S3_BUCKET` | unset | Name of the bucket. Required for `s3` |

## Language model

| Variable | Default | Effect |
| --- | --- | --- |
| `GROQ_API_KEY` | unset | Key for [Groq](https://console.groq.com/keys). Without it, analyses and the assistant fail, and `/ready` reports the model as `not_configured` |
| `GROQ_MODEL` | `openai/gpt-oss-120b` | The model. The figure check was measured on reports of the default |
| `LLM_REASONING_EFFORT` | `low` | `low`, `medium` or `high`. Sent to `openai/gpt-oss` models only |
| `LLM_REQUEST_TOKEN_BUDGET` | `7600` | Largest single request, prompt and answer together. Groq's free tier refuses requests above 8,000 tokens |
| `LLM_MAX_RATE_LIMIT_WAIT_SECONDS` | `90` | Longest wait that the provider may ask for. A longer one ends the analysis with an error |
| `DAILY_MODEL_CALL_LIMIT` | `100` | Requests to the model in 24 hours for all accounts together. Work is accepted only when enough requests are left to finish it. `0` turns the limit off |
| `MODEL_PRICE_INPUT_PER_MILLION` | unset | Price of a million input tokens in US dollars. With all three prices set, the usage page estimates the cost |
| `MODEL_PRICE_CACHED_INPUT_PER_MILLION` | unset | Price of a million input tokens that the provider had cached |
| `MODEL_PRICE_OUTPUT_PER_MILLION` | unset | Price of a million output tokens |

## Sessions

| Variable | Default | Effect |
| --- | --- | --- |
| `SESSION_TTL_HOURS` | `168` | Hours until a session ends |
| `SESSION_COOKIE_NAME` | `awa_session` | Cookie with the session token. The frontend expects the default |
| `CSRF_COOKIE_NAME` | `awa_csrf` | Cookie with the CSRF token. The frontend expects the default |

## Datasets

| Variable | Default | Effect |
| --- | --- | --- |
| `MAX_UPLOAD_MB` | `20` | Largest file |
| `MAX_ROWS` | `250000` | Most rows of a table |
| `MAX_COLUMNS` | `200` | Most columns of a table |
| `MAX_CELLS` | `5000000` | Most cells of a table |
| `MAX_DATASETS_PER_USER` | `25` | Datasets of an account |
| `USER_STORAGE_QUOTA_MB` | `100` | Stored data of an account. Tables of workflow runs count |
| `FRAME_CACHE_MB` | `160` | Memory for recently used datasets |

## Analyses

| Variable | Default | Effect |
| --- | --- | --- |
| `DAILY_ANALYSIS_LIMIT` | `10` | Questions of an account in 24 hours, follow-ups included |
| `MAX_CONCURRENT_ANALYSES_PER_USER` | `1` | Analyses of an account that are queued or running at once |
| `MAX_SETUPS_PER_USER` | `20` | Set-ups of an account |
| `ANALYSIS_TIMEOUT_SECONDS` | `420` | Longest time for one question |
| `MAX_TOOL_CALLS` | `16` | Most computations for one question |
| `MAX_AGENT_ROUNDS` | `5` | Most rounds in which the model asks for computations |
| `WORKER_ENABLED` | `true` | Whether this process runs background jobs. With `false` it only accepts them |
| `WORKER_CONCURRENCY` | `1` | Threads that run analyses. They also run the workflow steps that load tables, and the requests to the assistant |

## Workflows

| Variable | Default | Effect |
| --- | --- | --- |
| `WORKFLOWS_ENABLED` | `false` | Turns on workflows, connections and triggers. While it is off, their routes answer 404 and no step runs |
| `CREDENTIALS_KEYS` | unset | Fernet keys, separated by commas, that encrypt the details of connections and the signing secrets of webhook triggers. The first one encrypts, all of them decrypt. Without a key, neither can be stored. See [Switch workflows on](deployment.md#switch-workflows-on) |
| `SCHEDULES_EXACT` | `false` | Set it to `true` on a server that never sleeps. It changes only what the app says about schedules |
| `MAX_WORKFLOWS_PER_USER` | `50` | Workflows of an account |
| `MAX_CONNECTIONS_PER_USER` | `20` | Connections of an account |
| `MAX_ACTIVE_RUNS_PER_USER` | `3` | Runs of an account in progress at once. A run that waits for a person does not count |
| `DAILY_RUN_LIMIT` | `100` | Starts, tests and new tries of an account in 24 hours. Deleting a run frees nothing |
| `MAX_RUNS_KEPT_PER_USER` | `500` | Ended runs that are kept for an account. Older ones are deleted with their tables |
| `RUN_DATA_DAYS` | `14` | Days after the end of a run until the tables of its steps are deleted. A failed run can be tried again until then |
| `MAX_TRIGGERS_PER_WORKFLOW` | `5` | Triggers of a workflow |
| `MAX_TRIGGERS_PER_USER` | `20` | Triggers of an account |

## Assistant

| Variable | Default | Effect |
| --- | --- | --- |
| `ASSISTANT_ENABLED` | `true` | Offers the assistant in the builder. It exists only while workflows are on |
| `DAILY_ASSISTANT_LIMIT` | `20` | Requests of an account in 24 hours. One can use up to three requests to the model. Clearing the conversation frees nothing |
| `ASSISTANT_TIMEOUT_SECONDS` | `150` | Longest time for one request |

## Requests in a minute

| Variable | Default | Effect |
| --- | --- | --- |
| `RATE_LIMIT_AUTH_PER_MINUTE` | `10` | Registering and signing in for each client address, and signing in for each account |
| `RATE_LIMIT_API_PER_MINUTE` | `240` | Signed-in requests of an account |
| `RATE_LIMIT_UPLOAD_PER_MINUTE` | `10` | Uploads of an account |
| `WEBHOOK_REQUESTS_PER_MINUTE` | `30` | Requests to one webhook address |

The counters are in the memory of the process, so they hold for one API instance.

## Checks at the start

The server does not start in production with

- a `SECRET_KEY` that is the default or shorter than 32 characters,
- a `PROXY_SHARED_SECRET` shorter than 32 characters,
- a SQLite database, or
- files on the local disk.

In every environment it refuses `STORAGE_BACKEND=s3` when one of the required `S3_*` settings is missing. An
error message names the setting and never shows its value.

## Values for the free server

[`render.yaml`](../render.yaml) lowers some defaults to fit a server with 512 MB of memory and a shared
processor: `MAX_UPLOAD_MB=10`, `MAX_ROWS=150000`, `FRAME_CACHE_MB=64`, `DB_POOL_SIZE=3` and
`WORKER_CONCURRENCY=1`. [Deployment](deployment.md) says what was measured with them.

## Container image

The [Dockerfile](../backend/Dockerfile) sets these on top of `ENVIRONMENT=production`:

| Variable | Default | Effect |
| --- | --- | --- |
| `PORT` | `8000` | Port of the server |
| `MALLOC_MMAP_THRESHOLD_` | `131072` | Gives the memory of a parsed file back to the system. Without it and the next one, about 60 MB more stay with the process after each large upload |
| `ARROW_DEFAULT_MEMORY_POOL` | `system` | The same for the library that reads and writes Parquet files |

Set the last two yourself when the API runs on a small server without this image.

## Frontend

| Variable | Default | Effect |
| --- | --- | --- |
| `BACKEND_URL` | `http://localhost:8000` | Where the Next.js server forwards `/api/*`. The browser never calls this address |
| `NEXT_PUBLIC_API_DIRECT_URL` | unset | Public address of the API for uploads. With it, files go straight to the API with an upload ticket. Without it, they go through the proxy of the frontend, whose host may limit the size of a body |

The frontend also reads `PROXY_SHARED_SECRET`, unset by default. Give it the same value as on the backend. The
frontend then adds the address of the visitor and the secret to the requests for registering and signing in.

Build the frontend again after a change: `NEXT_PUBLIC_API_DIRECT_URL` becomes part of the files for the browser.
