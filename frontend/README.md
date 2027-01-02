# Frontend

The web app of AI Workflow Assistant: a Next.js client (App Router) for the API in [`../backend`](../backend).
[Development](../docs/development.md) covers the whole repository. This page covers what is particular to the
frontend.

## Run it

You need Node.js 22, version 22.22.2 or newer. The test tools (jsdom, Vitest) require it, and CI runs on 22.
They also take 24.15 and 26, so `engines` in `package.json` allows those too.

```bash
npm install
cp .env.example .env.local   # optional: the defaults work for local development
npm run dev                  # http://localhost:3000, expects the API on http://localhost:8000
```

The browser talks to this origin only. `next.config.ts` forwards `/api/*` to `BACKEND_URL`, so the cookies of
the API are first-party. The variables are in [Configuration](../docs/configuration.md#frontend).

## Scripts

| Script                            | What it does                                                          |
| --------------------------------- | --------------------------------------------------------------------- |
| `npm run dev` / `build` / `start` | Development server, production build, production server               |
| `npm run lint`                    | ESLint with the Next.js rules, no warnings allowed                    |
| `npm run typecheck`               | Generates the route types, then `tsc --noEmit`                        |
| `npm run test` / `test:watch`     | Vitest and Testing Library in jsdom, once or on every change          |
| `npm run format` / `format:check` | Prettier                                                              |
| `npm run gen:api`                 | Writes `src/lib/api/schema.d.ts` from `../docs/openapi.json`          |
| `npm run e2e`                     | Browser journey against the app in `BASE_URL`, with one real analysis |
| `npm run e2e:workflows`           | Browser journey through the workflows, without a model                |

[Browser journeys](../docs/development.md#browser-journeys) says what the last two need.

The scripts call the tools through `node` and not through the shims in `node_modules/.bin`. On Windows those
shims break when the path of the project contains `&`, which the path of this repository can.

`openapi-typescript` 7.13 accepts only TypeScript 5 as its peer. The `overrides` entry in `package.json` gives
it the TypeScript of this project; `npm run gen:api` writes the same file with both. Remove the entry once a
release accepts TypeScript 6 ([issue](https://github.com/openapi-ts/openapi-typescript/issues/2723)).

## Layout

| Path                          | Content                                                                                                    |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `src/app`                     | Routes. `/`, `/login` and `/register` are public; everything under `/app` is for signed-in users           |
| `src/proxy.ts`                | Route guard, and the visitor's address on requests for signing in. Its logic is in `src/lib/proxy`         |
| `src/lib/api`                 | API client (`apiFetch`, `ApiError`), generated types, uploads and downloads                                |
| `src/lib/query`               | TanStack Query hooks, including the polling of progress                                                    |
| `src/lib/analysis`            | Turns the messages and events of an analysis into the conversation and its timeline                        |
| `src/lib/workflows`           | Logic of the builder without React: editing, order of steps, problems, proposals, versions                 |
| `src/components`              | `ui/` has the primitives, `common/` and `layout/` shared parts; the other folders are one for each feature |
| `src/data/sample-report.json` | A real report for `public/samples/sample_sales.csv`, shown on the landing page and used in tests           |
| `src/test`                    | Fixtures and helpers of the tests                                                                          |
| `e2e`                         | `journey.mjs` and `workflows.mjs` are the journeys, `support.mjs` drives the browser                       |

The route guard checks only that the session cookie exists. The API enforces the sign-in.
