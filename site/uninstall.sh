#!/usr/bin/env sh
# Uninstall continues on Linux / macOS
# Usage:
#   curl -fsSL https://ankitsamaddar.github.io/cli-continues/uninstall.sh | sh
# Optional environment variables:
#   CONTINUES_INSTALL_DIR Override install dir (default: "$HOME/.local/bin")
#   CONTINUES_PURGE       Set to "1" to also delete "$HOME/.continues" cache/config

set -eu

INSTALL_DIR="${CONTINUES_INSTALL_DIR:-$HOME/.local/bin}"
PURGE="${CONTINUES_PURGE:-0}"

REMOVED=0
for f in "${INSTALL_DIR}/continues" "${INSTALL_DIR}/cont"; do
  if [ -e "$f" ] || [ -L "$f" ]; then
    rm -f "$f"
    echo "Removed $f"
    REMOVED=$((REMOVED + 1))
  fi
done

if [ "$REMOVED" -eq 0 ]; then
  echo "No continues binary found in ${INSTALL_DIR}."
fi

DATA_DIR="${HOME}/.continues"
if [ "$PURGE" = "1" ] && [ -d "$DATA_DIR" ]; then
  rm -rf "$DATA_DIR"
  echo "Removed ${DATA_DIR}"
elif [ -d "$DATA_DIR" ]; then
  echo "Kept ${DATA_DIR} (run with CONTINUES_PURGE=1 to remove cache/config)."
fi

echo "Uninstall complete."
