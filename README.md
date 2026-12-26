# Prisma 7 vs Prisma 8 vs TypeORM vs Drizzle Performance Bench

Four NestJS APIs with the same 12 endpoints, one per ORM, against the same Postgres schema, data and load, each with the same CPU and memory limits.

Full write-up: [dyvertex.com/blog/prisma-vs-typeorm-vs-drizzle-deep-dive](https://dyvertex.com/blog/prisma-vs-typeorm-vs-drizzle-deep-dive)

## Correction, December 2026

The table published here in May 2026 was wrong, including the headline that Drizzle ran `complex-filter` 28x faster. That endpoint returned a 500 on every request, and the runner read the wrong field and stored 0% errors. `n-plus-1` failed the same way in Drizzle and Prisma, some endpoints returned different data, and the cleanup after `bulk-insert` never ran. The old numbers are in the git history. Don't quote them, and don't compare them with the ones below: the hardware and the load shape are different.

## Results

Median p95 in ms over 3 runs, lower is better. Min-max, throughput and memory are in [`RESULTS.md`](./RESULTS.md), the raw runs in [`results/`](./results).

| Scenario | Prisma 7 | Prisma 8 | TypeORM | Drizzle |
|---|---:|---:|---:|---:|
| simple-lookup | 75 | 118 | 67 | 94 |
| relations | 144 | 345 | 149 | 287 |
| pagination | 474 | 895 | 887 | 460 |
| fulltext | 9534 | 9489 | 9606 | 9658 |
| n-plus-1 | 43 | 102 | 27 | 23 |
| bulk-insert | 25 | 10 | 9 | 9 |
| deep-nested | 5939 | 5127 | 782 | 509 |
| raw-aggregation | 249 | 264 | 250 | 250 |
| cursor | 193 | 432 | 173 | 199 |
| complex-filter | 91 | 229 | 84 | 83 |
| delete | 68 | 75 | 54 | 51 |
| transaction | 61 | 85 | 23 | 25 |

- Prisma 8 has a higher p95 than Prisma 7 in 7 of the 12 scenarios, by 1.4x to 2.5x, with no overlap between runs.
- Prisma 8 is about 2.5x faster than Prisma 7 in `bulk-insert`, level with TypeORM and Drizzle. In `deep-nested` it serves 3.9x more requests, but its p95 overlaps with Prisma 7 and it stays behind the other two.
- `fulltext` and `raw-aggregation` are ties. All four run nearly the same SQL there and Postgres is the limit.
- Prisma 8 had the highest peak RSS in all 12 scenarios.
- Where the min-max ranges overlap, treat it as a tie. TypeORM and Drizzle overlap in most of the scenarios.

### With prepared queries

The table above uses the plain clients. Prisma 8 and Drizzle can also build a query once and reuse it, and Prisma 7 can send named statements through `statementNameGenerator` in `@prisma/adapter-pg`. Six read scenarios were measured again with all variants on one database, median requests per second over 3 runs, higher is better:

| Scenario | Prisma 7 | Prisma 7 named | Prisma 8 | Prisma 8 prepared | TypeORM | Drizzle | Drizzle prepared |
|---|---:|---:|---:|---:|---:|---:|---:|
| simple-lookup | 9155 | 9303 | 5651 | 6670 | 10249 | 7294 | 16328 |
| relations | 5290 | 5451 | 1771 | 3737 | 4180 | 2043 | 8568 |
| pagination | 1096 | 1186 | 570 | 715 | 604 | 1131 | 1423 |
| deep-nested | 40 | 48 | 158 | 177 | 330 | 434 | 544 |
| cursor | 3127 | 3125 | 1439 | 1500 | 3200 | 3159 | 4413 |
| complex-filter | 2995 | 2899 | 1338 | 1580 | 3239 | 2911 | 4985 |

With `db.prepare` and the SQL builder instead of the ORM client, Prisma 8 reaches 8038 on `simple-lookup`. The named Prisma 7 runs were added after the others, on the same database and behind the same machine check.

CPU time per request for the API and Postgres is in `results/local-cpu.csv` (single 5 second runs, `scripts/cpu-per-request.py`), and CPU profiles of the API process are in `results/local-cpu-profile.txt` (3 seconds each, `scripts/cpu-profile.mjs`).

## Run it

```bash
cp .env.example .env
pnpm install
pnpm bench
```

It seeds 2,000 users, 20,000 posts and 100,000 comments, runs everything and rebuilds `RESULTS.md` and `RESULTS.html`. Set `POSTGRES_HOST_PORT` if 5432 is taken. The Docker VM needs at least 6 CPUs. On an idle machine it takes a bit over an hour. On a busy one it takes much longer, because noisy measurements are thrown away and repeated.

`pnpm bench:prepared` runs the prepared-query comparison and writes `results/local-prepared.csv`.

`pnpm up` starts the four APIs with Prometheus and Grafana (http://localhost:3030) if you want to look around.

[`RAILWAY.md`](./RAILWAY.md) describes the May 2026 setup.

## Stack

- NestJS 11, Node 24 (Alpine)
- Prisma 7.10.1 (`@prisma/client`, `@prisma/adapter-pg`)
- Prisma 8.0.1 (`@prisma/orm-postgres`)
- TypeORM 0.3.31
- Drizzle 1.0.0-rc.1 (`drizzle-orm/node-postgres`, `defineRelations`)
- PostgreSQL 18, k6

## Scenarios

1. `GET /users/:id` - simple lookup
2. `GET /posts/:id/full` - relations (post + author + comments + categories)
3. `GET /posts` - offset pagination + count
4. `GET /search?q=X` - tsvector full-text
5. `GET /users/:id/feed` - N+1 trap (window function)
6. `POST /posts/bulk` - 20-row INSERT
7. `GET /categories/tree` - 3-level eager load
8. `GET /raw/top-authors` - GROUP BY raw SQL
9. `GET /posts/cursor` - keyset pagination
10. `GET /posts/filter` - OR + range + EXISTS
11. `POST /posts/delete-by-author/:id` - bulk DELETE
12. `POST /tx/post-with-comments` - atomic transaction

## How it's measured

- Postgres gets 3 CPU cores and 2 GB, each API gets the same single core and 1 GB, k6 gets 2 cores. Only one API is under load at a time.
- Connection pool of 20 everywhere, production builds.
- Before any load the runner compares the responses of all four APIs and stops on a difference. A run with a failed request isn't saved.
- Each measurement is 3 s of warm-up and 15 s at a constant number of virtual users (20 to 500, depending on the scenario).
- The ORM order rotates between scenarios.
- Reads run on one untouched database. Every round of writes gets a freshly seeded one, because the writes grow the tables by millions of rows.
- Around each measurement k6 hits `/health` for 3 s. If that is more than 15% below the best value seen, the machine was busy and the measurement is repeated.

## Caveats

- These numbers come from Docker on a laptop (Apple M3 Pro, OrbStack VM with 6 CPUs and 8 GB). They compare the ORMs with each other and say nothing about absolute production latency.
- The API core is the bottleneck in most scenarios, so this mostly measures the CPU cost of the ORM. With spare API CPU the gaps could be smaller.
- `fulltext` runs at about 11 requests per second, so each run has few samples.
- TypeORM has no per-parent limit for nested relations, so `deep-nested` uses two hand-written window queries there. Prisma 7 counts comments in `pagination` with raw SQL, and `n-plus-1` uses a raw window query.
- The reads were collected in two sittings on the same database, because the machine got busy in between.
- Discarded attempts at `transaction` still insert rows, so its tables weren't exactly the same size.
- Drizzle is a release candidate and Prisma 8 is a new major. Both may change.
