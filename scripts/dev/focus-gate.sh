#!/usr/bin/env bash
# Focus gate (macOS): drive a background target on the agent display through `ocu call --calls`
# and fail if the front app changes, the focus guard had to step in, a target window shows on the
# user's screen, or the page result / event log is wrong.
# Usage: scripts/dev/focus-gate.sh [--target host|chrome] [--launch] [--min-idle 600] [--keep-chrome]
#   host (default): GateHost.app, a WKWebView app that never activates and keeps its window off every
#     display until OCU parks it. Needs no idle time.
#   chrome: reuse a running throwaway Chrome (exit 3 when there is none); --launch starts one hidden
#     only when the user has been idle >= --min-idle seconds (exit 4 otherwise).
# Exit 0 pass, 1 fail. Evidence: ~/Library/Caches/open-computer-use/gate/<timestamp>/evidence.json
set -euo pipefail
cd "$(dirname "$0")/../.."
mkdir -p .build/dev
if [[ ! -x .build/dev/focus-watch || scripts/dev/focus-watch.swift -nt .build/dev/focus-watch ]]; then
  swiftc -O scripts/dev/focus-watch.swift -o .build/dev/focus-watch
fi
H=.build/dev/GateHost.app
if [[ ! -x $H/Contents/MacOS/GateHost || scripts/dev/gate-host.swift -nt $H/Contents/MacOS/GateHost ]]; then
  mkdir -p $H/Contents/MacOS
  swiftc -O scripts/dev/gate-host.swift -o $H/Contents/MacOS/GateHost
  cat > $H/Contents/Info.plist <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>dev.ocu.focus-gate-host</string>
<key>CFBundleName</key><string>OCU Gate Host</string>
<key>CFBundleExecutable</key><string>GateHost</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>LSUIElement</key><true/>
</dict></plist>
PLIST
  codesign -s - -f $H >/dev/null 2>&1 || true
fi
exec /usr/bin/python3 -I scripts/dev/focus_gate.py "$@"
