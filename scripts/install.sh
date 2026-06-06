#!/usr/bin/env bash
#
# Install the AI API Usage widget into Übersicht.
#
# By default it COPIES the widget into the Übersicht widgets folder and rewrites
# the `command` line with this machine's absolute `node` path and repo path
# (Übersicht's non-interactive shell has neither nvm nor `node` on PATH).
#
# Use `--symlink` to symlink instead (for live editing); in that mode the paths
# already written in the source widget are used as-is.
#
# Usage:
#   scripts/install.sh            # copy + rewrite paths (recommended)
#   scripts/install.sh --symlink  # symlink source (paths must be absolute)

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
WIDGET_SRC="$REPO_DIR/widget/api-usage.jsx"
WIDGETS_DIR="$HOME/Library/Application Support/Übersicht/widgets"
TARGET="$WIDGETS_DIR/api-usage.jsx"
CONFIG_DIR="$HOME/.config/api-usage-monitor"
CONFIG_FILE="$CONFIG_DIR/.env"

MODE="copy"
[[ "${1:-}" == "--symlink" ]] && MODE="symlink"

# ── Detect absolute node path ────────────────────────────────
NODE_BIN="$(command -v node || true)"
if [[ -z "$NODE_BIN" ]]; then
  echo "✗ node not found on PATH. Install Node 18+ (brew install node) and retry." >&2
  exit 1
fi
# Resolve to an absolute path.
NODE_BIN="$(cd "$(dirname "$NODE_BIN")" && pwd)/$(basename "$NODE_BIN")"
echo "• node:  $NODE_BIN"
echo "• repo:  $REPO_DIR"

# ── Übersicht widgets dir must exist ─────────────────────────
if [[ ! -d "$WIDGETS_DIR" ]]; then
  echo "✗ Übersicht widgets folder not found:" >&2
  echo "    $WIDGETS_DIR" >&2
  echo "  Install + launch Übersicht once, then re-run:" >&2
  echo "    brew install --cask ubersicht" >&2
  exit 1
fi

# ── Install ──────────────────────────────────────────────────
if [[ "$MODE" == "symlink" ]]; then
  ln -sf "$WIDGET_SRC" "$TARGET"
  echo "✓ symlinked widget → $TARGET"
  echo "  NOTE: ensure the command paths in $WIDGET_SRC are absolute & correct."
else
  CMD="$NODE_BIN $REPO_DIR/fetcher/index.js"
  # Rewrite the `export const command = "...";` (handles one- or two-line form).
  perl -0777 -pe \
    "s#export const command =\\s*\"[^\"]*\";#export const command = \"$CMD\";#s" \
    "$WIDGET_SRC" > "$TARGET"
  echo "✓ installed widget → $TARGET"
  echo "  command: $CMD"
fi

# ── Config reminder ──────────────────────────────────────────
echo ""
if [[ -f "$CONFIG_FILE" ]]; then
  echo "✓ config present: $CONFIG_FILE"
else
  echo "⚠ No config yet. Create it (keys live OUTSIDE the repo):"
  echo "    mkdir -p \"$CONFIG_DIR\""
  echo "    cp \"$REPO_DIR/.env.example\" \"$CONFIG_FILE\""
  echo "    chmod 600 \"$CONFIG_FILE\""
  echo "    \$EDITOR \"$CONFIG_FILE\"   # paste your keys"
fi

echo ""
echo "Done. Übersicht should pick up the widget within a few seconds."
echo "If not, open Übersicht's menu → Refresh All Widgets."
