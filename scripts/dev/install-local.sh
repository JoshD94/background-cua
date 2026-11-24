#!/usr/bin/env bash
# Build the signed release (stable local identity, keeps TCC grants) and install it to /Applications.
# Keeps the previous app in ~/Library/Caches/AgentHands/ocu-app-backup. Mac only.
set -euo pipefail
cd "$(dirname "$0")/../.."
./scripts/dev/build-signed.sh release
swiftc -O scripts/dev/focus-watch.swift -o .build/dev/focus-watch
B="$HOME/Library/Caches/AgentHands/ocu-app-backup"
rm -rf "$B" && mkdir -p "$B"
ditto "/Applications/Open Computer Use.app" "$B/Open Computer Use.app"
rm -rf "/Applications/Open Computer Use.app"
ditto "dist/Open Computer Use.app" "/Applications/Open Computer Use.app"
"/Applications/Open Computer Use.app/Contents/MacOS/OpenComputerUse" doctor --json
