#!/usr/bin/env bash
set -euo pipefail
mode="${1:-mac}"
bin="$HOME/.local/bin"
mkdir -p "$bin"
case "$mode" in
  mac)
    here="$(cd "$(dirname "$0")/.." && pwd)"
    dest="$HOME/.local/share/cua"
    mkdir -p "$dest/scripts"
    rsync -a --delete --exclude tests --exclude '*.test.mjs' "$here/cua/" "$dest/scripts/cua/"
    rsync -a --delete --exclude '*.test.mjs' "$here/node-repl/" "$dest/scripts/node-repl/"
    node_bin="$(command -v node || echo /opt/homebrew/bin/node)"
    runtime_env=""
    if [ -n "${2:-}" ]; then
      mkdir -p "$dest/runtime"
      rm -rf "$dest/runtime/Open Computer Use.app"
      ditto "$2" "$dest/runtime/Open Computer Use.app"
      runtime_env="export CUA_OCU_COMMAND=\"$dest/runtime/Open Computer Use.app/Contents/MacOS/OpenComputerUse\" OPEN_COMPUTER_USE_AGENT_SOCKET_NAMESPACE=cua"
    fi
    cat > "$bin/cua-mcp" <<SH
#!/bin/sh
$runtime_env
exec "$node_bin" "$dest/scripts/cua/cua-mcp.mjs" "\$@"
SH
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
