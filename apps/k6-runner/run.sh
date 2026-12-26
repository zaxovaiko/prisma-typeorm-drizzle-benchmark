#!/usr/bin/env bash
set -euo pipefail

: "${PRISMA_API_URL:?PRISMA_API_URL required}"
: "${PRISMA8_API_URL:?PRISMA8_API_URL required}"
: "${TYPEORM_API_URL:?TYPEORM_API_URL required}"
: "${DRIZZLE_API_URL:?DRIZZLE_API_URL required}"
: "${DATABASE_URL:?DATABASE_URL required (Postgres for bench_runs)}"

READS=(simple-lookup relations pagination fulltext n-plus-1 deep-nested raw-aggregation cursor complex-filter)
WRITES=(delete transaction bulk-insert)
PREPARED=(simple-lookup relations pagination deep-nested cursor complex-filter)
ORMS=(prisma prisma8 typeorm drizzle)
PREPARED_ORMS=(prisma prisma-named prisma8 prisma8-prepared typeorm drizzle drizzle-prepared)
RUNS=${RUNS:-3}
WARM_SECONDS=${WARM_SECONDS:-3}
HOLD_SECONDS=${HOLD_SECONDS:-15}
PAUSE_SECONDS=${PAUSE_SECONDS:-2}
MAX_ATTEMPTS=${MAX_ATTEMPTS:-60}
MAX_SLOWDOWN_PCT=${MAX_SLOWDOWN_PCT:-15}
INVALID=()

api_url() {
  case "$1" in
    prisma)  echo "$PRISMA_API_URL" ;;
    prisma8) echo "$PRISMA8_API_URL" ;;
    typeorm) echo "$TYPEORM_API_URL" ;;
    drizzle) echo "$DRIZZLE_API_URL" ;;
    prisma-named)     echo "$PRISMA_NAMED_API_URL" ;;
    prisma8-prepared) echo "$PRISMA8_API_URL/prepared" ;;
    prisma8-sql)      echo "$PRISMA8_API_URL/prepared-sql" ;;
    drizzle-prepared) echo "$DRIZZLE_API_URL/prepared" ;;
  esac
}

fetch() { curl -sSf "$@"; }

response_shape() {
  local url="$1" id
  for id in 5 10 15 20 25; do
    fetch "$url/users/$id" | jq -c '[.id, .email]'
    fetch "$url/posts/$id/full" | jq -c '[.id, .author.id, ([.comments[].id] | sort), ([.categories[].id] | sort)]'
    fetch "$url/users/$id/feed" | jq -c 'length'
  done
  fetch "$url/posts?page=2&limit=50" | jq -c '(if type == "array" then . else .items end) | [length, (map(.author.id != null and .commentsCount != null) | all)]'
  fetch "$url/search?q=alpha" | jq -c 'length'
  fetch "$url/categories/tree" | jq -c '[length, ([.[].posts | length] | add), ([.[].posts[].comments | length] | add)]'
  fetch "$url/raw/top-authors" | jq -c 'length'
  fetch "$url/posts/cursor?cursor=900&limit=50" | jq -c '(if type == "array" then . else .items end) | map(.id)'
  fetch "$url/posts/filter?term=alpha" | jq -c 'length'
  fetch -X POST "$url/posts/delete-by-author/5" | jq -c '.deleted'
}

prepared_shape() {
  local url="$1" id
  for id in 5 10 15 20 25; do
    fetch "$url/users/$id" | jq -c '[.id, .email, .name]'
    fetch "$url/posts/$id/full" | jq -c '[.id, .author.email, ([.comments[] | [.id, .author.id]] | sort), ([.categories[].id] | sort)]'
  done
  fetch "$url/posts?page=2&limit=50" | jq -c '(if type == "array" then . else .items end) | [length, (map(.author.id != null and .commentsCount != null) | all)]'
  fetch "$url/categories/tree" | jq -c '[length, ([.[].posts | length] | add), ([.[].posts[].comments | length] | add)]'
  fetch "$url/posts/cursor?cursor=900&limit=50" | jq -c '(if type == "array" then . else .items end) | map([.id, .authorId])'
  fetch "$url/posts/filter?term=alpha" | jq -c 'map(.id)'
}

echo "==> waiting for APIs"
for url in "$PRISMA_API_URL/health" "$PRISMA8_API_URL/health" "$TYPEORM_API_URL/health" "$DRIZZLE_API_URL/health"; do
  ok=0
  for i in $(seq 1 120); do
    if curl -sf "$url" >/dev/null; then ok=1; break; fi
    sleep 2
  done
  if [ "$ok" -ne 1 ]; then echo "API never became healthy: $url"; exit 1; fi
  echo "  $url ok"
done

psql "$DATABASE_URL" <<'SQL'
CREATE TABLE IF NOT EXISTS bench_runs (
  id           bigserial PRIMARY KEY,
  orm          text not null,
  scenario     text not null,
  file         text not null unique,
  ran_at       timestamptz not null default now(),
  avg_ms       double precision,
  p50_ms       double precision,
  p95_ms       double precision,
  p99_ms       double precision,
  rps          double precision,
  fail_pct     double precision,
  peak_rss_mb  double precision,
  reference_rps double precision
);
ALTER TABLE bench_runs ADD COLUMN IF NOT EXISTS peak_rss_mb double precision;
ALTER TABLE bench_runs ADD COLUMN IF NOT EXISTS reference_rps double precision;
CREATE INDEX IF NOT EXISTS bench_runs_scenario_orm_idx ON bench_runs (scenario, orm, ran_at DESC);
SQL

reference_rps() {
  REFERENCE_URL="$PRISMA_API_URL" k6 run --summary-export=/tmp/reference.json --quiet reference.js >/dev/null 2>&1
  jq '.metrics.http_reqs.rate | floor' /tmp/reference.json
}

machine_is_steady() {
  REFERENCE_RPS=$(reference_rps)
  if [ "$REFERENCE_RPS" -gt "$BASELINE_RPS" ]; then BASELINE_RPS=$REFERENCE_RPS; fi
  echo "  reference ${REFERENCE_RPS} rps, best ${BASELINE_RPS} rps"
  [ $((REFERENCE_RPS * 100)) -ge $((BASELINE_RPS * (100 - MAX_SLOWDOWN_PCT))) ]
}

steady_runs() {
  psql "$DATABASE_URL" -qtA -v ON_ERROR_STOP=1 -c \
    "SELECT count(*) FROM bench_runs WHERE orm = '$1' AND scenario = '$2' AND reference_rps IS NOT NULL;"
}

run_steady() {
  local attempt recorded
  recorded=$(steady_runs "$1" "$2")
  if [ "$recorded" -ge "$3" ]; then return; fi
  for attempt in $(seq 1 "$MAX_ATTEMPTS"); do
    if { [ "$STEADY" -eq 1 ] || machine_is_steady; } && measure "$@" && machine_is_steady; then
      STEADY=1
      save_result "$@"
      return
    fi
    STEADY=0
    echo "  attempt $attempt discarded"
    sleep 20
  done
  INVALID+=("$1/$2/$3")
}

measure() {
  local orm="$1" scenario="$2" round="$3"
  local base_url; base_url=$(api_url "$orm")
  local out="/tmp/result.json"
  echo "==> [$round/$RUNS] [$orm] $scenario"
  export BASE_URL="$base_url" ORM="$orm" SCENARIO="$scenario"
  HOLD_SECONDS="$WARM_SECONDS" k6 run --quiet scenarios.js >/dev/null 2>&1 || true
  local metrics_url="${base_url%/prepared*}/metrics"
  local mem_log; mem_log=$(mktemp)
  ( while true; do curl -sf "$metrics_url" 2>/dev/null | jq '.rss_mb' >> "$mem_log" 2>/dev/null || true; sleep 1; done ) &
  local mem_pid=$! k6_status=0
  HOLD_SECONDS="$HOLD_SECONDS" k6 run --summary-export="$out" --quiet scenarios.js || k6_status=$?
  kill "$mem_pid" 2>/dev/null || true
  PEAK_RSS=$(sort -n "$mem_log" | tail -1)
  rm -f "$mem_log"
  return "$k6_status"
}

save_result() {
  local orm="$1" scenario="$2" out="/tmp/result.json"
  local file="${orm}-${scenario}-$(date +%s).json"
  local avg p50 p95 p99 rps fail
  avg=$(jq '.metrics.http_req_duration.avg' "$out")
  p50=$(jq '.metrics.http_req_duration["p(50)"]' "$out")
  p95=$(jq '.metrics.http_req_duration["p(95)"]' "$out")
  p99=$(jq '.metrics.http_req_duration["p(99)"]' "$out")
  rps=$(jq '.metrics.http_reqs.rate' "$out")
  fail=$(jq '.metrics.http_req_failed.value * 100' "$out")
  psql "$DATABASE_URL" -q -v ON_ERROR_STOP=1 -c \
    "INSERT INTO bench_runs (orm, scenario, file, ran_at, avg_ms, p50_ms, p95_ms, p99_ms, rps, fail_pct, peak_rss_mb, reference_rps)
     VALUES ('$orm','$scenario','$file', now(), $avg, $p50, $p95, $p99, $rps, $fail, ${PEAK_RSS:-null}, $REFERENCE_RPS);"
  sleep "$PAUSE_SECONDS"
}

run_group() {
  local round scenario i
  for round in $(seq 1 "$RUNS"); do
    for scenario in "$@"; do
      for i in "${!ORMS[@]}"; do
        run_steady "${ORMS[$(((i + TURN) % ${#ORMS[@]}))]}" "$scenario" "$round"
      done
      TURN=$((TURN + 1))
    done
  done
}

echo "==> comparing responses"
for orm in "${ORMS[@]}"; do
  response_shape "$(api_url "$orm")" > "/tmp/shape-$orm"
  if ! diff "/tmp/shape-${ORMS[0]}" "/tmp/shape-$orm"; then
    echo "$orm returns different data than ${ORMS[0]}"
    exit 1
  fi
done
cat "/tmp/shape-${ORMS[0]}"

if [ "${GROUP:-all}" = prepared ]; then
  for orm in "${PREPARED_ORMS[@]}"; do
    prepared_shape "$(api_url "$orm")" > "/tmp/prepared-shape-$orm"
    if ! diff "/tmp/prepared-shape-prisma" "/tmp/prepared-shape-$orm"; then
      echo "$orm returns different data than prisma"
      exit 1
    fi
  done
fi

TURN=${FIRST_TURN:-0}
STEADY=0
BASELINE_RPS=$(psql "$DATABASE_URL" -qtA -c "SELECT greatest(floor(max(reference_rps)), ${KNOWN_REFERENCE_RPS:-0})::int FROM bench_runs;")
for _ in 1 2 3 4 5; do machine_is_steady || true; done
case "${GROUP:-all}" in
  reads)  run_group "${READS[@]}" ;;
  writes) run_group "${WRITES[@]}" ;;
  prepared)
    ORMS=("${PREPARED_ORMS[@]}"); run_group "${PREPARED[@]}"
    ORMS=(prisma8-sql); run_group simple-lookup
    ;;
  all)    run_group "${READS[@]}"; run_group "${WRITES[@]}" ;;
esac

if [ "${#INVALID[@]}" -gt 0 ]; then
  echo "INVALID, failed or never steady: ${INVALID[*]}"
  exit 1
fi
echo "==> done"
