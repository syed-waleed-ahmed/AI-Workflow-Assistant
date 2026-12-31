# Changelog

All notable changes to this project are documented here. The format is based on
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [2.4.0] - 2026-12-31

### Added

- **An assistant in the builder.** A panel in which you say what a workflow should do. It answers with a proposal: the steps it would add, change and remove, shown against the draft. Nothing changes until you take the proposal, and Undo takes that back. The server validates a proposal like any draft and tries its steps on your saved data before you see it, sends what the edits caused back to the model at most twice, and lists what is still wrong. The address of a file, a query, a connection and a set-up never come from the model, and a dataset can only be one it was shown. The model is sent the request, the draft without those four settings, the names of your tables and columns and what the trial found, and no rows of data. Routes under `/api/v1/workflows/{id}/assistant`. It exists while workflows are on, and `ASSISTANT_ENABLED=false` leaves it out. Its tests use prepared replies in place of the model.
- **Limits for the assistant.** One request of an account at a time and 20 in 24 hours (`DAILY_ASSISTANT_LIMIT`), which clearing the conversation does not free. One request can use up to three of the site's model requests and holds them while it waits. `ASSISTANT_TIMEOUT_SECONDS` (150) bounds one request. A migration adds the tables `assistant_messages` and `assistant_asks`.
- **A warning for a condition without effect.** A step runs as soon as one of the steps it waits for leads to it. A step that waits for a branch of a condition and also for a step that always runs therefore runs whatever the condition decides. The builder now says so at the step. It is a warning, so a workflow that has this can still be published. In a proposal of the assistant it counts as a problem and goes back to the model.
- **A measurement of the assistant.** `python -m scripts.check_assistant` holds thirty written requests for drafts on the sample sales. It sends recorded replies of the real model through the code of the app and counts the proposals that are valid, connected and pass the trial on the data, and apart from that the ones that have what the request names. Five requests are recorded from `openai/gpt-oss-120b`: four proposals that work and have what was asked, and an answer to a question, each after one request to the model. The other 25 are not measured. In a first round one of the proposals said that a new condition leads to an approval, and it did not; the model's text now states how a step with several needs runs, and all five were recorded again.

## [2.3.0] - 2026-12-31

### Added

- **The published versions of a workflow in the builder.** A dialog lists the versions and shows the steps of one in the order in which they run. It says how the draft differs from that version: which steps are different, which the draft no longer has, and which only the draft has. A version can be brought back as the draft, as one change that Undo takes back. Runs go on with the published version until the draft is published again, which stores a new version.
- **The workflows that name a set-up, before it is deleted.** The question that deletes a set-up lists the workflows with a step that names it, and says for each whether that is the published version, the draft or both (`GET /api/v1/setups/{id}/uses`). On a server without workflows it does not ask.

## [2.2.0] - 2026-12-31

### Added

- **Set-ups for the analyst.** A set-up holds what would otherwise be repeated in every question: instructions of up to 1,200 characters (what a term means, what to look at, who the report is for), a choice of the tools the analyst may use, and lower limits for its rounds of computations and for the computations of an analysis. It is chosen when an analysis is started, and the choice can stand in the link (`/app/analyses/new?dataset=…&setup=…`). An analysis keeps a copy of its set-up, so a follow-up question uses the same one after the set-up was changed or deleted. The report names the set-up and shows what it told the analyst, in the app and in the Markdown and PDF files. An account can have 20 set-ups.
- The step of a workflow in which the analyst answers a question can name a set-up. It is read when the step runs. A workflow is not published with a set-up that no longer exists, and a step whose set-up is deleted afterwards fails and says what to do.
- A set-up narrows and guides, and no more: it cannot raise a limit of the server, a tool it leaves out is refused when the model asks for it, and figures are computed and checked as without one. Its instructions are sent to the model with the question, as text of the person. The fixed instructions of the server are the same for every analysis.
- New API routes: `GET` / `POST /api/v1/setups`, `GET /setups/options` and `GET` / `PUT` / `DELETE /setups/{id}`. `POST /analyses` takes `setup_id`, an analysis has `setup_name`, a report has `setup`, and the settings of an analyse step have `setup_id`. A migration adds the table `analyst_setups` and two columns to `analyses`.

## [2.1.0] - 2026-12-31

### Added

- **A usage page.** What an account did in the last 7, 30 or 90 days: analyses by how they ended, workflow runs, and requests to the AI model with the tokens sent, taken from the cache and written. With workflows on, it also lists the runs of each workflow and the steps of each kind with their typical time. Everything is counted from stored rows: a period without activity shows no zeros, and the page says when older runs may no longer be counted. The days can be downloaded as a CSV file. The routes are `GET /api/v1/users/me/usage/history` and `/users/me/usage/history/export`.
- An estimate of what the requests to the model cost, shown on the usage page when the operator sets `MODEL_PRICE_INPUT_PER_MILLION`, `MODEL_PRICE_CACHED_INPUT_PER_MILLION` and `MODEL_PRICE_OUTPUT_PER_MILLION`. Without all three there is no estimate.
- **A canvas in the builder.** On a wide screen the steps of a workflow can be shown as boxes with lines between them instead of a list. A line means "runs after": it is drawn by dragging from the dot under a step to another step, a condition has one dot for yes and one for no, and a chosen line can be removed. A line that would close a circle cannot be drawn. The boxes place themselves from the connections, so there is nothing to arrange and no layout is stored. The list stays the view for the keyboard and for a narrow screen, and the browser remembers which view was chosen.
- **A diagram on the page of a run.** On a wide screen a diagram can stand beside the list of steps: which step ran after which, how each of them went, and the steps that were left out, drawn dashed. Choosing a box goes to that step in the list.
- The question before a connection is deleted names the workflows that have a step with it, and says for each whether that is the published version, which runs use, or only the draft. It says so too when no workflow uses the connection. The route is `GET /api/v1/connections/{id}/uses`.
- On a server without `CREDENTIALS_KEYS`, the connections page says so as soon as it opens. Before, a person learned it only when a filled-in form was refused. `GET /api/v1/auth/me` has `connections_ready` for this.

### Fixed

- A run lists its steps in the order in which they run, with the numbers that the builder gives them. Before, a run listed them in the order in which they had been added, so a step that was connected behind a later one stood above the step it waits for. Runs that exist keep their order.
- A button keeps the keyboard focus while its action runs. Before, it was switched off for that time, and whoever had pressed it from the keyboard lost their place on the page. A busy button still does nothing when it is pressed again, and does not send its form a second time.

## [2.0.0] - 2026-12-31

### Added: workflows

Switched on with `WORKFLOWS_ENABLED`. While it is off, nothing below exists for a visitor, and the analyst works as before.

- **Workflows of seven kinds of step**: get data, transform, compute, analyse, condition, approval and deliver. Only the analyse step calls the model. A condition can ask whether every figure of an analysis was checked, so a report with a mismatch is not sent on.
- **A builder** in the browser: the steps in their order, the settings of one beside the list, undo and redo, saving by itself, and every problem named at its field before publishing. A test runs the draft with real data and sends nothing.
- **Versions.** Publishing stores a version that never changes, and a run keeps the version it started with.
- **Runs** with live steps, cancelling, and a new try from the failed step. A step that fails for a reason that may pass is tried up to three times. A message is sent once: when nobody knows whether it arrived, the run stops and asks.
- **Approvals**: a step waits until its owner approves or rejects, and a page lists what is waiting.
- **Connections** to a website with files, a PostgreSQL database, a Slack channel, a webhook and email, stored encrypted with `CREDENTIALS_KEYS`. The server connects to public addresses only.
- **Triggers**: a schedule on the clocks of a time zone, a webhook that takes signed requests, and the upload of a dataset with a certain name. They are set up in the builder. A trigger whose last five runs failed switches itself off.
- **Templates**: six workflows to start from, chosen when a workflow is created. Each runs on the sample dataset as it is and names what is left to set before it can be published. A test needs no connection for a message, because it sends nothing.
- A time series can leave out a first or last period that the data covers only in part, so a condition on the last change compares whole periods. A later step can read the last row of a table that is longer than what a result keeps.
- New API routes under `/api/v1/workflows`, `/runs`, `/approvals`, `/connections`, `/triggers` and `/hooks`. The routes of the analyst are unchanged.
- `GET /ready` also reports `credentials_keys` while workflows are on: `ok`, `not_configured` when there is no key, or `failed` when an entry is not a key.

## [1.3.3] - 2026-12-31

### Fixed

- **"The highest growth" was not compared with the other groups.** A word for a change between the rank and the figure switched the comparison off, so "North America posted the highest growth (68.61%)" passed although APAC had grown by 74.21%. The rank of a change is now judged like the rank of a value, also in "the fastest-growing region", "grew the most", "growth was strongest in Europe", "a 74% increase, the largest of any region" and in a key metric labelled "Highest growth". It is compared with the same figure of the other groups or periods: an amount with the amounts, a percentage with the percentages, and the change of one month with the changes of the other months.
- **"The largest region by revenue (3,305)"** passed for a region that is not the largest.
- **A rank behind its figure was not read** where the time of the figure stands between the two, as in "revenue reached 1,300 in June 2025, the highest monthly figure", or where the figure leads the sentence, as in "at 3.05%, East posted the highest growth". Both passed for a figure that is not the highest.
- **Right figures were flagged where the sentence does not give them the first rank**: "second-highest", "not the highest", "nearly the highest", "among the highest", "at least"; a comparison within some of the groups, such as "among the smaller regions", "excluding North" and "the highest total after North", or within some of the time, such as "the highest revenue to date"; a figure of another thing after the rank, such as "has the highest total, with a mean unit price of 250.22"; "the most negative change"; and "East, the largest region, made 3,305", which does not say by what the region is the largest. The rank is left out of the comparison there.
- **A wrong rank passed where two groups had been compared with each other.** With "South against North" among the results, "South has the highest mean (412.5)" agreed with the mean of South in that comparison, where it had no rival. The two sides of a comparison are now ranked against each other.
- **A loss was taken for a decrease** where the file has a column of losses, so "a loss of 500" and "the highest loss (900)" were flagged.
- **Two figures in brackets after the two groups they belong to**, as in "East made more than South (3,305 against 1,650)": the first figure was compared with the second group.
- **A range of changes**, "monthly changes ranged from -8% to 15.38%", was flagged as a value that was reached. "Dipped" and "slump" are read as a decrease.
- **"Growth came to 50%" and "the runner-up at 3,305"**: the first was read as a level that the growth had reached and the second as a rise, so right figures were flagged or left unchecked.

### Added

- **A set of 1,118 sentences about ranks**, `backend/tests/data/rank_wordings.json`, written by hand to break the rules. Each says which figure the check has to flag, if any, and a test fails when a change of the rules reads one of them differently. `python -m scripts.check_rank_wordings` counts them. Of the 742 sentences that are right for their data, version 1.3.2 flagged 135 and this version flags 22. Of the 348 that give a wrong rank, 1.3.2 let 176 pass and this version lets 18 pass. The other 28 are right on one reading only.

### Changed

- The measurement of the figure check plants one more wrong rank, 47 instead of 46, and all are flagged. Its other results are the same. `SECURITY.md` lists which wordings of a rank are read and which are not, and that small whole numbers and numbers from the question are never reported as a mismatch.

## [1.3.2] - 2026-12-31

### Fixed

- **A week or month that had only begun was reported as unusual.** The search for unusual periods judged the first and the last period like all others. The sample sales end on a Monday, so their last week, one day long, was reported as 86% below the usual level, without a note. A first or last period that the data covers only in part is now left out of the judging, and a note names it. A fifth of a period may be missing, as before.
- **A group that stops early was said to have an unfinished last period.** What a period covers is now read from the dates of all rows that the conditions on the date itself leave. A product that was last sold in April has a whole April: it is judged, and the time series no longer says that its value understates a full period.
- The summary of that search says "1 anomalous week", not "1 anomalous weeks".
- **A comma-separated file with decimal commas in quotes** read `1.250` beside `"12,50"` as 1.25. It is 1250, as in the same file with semicolons.
- **The import note that asks you to check a notation** was missing when a column was read with a decimal point and nothing in the file showed that this is right, such as `1.250` in a tab-separated file or `"1,250"` in quotes.

## [1.3.1] - 2026-12-30

### Changed

- New colours. Buttons, links and evidence references are mulberry. Green now only marks a checked figure or a success; before, everything was the same green. Charts and the PDF export use the same palette, in the light and the dark theme.

## [1.3.0] - 2026-12-30

The check of the figures in a report was too easy to pass: it accepted any number that occurred anywhere in the results. It now compares each figure with the result it cites. This release also fixes ways to overload the server, and cases where the website lost work or showed the wrong thing.

### Changed: how figures are checked

- **Key metrics are copied from the computed results** by the server. The model only points to the cell.
- **Figures in the text must fit their sentence**: value, unit, precision, group, period, measure, direction and rank. Before, half of all invented whole percentages passed, and so did "grew" for a decline.
- **Three results instead of two**: checked, not checked and mismatch, each with a reason. The report, the website and all exports show them. The API has them in `verification.figures` and in `check` of each key metric.
- `python -m scripts.check_verification` plants mistakes in eleven real reports and measures how many are noticed. The results and the known gaps are in the README.

### Fixed: server

- A 0.2 MB file with 60,000 columns kept the server busy for half a minute. It is now refused before it is parsed.
- Request bodies without a declared length were read completely, even without signing in. Reading now stops at the limit.
- Many sign-ins or uploads at once could use up the memory. They now wait for each other, and the memory of a finished upload is given back. CI tests this with 512 MB.
- Two questions sent at the same moment could both start, past the limit of one at a time and of ten a day.
- An analysis with a long model call could be taken for dead and run twice. An analysis that is running during a deploy now starts again at once instead of after four minutes.
- The site stops accepting analyses before the shared daily allowance of the AI model runs out in the middle of one, and says when the next one can start (`DAILY_MODEL_CALL_LIMIT`).
- Columns named `rows`, `numerator`, `earlier`, `period`, `rate_pct` and similar made four tools fail, or replaced the group names with numbers.
- A NUL character in a question or a file caused an error on PostgreSQL.
- The logs never contained the number of tokens used.
- Tables in the PDF export had the colour of the last chart as their background.

### Fixed: website

- "Analyse" for a second dataset kept the first one selected, so the question ran on the wrong file.
- A failed refresh replaced the page with an error and lost the text being typed. The page now stays, with a notice.
- When the progress of an analysis could not be loaded, the page said "waiting for a worker" for ever.
- Someone who had moved on was thrown to another page when an upload or a request finished.
- Choosing a suggested question deleted the draft in the box, and "Cancel" in "Delete account" kept the password.
- A conversation opened at its end instead of at the top.
- Screen readers got no progress, and the keyboard focus was lost after sending a question.
- Years and ids were shown as "2,024".
- On a phone, a long analysis title made the dashboard wider than the screen.
- The website and the PDF export said that every figure in a report is computed. They now say what is true: the results are computed, and the figures in the text are compared with them.

### What to do

- **Set `DAILY_MODEL_CALL_LIMIT`** if the Groq account is shared with other projects, or has a higher limit than 100 requests a day.
- Reports from before this release keep their figures and are shown without marks, because they were only compared the old way. Ask the question again for a report with the new check.

## [1.2.7] - 2026-12-25

### Fixed

- A rate per group, such as the conversion rate per team, lost the names of the groups in its table when the column itself is called `group`.
- Reports counted single figures with the wrong word, as in "1 of 7 figure" on the website and "1 figures were checked" in the Markdown and PDF exports.

## [1.2.6] - 2026-12-25

Three kinds of CSV files were imported with wrong data and no warning. They are now read correctly or refused with a reason.

### Fixed: wrong data after an upload

- **Extra separators at the end of the rows** (#51). The first column disappeared and every value moved one column to the left. Empty extra values are now ignored. If they are not empty, as with an unquoted `12,50` in a comma-separated file, the upload is refused and the message says what to do.
- **Months such as `Jan-23`** (#52), as Excel writes them. They were read as a day in the year 1, so January 2023 and January 2024 were added together. They are now January 2023 and January 2024, and an import note shows an example. Labels without a year, such as `January` or `10:30`, stay text.
- **Accented letters in files saved by Excel on Windows** (#53). "España" became "Espańa", and a filter for the correct name found nothing. The encoding is now chosen by whether the words of the file are possible. In a test with 1,219 small tables in 31 languages, 996 had the right letters, compared with 411 before.

### What to do

- **Upload affected files again** and repeat their analyses. Datasets and reports from before this release keep their values. The preview on the dataset page shows whether a file is affected.

## [1.2.5] - 2026-12-24

Several questions got a wrong figure or no answer. They are now answered correctly.

### Fixed: wrong figures

- A filter up to `2025-03-31` compared with midnight and dropped that whole day when the column has times. A date now means the whole day and `2025-03` the whole month, in filters and when two periods are compared (#48).
- A product that stopped selling was compared from its own first month to its own last month, and could be reported as growing. Periods without rows now count as zero for sums and counts. For an average, the summary says that there is no data.
- Growth per period ignored the periods without data in between.
- Data with one row per month, dated the first of the month, was called incomplete.
- Numbers below 0.00005 were shown as 0 in reports, exports and on the website.

### Fixed: questions that failed

- Column names longer than 60 characters, as in survey files, looked the same to the model or could not be used. Every column now has its own label.
- "Latest order per customer" failed because the tool tried to draw a chart of dates.
- A filter value that does not occur, such as a misspelt country, is now named in the result.

### Fixed: exports and names

- The PDF cut line charts after 40 points without saying so. Lines are now complete, and bar charts say how many bars are shown.
- The Excel export failed when the data contained a control character.
- Renaming a dataset to `Sales 2024/2025` saved it as `2025`. It is now `Sales 2024_2025`.
- Group names now get the same clean-up as cell values before they reach the prompt.

### What to do

- **Run affected analyses again.** Reports written before this release keep their figures. This concerns date filters on columns with times, and growth of products or groups that have months without rows.
- A filter with an explicit time, such as `2025-03-31T00:00:00`, is still taken exactly.

## [1.2.4] - 2026-12-24

Files written with decimal commas or day-first dates are now read correctly.

### Fixed

- `12,50` was read as 1250, `1.250` in a semicolon-separated file as 1.25, and `05/03/2026` as 3 May even when other rows of the column could only be day first. No warning was shown, and the report's number check could not notice, because it compares the report with the computed values. The notation is now decided for a whole column, then from the other columns of the file (#46).
- Dates such as `05.03.2026` are read as dates. They stayed text before.
- When nothing in the file settles the notation, the import note on the dataset page shows an example of the reading and asks you to check it. A column that mixes notations stays text.
- A number too large for 64 bits no longer turns negative, and a list such as `1,2,3` is no longer read as the number 123.

### Added

- `python -m scripts.check_accuracy` writes the bundled 2,400 orders in ten notations and compares 51 figures per notation with answers computed in plain Python. All 510 match; in 1.2.3, 248 did. It does not measure which tool the model picks for a question, or its wording.

### What to do

- **Upload affected files again.** Datasets uploaded before this release keep the values they were stored with. This concerns files with decimal commas or with the day before the month.
- A semicolon-separated file in which every number has exactly three digits after a point, and no other column settles the notation, is now read with points for thousands (`1.250` is 1250). Check the import note.

## [1.2.3] - 2026-12-23

A maintenance release. The app's behaviour is unchanged.

### Fixed

- The frontend's `engines` field names the Node.js versions its tools support: 22.22.2 or newer in version 22, 24.15 or newer in version 24, and 26 or newer (#44). On any other version, npm now warns at installation.

### Documentation

- The docs state Groq's current free limits, read on 2026-12-22: 100 requests per day and model instead of 1,000. The estimate of 12 to 15 analyses a day stays (#42).
- `SECURITY.md` gives the right number of routes the isolation tests cover, 14, and `frontend/README.md` lists the `PROXY_SHARED_SECRET` variable (#43).

## [1.2.2] - 2026-12-22

A maintenance release: current dependencies on both sides. The analysis engine, its tools and the API's behaviour are unchanged.

### Changed

- The backend moves to FastAPI 0.168.4, uvicorn 0.58.0, pyarrow 27.0.0, LangGraph 1.3.5 and Sentry 3.1.0, and the frontend to Next.js 16.5.3, ESLint 10 and current UI packages (#39). A full journey through the app passed on them: 39 checks, no console errors.
- The frontend's test tools need Node.js 22.22.2 or newer, which the README now says (#40).
- The README's screenshots are at double density (#38), and it links to a [silent video of 39 seconds](https://www.syedwaleedahmed.me/work/ai-workflow-assistant/#demo) of the app (#41).

### CI

- Each job has a time limit, and the checks also run once a week (#36, #37).

## [1.2.1] - 2026-12-22

Documentation and CI only. The analysis engine, its tools and the API's behaviour are unchanged.

### Changed

- The diagrams in the README and `docs/architecture.md` are drawn in Mermaid, so GitHub renders them (#32).
- The README's seven screenshots were retaken on the live site in the redesigned interface, and the README counts 138 frontend tests (#33).
- The dependency audit accepts one advisory without a fixed release, Pillow's `ImageMath` (GHSA-rr9w-vmjp-9cg9), which the backend never calls. `SECURITY.md` records why, and every other advisory still fails CI (#34).

## [1.2.0] - 2026-12-21

A redesigned interface. The analysis engine, its tools and the API's behaviour are unchanged.

### Changed

- **An auditor's ledger** (#30): white paper and a pale green surface, ink text and one ledger green, with a dark variant. Public Sans for the interface, Source Serif 4 for report prose, IBM Plex Mono for code and figures only.
- A figure in a report and the computation behind it carry the same evidence mark, so the two can be matched by eye.
- The `motion` animation library is no longer a dependency.
- The repository's social preview image shows the new look.

## [1.1.1] - 2026-12-14

A maintenance release: dependency and privacy updates, documentation and CI. The analysis engine, its tools and the API's behaviour are unchanged.

### Changed

- **sentry-sdk 3** (from 2.75): the removed `send_default_pii` and `include_local_variables` options give way to `data_collection`, set to turn off every category that can hold dataset contents or personal data, including LLM prompts and replies and client IP headers (#25).
- **Error reports filter every header that carries the visitor's address**: `x-awa-client-ip` from the frontend proxy, and `True-Client-IP` and `CF-Connecting-IP` from Render's Cloudflare edge (#25).
- Dependency updates: the Python minor and patch group, the frontend minor and patch groups, `@types/node` 26 and `motion` 15 (#25, #26), and the security fixes `cross-spawn` 7.1.2 and `minimatch` 11.0.10 (#9, #11, #12).

### Documentation

- The README matches the code (#13); a code of conduct, issue templates and a pull request template (#14); the deployment guide links the API's interactive docs (#15).
- The live test marker names `LIVE_GROQ_API_KEY` (#27).

### CI

- Coverage is reported to Codecov (#16), and Dependabot keeps actions and dependencies current (#16, #17).
- Every action is pinned to a full commit SHA, and checkout runs with `persist-credentials: false` (#27).

## [1.1.0] - 2026-11-26

A navigation and interface release. The analysis engine, its tools and the API's behaviour are unchanged.

### What's new

- **Reports live inside analyses.** The analyses list shows each conversation's latest report and exports it directly. `/app/reports` redirects to `/app/analyses`, so old bookmarks keep working (#7).
- **A command menu** in the app header jumps between pages, datasets and analyses (#7).
- **A visual refresh of the frontend:** a brand gradient, card-based sections, dashboard stat tiles and report cards edged by importance. Sections ease in through a CSS scroll-driven animation that never hides content, so print, no JavaScript and reduced motion still show everything (#6).

### Housekeeping

- `ARCHITECTURE.md` and `DEPLOYMENT.md` moved to `docs/`, a duplicated sample report was removed, and the frontend's shared test file was split beside each module (#7).
- The repository's social preview image is committed as `docs/social-preview.png` (#8).
- The version is 1.1.0 in the backend, the frontend and `docs/openapi.json`, and the health test now compares with `__version__`.

## [1.0.0] - 2026-11-14

First release: the command-line demo became a web application for several users.

### Added

- Upload of CSV, TSV, XLSX and XLS files. Each file is validated, typed, profiled and stored privately.
- Questions in plain language: a LangGraph agent plans the analysis, runs pandas tools and writes a structured report.
- A check of the figures in a report against the computations behind them, with links from the claims to their evidence.
- Export as Markdown, PDF, Excel or CSV, accounts, follow-up questions, light and dark themes, and phone layouts.

[Unreleased]: https://github.com/syed-waleed-ahmed/AI-Workflow-Assistant/compare/v2.4.0...HEAD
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
