# Contributing

Thank you for helping. This guide covers how to report a problem, how to set up the project and how a change
gets merged. Everyone who takes part follows the [code of conduct](CODE_OF_CONDUCT.md).

Report security problems [in private](SECURITY.md), never in an issue.

## Ways to contribute

- **Report a bug or suggest a feature** with the
  [issue forms](https://github.com/syed-waleed-ahmed/AI-Workflow-Assistant/issues/new/choose). A bug report needs
  the steps, the question you asked if a result is wrong, and the request ID shown with an error. Remove keys,
  cookies and private data first.
- **Ask a question** in a blank issue.
- **Improve the documentation or the code** with a pull request.

## Setup

1. Follow the [quickstart](README.md#quickstart). SQLite and the local disk are enough, and the tests need no
   Groq key.
2. Install the development packages: `pip install -r requirements-dev.txt` in `backend/`.

[Development](docs/development.md) has the layout of the repository, every check and the conventions.

## Before you open a pull request

Run the checks for the part you changed. CI runs them again, together with the tests on PostgreSQL, the
container image and a browser journey.

```bash
# in backend/
ruff check app tests scripts
ruff format --check app tests scripts
mypy
pytest

# in frontend/
npm run lint
npm run format:check
npm run typecheck
npm run test
npm run build
```

Then check these points:

- **Figures come from tools.** The model never computes or supplies a value that is shown as fact.
- **Tests cover the change,** without calling the model.
- **New routes with an id** are in `tests/test_isolation.py`.
- **A changed model** comes with a [migration](docs/development.md#changes-to-the-database) that you have read.
- **A changed API** comes with a new [`openapi.json` and new types](docs/development.md#changes-to-the-api).
- **A new setting** has a row in [Configuration](docs/configuration.md).
- **The documentation** describes the new behaviour.
- **No secret** and no private data is in the diff.

The reasons and details are in [Conventions](docs/development.md#conventions).

## Pull requests

1. Create a branch from `main`, with one change for each pull request.
2. Add a line under `[Unreleased]` in the [changelog](CHANGELOG.md) if users notice the change.
3. Open the pull request and fill in the template. The owner is asked to review it, and CI has to pass before it
   is merged.
