#!/usr/bin/env bash
# Full benchmark on the Mac against the invisible fixture, with this checkout's dist/ app running
# as a separate app agent (own socket namespace: never replaces the installed app's agent).
# Watches the front app for the whole run and records replayd's capture-alert counters before/after.
#   run-mac.sh [n]    → ~/Library/Caches/cua/bench/results-mac.json, focus-watch-run.log, replayd-*.txt
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
out="$HOME/Library/Caches/cua/bench"; mkdir -p "$out"
export PATH="/opt/homebrew/bin:$PATH"
export CUA_OCU_COMMAND="$repo/dist/Open Computer Use.app/Contents/MacOS/OpenComputerUse"
export OPEN_COMPUTER_USE_AGENT_SOCKET_NAMESPACE=cua-api-bench
plist="$HOME/Library/Group Containers/group.com.apple.replayd/ScreenCaptureApprovals.plist"
watch="$HOME/Documents/projects/open-computer-use/.build/dev/focus-watch"
plutil -p "$plist" | grep -A5 opencomputeruse > "$out/replayd-before.txt" || true
"$here/fixture.sh" start 1200
"$watch" 1200 > "$out/focus-watch-run.log" 2>&1 & wpid=$!
trap 'kill $wpid 2>/dev/null || true; "$here/fixture.sh" stop || true; pkill -f "__open-computer-use-app-agent .*$(echo -n cua-api-bench | shasum -a 256 | cut -c1-16)" || true' EXIT
node "$here/bench.mjs" --label mac --n "${1:-10}" --out "$out/results-mac.json" \
  --cmd "node $repo/scripts/cua/cua-mcp.mjs" --raw "'$CUA_OCU_COMMAND' mcp" > /dev/null
kill $wpid 2>/dev/null || true; wait $wpid 2>/dev/null || true
plutil -p "$plist" | grep -A5 opencomputeruse > "$out/replayd-after.txt" || true
echo "focus-watch lines (1 = no change):"; cat "$out/focus-watch-run.log"
diff "$out/replayd-before.txt" "$out/replayd-after.txt" && echo "replayd: no new capture alerts/usages for OCU"
python3 -c "import json,sys; r=json.load(open(sys.argv[1])); print('ERROR', r['error']) if r.get('error') else print('bench ok')" "$out/results-mac.json"
