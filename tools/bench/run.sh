#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# The whole bench sequence in one process tree: free-memory check, throwaway Radicale up, node bench, Radicale down
# (also on error or interruption, through a trap). Start it under the memory cap:
#
#   sudo -n systemd-run --scope --quiet --uid=$(id -u) --gid=$(id -g) -p MemoryMax=2G -p MemorySwapMax=0 -- \
#     timeout 600 tools/bench/run.sh [--label NAME] [--json FILE]      (or: make bench)
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
NODE="${NODE:-node}"

avail="$(free -m | awk '/^Mem:/ {print $7}')"
if [ "${avail:-0}" -lt 2000 ]; then
  echo "run.sh: only ${avail} MB available (need 2000); stop." >&2
  exit 1
fi

cleanup() { "$HERE/radicale-livelike.sh" down >/dev/null 2>&1 || true; }
trap cleanup EXIT INT TERM

"$HERE/radicale-livelike.sh" up
cd "$REPO"
"$NODE" "$HERE/bench.mjs" "$@"
