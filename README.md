# SeqScan

[![CI](https://github.com/akx-vishnu/seqscan/actions/workflows/ci.yml/badge.svg)](https://github.com/akx-vishnu/seqscan/actions/workflows/ci.yml)

**Don't guess which Postgres index to add. Build each one and measure it.**

SeqScan is an index advisor that runs a real Postgres ([PGlite](https://pglite.dev)) inside your browser tab. Paste a schema and the queries that matter; it generates sample data, builds candidate indexes one by one, times your queries with `EXPLAIN (ANALYZE, BUFFERS)` and keeps the few that pay for themselves.

**Live:** https://seqscan.vercel.app

![SeqScan results for the example shop](docs/result.png)

## Features

- **Measured, not estimated.** Every recommendation was built and timed on a real planner and executor.
- **Workload aware.** Queries carry weights, and indexes are chosen as a set, so overlapping ones are dropped.
- **More than single columns:** composite, sort-order, partial, expression (`lower(email)`), covering (`INCLUDE`), prefix and GIN candidates.
- **The cost side:** size on disk and extra insert time for each index.
- **Audit of existing indexes:** duplicates, redundant prefixes and ones your queries never use.
- **Before and after plan trees**, with sequential scans and index scans highlighted.
- **Export** a `CREATE INDEX CONCURRENTLY` migration with rollback, or a Markdown report for a pull request.
- **Private by design.** No server, no database connection, no sign-up. Share links keep the workload in the URL fragment, which browsers do not send to servers.

## How it works

```mermaid
flowchart LR
  subgraph tab[Your browser tab]
    UI[React UI] -- workload --> W[Web worker]
    W -- progress and report --> UI
    subgraph W2[Advisor in the worker]
      P[Plan queries on empty tables] --> G[Generate skewed data<br/>with looked-up values]
      G --> B[Baseline: EXPLAIN ANALYZE]
      B --> S[Build and test<br/>each candidate]
      S --> C[Greedy set selection]
      C --> R[Size, write cost, audit]
    end
    W2 <--> DB[(PGlite: Postgres in WebAssembly)]
  end
```

No SQL parser is involved. Postgres parses your queries, and SeqScan reads the filter, join and sort conditions from the plan it returns ([`src/core/conditions.ts`](src/core/conditions.ts)). The advisor only needs an `exec`/`query` interface, so the same code runs in the worker and, in tests, against PGlite in Node.

## Limits

- The data is synthetic. Your real distribution and row counts can change the answer, so confirm the plan on your own database before shipping an index.
- WebAssembly is slower than a server. Compare the timings with each other, not with production.
- Conditions joined by `OR`, `ILIKE` and leading-wildcard `LIKE` get no suggestion.
- Parameters such as `$1` must be replaced with example values.
- Tables must be in the `public` schema. Unusual `CHECK` constraints or custom types can block data generation; the app says which table.
- The first run downloads the Postgres engine (several megabytes).

## Tech stack

TypeScript (strict), React 19, Vite, PGlite in a web worker, Vitest, oxlint, GitHub Actions, Vercel.

## Run locally

```bash
git clone https://github.com/akx-vishnu/seqscan.git
cd seqscan
npm install
npm run dev
```

Checks: `npm run lint`, `npm run typecheck`, `npm test`, `npm run build`.

## License

[MIT](LICENSE)

---

Built by [Akshaj V Nair](https://akshajvnair.vercel.app) &nbsp; [![GitHub: akx-vishnu](https://img.shields.io/badge/akx--vishnu-181717?logo=github&logoColor=white)](https://github.com/akx-vishnu)
