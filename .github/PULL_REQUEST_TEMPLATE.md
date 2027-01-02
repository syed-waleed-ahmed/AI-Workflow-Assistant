## What and why

<!-- What does this change, and which problem does it solve? Link the issue, for example "Fixes #123". -->

## How it was tested

<!-- The commands you ran, new or changed tests, and what you checked by hand. -->

## Checklist

Backend, if `backend/` changed (run in `backend/`):

- [ ] `ruff check app tests scripts` and `ruff format --check app tests scripts` pass
- [ ] `mypy` passes
- [ ] `pytest` passes, with added or updated tests (CI also requires 85% coverage)
- [ ] A changed model comes with a migration from `alembic revision --autogenerate` that I have read
- [ ] New routes with an id are in `tests/test_isolation.py`

Frontend, if `frontend/` changed (run in `frontend/`):

- [ ] `npm run lint`, `npm run format:check`, `npm run typecheck`, `npm run test` and `npm run build` pass

Everything:

- [ ] Every figure that a report states as fact comes from a function in `backend/app/tools`
- [ ] API changes: `docs/openapi.json` and the frontend types (`npm run gen:api`) are regenerated
- [ ] New or changed settings are in `docs/configuration.md`
- [ ] The documentation is up to date, and `CHANGELOG.md` has a line if users notice the change
- [ ] The diff has no secrets, credentials or private data
