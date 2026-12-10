#!/usr/bin/env bash
# Installs or updates ubereats on kilo: a clean checkout of origin/main in
# ~/.local/opt/ubereats, its unit, the 2 triggers (satchel watch's after-sync
# hook and a drop-in on the fallback sync), and the MCP server at user scope.
set -euo pipefail
export XDG_RUNTIME_DIR=${XDG_RUNTIME_DIR:-/run/user/$(id -u)}
repo=${UBEREATS_REPO:-git@github.com:zyx1121/ubereats.git}
dir=$HOME/.local/opt/ubereats
if [ -d "$dir/.git" ]; then
  git -C "$dir" fetch -q origin main && git -C "$dir" reset -q --hard origin/main
else
  git clone -q "$repo" "$dir"
fi
(cd "$dir" && bun install --frozen-lockfile --production --silent)
units=$HOME/.config/systemd/user
mkdir -p "$units/satchel-sync.service.d"
cp "$dir/deploy/kilo/ubereats.service" "$units/"
cp "$dir/deploy/kilo/after-satchel.conf" "$units/satchel-sync.service.d/ubereats.conf"
# satchel watch runs this hook after each sync it starts; add the unit once.
hook=$HOME/.local/bin/satchel-after-sync
if [ -f "$hook" ] && ! grep -q 'ubereats\.service' "$hook"; then
  cp "$hook" "$hook.bak-$(date +%Y%m%d%H%M%S)"
  sed -i 's/^\(exec systemctl --user start --no-block .*\)$/\1 ubereats.service/' "$hook"
  grep -q 'ubereats\.service' "$hook" || { echo "could not add ubereats.service to $hook" >&2; exit 1; }
fi
install -d -m 700 "$HOME/.local/share/ubereats"
systemctl --user daemon-reload
# The MCP server for Claude Code sessions on kilo (home included).
if command -v claude >/dev/null; then
  claude mcp remove -s user ubereats >/dev/null 2>&1 || true
  claude mcp add -s user ubereats -- "$HOME/.local/bin/bun" "$dir/src/cli.ts" mcp >/dev/null
fi
echo "installed $(git -C "$dir" rev-parse --short HEAD)"
