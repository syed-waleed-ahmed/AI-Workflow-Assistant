# CLAUDE.md

Guidance for AI coding agents working in this repository. Read the doc for the area you touch:
[README](README.md), [CONTRIBUTING](CONTRIBUTING.md), [architecture](docs/architecture.md),
[deployment](docs/deployment.md), [SECURITY](SECURITY.md). For the frontend, also
[frontend/AGENTS.md](frontend/AGENTS.md).

## What this is

An AI data analyst: upload a CSV or Excel file, ask a question, get a report whose figures are checked against the
pandas computations behind them. `backend/` is a FastAPI API (SQLAlchemy 2, Alembic) that runs a LangGraph agent on
Groq; `frontend/` is a Next.js 16 App Router app (TypeScript, Tailwind, TanStack Query). It ships as a web app on
free tiers (Vercel, Render, Supabase) at https://ai-workflow-assistant-app.vercel.app, and as a CLI
(`python -m app.cli`).

## Environment

Python 3.12 virtualenv in `backend/.venv/`, made with uv, from `backend/`:

```bash
uv venv --seed --python 3.12 .venv
uv pip install --python .venv/Scripts/python.exe -r requirements-dev.txt
```

Runtime versions are pinned exactly in backend/requirements.txt (the versions the test suite runs against). Run
tools through the venv, not a global Python.

Frontend: npm with `package-lock.json`, so `npm ci` in `frontend/` (`engines` node >=20.9, CI uses Node 22; there is
no `.nvmrc`). Config is read from `backend/.env` and `frontend/.env.local`, copied from the `.env.example` next to
each. Locally the API uses SQLite and disk storage; only `GROQ_API_KEY` is needed to run a real analysis.

## Commands

Backend, from `backend/`:

```bash
.venv/Scripts/python -m alembic upgrade head                        # creates or updates local dev.db (gitignored)
.venv/Scripts/python -m uvicorn app.main:app --reload --port 8000   # API docs at /docs
.venv/Scripts/python -m pytest                                      # scripted model, SQLite, `live` excluded
.venv/Scripts/python -m pytest tests/test_tools.py -k outliers      # single test
.venv/Scripts/python -m ruff check app tests scripts
.venv/Scripts/python -m ruff format --check app tests scripts       # drop --check to apply
.venv/Scripts/python -m mypy                                        # strict, app/ only
.venv/Scripts/python -m app.cli --data ../data/sample_data.csv --task "..." --output report.md   # real Groq call
```

Frontend, from `frontend/` (always through `npm run`, see Gotchas):

```bash
npm run dev            # :3000, proxies /api to the API on :8000
npm run lint && npm run format:check && npm run typecheck
npm run test           # Vitest; one file: npm run test -- src/lib/format.test.ts
npm run build
npm run gen:api        # regenerate src/lib/api/schema.d.ts from ../docs/openapi.json
```

CI (`.github/workflows/ci.yml`) enforces: on Python 3.12, `ruff check`, `ruff format --check`, `mypy`, pytest with
`--cov-fail-under=85` and `pip-audit`; a PostgreSQL 17 job (`alembic upgrade head`, `alembic check`,
`alembic downgrade base`, then the suite with `TEST_DATABASE_URL`); a Docker build that must refuse a production
start without `SECRET_KEY` and run as non-root; on Node 22, lint, `format:check`, typecheck, test, build and
`npm audit --omit=dev --audit-level=high`. CI does not run the browser journey or the smoke test, which spend model
quota: `BASE_URL=<url> npm run e2e` (puppeteer-core, needs Chrome or Edge) and
`backend/scripts/smoke_test.py --base-url <url>`. `health-check.yml` pings production daily.

## Architecture in brief

- `backend/app/main.py` builds the app (`create_app`, middleware). Routes in `app/api/v1/` call `app/services/`, which
  use SQLAlchemy sessions directly over `app/models/` (no repository layer). Settings: `app/core/config.py`
  (variable names in `backend/.env.example`).
- An analysis never runs inside a request. Creating one queues a row in the `analyses` table; a worker thread in the
  API process (`app/workers/analysis_worker.py`) claims it and writes `analysis_events`, which the client polls.
- The agent is a LangGraph graph in `app/agents/graph.py`: `plan`, `agent` and `tools` (the ReAct loop), `verify`,
  `report`, `ground`. Tools are pure pandas functions in `app/tools/` registered in `app/agents/toolkit.py`; each call
  becomes an evidence record (`evidence.py`), and `verification.py` checks every figure in the draft against them.
  The model gateway is `app/agents/llm.py`.
- The frontend (`frontend/src/app`) only talks to its own origin: `next.config.ts` rewrites `/api/*` to `BACKEND_URL`,
  and `src/proxy.ts` guards `/app/*` on the session cookie. API client in `src/lib/api`, query hooks in
  `src/lib/query`. With `NEXT_PUBLIC_API_DIRECT_URL` set, uploads go straight to the API with a short-lived ticket.
- Decisions and their reasons are in `docs/architecture.md` (no ADR folder); hosting and limits in
  `docs/deployment.md`; the Render blueprint is `render.yaml`.

## Conventions

- **Numbers come from tools.** Anything a report states as a figure must be produced by a function in
  `backend/app/tools`. The model plans and narrates; nothing it writes is executed, and tools accept no paths, URLs or
  code and never modify the DataFrame they receive.
- **New tool:** a function returning `ToolResult`, registered in `app/agents/toolkit.py` with an argument schema, a
  catalogue line and a progress label, plus a test against a hand calculation.
- **User-owned data:** filter on the user id in the service layer, answer 404 for someone else's resource, and add the
  route to `tests/test_isolation.py`.
- **Schema changes:** edit the models, run `alembic revision --autogenerate` (from `backend/`), read the migration
  before committing.
- **API changes:** regenerate `docs/openapi.json` (command in CONTRIBUTING), then `npm run gen:api`; never hand-edit
  `frontend/src/lib/api/schema.d.ts`.
- **Tests never call the model:** use the scripted gateway in `tests/conftest.py`. Tests that need Groq carry the
  `live` marker and run with `LIVE_GROQ_API_KEY=... .venv/Scripts/python -m pytest -m live`.
- Secrets never go in the repo, logs or error messages. Update docs with the behaviour they describe. History mostly
  uses Conventional Commit prefixes (`docs:`, `ci:`, `chore(deps):`).
- Workflows pin every action to a full commit SHA with a `# vX.Y.Z` comment, which Dependabot updates, and check
  out with `persist-credentials: false`. Keep both when adding a step.

## Gotchas

- **The repository path contains `&`.** On Windows the `node_modules/.bin` shims break with it, so the frontend
  scripts call `node node_modules/<pkg>/...` directly. Use `npm run`, avoid `npx`, keep that form in new scripts.
- **Next.js 16:** `src/proxy.ts` replaces `middleware.ts`. Read the matching guide in
  `frontend/node_modules/next/dist/docs/` before writing Next code (see `frontend/AGENTS.md`).
- **Python versions:** the venv, CI and the Docker image all run 3.12. Keep code valid on 3.11, the floor in
  `requires-python` that ruff and mypy target; a new Python minor is a deliberate change made together with CI's
  `python-version`.
- **mypy overrides are deliberate.** `app.tools.*`, `app.utils.file_validation` and `app.utils.dataframe_utils`
  disable several error codes because pandas-stubs is narrower than pandas at runtime; value-level tests cover them.
- **Production refuses unsafe settings.** With `ENVIRONMENT=production` (the Docker image default), startup fails
  unless `SECRET_KEY` is 32+ characters, `DATABASE_URL` is PostgreSQL and `STORAGE_BACKEND=s3`.
- **`PROXY_SHARED_SECRET`** must match on both sides; once set, the API accepts sign-in and registration only through
  the frontend proxy. Leave it unset locally.
- **One API instance, one uvicorn worker.** The rate limiter and dataset cache are in-process and the queue goes
  through the database, hence `--workers 1` in the Dockerfile. Scaling out: `docs/deployment.md` (upgrade path).
- **`tests/conftest.py` sets the environment before importing the app** (SQLite in memory, worker disabled, empty
  `GROQ_API_KEY`) and rebuilds the schema per test; tests drive the queue with `worker.process_next()`. Keep that
  import order.
- **A model change without a migration** passes the SQLite suite but fails CI's `alembic check`.

## Knowledge graph

`graphify-out/` holds a locally generated graphify knowledge graph of this repository; it is gitignored.

- For architecture questions, read `graphify-out/GRAPH_REPORT.md` (most connected nodes and communities) before
  opening many files. Leave the folder out of searches and edits.
- After changing code, refresh it with `graphify update .` (AST only, no LLM calls).
