# AI Workflow Assistant — frontend

Next.js (App Router) client for the AI Workflow Assistant API in `../backend`.

## Run it

Needs Node.js 22, version 22.22.2 or newer: the test tools (jsdom, Vitest) require it, and CI
runs on 22. They also take 24.15 and 26, so `engines` in `package.json` allows those too.

```bash
npm install
cp .env.example .env.local   # optional; the defaults work for local development
npm run dev                  # http://localhost:3000, expects the API on http://localhost:8000
```

The browser only talks to this origin. `next.config.ts` rewrites `/api/*` to `BACKEND_URL`, so
the session cookies set by the API are first-party.

| Variable                     | Purpose                                                                                                                                                                                           |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BACKEND_URL`                | Where `/api/*` is proxied to. Default `http://localhost:8000`.                                                                                                                                    |
| `NEXT_PUBLIC_API_DIRECT_URL` | Optional. When set, dataset uploads go straight to this origin with a short-lived upload ticket instead of through the proxy (hosts limit body size).                                             |
| `PROXY_SHARED_SECRET`        | Optional. The same value as the API's `PROXY_SHARED_SECRET`. When set, the sign-in and registration requests this app forwards carry the visitor's address, for the API's per-address rate limit. |

## Scripts

| Script                            | What it does                                                                    |
| --------------------------------- | ------------------------------------------------------------------------------- |
| `npm run dev` / `build` / `start` | Next.js development server, production build, production server                 |
| `npm run lint`                    | ESLint (Next.js config), zero warnings allowed                                  |
| `npm run typecheck`               | Generates route types, then `tsc --noEmit`                                      |
| `npm run test` / `test:watch`     | Vitest + React Testing Library (jsdom), once or on every change                 |
| `npm run e2e`                     | Browser journey against the deployment in `BASE_URL`; it runs one real analysis |
| `npm run format` / `format:check` | Prettier                                                                        |
| `npm run gen:api`                 | Regenerates `src/lib/api/schema.d.ts` from `../docs/openapi.json`               |

The scripts call the tools through `node` rather than the `node_modules/.bin` shims. On
Windows those shims break when the project path contains `&`, which this repository's path
can.

`openapi-typescript` 7.13 accepts only TypeScript 5 as its peer. The `overrides` entry in
`package.json` gives it the TypeScript of this project; `npm run gen:api` writes the same file
with both. Remove the entry once a release accepts TypeScript 6
([issue](https://github.com/openapi-ts/openapi-typescript/issues/2723)).

## Layout

- `src/app` — routes. `/` is public; `/login` and `/register`; everything under `/app` is the signed-in product.
- `src/proxy.ts` — route guard (Next.js 16 renamed `middleware.ts` to `proxy.ts`). It only checks that the session cookie exists; the API enforces authentication. Its logic lives in `src/lib/proxy`.
- `src/lib/api` — the API client (`apiFetch`, `ApiError`), generated types, upload and download helpers.
- `src/lib/query` — TanStack Query hooks, including the analysis progress polling.
- `src/lib/analysis` — turns the messages and events of an analysis into the conversation and its timeline.
- `src/components` — UI primitives (`ui/`), shared pieces (`common/`, `layout/`), and one folder per feature: datasets, analyses, reports, charts, the dashboard, settings, sign-in and the landing page.
- `src/data/sample-report.json` — a real report produced by the backend for `public/samples/sample_sales.csv`; shown on the landing page and used as a test fixture.
- `e2e` — the browser journey: `journey.mjs` is the list of steps, `support.mjs` drives the browser.
