# DEVLOG: SeqScan

## 2026-12-19
**Built:** a Postgres index advisor that runs in the browser. It loads a schema into PGlite, generates skewed sample data containing the values the queries look for, builds each candidate index, times the queries with EXPLAIN ANALYZE, picks a set, weighs size and write cost, audits existing indexes and exports a migration.

**Why this idea:** the user asked for a flagship project. Index choice is a daily problem, the engineering is deep (a real database in a worker, plan analysis, data generation, set selection) and the closest tools either estimate from a cost model or run the sandbox on a server.

**Idea scores** (demand, gap, feasibility, future, reach; 1 to 5 each):
| Idea | Demand | Gap | Feasible | Future | Reach | Total |
|---|---|---|---|---|---|---|
| SeqScan (measured index advisor in the browser) | 5 | 4 | 4 | 4 | 4 | 21 |
| DocMind (local multi-PDF chat) | 4 | 2 | 3 | 4 | 4 | 17 |
| API Studio (OpenAPI workspace) | 4 | 2 | 3 | 3 | 3 | 15 |
| LiveBoard (collaborative whiteboard) | 3 | 1 | 4 | 3 | 3 | 14 |

Competition checked: pganalyze Index Advisor (cost model), IndexDoctor (PGlite on a server), plan viewers such as explain.dalibo.com (no advice).

**Key decision:** no SQL parser. Postgres plans each query on the empty tables, and the filter, join and sort conditions are read from the plan. The same literals are then planted in the generated data so the queries match rows.

**Hard bug:** in the browser, sub-millisecond queries came out as 0.1 ms or 0.2 ms, so speedup ratios were noise. `performance.now()` is coarsened unless the page is cross-origin isolated. Adding COOP and COEP headers fixed it. A second one: single-table plans print output columns without the table alias, so covering indexes were proposed with columns missing.

**Lesson:** check measured output in the real runtime, not only in Node tests. Both bugs passed the tests.

**Tests:** 23, including end-to-end runs against real Postgres.

**Screenshots:** marketing\slide-1.png to slide-10.png, docs\result.png.
