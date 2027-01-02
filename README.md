# AI Workflow Assistant

[![Live app](https://img.shields.io/badge/live-ai--workflow--assistant--app.vercel.app-2ea44f)](https://ai-workflow-assistant-app.vercel.app)
[![CI](https://github.com/syed-waleed-ahmed/AI-Workflow-Assistant/actions/workflows/ci.yml/badge.svg)](https://github.com/syed-waleed-ahmed/AI-Workflow-Assistant/actions/workflows/ci.yml)
[![Coverage](https://codecov.io/gh/syed-waleed-ahmed/AI-Workflow-Assistant/graph/badge.svg)](https://codecov.io/gh/syed-waleed-ahmed/AI-Workflow-Assistant)
[![Production health check](https://github.com/syed-waleed-ahmed/AI-Workflow-Assistant/actions/workflows/health-check.yml/badge.svg)](https://github.com/syed-waleed-ahmed/AI-Workflow-Assistant/actions/workflows/health-check.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

AI Workflow Assistant is a data analyst for spreadsheets. You upload a CSV or Excel file, ask a question
in plain language, and get a report with key metrics, charts, findings and recommendations. Workflows
repeat such work on a schedule, wait for your approval where you want it, and send the result.

The language model plans the analysis and writes the text. It never does the arithmetic. Each figure in the
factual sections of a report is compared with the computed result it cites, and figures that do not agree
are listed in the report with the reason.

[Live app](https://ai-workflow-assistant-app.vercel.app) ·
[Demo video](https://www.syedwaleedahmed.me/work/ai-workflow-assistant/#demo) ·
[Documentation](docs/README.md) ·
[Changelog](CHANGELOG.md)

![An analysis of the sample sales: the question, the line "37 figures agree with the computed results", the
start of the summary, and a box for a follow-up question](docs/screenshots/analysis.png)

## Contents

- [Why](#why)
- [How it works](#how-it-works)
- [Features](#features)
- [What is measured](#what-is-measured)
- [Quickstart](#quickstart)
- [Demo and screenshots](#demo-and-screenshots)
- [Files and limits](#files-and-limits)
- [Documentation](#documentation)
- [Limitations](#limitations)
- [Contributing](#contributing)
- [Security](#security)
- [License](#license)

## Why

A language model writes a fluent report whether its figures are right or wrong, and the text does not show
the difference. This project separates the two jobs. Plain functions compute every result with pandas. The
model chooses which of them to run and explains what they returned. A rule-based check then reads the report
against the results, so that a wrong figure is visible instead of hidden.

## How it works

```mermaid
flowchart LR
  question([question]) --> plan[plan]
  plan --> agent[agent]
  agent <--> tools["tools<br/>computed with pandas"]
  agent --> verify["verify<br/>was anything computed?"]
  verify -->|"no: back once"| agent
  verify --> report["report<br/>cites the results"]
  report --> ground["ground<br/>compares the figures<br/>with the results"]
  ground -->|"mismatches: back once"| report
  ground --> done([report])
```

1. **Plan.** The model states the steps and chooses the tools that the question needs.
2. **Compute.** The agent calls tools and reads their results until it has enough. Every call becomes a
   numbered evidence record, such as `E1`.
3. **Verify.** Code checks that results were computed, and sends the agent back once if not.
4. **Write.** The model writes a structured report that cites the records. For a key metric it only points to
   a cell, and the server copies the value.
5. **Check.** Code marks every other figure as *checked*, *not checked* or *mismatch*. Mismatches go back to
   the model once. Those that remain are listed at the top of the report.

Nothing that the model writes is run as code or as a query. [Architecture](docs/architecture.md) explains the
design and its reasons.

## Features

- **Datasets.** CSV, TSV, XLSX and XLS files are validated, typed and profiled for quality. Decimal commas,
  day-first dates and currency symbols are recognised.
- **Analyses.** Progress is shown while the analysis runs, and you can ask follow-up questions in the same
  conversation.
- **Evidence.** Every metric and finding links to the computation behind it, with its table.
- **Set-ups.** Save what you would repeat in every question: what your terms mean, what to look at, who the
  report is for. A set-up can also narrow the tools and limits of the analyst.
- **Exports.** A report as Markdown, PDF or Excel, and each of its tables as CSV.
- **Workflows.** Seven kinds of step: *Get data*, *Transform*, *Compute*, *Analyse*, *Condition*, *Approval*
  and *Deliver*. Only *Analyse* calls the model. A condition can hold back a report that has an unchecked
  figure or a mismatch. [Workflows](docs/workflows.md) describes the builder, runs, triggers and connections.
- **Assistant.** In the workflow builder, describe what you want and get a proposal. It is validated and tried
  on your saved data first, and changes nothing until you take it.
- **Usage.** Analyses, runs, model requests and tokens by day, with a CSV export.
- **Accounts.** Datasets, analyses, reports and workflows are private to their owner.

The analyst and the *Compute* step share sixteen tools:

| Area | Tools |
| --- | --- |
| Business metrics | `aggregate` (totals, averages, rankings, shares), `pivot`, `rate_metric` (conversion rates, ratios), `segment` (value tiers, concentration) |
| Time | `time_series` (trend, change per period, rolling average, linear forecast when justified), `compare_periods`, `time_anomalies` |
| Statistics | `column_statistics`, `value_counts`, `distribution`, `correlation` (with p-values), `scatter`, `compare_groups` (Welch t-test), `outliers` |
| Data | `data_quality`, `filter_rows` |

## What is measured

Each row but the last can be repeated without a model and without a network. The scripts, the full table of
planted mistakes and what the figures do not show are in
[Measurements](docs/development.md#measurements).

| Question | Data | Result |
| --- | --- | --- |
| Do figures stay right in other notations? | 2,400 sample orders in ten notations, 51 figures each | All **510** match answers computed in plain Python |
| Does the figure check leave right figures alone? | 11 reports by `gpt-oss-120b` on nine datasets | **0 of 348** right figures flagged as wrong |
| Does it find wrong ones? | One planted mistake at a time in these reports | **99.5%** of 1,602 altered figures flagged, but only **52.6%** of 215 values taken from another measure of the same group |
| Does it read ranks such as "the highest"? | 1,118 sentences written by hand to break the rules | **22 of 742** right sentences flagged, **18 of 348** wrong ones passed |
| Do the assistant's proposals work? | **5 of 30** written requests, `gpt-oss-120b`, 31 December 2026 | Four proposals that work and have what was asked, and one answer to a question |
| Does the API fit a server with 512 MB? | 40 sign-ins, then six uploads of 9.5 MB, each group at once | About **300 MB** at the peak |

- The rules of the figure check were developed on the same eleven reports, so expect somewhat weaker results
  on others. On the last three, before they were used for that, 3 of about 86 right figures were flagged.
- Five requests are too few for a rate. The other 25 are not measured.
- The 512 MB check covers sign-ins and uploads. A workflow run inside 512 MB is not measured.
- No workflow has been run with a real model call yet. The tests of workflows replace the model, and the
  browser journey in CI uses workflows that do not call it.

## Quickstart

You need Python 3.11 or newer, Node.js 22 (22.22.2 or newer) and a free
[Groq API key](https://console.groq.com/keys). Local development uses SQLite and the disk, so there is
nothing else to install.

### Backend

```bash
git clone https://github.com/syed-waleed-ahmed/AI-Workflow-Assistant.git
cd AI-Workflow-Assistant/backend
python -m venv .venv
source .venv/bin/activate         # Windows (PowerShell): .venv\Scripts\Activate.ps1
pip install -r requirements.txt
cp .env.example .env              # then set GROQ_API_KEY in .env
alembic upgrade head
uvicorn app.main:app --reload --port 8000
```

The interactive API documentation is at <http://localhost:8000/docs>.

### Frontend

In a second terminal:

```bash
cd AI-Workflow-Assistant/frontend
npm install
cp .env.example .env.local
npm run dev
```

Open <http://localhost:3000>, create an account and load the sample dataset.

Workflows are off by default. To try them, set `WORKFLOWS_ENABLED=true` in `backend/.env` and restart the
backend. Connections also need a key: see [Switch workflows on](docs/deployment.md#switch-workflows-on).

### Command line

The same analysis without a database or an account, in `backend/`:

```bash
python -m app.cli --data ../data/sample_sales.csv \
  --task "Analyze regional sales performance and recommend actions." \
  --output report.md
```

`python -m app.cli --help` lists the other options, such as `--sheet` and `--json`.

## Demo and screenshots

Create an account on the [live app](https://ai-workflow-assistant-app.vercel.app) and try the sample dataset.
It runs on free tiers: after a quiet spell, the first request takes about a minute while the API wakes up.
A [silent video of 32 seconds](https://www.syedwaleedahmed.me/work/ai-workflow-assistant/#demo) goes from the
sheet and the question to the report and its checked figures:

[![Play the demo video of AI Workflow Assistant](docs/screenshots/demo-video.jpg)](https://www.syedwaleedahmed.me/work/ai-workflow-assistant/#demo)

| Live progress | Report | Dataset | Phone |
| --- | --- | --- | --- |
| ![The steps of an analysis while it runs](docs/screenshots/analysis-running.png) | ![The top of a report in the dark theme](docs/screenshots/report-dark.png) | ![A dataset with its profile and quality score](docs/screenshots/dataset.png) | ![A report on the screen of a phone](docs/screenshots/mobile-report.png) |

| Workflow builder | Run | Approval |
| --- | --- | --- |
| ![The steps of a workflow beside the settings of one of them](docs/screenshots/workflow-builder.png) | ![A finished run with the result of every step and its log](docs/screenshots/workflow-run.png) | ![A step that waits for approval, with its question](docs/screenshots/workflow-approval.png) |

The pictures of the analyst show a real run on the live site on 30 December 2026, version 1.3.1; see also the
[full report page](docs/screenshots/report.png). That version did not compare the rank of a change, so its
summary says "highest growth" of a region that another one outgrew ([changelog](CHANGELOG.md)). The pictures
of a workflow come from the browser journey in CI.

## Files and limits

| | Default | [`render.yaml`](render.yaml) (free server) |
| --- | --- | --- |
| Formats | `.csv`, `.tsv`, `.xlsx`, `.xls` | same |
| File size | 20 MB | 10 MB |
| Rows and columns | 250,000 and 200 | 150,000 and 200 |
| Datasets per account | 25, up to 100 MB stored | same |
| Analyses per account | 10 in 24 hours, one at a time | same |
| Set-ups per account | 20 | same |
| Requests to the assistant per account | 20 in 24 hours, one at a time | same |
| Model requests, all accounts together | 100 in 24 hours | same |

The notation of numbers and dates is decided for a whole column. When the file leaves it open, an import note
shows how it was read and asks you to check: see [How a file is read](docs/api.md#how-a-file-is-read).
Formulas and macros are never executed. [Configuration](docs/configuration.md) lists every limit.

## Documentation

| Page | What it covers |
| --- | --- |
| [Architecture](docs/architecture.md) | Components, data model, the agent, the figure check, background jobs |
| [Workflows](docs/workflows.md) | Steps, versions, runs, triggers, connections and the assistant |
| [API](docs/api.md) | Authentication, every route, errors, limits, downloads |
| [Configuration](docs/configuration.md) | Every setting with its default and effect |
| [Deployment](docs/deployment.md) | Your own copy on free tiers, their limits, and how to move off them |
| [Development](docs/development.md) | Repository layout, checks, tests, measurements, conventions |
| [Threat model](docs/threat-model.md) | What is untrusted, the controls, and what they leave open |

## Limitations

- **Free tiers are slow and small.** On Groq's free tier an analysis takes about a minute, and the whole
  deployment can run roughly a dozen a day. When the shared allowance is used up, the app says from when a new
  analysis can start.
- **The free server sleeps** after 15 minutes without traffic, and nothing inside it can wake it. A schedule
  that falls into the sleep starts one run when the server next wakes up, and the run says how late it is.
- **The figure check does not judge conclusions.** It skips recommendations, limitations and numbers written as
  words, reads ranks in known wordings only, and misses about a third of the right figures given for the wrong
  measure. Each claim links to its evidence, so you can check it.
- **Some files do not say how they are written.** `05/03/2026` can be March or May, and `1.250` can be 1250 or
  1.25. A point in a comma-separated file is read as the decimal mark, without a note.
- **A set-up guides the analyst and no more.** It cannot choose the model or raise a limit, and the analyst
  keeps no notes between analyses. How closely the model follows the instructions is not measured.
- **A proposal of the assistant can be valid and still not be what you asked for.** Read its steps, not only
  the message above them. The assistant does not explain a failed run.
- **One dataset per analysis.** Datasets cannot be joined, and there is no saved cleaning step or dataset
  version.
- **Workflows have no loops and run no code.** A webhook starts a run and hands it nothing. See
  [what is not verified](docs/workflows.md#what-is-not-verified) and
  [not built](docs/workflows.md#what-is-not-built).
- **No password reset or email verification,** because there is no email provider.

## Contributing

Bug reports, documentation fixes and code are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) has the setup, the
checks and the rules for a pull request. Questions go to the
[issues](https://github.com/syed-waleed-ahmed/AI-Workflow-Assistant/issues). Everyone who takes part follows
the [code of conduct](CODE_OF_CONDUCT.md).

## Security

Report a vulnerability in private, as [SECURITY.md](SECURITY.md) describes, and not in a public issue.
The [threat model](docs/threat-model.md) lists the controls and what is sent to the model provider, Groq:
column names, statistics, example values, your question and computed results. Single rows are sent when a
question asks for specific records. The raw file never is.

## License

[MIT](LICENSE)
