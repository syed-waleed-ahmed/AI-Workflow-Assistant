# Deployment

This guide puts your own copy on the internet with free plans: Supabase for the database and the files,
Render for the API, and Vercel for the website. It also covers the operation afterwards. Every setting is
described in [Configuration](configuration.md).

## Contents

- [What runs where](#what-runs-where)
- [Limits of the free plans](#limits-of-the-free-plans)
- [Deploy your own copy](#deploy-your-own-copy)
- [Verify a deployment](#verify-a-deployment)
- [Turn on the daily health check](#turn-on-the-daily-health-check)
- [Switch workflows on](#switch-workflows-on)
- [Addresses of visitors](#addresses-of-visitors)
- [Memory](#memory)
- [Migrations](#migrations)
- [Roll back](#roll-back)
- [Move to larger plans](#move-to-larger-plans)
- [Options that were not chosen](#options-that-were-not-chosen)

## What runs where

| Part | Host | Why | Public app |
| --- | --- | --- | --- |
| Website | Vercel, Hobby plan | Runs Next.js, and its proxy waits up to 120 seconds for the API to wake | <https://ai-workflow-assistant-app.vercel.app> |
| API and workers | Render, free web service | Runs the Docker image as one lasting process, which the workers need | <https://ai-workflow-assistant-api.onrender.com/docs> |
| Database | Supabase, free plan | PostgreSQL that does not expire, reachable over IPv4 through its pooler | Frankfurt (`eu-central-1`) |
| Files | Supabase Storage, free plan | Speaks the S3 protocol, in the same account | Frankfurt |
| Language model | Groq, free plan, `openai/gpt-oss-120b` | Supports tool calls and strict structured output | |

**State of the public app:**

| Checked on | Version | Check | Result |
| --- | --- | --- | --- |
| 2 January 2027 | 2.4.0 | `/ready` | Database, storage, model key and credentials keys `ok`. Workflows are on |
| 30 December 2026 | 1.3.1 | `smoke_test.py --skip-analysis` | All 21 checks passed |
| 30 December 2026 | 1.3.1 | `npm run e2e` in a real browser, with one real analysis | All 39 checks passed. The 37 figures of the report agreed with the results |
| 15 November 2026 to 1 January 2027 | | Daily health check | All 47 scheduled runs passed |

The smoke test and `npm run e2e` cover the analyst, not workflows.

## Limits of the free plans

Read in the documentation of the providers in November 2026, and for Groq on 22 December 2026. Check them
again before you rely on a number.

| Provider | Limit | Effect |
| --- | --- | --- |
| Groq | For this model 10 requests and 8,000 tokens a minute, 100 requests and 200,000 tokens a day | An analysis needs about 13,000 to 17,000 tokens and takes 45 to 90 seconds. The whole site can run about 12 to 15 a day |
| Render | 512 MB of memory, 0.1 CPU, 750 hours a month, no lasting disk. Sleeps after 15 minutes without traffic | The first request after a pause takes about a minute, and the website shows that the server wakes. [Schedules](#schedules-on-a-server-that-sleeps) wait for the next request |
| Supabase | 500 MB of database, 1 GB of files, 50 MB for each file. Pauses after a week without activity | The daily health check queries the database, which prevents the pause |
| Vercel | For non-commercial use. 120 seconds for a proxied request | A commercial service needs the Pro plan |

`DAILY_MODEL_CALL_LIMIT` (100) keeps the site within the requests of Groq. Work is refused, with the time
from which it can start, unless enough requests are left to finish it. Lower the value if other projects
use the same Groq account.

## Deploy your own copy

You need a copy of this repository on GitHub, and accounts at Supabase, Render, Vercel and
[Groq](https://console.groq.com/keys). Keep the order, because each step needs values from the one
before.

### 1. Supabase: database and files

1. Create a project in a region near your users and the region of Render, and set a database password.
   Under **Security**, untick **Enable Data API**. The backend connects to PostgreSQL directly, and the
   Data API would open the tables to everybody with the public key of the project. **Enable automatic
   RLS** can be ticked or not.
2. Open **Connect** and copy the **Session pooler** connection string:
   `postgresql://postgres.<project-ref>:<password>@aws-<n>-<region>.pooler.supabase.com:5432/postgres`.
   On the free plan the direct connection works over IPv6 only, and Render connects over IPv4.
3. In **Storage**, create a bucket with the name `datasets` and leave it **private**.
4. In the settings of Storage, enable the S3 connection and create an access key. Note the key id, the
   secret, the endpoint (`https://<project-ref>.storage.supabase.co/storage/v1/s3`) and the region.

The S3 keys bypass the row-level security of Supabase. Give them to the backend only.

### 2. Render: the API

1. Choose **New**, then **Blueprint**, and select the repository. Render reads
   [`render.yaml`](../render.yaml).
2. Enter the values it asks for:

   | Variable | Value |
   | --- | --- |
   | `DATABASE_URL` | The session pooler string of Supabase |
   | `GROQ_API_KEY` | Your key of Groq |
   | `S3_ENDPOINT_URL`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | From Supabase |
   | `FRONTEND_ORIGINS` | `https://example.invalid` until you know the address of the website |
   | `PROXY_SHARED_SECRET` | A random text of at least 32 characters, for example from the command below. The website gets the same value |
   | `WORKFLOWS_ENABLED` | `false`, or `true` with a key as in [Switch workflows on](#switch-workflows-on). The server does not start with an empty value |
   | `CREDENTIALS_KEYS` | Empty while workflows are off |

   ```bash
   python -c "import secrets; print(secrets.token_urlsafe(36))"
   ```

   Render generates `SECRET_KEY`. The container applies the migrations before it starts, so the first
   start creates the tables.
3. Open `https://<your-service>.onrender.com/ready`. Expect
   `{"status":"ready","checks":{"database":"ok","storage":"ok","llm":"ok"}}`. Any other answer has the
   status 503 and names the part: `failed` means that it cannot be reached, and `not_configured` that its
   key is missing. The cause is in the log of the service.

### 3. Vercel: the website

1. Choose **Add New**, then **Project**, and import the repository.
2. Set **Root Directory** to `frontend`.
3. Add the environment variables:

   | Variable | Value |
   | --- | --- |
   | `BACKEND_URL` | `https://<your-service>.onrender.com` |
   | `NEXT_PUBLIC_API_DIRECT_URL` | The same address. Files are uploaded to it directly |
   | `PROXY_SHARED_SECRET` | The same value as on Render |

4. Deploy, and note the address, such as `https://<project>.vercel.app`.

### 4. Connect the two

In Render, set `FRONTEND_ORIGINS` to the exact address of the website, without a slash at the end. The
service deploys again. Only this origin may upload files directly to the API.

## Verify a deployment

The smoke test needs Python and `httpx`. Use the address of the website, because signing in works only
through it:

```bash
pip install httpx
python backend/scripts/smoke_test.py --base-url https://<project>.vercel.app
```

It creates two accounts, uploads a dataset, runs one real analysis, reads and exports the report in four
formats, signs out and in again, checks that the second account cannot reach the data of the first, and
deletes both accounts. It ends with an error code if a step fails. `--skip-analysis` leaves out the
model.

The browser journey opens every page in Chrome or Edge and also runs one real analysis:

```bash
cd frontend
npm ci
BASE_URL=https://<project>.vercel.app npm run e2e
```

Screenshots are saved in `frontend/e2e/output/`. Set `BROWSER_PATH` if no browser is found. With
workflows on, `npm run e2e:workflows` does the same for a workflow, without a model and without a
message.

## Turn on the daily health check

On GitHub, open **Settings**, **Secrets and variables**, **Actions**, **Variables**, and add
`BACKEND_URL` and `FRONTEND_URL`. The workflow **Production health check** is then scheduled for 06:17
UTC every day; GitHub can start it hours later. It fails when `/ready` or the website does not answer,
and its query keeps the Supabase project from pausing. Without `BACKEND_URL` it is skipped.

Started by hand, it also runs the smoke test, with the real analysis if you tick **full**.

## Switch workflows on

Workflows, connections, triggers and the assistant are off until `WORKFLOWS_ENABLED` is `true`.

1. Make a key for the sign-in details of connections:

   ```bash
   pip install cryptography
   python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"
   ```

2. In Render, under **Environment**, set `CREDENTIALS_KEYS` to this key and `WORKFLOWS_ENABLED` to
   `true`. Keep a copy of the key outside Render. Without it, the details of every connection have to be
   entered again.
3. Open `/ready`. It also reports `credentials_keys`: `ok`, `not_configured` when there is no key, or
   `failed` when an entry is not a Fernet key.

The website needs no setting. It asks the API whether workflows are on.

**Without a key,** workflows still read uploaded datasets and files from public web addresses. No
connection can be stored, so a step cannot send a message, query a database or sign in to a website, and
a webhook trigger works only without a signature. `/ready` then answers 503, so the daily health check
fails.

### The assistant and the model requests

The assistant comes on with workflows. One request to it can use 3 of the site's model requests, and an
account has 20 requests in 24 hours, so one account could use 60 of the 100 requests that Groq's free
plan allows in a day. Lower `DAILY_ASSISTANT_LIMIT`, or set `ASSISTANT_ENABLED` to `false`.

### Replace the key

`CREDENTIALS_KEYS` takes several keys, separated by commas. The first one encrypts, and all of them
decrypt.

1. Put the new key in front of the old one and let the service restart.
2. On a computer that has the `DATABASE_URL` and the `CREDENTIALS_KEYS` of the deployment in its
   environment, run this in `backend/`. The free instance has no shell.

   ```bash
   python -m app.cli --reencrypt-connections
   ```

3. Remove the old key when the command reports nothing that still needs an older key or cannot be read.

### Schedules on a server that sleeps

The API process itself looks for schedules that are due. On the free instance, a schedule that falls into
the sleep runs when a request next wakes the server, once, and the run says how late it is. Leave
`SCHEDULES_EXACT` unset, so that every trigger says this on its page. Set it to `true` only on a server
that never sleeps.

A webhook trigger wakes the server, but its sender may wait a minute. If no answer comes, the sender
should repeat the request with the same `Idempotency-Key`.

## Addresses of visitors

The limit for signing in counts attempts for each address, so the API needs an address that the caller
cannot choose. Measured on the public app:

- The edge of Render keeps whatever `X-Forwarded-For` a caller sends. With 1 or 2 trusted hops, a caller
  could still change the address.
- Vercel does not pass the address of the visitor on when it forwards a request.

So the proxy of the website adds the visitor's address and `PROXY_SHARED_SECRET` to each request for
signing in and registering. The API uses this address only if the secret is right. With the secret set,
it refuses these two requests when they do not come through the website (403 `proxy_required`). All other
routes work directly, uploads included.

`render.yaml` sets `TRUSTED_PROXY_HOPS=0` for this reason. On a host whose proxy adds a reliable entry to
`X-Forwarded-For`, you can leave the secret out and set the number of such proxies instead.

## Memory

`render.yaml` sets limits for 512 MB: uploads of 10 MB, 150,000 rows, 64 MB for recent datasets and one
worker. Measured on Linux with these settings, 512 MB and no swap:

| Situation | Memory |
| --- | --- |
| Idle | About 160 MB |
| Six files of 9.5 MB at once, after 40 sign-ins at once | About 300 MB at the peak |

- Files are parsed and passwords hashed one at a time. Files that wait stay on the disk.
- The [container image](../backend/Dockerfile) sets `MALLOC_MMAP_THRESHOLD_` and
  `ARROW_DEFAULT_MEMORY_POOL`. Without them about 60 MB stay with the process after every large upload.
  Set both when you run the API without the image.
- With 0.1 CPU a large file takes about 20 seconds. Of six at once, the last ones may get 503 after a
  minute.
- CI repeats the measurement in a container with 512 MB. Its figure is about 80 MB higher, because it
  includes library files that are mapped into memory. The memory that a host shows also counts cached
  files, and may reach 512 MB without harm.

## Migrations

The container runs `alembic upgrade head` before it starts. To apply the migrations by hand, run it in
`backend/` with the `DATABASE_URL` of the deployment:

```bash
cd backend
alembic upgrade head
```

CI applies all migrations to an empty PostgreSQL 17, checks that they match the models, and downgrades to
the start. [Development](development.md#changes-to-the-database) explains how to create one.

## Roll back

1. If the release changed the database, undo its migrations first. Run `alembic downgrade -1` in
   `backend/` once for each of them, with the `DATABASE_URL` of production. What a migration added is
   deleted with its data.
2. Deploy the earlier version again in the dashboards of Render and Vercel. Both keep earlier
   deployments.

## Move to larger plans

| When | Move to | Change |
| --- | --- | --- |
| The wait after a pause hurts, or files are too large | Render Starter, which never sleeps, or any host for containers | Raise the limits in `render.yaml`. Set `SCHEDULES_EXACT=true` |
| More than about a dozen analyses a day | The paid plan of Groq | Raise `LLM_REQUEST_TOKEN_BUDGET`, `DAILY_MODEL_CALL_LIMIT`, `DAILY_ANALYSIS_LIMIT` and `WORKER_CONCURRENCY` |
| The database or the files are full | A larger plan of Supabase, or another PostgreSQL or S3 service | Change `DATABASE_URL` or the `S3_*` settings, and copy the data |
| Commercial use | Vercel Pro | None |
| Several API instances | Redis for the rate limits | See [Scaling](architecture.md#scaling) |

## Options that were not chosen

| Option | Reason |
| --- | --- |
| Hugging Face Spaces | Docker Spaces need a paid plan |
| PostgreSQL of Render | The free database expires after 30 days |
| Cloudflare R2 for files | Works with the same settings, 10 GB free. It would be one more account |
| Neon for the database | Works with the same settings and does not pause after a week. It would be one more account |
| Serverless functions for the API | An analysis takes one to two minutes in a background worker |
