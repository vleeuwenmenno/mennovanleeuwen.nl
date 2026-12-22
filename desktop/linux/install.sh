#!/bin/sh
# Puts MvL Agents in your own ~/.local (no root). `./install.sh --remove` takes it out again.
set -e
cd "$(dirname "$0")"
bin="$HOME/.local/bin"
data="${XDG_DATA_HOME:-$HOME/.local/share}"
entry="$data/applications/nl.mvlos.agents.desktop"
icon="$data/icons/hicolor/512x512/apps/nl.mvlos.agents.png"
if [ "$1" = "--remove" ]; then
  rm -f "$bin/mvl-agents" "$entry" "$icon" "$data/applications/nl.mvlos.agents-signin.desktop"
  echo "Removed. Settings and the sign-in are in ~/.config/nl.mvlos.agents and $data/nl.mvlos.agents."
  exit
fi
mkdir -p "$bin" "$data/applications" "$(dirname "$icon")"
install -m 755 mvl-agents "$bin/mvl-agents"
install -m 644 nl.mvlos.agents.png "$icon"
sed "s|^Exec=.*|Exec=\"$bin/mvl-agents\"|" nl.mvlos.agents.desktop > "$entry"
update-desktop-database "$data/applications" 2>/dev/null || true
echo "Installed: MvL Agents is in your launcher ($bin/mvl-agents)."
