#!/usr/bin/env bash
set -euo pipefail
mode="${1:-mac}"
bin="$HOME/.local/bin"
mkdir -p "$bin"
case "$mode" in
  mac)
    here="$(cd "$(dirname "$0")" && pwd)"
    dest="$HOME/.local/share/cua/scripts/cua"
    mkdir -p "$dest"
    rsync -a --delete --delete-excluded --exclude tests --exclude bench --exclude lint.mjs --exclude README.md "$here/" "$dest/"
    rm -rf "$HOME/.local/share/cua/scripts/node-repl" "$HOME/.local/share/cua/runtime"
    node_bin="$(command -v node || echo /opt/homebrew/bin/node)"
    printf '#!/bin/sh\nexec "%s" "%s/cua-mcp.mjs" "$@"\n' "$node_bin" "$dest" > "$bin/cua-mcp"
    ;;
  remote)
    host="${2:-mac}"
    cat > "$bin/cua-mcp" <<SH
#!/bin/sh
mkdir -p "\$HOME/.ssh/cm"
exec ssh -T -o BatchMode=yes -o ConnectTimeout=10 -o ServerAliveInterval=30 \\
  -o ControlMaster=auto -o ControlPath="\$HOME/.ssh/cm/cua-%C" -o ControlPersist=30m \\
  $host .local/bin/cua-mcp
SH
    ;;
  *) echo "usage: $0 mac|remote [host]" >&2; exit 2 ;;
esac
chmod 755 "$bin/cua-mcp"
echo "installed $bin/cua-mcp ($mode)"
