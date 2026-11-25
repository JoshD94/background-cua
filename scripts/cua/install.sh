#!/usr/bin/env bash
set -euo pipefail
mode="${1:-mac}"
bin="$HOME/.local/bin"
mkdir -p "$bin"
case "$mode" in
  mac)
    here="$(cd "$(dirname "$0")" && pwd)"
    share="$HOME/.local/share/cua"
    release="$share/releases/$(date +%Y%m%d-%H%M%S)"
    mkdir -p "$release"
    rsync -a --exclude tests --exclude bench --exclude lint.mjs --exclude README.md "$here/" "$release/"
    node_bin="$(command -v node || echo /opt/homebrew/bin/node)"
    printf '#!/bin/sh\nexec "%s" "%s/cua-mcp.mjs" "$@"\n' "$node_bin" "$release" > "$bin/cua-mcp"
    running="$(ps -axww -o command)"
    for old in "$share"/releases/*; do
      [ "$old" = "$release" ] || grep -qF "$old/" <<<"$running" || rm -rf "$old"
    done
    grep -qF "$share/scripts/" <<<"$running" || rm -rf "$share/scripts" "$share/runtime"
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
