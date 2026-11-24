#!/usr/bin/env bash
# Install the unified cua MCP server.
#   On the Mac:  scripts/cua/install.sh mac [OCU.app]   copies scripts/cua + scripts/node-repl to
#                ~/.local/share/cua and writes ~/.local/bin/cua-mcp (runs node there). Default runtime is
#                /Applications/Open Computer Use.app. With OCU.app (a build signed with the same identity,
#                so it shares the TCC grants) it is copied to ~/.local/share/cua/runtime and runs as its own
#                app agent (socket namespace "cua"), never replacing the installed app's agent.
#   On a remote: scripts/cua/install.sh remote [ssh-host]   writes ~/.local/bin/cua-mcp that runs the Mac
#                                             server over one multiplexed ssh connection.
# Registration (per host, personal Claude):  claude mcp add -s user cua -- ~/.local/bin/cua-mcp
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
# cua MCP server (installed by open-computer-use scripts/cua/install.sh)
$runtime_env
exec "$node_bin" "$dest/scripts/cua/cua-mcp.mjs" "\$@"
SH
    ;;
  remote)
    host="${2:-mac}"
    cat > "$bin/cua-mcp" <<SH
#!/bin/sh
# cua MCP server on the Mac, over ssh. ControlMaster reuses one TCP+auth session, so starting
# a new MCP session costs one channel open instead of a full handshake.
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
