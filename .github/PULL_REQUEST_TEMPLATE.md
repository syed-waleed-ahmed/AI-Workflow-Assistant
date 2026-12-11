# Summary

<!-- What does this change do, and why? -->

## Related issues

<!-- e.g. Closes #123 -->

## Type of change

- [ ] Bug fix
- [ ] New feature or analytical tool
- [ ] Refactor / internal change
- [ ] Documentation
- [ ] Build / CI / deployment

## Checklist

Backend (if `backend/` changed; run in `backend/`):

- [ ] `ruff check app tests scripts` and `ruff format --check app tests scripts` pass
- [ ] `mypy` passes
- [ ] `pytest` passes (added or updated tests where relevant; CI also requires 85% coverage)
- [ ] Schema changes come with a reviewed migration from `alembic revision --autogenerate`
- [ ] New routes for user-owned resources are added to `tests/test_isolation.py`

Frontend (if `frontend/` changed; run in `frontend/`):

- [ ] `npm run lint`, `npm run format:check`, `npm run typecheck`, `npm run test` and `npm run build` pass

General:

- [ ] Every figure a report states as fact comes from a function in `backend/app/tools`
- [ ] API changes: `docs/openapi.json` and the frontend types (`npm run gen:api`) are regenerated
- [ ] Documentation updated (README / `docs/` / SECURITY.md) if needed
- [ ] No secrets, credentials or private datasets are included in the diff
