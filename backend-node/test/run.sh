#!/usr/bin/env bash
# Development only (needs the project's Docker containers running).
# Compares the Node API with the Python API: for each suite, makes two fresh copies of the local
# database, starts one API on each (:8100 Python, :8101 Node), sends both the
# same requests and reports differences, then shuts both down.
# Outside services (SMS, email, AI, payments, storage) are blanked for both.
# The one AI address both are given is a stand-in on this machine (test/lib/fakeModel.js).
#
#   bash backend-node/test/run.sh            # every suite
#   bash backend-node/test/run.sh core       # one suite
set -e
export MSYS_NO_PATHCONV=1

# Every suite gets its own fresh copies, so one suite's data cannot reach another.
if [ $# -ne 1 ]; then
  names=("$@")
  [ $# -eq 0 ] && for f in "$(dirname "$0")"/suites/*.js; do names+=("$(basename "$f" .js)"); done
  failed=0
  for name in "${names[@]}"; do bash "$0" "$name" || failed=1; done
  exit $failed
fi
ROOT="$(cd "$(dirname "$0")/../.." && (pwd -W 2>/dev/null || pwd))"

for d in printex_py printex_node; do
  docker exec printex-db sh -c "dropdb -U postgres --if-exists --force $d && createdb -U postgres $d && pg_dump -U postgres printex_db | psql -q -U postgres -o /dev/null -d $d"
done

OFF="AT_API_KEY RESEND_API_KEY XAI_API_KEY GEMINI_API_KEY GOOGLE_SEARCH_API_KEY GOOGLE_SEARCH_CX ALIBABA_APP_KEY ALIBABA_APP_SECRET MPESA_CONSUMER_KEY MPESA_CONSUMER_SECRET FLW_SECRET_KEY FLW_PUBLIC_KEY R2_ACCOUNT_ID R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY"
PY_ENV=(); for k in $OFF; do PY_ENV+=(-e "$k="); done

docker rm -f printex-parity-py >/dev/null 2>&1 || true
rm -rf "$ROOT/backend-node/test/.media" "$ROOT/backend-node/test/.data"; mkdir -p "$ROOT/backend-node/test/.media/py" "$ROOT/backend-node/test/.media/node"
docker run -d --name printex-parity-py --network printex-system_default -p 8100:8000 \
  -v "$ROOT/backend:/app" -v "$ROOT/backend-node/test/.media/py:/app/media" "${PY_ENV[@]}" -e GROQ_API_KEY=parity-fake -e GROQ_BASE_URL=http://host.docker.internal:8199/py -e OLLAMA_ENABLED=false -e APP_ENV=development -e FLW_WEBHOOK_SECRET=parity-hook \
  -e DATABASE_URL=postgresql+asyncpg://postgres:postgres@db:5432/printex_py \
  -e DATABASE_URL_SYNC=postgresql://postgres:postgres@db:5432/printex_py \
  -e REDIS_URL=redis://redis:6379/9 \
  printex-system-backend uvicorn app.main:app --host 0.0.0.0 --port 8000 >/dev/null

curl -s --retry 40 --retry-all-errors --retry-delay 2 -w " <- python %{http_code}\n" http://127.0.0.1:8100/health

for k in $OFF; do export "$k="; done
cd "$ROOT/backend-node"
export GROQ_API_KEY=parity-fake GROQ_BASE_URL=http://127.0.0.1:8199/node DATA_DIR="$ROOT/backend-node/test/.data" FLW_WEBHOOK_SECRET=parity-hook TZ=UTC ENV_FILE="$ROOT/backend/.env" PORT=8101 APP_ENV=development OLLAMA_ENABLED=false REDIS_URL= \
  DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/printex_node DB_SSL=disable \
  MEDIA_DIR="$ROOT/backend-node/test/.media/node"
node app.js > test/.node.log 2>&1 &
NODE_PID=$!
trap 'kill $NODE_PID 2>/dev/null; docker logs printex-parity-py > test/.py.log 2>&1; docker rm -f printex-parity-py >/dev/null 2>&1' EXIT
curl -s --retry 30 --retry-all-errors --retry-delay 1 -w " <- node %{http_code}\n" http://127.0.0.1:8101/health
node test/parity.js "$@"
