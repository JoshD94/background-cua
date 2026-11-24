#!/usr/bin/env bash
# Build the app signed with the local stable identity (keeps Accessibility/Screen Recording grants across rebuilds),
# then install it to /Applications. Mac only.
set -euo pipefail
cd "$(dirname "$0")/../.."
K="$HOME/.config/agent-hands-signing"
security unlock-keychain -p "$(cat "$K/pass")" "$K/signing.keychain-db"
export OPEN_COMPUTER_USE_CODESIGN_MODE=identity
export OPEN_COMPUTER_USE_CODESIGN_IDENTITY="Agent Hands Local Signing"
export OPEN_COMPUTER_USE_CODESIGN_KEYCHAIN="$K/signing.keychain-db"
export OPEN_COMPUTER_USE_INCLUDE_LOCKED_USE=0
./scripts/build-open-computer-use-app.sh "${1:-release}" 2>&1 | tail -25
