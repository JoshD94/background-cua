#!/bin/sh
# Link agent-secrets into ~/.local/bin, create private config dirs, install the lock/sync LaunchAgent.
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
umask 077
mkdir -p "$HOME/.local/bin" "$HOME/.config/agent-secrets/secrets" "$HOME/.local/state/agent-secrets"
chmod 700 "$HOME/.config/agent-secrets" "$HOME/.config/agent-secrets/secrets" "$HOME/.local/state/agent-secrets"
ln -sf "$here/bin/agent-secrets" "$HOME/.local/bin/agent-secrets"
ln -sf "$here/bin/agent-secrets-askpass" "$HOME/.local/bin/agent-secrets-askpass"
# Keep plaintext unlock credentials out of Time Machine backups.
tmutil addexclusion "$HOME/.config/agent-secrets/secrets" 2>/dev/null || true
if [ ! -f "$HOME/.config/agent-secrets/config.json" ]; then
  printf '{\n  "server_url": null,\n  "lock_after_minutes": 30\n}\n' > "$HOME/.config/agent-secrets/config.json"
fi
command -v bw >/dev/null 2>&1 || [ -x /opt/homebrew/bin/bw ] || echo "note: install the Bitwarden CLI: brew install bitwarden-cli"
/usr/bin/python3 "$here/bin/agent-secrets" launchd install
/usr/bin/python3 "$here/bin/agent-secrets" status || true
