# AI Workflow Assistant

An AI data analyst for spreadsheets: upload a CSV or Excel file, ask a question in plain language,
and get a report with key metrics, charts, findings and recommendations. The language model plans
the analysis and writes the text; it never does the arithmetic. **Each figure in the factual
sections is compared with the computed result it cites, for the group, period and direction the
sentence names. Figures that do not agree are listed in the report with the reason.**

[![Live app](https://img.shields.io/badge/live-ai--workflow--assistant--app.vercel.app-2ea44f)](https://ai-workflow-assistant-app.vercel.app)
[![CI](https://github.com/syed-waleed-ahmed/AI-Workflow-Assistant/actions/workflows/ci.yml/badge.svg)](https://github.com/syed-waleed-ahmed/AI-Workflow-Assistant/actions/workflows/ci.yml)
[![Coverage](https://codecov.io/gh/syed-waleed-ahmed/AI-Workflow-Assistant/graph/badge.svg)](https://codecov.io/gh/syed-waleed-ahmed/AI-Workflow-Assistant)
[![Production health check](https://github.com/syed-waleed-ahmed/AI-Workflow-Assistant/actions/workflows/health-check.yml/badge.svg)](https://github.com/syed-waleed-ahmed/AI-Workflow-Assistant/actions/workflows/health-check.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

[Live demo](https://ai-workflow-assistant-app.vercel.app) ·
[Architecture](docs/architecture.md) ·
[Deployment](docs/deployment.md) ·
[Changelog](CHANGELOG.md) ·
[Contributing](CONTRIBUTING.md)

![Analysis workspace with a completed report](docs/screenshots/analysis.png)

## Contents

- [What it does](#what-it-does)
- [Demo and screenshots](#demo-and-screenshots)
- [How it works](#how-it-works)
- [Tech stack](#tech-stack)
- [Run it locally](#run-it-locally)
- [Configuration](#configuration)
- [Supported files and limits](#supported-files-and-limits)
- [Tests](#tests)
- [API](#api)
- [Deployment](#deployment)
- [Known limitations](#known-limitations)
- [Contributing](#contributing)
- [Security](#security)
- [License](#license)

## What it does

- **Datasets.** Upload CSV, TSV, XLSX or XLS. Files are validated, typed (numbers written as
  `$1,200.50`, `1.200,50 €` or `45%`, day-first and month-first dates, categories), profiled for
  quality, and stored privately.
- **Analysis.** A LangGraph agent plans the work, calls deterministic analytical tools, and
  writes a structured report. Progress is shown live as it happens.
- **Checked figures.** Key metrics are copied from computed cells by the server. Every other figure
  in the factual sections is *checked*, *not checked* or a *mismatch*, with the reason. Mismatches go
  back to the model once for correction, and those that remain are listed at the top of the report.
- **Provenance.** Every metric and finding links to the computation behind it, with the
  underlying table.
- **Follow-ups.** Ask further questions in the same conversation.
- **Reports.** Saved with the analysis that produced them; export as Markdown, PDF, Excel or CSV.
- **Accounts.** Each user's datasets, analyses and reports are private to them.

### Analytical tools

| Area | Tools |
| --- | --- |
| Business metrics | `aggregate` (totals, averages, rankings, share of total), `pivot`, `rate_metric` (conversion rates, ratios), `segment` (value tiers, concentration) |
| Time | `time_series` (trend, period-over-period change, rolling average, linear forecast when justified), `compare_periods`, `time_anomalies` |
| Statistics | `column_statistics`, `value_counts`, `distribution`, `correlation` (with p-values), `scatter`, `compare_groups` (Welch t-test), `outliers` |
| Data | `data_quality`, `filter_rows` |

Filters are structured conditions and calculated columns are validated arithmetic. Nothing the
model writes is ever executed as code. A first or last week, month or quarter that the data covers
only in part is named in a note, and the search for unusual periods does not judge it.

## Demo and screenshots

Create an account on the [live app](https://ai-workflow-assistant-app.vercel.app) and try the
bundled sample dataset. It runs on free tiers, so the first request after a quiet spell can take
about a minute while the API wakes up.

[![Play the demo video of AI Workflow Assistant](docs/screenshots/demo-video.jpg)](https://www.syedwaleedahmed.me/work/ai-workflow-assistant/#demo)

The app as a [silent video of 28 seconds](https://www.syedwaleedahmed.me/work/ai-workflow-assistant/#demo), recorded on a local copy:
from the sheet and the question to the report and its checked figures.

| Live progress | Report | Dataset profile | Phone |
| --- | --- | --- | --- |
| ![Analysis in progress](docs/screenshots/analysis-running.png) | ![Report page](docs/screenshots/report-dark.png) | ![Dataset workspace](docs/screenshots/dataset.png) | ![Report on a phone](docs/screenshots/mobile-report.png) |

All screenshots are from a real run on the bundled sample dataset, on the live site on 2026-12-30. [Full report page](docs/screenshots/report.png).

## How it works

```mermaid
flowchart LR
  question([question]) --> plan[plan] --> agent[agent]
  agent <-->|ReAct loop| tools[tools]
  agent --> verify["verify<br/>were results actually computed?"]
  verify --> report[report] --> ground["ground<br/>figures in factual sections compared with<br/>the results they cite; mismatches flagged"]
  ground --> done([report])
```

The `agent ⇄ tools` loop is a ReAct agent; planning, verification, structured reporting and
numeric grounding are stages around it. [docs/architecture.md](docs/architecture.md) explains the
design and the reasons behind it.

## Tech stack

| Layer | Technology |
| --- | --- |
| Frontend | Next.js (App Router), React, TypeScript (strict), Tailwind CSS, shadcn/ui, cmdk, Recharts, TanStack Query, React Hook Form, Zod |
| Backend | Python 3.12, FastAPI, Pydantic, SQLAlchemy 2, Alembic |
| Agent | LangGraph, LangChain Core, Groq (`openai/gpt-oss-120b`) |
| Data | pandas, NumPy, PyArrow (Parquet), openpyxl |
| Storage | PostgreSQL; S3-compatible object storage |
| Quality | pytest, Ruff, mypy (strict), Vitest, Testing Library, ESLint, Prettier, GitHub Actions |

## Run it locally

You need Python 3.11+, Node.js 22 (22.22.2 or newer) and a free
[Groq API key](https://console.groq.com/keys). Local development uses SQLite and stores files
on disk, so there is nothing else to install.

### Backend

```bash
cd backend
python -m venv .venv
.venv/Scripts/activate            # Windows; on macOS/Linux: source .venv/bin/activate
pip install -r requirements-dev.txt
cp .env.example .env              # then set GROQ_API_KEY in .env
alembic upgrade head
uvicorn app.main:app --reload --port 8000
```

API documentation is served at <http://localhost:8000/docs>.

### Frontend

```bash
cd frontend
npm install
cp .env.example .env.local
npm run dev
```

Open <http://localhost:3000>, create an account, and try the bundled sample dataset.

### Command line

The same analysis runs from the command line, without a database or an account:

```bash
cd backend
python -m app.cli --data ../data/sample_sales.csv \
  --task "Analyze regional sales performance and recommend actions." \
  --output report.md
```

## Configuration

Settings are environment variables; `backend/.env.example` and `frontend/.env.example` list
them all. The essentials:

| Variable | Where | Purpose |
| --- | --- | --- |
| `GROQ_API_KEY` | backend | Model access. |
| `GROQ_MODEL` | backend | Defaults to `openai/gpt-oss-120b`. |
| `DATABASE_URL` | backend | SQLite locally, PostgreSQL in production. |
| `STORAGE_BACKEND`, `S3_*` | backend | `local` or any S3-compatible service. |
| `SECRET_KEY` | backend | Required in production. |
| `BACKEND_URL` | frontend | Where the frontend proxies `/api`. |
| `NEXT_PUBLIC_API_DIRECT_URL` | frontend | Backend URL for direct file uploads (production). |
| `PROXY_SHARED_SECRET` | both | Same value on each side, so per-address sign-in limits see the visitor's address (production). |

## Supported files and limits

| | Default | Free-tier deployment |
| --- | --- | --- |
| Formats | `.csv`, `.tsv`, `.xlsx`, `.xls` | same |
| File size | 20 MB | 10 MB |
| Rows / columns | 250,000 / 200 | 150,000 / 200 |
| Datasets per user | 25, up to 100 MB stored | same |
| Analyses per user | 10 per 24 hours, one at a time | same |
| Model requests, all users together | 100 per 24 hours | same |

Multi-sheet workbooks ask which sheet to import. Formulas and macros are never executed; only
stored values are read. Limits are configurable, and the reasons for the free-tier values are
in [docs/deployment.md](docs/deployment.md).

**Numbers and dates.** Decimal points and decimal commas are both read, and so are dates with the
day or the month first. The notation is decided per column from all of its values (`25/03/2026`
can only be day first), then from the other columns of the file. When nothing in the file settles
it, a semicolon-separated file is read with decimal commas and day-first dates, any other file with
decimal points and month-first dates, and an import note on the dataset page shows an example of
the reading and asks you to check it. One reading gets no note: in a comma-separated file the comma
separates the values, so a point is the decimal mark and `1.250` is 1.25. Where quoted values such
as `"12,50"` show decimal commas, it is 1250. A column that mixes notations is kept as text.
`Jan-23`, as Excel shows a month, is January 2023. Labels without a year, such as `January`, stay
text.

A CSV file that is not UTF-8 is read in the Windows code page whose words are possible, so names
such as España, Łódź and Αθήνα keep their letters. A file whose rows have more values than the
header has names is refused, unless the extra values are empty.

## Tests

```bash
cd backend && pytest            # the model is scripted, nothing calls Groq
cd frontend && npm run test     # Vitest, Testing Library, axe
```

The backend suite covers the tools against hand-computed values, the expression and filter
sandboxes, upload validation, the figure check, the full agent workflow, the HTTP API, tenant
isolation on every resource route, and exports. One group checks accuracy from file to figure:
`python -m scripts.check_accuracy` (in `backend/`) writes the bundled 2,400 orders in ten notations,
such as US, Italian, German and French files and Excel workbooks, and compares 51 figures per
notation with answers computed in plain Python. All 510 match. It does not measure which tool the
model picks for a question, or its wording.

A second group measures the figure check. `python -m scripts.check_verification` takes eleven
reports written by `gpt-oss-120b` on nine datasets, one of them after the check had sent its first
version back. It confirms that none of their 348 right figures is flagged as wrong, and then plants
one mistake at a time:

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

The rules were developed on these reports, so expect somewhat weaker results on others: on the last
three, before they were used for that, 3 of about 86 right figures were flagged by mistake.

A third group reads the wordings of a rank. `python -m scripts.check_rank_wordings` takes 1,118
sentences that were written by hand to break the rules, such as "East grew the most (3.05%)" beside
a region that grew by 50%. Of the 742 that are right for their data, 22 are flagged. Of the 348 that
give a wrong rank, 18 pass. The other 28 are right on one reading only. With `--verbose` it lists
the sentences that are read wrongly and the reason for each. They are not a sample of what a model
writes, so the counts say which wordings the rules read, not how often a report is right.

Two further tests call the real Groq API and run only on request:
`LIVE_GROQ_API_KEY=... pytest -m live`.

Three scripts check a running deployment. Each makes throwaway accounts and deletes them
afterwards:

- `backend/scripts/smoke_test.py --base-url <url>` walks the API journey.
- `frontend/e2e/journey.mjs`, run as `BASE_URL=<url> npm run e2e`, drives the real UI in
  Chrome or Edge. It covers upload, a real analysis, the report, exports, both
  themes, phone-width layout and sign-out/sign-in, and saves screenshots.
- `python -m scripts.check_memory --base-url <url>` (in `backend/`) sends oversized bodies, a file
  with 60,000 columns, 40 sign-ins and six large uploads at once. CI runs it against the container
  image with 512 MB of memory. It needs raised rate limits, so it is not for the live site.

## API

Interactive documentation: `/docs` on the backend. The OpenAPI schema is committed at
[docs/openapi.json](docs/openapi.json).

| Method and path | Purpose |
| --- | --- |
| `POST /api/v1/auth/register` · `login` · `logout`, `GET /auth/me` | Accounts and sessions |
| `PATCH /api/v1/users/me`, `POST /users/me/password`, `GET /users/me/usage`, `POST /users/me/delete` | Profile, usage, account deletion |
| `POST /api/v1/datasets`, `POST /datasets/upload-ticket`, `GET /datasets`, `GET /datasets/{id}`, `GET /datasets/{id}/preview`, `GET /datasets/{id}/suggestions`, `PATCH` / `DELETE /datasets/{id}` | Datasets |
| `POST` / `GET /api/v1/analyses`, `POST /analyses/{id}/messages`, `GET /analyses/{id}/events`, `POST /analyses/{id}/cancel`, `GET` / `DELETE /analyses/{id}` | Analyses and follow-ups |
| `GET /api/v1/reports`, `GET /reports/{id}`, `GET /reports/{id}/export?format=md\|pdf\|xlsx\|csv`, `DELETE /reports/{id}` | Reports and exports |
| `GET /health`, `GET /ready` | Liveness and readiness |

Analyses run in the background: `POST /analyses` returns `202`, and the client polls
`/analyses/{id}/events` for progress.

## Deployment

The project deploys on free tiers: Vercel (frontend), Render (API), Supabase (PostgreSQL and
file storage) and Groq (model). [docs/deployment.md](docs/deployment.md) has the step-by-step guide, the
limits those tiers impose, and the upgrade path.

## Known limitations

- **Free-tier capacity.** On Groq's free tier an analysis takes about a minute and the whole
  deployment can run roughly a dozen a day. When the shared allowance is used up, the app says
  from when a new analysis can start.
- **The figure check does not judge conclusions.** It compares figures in the title, summary,
  data-quality notes, key metrics, findings and anomalies. Recommendations, limitations and numbers
  written as words are not checked. A right figure given for the wrong measure of the same group is
  missed in about a third of the cases (see [Tests](#tests)). A rank such as "the highest growth"
  is compared with the other groups or periods only in the wordings the rules read, and a whole
  number up to 12 is never reported as a mismatch; [SECURITY.md](SECURITY.md#limits-of-verification) lists
  these gaps. Each claim links to its evidence, so you can check it.
- **Some files do not say how they are written.** `05/03/2026` alone can be March or May, and
  `1.250` can be 1250 or 1.25. The import notes name the columns where the app had to assume. A
  point in a comma-separated file is not among them: it is read as the decimal mark (see
  [Supported files and limits](#supported-files-and-limits)).
- **No password reset or email verification.** There is no email provider.
- **One dataset per analysis.** Joining datasets is not supported.
- **Data transformations are per-question.** Filters and calculated columns apply within an
  analysis; there is no persistent data-cleaning step or dataset versioning.

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) has the conventions and the checks to run before a pull request.
Questions, bug reports and feature requests go to the
[issues](https://github.com/syed-waleed-ahmed/AI-Workflow-Assistant/issues). Everyone who takes part
follows the [Code of Conduct](CODE_OF_CONDUCT.md).

## Security

Passwords are hashed with Argon2id; sessions are HttpOnly cookies with CSRF protection; every
query is scoped to the signed-in user; uploads are validated from their content; and the model
cannot execute code. [SECURITY.md](SECURITY.md) covers the threat model, what is tested, and
what is not implemented.

## License

[MIT](LICENSE)
