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
    printf '#!/bin/sh\nexec "%s" "%s/cua-report.mjs" "$@"\n' "$node_bin" "$release" > "$bin/cua-report"
    chmod 755 "$bin/cua-report"
    running="$(ps -axww -o command)"
    for old in "$share"/releases/*; do
      [ "$old" = "$release" ] || grep -qF "$old/" <<<"$running" || rm -rf "$old"
    done
    grep -qF "$share/scripts/" <<<"$running" || rm -rf "$share/scripts" "$share/runtime"
    ;;
  remote)
    host="${2:-mac}"
    here="$(cd "$(dirname "$0")" && pwd)"
    report="$HOME/.local/share/cua/report"
    mkdir -p "$report"
    cp "$here/cua-report.mjs" "$here/calllog.mjs" "$here/elements.mjs" "$here/util.mjs" "$here/remote-relay.mjs" "$report/"
    node_bin="$(command -v node)"
    cat > "$bin/cua-report" <<SH
#!/bin/sh
logs="\$HOME/.local/state/cua/logs"
mkdir -p "\$logs"
rsync -a -e "ssh -o BatchMode=yes -o ConnectTimeout=10" $host:Library/Logs/cua/ "\$logs/" || echo "($host unreachable: report from the Yoga copy)" >&2
find "\$logs" -name 'cua-*.jsonl' -mtime +30 -delete
exec "$node_bin" "$report/cua-report.mjs" --dir "\$logs" "\$@"
SH
    chmod 755 "$bin/cua-report"
    cat > "$bin/cua-mcp" <<SH
#!/bin/sh
mkdir -p "\$HOME/.ssh/cm"
set -- ssh -T -o BatchMode=yes -o ConnectTimeout=10 -o ServerAliveInterval=30 \\
  -o ControlMaster=auto -o ControlPath="\$HOME/.ssh/cm/cua-%C" -o ControlPersist=30m \\
  $host CUA_CLIENT=yoga .local/bin/cua-mcp
[ -x "$node_bin" ] && exec "$node_bin" "$report/remote-relay.mjs" "\$@"
exec "\$@"
SH
    ;;
  *) echo "usage: $0 mac|remote [host]" >&2; exit 2 ;;
esac
chmod 755 "$bin/cua-mcp"
echo "installed $bin/cua-mcp ($mode)"
