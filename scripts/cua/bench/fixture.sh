#!/usr/bin/env bash
# Build, start or stop the invisible benchmark fixture (CUA Bench Fixture.app, LSUIElement,
# window below the desktop layer). Start only when the user is idle; the start is checked with
# focus-watch and fails if the front app changes.
#   fixture.sh build | start [ttl-seconds] | stop
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
out="$HOME/Library/Caches/cua/bench"
app="$out/CUA Bench Fixture.app"
watch="$HOME/Documents/projects/open-computer-use/.build/dev/focus-watch"
case "${1:-}" in
  build)
    mkdir -p "$app/Contents/MacOS"
    swiftc -O "$here/fixture.swift" -o "$app/Contents/MacOS/cua-bench-fixture"
    cat > "$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>com.joshd.cua-bench-fixture</string>
<key>CFBundleName</key><string>CUA Bench Fixture</string>
<key>CFBundleExecutable</key><string>cua-bench-fixture</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>LSUIElement</key><true/>
</dict></plist>
PLIST
    codesign -s - --force "$app" >/dev/null 2>&1 || true
    echo "built $app" ;;
  start)
    idle=$(( $(/usr/sbin/ioreg -c IOHIDSystem -d 4 | sed -n 's/.*"HIDIdleTime" = \([0-9]*\).*/\1/p' | head -1) / 1000000000 ))
    if [ "${idle:-0}" -lt "${CUA_MIN_IDLE:-600}" ]; then echo "REFUSED: user active (idle ${idle}s)"; exit 4; fi
    log="$out/focus-watch.log"
    "$watch" 20 > "$log" 2>&1 & wpid=$!
    sleep 1
    open -g -j -n "$app" --args "${2:-900}"
    sleep 4
    kill "$wpid" 2>/dev/null || true; wait "$wpid" 2>/dev/null || true
    cat "$log"
    if [ "$(grep -c . "$log")" -gt 1 ]; then echo "FAIL: focus changed during fixture start"; "$0" stop; exit 1; fi
    pgrep -f cua-bench-fixture >/dev/null && echo "fixture running (no focus change)" ;;
  stop)
    pkill -f "CUA Bench Fixture.app/Contents/MacOS/cua-bench-fixture" && echo stopped || echo "not running" ;;
  *) echo "usage: $0 build|start [ttl]|stop" >&2; exit 2 ;;
esac
