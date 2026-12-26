#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

set -a
source .env
set +a

export N_USERS=${N_USERS:-2000} N_POSTS=${N_POSTS:-20000} N_COMMENTS=${N_COMMENTS:-100000}
HOST_DB="postgresql://${POSTGRES_USER}:${POSTGRES_PASSWORD}@localhost:${POSTGRES_HOST_PORT:-5432}"
PREFIX=${PREFIX:-ormwrites}
OUT=${OUT:-results/local-writes.csv}
COLUMNS_SQL="orm, scenario, file, ran_at, avg_ms, p50_ms, p95_ms, p99_ms, rps, fail_pct, peak_rss_mb, reference_rps"

for round in $(seq "${FIRST_ROUND:-1}" "${RUNS:-3}"); do
  export COMPOSE_PROJECT_NAME="$PREFIX$round"
  echo "==> round $round on a fresh database"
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

  RUNS=1 docker compose --profile bench run --build --name "$COMPOSE_PROJECT_NAME-runner" \
    -e GROUP=writes -e FIRST_TURN="$round" -e KNOWN_REFERENCE_RPS="${KNOWN_REFERENCE_RPS:-0}" \
    k6-runner || echo "round $round has invalid cells"

  header=""
  if [ "$round" -eq 1 ]; then header="HEADER"; : > "$OUT"; fi
  docker compose exec -T postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" \
    -c "COPY (SELECT $COLUMNS_SQL FROM bench_runs WHERE reference_rps IS NOT NULL ORDER BY ran_at) TO STDOUT CSV $header" >> "$OUT"
  docker compose stop
done
echo "==> writes done"
