#!/usr/bin/env bash
# Build a signed release app into this checkout's dist/ with the local stable identity, so it shares
# the installed app's Accessibility/Screen Recording grants without replacing /Applications.
set -euo pipefail
cd "$(dirname "$0")/../../.."
K="$HOME/.config/agent-hands-signing"
security unlock-keychain -p "$(cat "$K/pass")" "$K/signing.keychain-db"
export OPEN_COMPUTER_USE_CODESIGN_MODE=identity
export OPEN_COMPUTER_USE_CODESIGN_IDENTITY="Agent Hands Local Signing"
export OPEN_COMPUTER_USE_CODESIGN_KEYCHAIN="$K/signing.keychain-db"
export OPEN_COMPUTER_USE_INCLUDE_LOCKED_USE=0
./scripts/build-open-computer-use-app.sh release 2>&1 | tail -15
