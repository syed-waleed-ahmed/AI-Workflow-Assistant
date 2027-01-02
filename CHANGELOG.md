# Changelog

This file lists the notable changes of each version. It follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [2.4.1] - 2027-01-02

### Changed

- The documentation is rewritten. The [API](docs/api.md), the [configuration](docs/configuration.md),
  [workflows](docs/workflows.md), [development](docs/development.md) and the
  [threat model](docs/threat-model.md) have pages of their own, and there is an [index](docs/README.md).
- TypeScript 6 for the frontend, and FastAPI 0.170.2 for the backend.

## [2.4.0] - 2026-12-31

### Added

- An assistant in the workflow builder. You say what a workflow should do, and it proposes steps to add,
  change and remove. The draft changes only when you take the proposal. Each proposal is validated and
  tried on saved data first.
- The assistant never sets the address of a file, a query, a connection or a set-up, and it is sent no
  rows of data.
- `ASSISTANT_ENABLED`, `DAILY_ASSISTANT_LIMIT` (20 requests of an account in 24 hours) and
  `ASSISTANT_TIMEOUT_SECONDS` (150).
- Routes under `/api/v1/workflows/{id}/assistant`, and a migration with two tables.
- A warning when a step runs whatever the condition before it decides.
- `python -m scripts.check_assistant` measures the proposals. 5 of its 30 requests are recorded, from
  `openai/gpt-oss-120b`: four proposals that work and have what was asked, and one answer to a question.

## [2.3.0] - 2026-12-31

### Added

- The builder lists the published versions of a workflow, compares one with the draft, and can bring it
  back as the draft.
- Before a set-up is deleted, the app names the workflows that use it (`GET /api/v1/setups/{id}/uses`).

## [2.2.0] - 2026-12-31

### Added

- Set-ups for the analyst: saved instructions of up to 1,200 characters, a choice of tools and lower
  limits. An account can have 20.
- An analysis keeps a copy of its set-up. The report names it and shows its instructions.
- The analyse step of a workflow can use a set-up.
- Routes under `/api/v1/setups`, the field `setup_id` in `POST /api/v1/analyses`, `setup_name` in an
  analysis and `setup` in a report. A migration adds a table and two columns.

## [2.1.0] - 2026-12-31

### Added

- A usage page for the last 7, 30 or 90 days: analyses, workflow runs, requests to the model and tokens,
  with a CSV download. The routes are `GET /api/v1/users/me/usage/history` and `/export` below it.
- An estimate of the model cost, when the operator sets the three `MODEL_PRICE_…` settings.
- A canvas in the builder that shows the steps as boxes and lines.
- A diagram on the page of a run.
- Before a connection is deleted, the app names the workflows that use it
  (`GET /api/v1/connections/{id}/uses`).
- The connections page says at once when the server has no `CREDENTIALS_KEYS`. `GET /api/v1/auth/me` has
  `connections_ready`.

### Fixed

- A new run lists its steps in the order in which they run.
- A button keeps the keyboard focus while its action runs.

## [2.0.0] - 2026-12-31

### Added

- Workflows, switched on with `WORKFLOWS_ENABLED`. There are seven kinds of step: get data, transform,
  compute, analyse, condition, approval and deliver. Only the analyse step calls the model.
- A builder with undo, automatic saving, tests with real data that send nothing, and a list of every
  problem before publishing.
- Published versions that never change. A run keeps the version it started with.
- Runs that can be cancelled, and tried again from the failed step. A message is sent once; when it is
  not certain whether it arrived, the run asks.
- Approvals, and a page with those that wait.
- Connections to websites with files, PostgreSQL, Slack, webhooks and email, encrypted with
  `CREDENTIALS_KEYS`. The server connects to public addresses only.
- Triggers: a schedule, a webhook with signed requests, and the upload of a dataset with a certain name.
- Six templates that run on the sample dataset.
- A time series can leave out a first or last period that the data covers only in part.
- Routes under `/api/v1/workflows`, `/runs`, `/approvals`, `/connections`, `/triggers` and `/hooks`.
- `GET /ready` reports `credentials_keys` while workflows are on.

## [1.3.3] - 2026-12-31

### Added

- `python -m scripts.check_rank_wordings` reads 1,118 written sentences about ranks. Of 742 right
  sentences, version 1.3.2 flagged 135 and this version flags 22. Of 348 with a wrong rank, 1.3.2 passed
  176 and this version passes 18.

### Fixed

- The figure check did not compare the rank of a change, such as "the highest growth", with the other
  groups or periods.
- A wrong rank passed in "the largest region by revenue", when the rank stood behind its figure, and
  where two groups had been compared with each other.
- Right figures were flagged when the sentence did not give them the first rank, such as
  "second-highest", "among the smaller regions" or "to date".
- Right figures were flagged or left unchecked in sentences about a column of losses, a range of changes,
  two groups with their figures in brackets, "growth came to" and "the runner-up at".

## [1.3.2] - 2026-12-31

### Fixed

- A week or month that had only begun was reported as unusual. Such a period is left out, and a note
  names it.
- A product that was last sold in a complete month was said to have an unfinished last period.
- A comma-separated file with decimal commas in quotes read `1.250` as 1.25. It is 1250.
- The import note that asks you to check a notation was missing for some columns with a decimal point.

## [1.3.1] - 2026-12-30

### Changed

- New colours in the app, the charts and the PDF export. Green marks only a checked figure or a success.

## [1.3.0] - 2026-12-30

**To upgrade:** set `DAILY_MODEL_CALL_LIMIT` if the Groq account is shared with other projects or allows
more than 100 requests a day. Reports of earlier versions are shown without marks. Ask the question again
for a report with the new check.

### Added

- `DAILY_MODEL_CALL_LIMIT`. The site stops accepting analyses before the shared daily allowance of the
  model runs out, and says when the next one can start.
- `python -m scripts.check_verification` plants mistakes in eleven reports and measures how many are
  found.

### Changed

- The figure check compares each figure with the result it cites: value, unit, precision, group, period,
  measure, direction and rank. Earlier versions accepted any number that occurred in the results.
- Key metrics are copied from the computed results by the server.
- A figure is checked, not checked or a mismatch, each with a reason, in the app, the exports and the API
  (`verification.figures`, and `check` of a key metric).

### Fixed

- Two questions sent at the same moment could both start, past the limits.
- An analysis with a long model call could run twice. An analysis that is interrupted by a deploy starts
  again at once.
- Columns named `rows`, `period`, `rate_pct` and similar made four tools fail or replaced the names of
  groups.
- A NUL character in a question or a file caused an error on PostgreSQL.
- "Analyse" for a second dataset kept the first one selected.
- A failed refresh replaced the page with an error and lost the text being typed.
- Choosing a suggested question deleted the text in the box.
- Somebody who had opened another page was moved away when an upload or a request finished.
- Progress, keyboard focus and scroll position on the page of an analysis, also for screen readers.
- The log did not contain the number of tokens used.
- Years and ids were shown as "2,024", and tables in the PDF export had a coloured background.

### Security

- A small file with tens of thousands of columns kept the server busy for half a minute. It is refused
  before it is parsed.
- A request body without a declared length was read completely, even without signing in. Reading stops at
  the limit.
- Many sign-ins or uploads at once could use up the memory. They wait for each other.

## [1.2.7] - 2026-12-25

### Fixed

- A rate per group lost the names of the groups when the column is called `group`.
- Reports counted single figures with the wrong word.

## [1.2.6] - 2026-12-25

**To upgrade:** upload affected files again and repeat their analyses. Stored datasets and reports keep
their values.

### Fixed

- Files with extra separators at the end of the rows lost their first column, and every value moved one
  column to the left. Empty extra values are ignored, and other extra values are refused with a reason.
- Months such as `Jan-23` were read as a day in the year 1.
- Accented letters were wrong in files saved by Excel on Windows. In a test with 1,219 small tables in 31
  languages, 996 have the right letters, compared with 411 before.

## [1.2.5] - 2026-12-24

**To upgrade:** run affected analyses again. This concerns date filters on columns with times, and growth
of groups that have periods without rows.

### Fixed

- A filter up to `2025-03-31` left out that day when the column has times. A date means the whole day,
  and `2025-03` the whole month.
- A product that stopped selling could be reported as growing. Periods without rows count as zero for
  sums and counts.
- Growth per period ignored the periods without data in between.
- Data with one row per month was called incomplete.
- Numbers below 0.00005 were shown as 0.
- Column names longer than 60 characters could not be told apart.
- "Latest order per customer" failed.
- A filter value that does not occur is named in the result.
- The PDF export cut line charts after 40 points, and the Excel export failed on a control character.
- Renaming a dataset to a name with a slash kept only the last part.

### Security

- Names of groups get the same clean-up as cell values before they reach the prompt.

## [1.2.4] - 2026-12-24

**To upgrade:** upload affected files again. This concerns files with decimal commas, or with the day
before the month.

### Added

- `python -m scripts.check_accuracy` compares 51 figures in each of ten notations with answers computed
  in plain Python. All 510 match; in version 1.2.3, 248 did.

### Fixed

- Decimal commas and day-first dates were read wrongly without a warning. The notation is decided for a
  whole column, and an import note asks you to check it when nothing in the file settles it.
- Dates such as `05.03.2026` stayed text.
- A number too large for 64 bits turned negative, and a list such as `1,2,3` was read as the number 123.

## [1.2.3] - 2026-12-23

### Fixed

- The frontend names the Node.js versions it supports: 22.22.2 or newer, 24.15 or newer, and 26 or newer.
- The documentation states Groq's free limit of 100 requests a day for each model, read on 2026-12-22.

## [1.2.2] - 2026-12-22

### Changed

- Current dependencies, among them FastAPI 0.168.4, LangGraph 1.3.5 and Next.js 16.5.3. The tests of the
  frontend need Node.js 22.22.2 or newer.
- New screenshots, and a video of the app.

## [1.2.1] - 2026-12-22

### Changed

- The diagrams in the documentation are drawn in Mermaid, and the screenshots show the current interface.

### Security

- The dependency audit accepts one advisory without a fixed release, GHSA-rr9w-vmjp-9cg9 in Pillow. The
  backend does not call the affected code.

## [1.2.0] - 2026-12-21

### Changed

- A new design in the style of an auditor's ledger, in a light and a dark theme.
- A figure in a report and the computation behind it carry the same mark.

### Removed

- The `motion` animation library.

## [1.1.1] - 2026-12-14

### Added

- A code of conduct, templates for issues and pull requests, and a report of the test coverage.

### Changed

- Sentry 3, and other updates of dependencies.

### Security

- Error reports leave out dataset contents, prompts and replies, and every header with the address of a
  visitor.
- Updates of `cross-spawn` to 7.1.2 and `minimatch` to 11.0.10.
- Every action in CI is pinned to a commit.

## [1.1.0] - 2026-11-26

### Added

- A command menu that jumps between pages, datasets and analyses.

### Changed

- Reports are listed with their analyses and can be exported there. `/app/reports` leads to
  `/app/analyses`.
- A new look of the app.
- The pages on architecture and deployment are in `docs/`.

## [1.0.0] - 2026-11-14

The command line demo became a web application for several users.

### Added

- Upload of CSV, TSV, XLSX and XLS files. Each file is validated, typed, profiled and stored privately.
- Questions in plain language. An agent plans the analysis, runs pandas tools and writes a structured
  report.
- A check of the figures in a report against the computations behind them, with links to the evidence.
- Export as Markdown, PDF, Excel and CSV.
- Accounts, follow-up questions, a light and a dark theme, and layouts for phones.

[Unreleased]: https://github.com/syed-waleed-ahmed/AI-Workflow-Assistant/compare/v2.4.1...HEAD
[2.4.1]: https://github.com/syed-waleed-ahmed/AI-Workflow-Assistant/compare/v2.4.0...v2.4.1
[2.4.0]: https://github.com/syed-waleed-ahmed/AI-Workflow-Assistant/compare/v2.3.0...v2.4.0
[2.3.0]: https://github.com/syed-waleed-ahmed/AI-Workflow-Assistant/compare/v2.2.0...v2.3.0
[2.2.0]: https://github.com/syed-waleed-ahmed/AI-Workflow-Assistant/compare/v2.1.0...v2.2.0
[2.1.0]: https://github.com/syed-waleed-ahmed/AI-Workflow-Assistant/compare/v2.0.0...v2.1.0
[2.0.0]: https://github.com/syed-waleed-ahmed/AI-Workflow-Assistant/compare/v1.3.3...v2.0.0
[1.3.3]: https://github.com/syed-waleed-ahmed/AI-Workflow-Assistant/compare/v1.3.2...v1.3.3
[1.3.2]: https://github.com/syed-waleed-ahmed/AI-Workflow-Assistant/compare/v1.3.1...v1.3.2
[1.3.1]: https://github.com/syed-waleed-ahmed/AI-Workflow-Assistant/compare/v1.3.0...v1.3.1
[1.3.0]: https://github.com/syed-waleed-ahmed/AI-Workflow-Assistant/compare/v1.2.7...v1.3.0
[1.2.7]: https://github.com/syed-waleed-ahmed/AI-Workflow-Assistant/compare/v1.2.6...v1.2.7
[1.2.6]: https://github.com/syed-waleed-ahmed/AI-Workflow-Assistant/compare/v1.2.5...v1.2.6
[1.2.5]: https://github.com/syed-waleed-ahmed/AI-Workflow-Assistant/compare/v1.2.4...v1.2.5
[1.2.4]: https://github.com/syed-waleed-ahmed/AI-Workflow-Assistant/compare/v1.2.3...v1.2.4
[1.2.3]: https://github.com/syed-waleed-ahmed/AI-Workflow-Assistant/compare/v1.2.2...v1.2.3
[1.2.2]: https://github.com/syed-waleed-ahmed/AI-Workflow-Assistant/compare/v1.2.1...v1.2.2
[1.2.1]: https://github.com/syed-waleed-ahmed/AI-Workflow-Assistant/compare/v1.2.0...v1.2.1
[1.2.0]: https://github.com/syed-waleed-ahmed/AI-Workflow-Assistant/compare/v1.1.1...v1.2.0
[1.1.1]: https://github.com/syed-waleed-ahmed/AI-Workflow-Assistant/compare/v1.1.0...v1.1.1
[1.1.0]: https://github.com/syed-waleed-ahmed/AI-Workflow-Assistant/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/syed-waleed-ahmed/AI-Workflow-Assistant/releases/tag/v1.0.0
