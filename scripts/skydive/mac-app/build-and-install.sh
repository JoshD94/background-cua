#!/usr/bin/env bash
set -euo pipefail

SRC_DIR="$(cd "$(dirname "$0")" && pwd)"
APP_DIR="$HOME/Applications/Skydive.app"
APP_PLIST="$HOME/Library/LaunchAgents/com.joshua.skydive-app.plist"
DAEMON_PLIST="$HOME/Library/LaunchAgents/com.joshua.skydive-daemon.plist"
DOMAIN="gui/$(id -u)"

mkdir -p "$HOME/Applications" "$APP_DIR/Contents/MacOS" "$APP_DIR/Contents/Resources" "$HOME/Library/LaunchAgents" "$HOME/Library/Logs/cua"

swiftc -O \
  -target arm64-apple-macosx14.2 \
  -framework AppKit \
  -framework ApplicationServices \
  -framework AVFoundation \
  -framework CoreAudio \
  -framework CoreGraphics \
  -framework Speech \
  -framework Vision \
  "$SRC_DIR/SkydiveApp.swift" \
  -o "$APP_DIR/Contents/MacOS/Skydive"

cp "$SRC_DIR/Info.plist" "$APP_DIR/Contents/Info.plist"
SIGN_ID="Developer ID Application: Joshua Dirga (97LZLHZ83T)"
if security find-identity -v -p codesigning 2>/dev/null | grep -q "$SIGN_ID"; then
  codesign --force --sign "$SIGN_ID" --identifier com.joshua.skydive "$APP_DIR"
else
  codesign --force --sign - --identifier com.joshua.skydive "$APP_DIR"
fi

"$APP_DIR/Contents/MacOS/Skydive" --self-test

cat > "$DAEMON_PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>com.joshua.skydive-daemon</string>
    <key>ProgramArguments</key>
    <array>
        <string>$HOME/.local/bin/skydive</string>
        <string>daemon</string>
    </array>
    <key>EnvironmentVariables</key>
    <dict>
        <key>PATH</key>
        <string>$HOME/.local/bin:$HOME/.nvm/versions/node/v26.14.0/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>
        <key>HOME</key>
        <string>$HOME</string>
    </dict>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>
    <key>StandardOutPath</key>
    <string>$HOME/Library/Logs/cua/skydive-daemon.log</string>
    <key>StandardErrorPath</key>
    <string>$HOME/Library/Logs/cua/skydive-daemon.err.log</string>
</dict>
</plist>
EOF

cat > "$APP_PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>com.joshua.skydive-app</string>
    <key>ProgramArguments</key>
    <array>
        <string>$APP_DIR/Contents/MacOS/Skydive</string>
    </array>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>
    <key>ProcessType</key>
    <string>Interactive</string>
    <key>StandardOutPath</key>
    <string>$HOME/Library/Logs/cua/skydive-app.log</string>
    <key>StandardErrorPath</key>
    <string>$HOME/Library/Logs/cua/skydive-app.err.log</string>
</dict>
</plist>
EOF

launchctl bootout "$DOMAIN/com.joshua.skydive-daemon" 2>/dev/null || true
launchctl bootout "$DOMAIN/com.joshua.skydive-app" 2>/dev/null || true
sleep 0.5
launchctl bootstrap "$DOMAIN" "$DAEMON_PLIST"
launchctl bootstrap "$DOMAIN" "$APP_PLIST"
sleep 1.5
pgrep -fl "Skydive|skydive" || true
