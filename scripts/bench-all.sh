#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

set -a
source .env
set +a

export N_USERS=${N_USERS:-2000} N_POSTS=${N_POSTS:-20000} N_COMMENTS=${N_COMMENTS:-100000}
export COMPOSE_PROJECT_NAME=${READS_PROJECT:-ormreads}
HOST_DB="postgresql://${POSTGRES_USER}:${POSTGRES_PASSWORD}@localhost:${POSTGRES_HOST_PORT:-5432}"
OUT=results/local-reads.csv
COLUMNS_SQL="orm, scenario, file, ran_at, avg_ms, p50_ms, p95_ms, p99_ms, rps, fail_pct, peak_rss_mb, reference_rps"

echo "==> reads, one database for all rounds"
docker compose up -d --build --wait postgres
docker compose up -d --build prisma-api prisma8-api typeorm-api drizzle-api

DATABASE_URL_PRISMA="$HOST_DB/$PRISMA_DB" \
DATABASE_URL_PRISMA8="$HOST_DB/$PRISMA8_DB" \
DATABASE_URL_TYPEORM="$HOST_DB/$TYPEORM_DB" \
DATABASE_URL_DRIZZLE="$HOST_DB/$DRIZZLE_DB" \
pnpm seed

for db in "$PRISMA_DB" "$PRISMA8_DB" "$TYPEORM_DB" "$DRIZZLE_DB"; do
  docker compose exec -T postgres psql -U "$POSTGRES_USER" -d "$db" -qc "VACUUM ANALYZE"
done

docker compose --profile bench run --rm --build -e GROUP=reads k6-runner

docker compose exec -T postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" \
  -c "COPY (SELECT $COLUMNS_SQL FROM bench_runs WHERE reference_rps IS NOT NULL ORDER BY ran_at) TO STDOUT CSV HEADER" > "$OUT"
KNOWN_REFERENCE_RPS=$(docker compose exec -T postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -qtA \
  -c "SELECT floor(max(reference_rps))::int FROM bench_runs")
export KNOWN_REFERENCE_RPS
docker compose stop

scripts/bench-writes.sh
pnpm report
