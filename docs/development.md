# Development

How to work on the code: the layout of the repository, the checks that CI runs, the tests, the measurements and
the conventions. [Contributing](../CONTRIBUTING.md) explains how a change gets merged.

## Contents

- [Repository layout](#repository-layout)
- [Technology](#technology)
- [Setup](#setup)
- [Checks](#checks)
- [Backend tests](#backend-tests)
- [Frontend tests](#frontend-tests)
- [Browser journeys](#browser-journeys)
- [Checks of a running server](#checks-of-a-running-server)
- [Measurements](#measurements)
- [Changes to the database](#changes-to-the-database)
- [Changes to the API](#changes-to-the-api)
- [Conventions](#conventions)
- [Dependencies](#dependencies)

## Repository layout

| Path | Content |
| --- | --- |
| `backend/app/` | The API, the agent, the workflow engine and the background jobs |
| `backend/migrations/` | Alembic migrations |
| `backend/tests/` | The pytest suite |
| `backend/scripts/` | [Measurements](#measurements), and checks of a running server |
| `frontend/` | The Next.js app. [Its README](../frontend/README.md) has the layout |
| `data/` | Sample files for the command line |
| `docs/` | Documentation, the API schema and the screenshots |
| `render.yaml` | Blueprint of the API on Render |

[Architecture](architecture.md#repository-layout) lists the packages of `backend/app/` and says
[where to extend the code](architecture.md#extending-the-code).

## Technology

| Layer | Technology |
| --- | --- |
| Frontend | Next.js (App Router), React, TypeScript (strict), Tailwind CSS, shadcn/ui, cmdk, Recharts, React Flow, TanStack Query, React Hook Form, Zod |
| Backend | Python, FastAPI, Pydantic, SQLAlchemy 2, Alembic |
| Agent | LangGraph, LangChain Core, Groq |
| Data | pandas, NumPy, PyArrow (Parquet), openpyxl |
| Storage | PostgreSQL or SQLite; S3-compatible storage or the local disk |
| Quality | pytest, Ruff, mypy (strict), Vitest, Testing Library, ESLint, Prettier, GitHub Actions |

## Setup

You need Python 3.11 or newer (CI and the image use 3.12) and Node.js 22.22.2 or newer. Node.js 24.15 and 26
work too. Follow the [quickstart](../README.md#quickstart), but install the development packages of the backend:

```bash
cd backend
pip install -r requirements-dev.txt
```

The checks need no Groq key and no other service. The frontend build needs the network, because it loads the
fonts from Google, and so do the audits.

## Checks

CI runs these on every pull request, on every push to `main` and once a week. Run the backend commands in
`backend/` and the frontend commands in `frontend/`.

| Job | Check | Command |
| --- | --- | --- |
| Backend | Lint | `ruff check app tests scripts` |
| | Format | `ruff format --check app tests scripts` |
| | Types | `mypy` |
| | Tests on SQLite, with at least 85% coverage | `pytest --cov=app --cov-report=term --cov-fail-under=85` |
| | Advisories | `pip-audit -r requirements.txt`, with the accepted exceptions that `ci.yml` lists |
| PostgreSQL | Migrations | `alembic upgrade head`, `alembic check`, `alembic downgrade base`, with `DATABASE_URL` naming an empty database |
| | Tests on PostgreSQL 17 | `pytest` with `TEST_DATABASE_URL` |
| Image | Builds, refuses an unsafe production configuration, does not run as root | see [`ci.yml`](../.github/workflows/ci.yml) |
| | Stays within 512 MB | `python -m scripts.check_memory` |
| Frontend | Lint | `npm run lint` |
| | Format | `npm run format:check` |
| | Types | `npm run typecheck` |
| | Tests | `npm run test` |
| | Build | `npm run build` |
| | Advisories | `npm audit --omit=dev --audit-level=high` |
| Journey | [Browser journey](#browser-journeys) through the workflows | `npm run e2e:workflows` |

`ruff check --fix`, `ruff format` and `npm run format` correct what they can. A second workflow, *Production
health check*, asks the live site every day whether it is ready.

## Backend tests

```bash
cd backend
pytest                              # everything, on SQLite
pytest tests/test_verification.py   # one file
```

The tests cover the tools against values computed by hand, the filters and expressions against injection, the
checks of an upload, the figure check, the whole agent and workflow engine, the HTTP API, isolation between
accounts on every route with an id, and the exports. A scripted gateway in `tests/conftest.py` takes the place
of the model.

### On PostgreSQL

Some tests run only here. The suite drops and creates all tables, so use a database that you can throw away:

```bash
docker run -d --rm -p 5432:5432 \
  -e POSTGRES_USER=awa -e POSTGRES_PASSWORD=awa -e POSTGRES_DB=awa_test postgres:17
export TEST_DATABASE_URL=postgresql://awa:awa@localhost:5432/awa_test
pytest
```

### With the real model

`tests/test_live.py` calls Groq and uses its quota. It runs only on request:

```bash
LIVE_GROQ_API_KEY=... pytest -m live
```

`LIVE_GROQ_MODEL` chooses another model than `openai/gpt-oss-120b`.

## Frontend tests

`npm run test` runs Vitest with Testing Library in jsdom, and axe for accessibility. `npm run test:watch` runs
the tests again on every change. Tests stand beside the code they test.

## Browser journeys

Two scripts drive the real interface in an installed Chrome, Edge or Chromium. Each makes an account, deletes
it at the end, and saves screenshots in `frontend/e2e/output/`.

| Command | What it does | Needs |
| --- | --- | --- |
| `npm run e2e` | Uploads the sample, runs one real analysis, and checks the report, exports, themes, the layout on a phone and signing in | A server with a model key. It uses quota |
| `npm run e2e:workflows` | Makes a workflow from a template, publishes and runs it, answers an approval, tests a draft, and starts a run by an upload | A server with `WORKFLOWS_ENABLED=true`. It calls no model and sends no message |

| Variable | Default | Effect |
| --- | --- | --- |
| `BASE_URL` | `http://localhost:3000` | The app to test |
| `BROWSER_PATH` | the first browser found in the usual places | The browser to use |
| `E2E_OUTPUT` | `e2e/output` | Folder for screenshots and downloads |

## Checks of a running server

Run these in `backend/`. Each makes its own accounts and deletes them at the end.

| Command | What it does |
| --- | --- |
| `python scripts/smoke_test.py --base-url <url>` | Walks through the API: two accounts, an upload, one real analysis, all exports, and whether one account can reach the data of the other. `--skip-analysis` leaves the model out |
| `python -m scripts.check_memory --base-url <url>` | Sends oversized bodies, a file with 60,000 columns, 40 sign-ins at once and six large uploads at once. It needs higher values of `RATE_LIMIT_AUTH_PER_MINUTE` and `RATE_LIMIT_UPLOAD_PER_MINUTE`, so it is not for a live site |

## Measurements

These scripts measure what the README claims. Run them in `backend/`. They need no model and no network, and
their exit code is 0 when the result holds. That of `check_assistant` is 1 as long as requests are not recorded.

| Command | What it measures |
| --- | --- |
| `python -m scripts.check_accuracy` | Whether figures stay right when the same data is written in other notations |
| `python -m scripts.check_verification` | Whether the figure check finds wrong figures and leaves right ones alone |
| `python -m scripts.check_rank_wordings` | Whether sentences with a rank, such as "the highest growth", are read as meant |
| `python -m scripts.check_assistant` | Whether proposals of the assistant work, on recorded replies |

`--verbose` lists single cases for the last three. `check_verification` and `check_assistant` record new replies
of the real model with `--record`, which uses quota.

### Accuracy

The script writes the 2,400 sample orders in ten notations, such as US, Italian, German and French files and
Excel workbooks, loads each like an upload, and compares 51 figures for each notation with answers computed in
plain Python. All 510 match. It does not measure which tool the model picks for a question, or how it words the
answer.

### Figure check

The data are eleven reports that `gpt-oss-120b` wrote on nine datasets, one of them after the check had sent its
first version back. None of their 348 right figures is flagged as wrong. The script then plants one mistake at
a time:

| Planted mistake | Tried | Flagged | Left open as "not checked" | Missed |
| --- | --- | --- | --- | --- |
| Figure altered by 2, 10 or 25% | 1,602 | 99.5% | 0.2% | 0.2% |
| Invented whole percentage | 824 | 97.8% | 1.6% | 0.6% |
| Amount written as a percentage | 157 | 100% | 0% | 0% |
| Opposite direction or rank | 47 | 100% | 0% | 0% |
| Figure kept, another group named | 50 | 100% | 0% | 0% |
| Figure kept, another period named | 18 | 77.8% | 22.2% | 0% |
| Value of another group | 439 | 90.2% | 7.7% | 2.1% |
| Value of another period | 115 | 76.5% | 22.6% | 0.9% |
| Value of another measure of the same group | 215 | 52.6% | 15.8% | 31.6% |
| Key metric taken from another row | 142 | 100% | 0% | 0% |

The rules were developed on these reports, so expect somewhat weaker results on others. On the last three,
before they were used for that, 3 of about 86 right figures were flagged by mistake.

### Wordings of a rank

`tests/data/rank_wordings.json` has 1,118 sentences that were written by hand to break the rules, such as "East
grew the most (3.05%)" beside a region that grew by 50%. Of the 742 that are right for their data, 22 are
flagged. Of the 348 that give a wrong rank, 18 pass. The other 28 are right on one reading only. The sentences
are not a sample of what a model writes, so the counts say which wordings the rules read, not how often a report
is right.

### Assistant

`tests/data/assistant_requests.json` has thirty written requests for drafts on the sample sales. The script
sends recorded replies of the real model through the code of the app. It counts the proposals that are valid,
connected and pass a trial on the data, and separately those that have what the request names.

Five of the thirty are recorded, from `openai/gpt-oss-120b` on 31 December 2026: four proposals that work and
have what was asked, and one answer to a question, each after one request to the model. Five are too few for a
rate, and one of them is not independent: the text for the model was corrected after a first round in which its
proposal was wrong, and all five were asked again. The script exits with 1 as long as requests are not recorded.

### Not measured

- How closely the model follows the instructions of a set-up.
- A workflow with a real model call. The tests replace the model, and the browser journey makes no call.
- The memory of a workflow run on a server with 512 MB. `check_memory` sends sign-ins and uploads only.

## Changes to the database

```bash
cd backend
alembic revision --autogenerate -m "describe it"   # after a change of the models
alembic upgrade head
alembic check                                      # fails if models and migrations differ
```

Read the generated migration before you commit it. The container applies migrations when it starts.

## Changes to the API

Two files are generated from the code. Write both again after a change of a route or a schema, and commit them
with it:

```bash
cd backend
python -c "import json; from app.main import app; open('../docs/openapi.json', 'w').write(json.dumps(app.openapi(), indent=2))"
cd ../frontend
npm run gen:api                                    # writes src/lib/api/schema.d.ts
```

A test fails when `docs/openapi.json` differs from the schema that the server sends. Update the table in
[API](api.md#routes) as well.

## Conventions

- **Figures come from tools.** What a report states as a figure is produced by a function in
  `backend/app/tools`. Don't add a path on which the model computes or supplies a value that is then shown as
  fact.
- **A new analytical tool** is a pure function that takes a DataFrame and returns a `ToolResult`. It accepts no
  path, URL or code, and does not change the DataFrame. Register it in `app/agents/toolkit.py` with a schema for
  its arguments, one line for the catalogue and a label for the progress. Test it against a hand calculation.
- **Data has an owner.** Every query for a resource of a user filters on the user id in the service layer, and
  answers 404 for somebody else's. Add each new route with an id to `tests/test_isolation.py`, which fails when
  one is missing.
- **Tests don't call the model.** Use the scripted gateway in `tests/conftest.py`.
- **A new setting** goes into `app/core/config.py` and as a row into [Configuration](configuration.md). Add it
  to `.env.example` if people commonly change it.
- **The documentation is tested.** `tests/test_documentation.py` compares the configuration page with the
  settings and checks that every relative link leads to a file and a heading.
- **Secrets** never go into the repository, a log or an error message.
- **Style.** `.editorconfig`, Ruff (lines of 120 characters) and Prettier (100 characters) decide. Files end
  lines with LF.

## Dependencies

Backend packages are pinned to exact versions in `requirements.txt`. Dependabot opens grouped updates once a
month, and an update is merged only when CI passes. Accepted advisories are listed in the
[threat model](threat-model.md#dependencies).
