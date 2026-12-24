#!/bin/bash
# Starts the browser preview server on the checked-out repository, takes the pictures with
# capture.cjs and writes them, manifest.json and pull-request.json to $RUNNER_TEMP/diffstation-diff-images.
set -euo pipefail
DS=$(cd "$(dirname "$0")/../.." && pwd)
REPO=$(cd "$REPO" && pwd)
OUT="$RUNNER_TEMP/diffstation-diff-images"
DATA="$RUNNER_TEMP/diffstation-data"
PORT=${DIFFSTATION_PORT:-5199}
mkdir -p "$OUT" "$DATA"
# No avatars (nothing is fetched from the internet), no updates.
echo '{"version":1,"showAvatars":false,"theme":"light","autoUpdate":false}' > "$DATA/settings.json"
command -v kicad-cli > /dev/null || export DIFFSTATION_KICAD_CLI=none

cd "$DS"
if curl -s -o /dev/null "http://127.0.0.1:$PORT/"; then
  echo "Port $PORT is in use: set DIFFSTATION_PORT to a free one." >&2
  exit 1
fi
PORT=$PORT DIFFSTATION_PREVIEW_DATA_DIR="$DATA" node_modules/.bin/tsx src/web/server.ts > "$RUNNER_TEMP/diffstation-server.log" 2>&1 &
SERVER=$!
trap 'kill $SERVER 2> /dev/null || true' EXIT
for _ in $(seq 1 120); do
  curl -sf -o /dev/null "http://127.0.0.1:$PORT/" && break
  sleep 0.5
done

# --no-sandbox: the runner doesn't allow Chromium's sandbox; the page is DiffStation's own and
# can only reach the server above.
xvfb-run -a -s '-screen 0 1600x1000x24' node_modules/.bin/electron --no-sandbox \
  "$DS/actions/diff-images/capture.cjs" --url "http://127.0.0.1:$PORT" --repo "$REPO" \
  --base "$BASE" --head "$HEAD" --out "$OUT" --limit "$LIMIT" || {
  echo '::group::Server log'
  cat "$RUNNER_TEMP/diffstation-server.log"
  echo '::endgroup::'
  exit 1
}

node -e 'require("fs").writeFileSync(process.argv[1], JSON.stringify({ number: Number(process.argv[2]), head: process.argv[3] }) + "\n")' \
  "$OUT/pull-request.json" "$PULL" "$HEAD"
