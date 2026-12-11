---
name: Bug report
about: Report a problem with the web app, the API or the command line
title: "[Bug] "
labels: bug
assignees: ""
---

## Description

A clear and concise description of the bug.

## Where it happens

- [ ] Live app (ai-workflow-assistant-app.vercel.app)
- [ ] Web app run locally
- [ ] REST API (`/api/v1`)
- [ ] Command line (`python -m app.cli`)
- [ ] Self-hosted deployment or Docker image

## Steps to reproduce

1. The steps taken in the app, the API request sent, or the command run
   (for example: `python -m app.cli --data ../data/sample_sales.csv --task "..."`)
2. ...

## Dataset

The file type (CSV, TSV, XLSX or XLS), its size, and its number of rows and
columns. If you can, reproduce the problem with the bundled sample
(`data/sample_sales.csv`) or a small made-up file. Do not attach data you are
not allowed to share.

## Expected behavior

What you expected to happen.

## Actual behavior

What actually happened. Please include:

- Web app / API: the error message and the **Request ID** shown with it, plus
  any browser console errors.
- Analysis or report: the question asked, and which figure, chart or step is wrong.
- Command line: the output when run with `--verbose`, and the exit code.

Redact any API keys, secrets, session cookies or database URLs.

## Environment

- Version (shown on the API docs page at `/docs`, or `backend/app/__init__.py`):
- OS:
- Browser and version (web app only):
- Python version (`python --version`) and Node.js version (`node --version`), if run locally:
- Database (SQLite / PostgreSQL) and storage backend (`local` / S3), if relevant:

## Additional context

Anything else that might help.
