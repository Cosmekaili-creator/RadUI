#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# A throwaway Radicale that is configured like a production one, for the performance bench: up | down | status
#
#   bcrypt cost 12, cache_logins on (120 s, failed logins not cached), auth delay 1, max_connections 32,
#   logging at warning, no mtime item cache. Runs as the CURRENT user on 127.0.0.1 only, all files below
#   $RADUI_THROWAWAY_DIR/bench (git-ignored), removed by `down`.
#
# `up` creates the account `alice` (random password in <dir>/passwords, mode 600, never printed), two calendars
# seeded by FILESYSTEM COPY with tools/bench/gen-calendar.py (`big`: 2,000 events, `mix`: 1,500 events + 500 tasks),
# and then reads both once so that Radicale builds its item cache and its sync-history cache BEFORE anything is timed
# (these one-off costs are 20 s and more per collection). Run the whole bench sequence under the memory cap, see
# docs/testing.md ("Performance bench").
#
# Environment (or KEY=value lines in the git-ignored .env.local): RADICALE_BIN (radicale), RADUI_THROWAWAY_DIR
# (<repo>/.throwaway), RADUI_RADICALE_PORT (15232), PYTHON (python3; must have bcrypt), RADUI_BENCH_COUNT (2000).
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

load_env_local() {
  local f="$REPO/.env.local" k v
  [ -f "$f" ] || return 0
  while IFS='=' read -r k v; do
    case "$k" in
      RADICALE_BIN|RADUI_THROWAWAY_DIR|RADUI_RADICALE_PORT|PYTHON|RADUI_BENCH_COUNT)
        v="${v%\"}"; v="${v#\"}"
        if [ -z "${!k:-}" ]; then export "$k=$v"; fi ;;
    esac
  done < <(grep -E '^[A-Z_]+=' "$f" || true)
}
load_env_local

RADICALE_BIN="${RADICALE_BIN:-radicale}"
PORT="${RADUI_RADICALE_PORT:-15232}"
COUNT="${RADUI_BENCH_COUNT:-2000}"
BASE_RAW="${RADUI_THROWAWAY_DIR:-$REPO/.throwaway}"
case "$BASE_RAW" in /*) ;; *) BASE_RAW="$REPO/${BASE_RAW#./}" ;; esac
DIR="$(realpath -m "$BASE_RAW")/bench"
MARKER="$DIR/.radui-bench"
PIDFILE="$DIR/radicale.pid"
CONF="$DIR/config"
LOG="$DIR/radicale.log"

die() { echo "radicale-livelike.sh: $*" >&2; exit 1; }

check_dir_safe() {
  case "$DIR" in
    /var/lib|/var/lib/*|/etc|/etc/*|/|/usr|/usr/*|/home|"$HOME") die "refusing directory $DIR" ;;
  esac
  case "$DIR" in */bench) ;; *) die "unexpected directory $DIR" ;; esac
}

port_in_use() {
  if command -v ss >/dev/null 2>&1; then
    [ -n "$(ss -H -ltn "sport = :$PORT" 2>/dev/null)" ]
  else
    (exec 3<>"/dev/tcp/127.0.0.1/$PORT") 2>/dev/null
  fi
}

running_pid() {
  local pid
  [ -f "$PIDFILE" ] || return 1
  pid="$(cat "$PIDFILE")"
  [[ "$pid" =~ ^[0-9]+$ ]] || return 1
  tr '\0' ' ' < "/proc/$pid/cmdline" 2>/dev/null | grep -qF -- "$CONF" || return 1
  echo "$pid"
}

pick_python() {
  local py bin
  bin="$(command -v "$RADICALE_BIN" 2>/dev/null || echo "$RADICALE_BIN")"
  for py in "${PYTHON:-python3}" "$(dirname "$bin")/python"; do
    if "$py" -c 'import bcrypt' >/dev/null 2>&1; then echo "$py"; return 0; fi
  done
  return 1
}

# curl as alice; the password goes through a config file on a pipe, never on a command line
dav() { # method path [extra curl args...]
  local method="$1" path="$2"; shift 2
  curl -s -o /dev/null -m 600 -w '%{http_code}' -X "$method" \
    -K <(printf 'user = "alice:%s"\n' "$(cut -d: -f2- "$DIR/passwords")") "$@" "http://127.0.0.1:$PORT$path"
}

cmd_up() {
  local py pid i code col
  check_dir_safe
  if ! command -v "$RADICALE_BIN" >/dev/null 2>&1 && [ ! -x "$RADICALE_BIN" ]; then die "radicale binary not found (set RADICALE_BIN)"; fi
  if running_pid >/dev/null; then die "already running (pid $(running_pid))"; fi
  if port_in_use; then die "port $PORT is already in use"; fi
  if [ -e "$DIR" ] && [ ! -f "$MARKER" ]; then die "$DIR exists and is not a bench dir"; fi
  py="$(pick_python)" || die "no python with the bcrypt module found"
  mkdir -p "$DIR/collections"; chmod 700 "$DIR"; : > "$MARKER"
  (
    umask 077
    DIR="$DIR" "$py" - <<'PYEOF'
import bcrypt, os, secrets
d = os.environ["DIR"]
pw = secrets.token_urlsafe(18)
h = bcrypt.hashpw(pw.encode(), bcrypt.gensalt(rounds=12)).decode()
for fn, text in (("users", "alice:%s\n" % h), ("passwords", "alice:%s\n" % pw)):
    fd = os.open(os.path.join(d, fn), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as fh:
        fh.write(text)
PYEOF
  )
  cat > "$DIR/rights" <<'RIGHTSEOF'
[root]
user: .+
collection:
permissions: R

[principal]
user: .+
collection: {user}
permissions: RW

[own-collections]
user: .+
collection: {user}/[^/]+
permissions: rw
RIGHTSEOF
  cat > "$CONF" <<CONFEOF
[server]
hosts = 127.0.0.1:$PORT
max_connections = 32

[auth]
type = htpasswd
htpasswd_filename = $DIR/users
htpasswd_encryption = bcrypt
delay = 1
cache_logins = True
cache_successful_logins_expiry = 120
cache_failed_logins_max_count = 0

[rights]
type = from_file
file = $DIR/rights

[storage]
filesystem_folder = $DIR/collections

[logging]
level = warning
CONFEOF
  nohup "$RADICALE_BIN" --config "$CONF" </dev/null >"$LOG" 2>&1 &
  pid=$!
  echo "$pid" > "$PIDFILE"
  for i in $(seq 1 100); do
    kill -0 "$pid" 2>/dev/null || { tail -n 20 "$LOG" >&2; die "radicale exited during startup"; }
    code="$(curl -s -o /dev/null -m 3 -w '%{http_code}' -X PROPFIND "http://127.0.0.1:$PORT/" 2>/dev/null || true)"
    if [ -n "$code" ] && [ "$code" != "000" ]; then break; fi
    sleep 0.2
  done
  [ "$(dav PROPFIND / -H 'Depth: 0')" = "207" ] || die "alice cannot sign in"
  for col in big mix; do
    code="$(dav MKCALENDAR "/alice/$col/" -H 'Content-Type: application/xml' --data '<?xml version="1.0"?><C:mkcalendar xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><set><prop><displayname>'"$col"'</displayname></prop></set></C:mkcalendar>')"
    [ "$code" = "201" ] || die "MKCALENDAR $col answered $code"
  done
  "$py" "$REPO/tools/bench/gen-calendar.py" "$DIR/collections/collection-root/alice/big" "$COUNT" >/dev/null
  "$py" "$REPO/tools/bench/gen-calendar.py" "$DIR/collections/collection-root/alice/mix" "$COUNT" --mix >/dev/null
  # warm the item cache (a whole-collection read) and the sync-history cache (an empty-token sync-collection)
  for col in big mix; do
    [ "$(dav GET "/alice/$col/")" = "200" ] || die "warm-up read of $col failed"
    [ "$(dav REPORT "/alice/$col/" -H 'Depth: 1' -H 'Content-Type: application/xml' --data '<?xml version="1.0"?><sync-collection xmlns="DAV:"><sync-token/><sync-level>1</sync-level><prop><getetag/></prop></sync-collection>')" = "207" ] || die "warm-up sync of $col failed"
  done
  echo "bench radicale up on 127.0.0.1:$PORT (pid $pid), $COUNT items per calendar, caches warm"
}

cmd_down() {
  local pid i
  check_dir_safe
  if pid="$(running_pid)"; then
    kill "$pid" 2>/dev/null || true
    for i in $(seq 1 50); do kill -0 "$pid" 2>/dev/null || break; sleep 0.1; done
    if kill -0 "$pid" 2>/dev/null; then kill -9 "$pid" 2>/dev/null || true; fi
  fi
  if [ -f "$MARKER" ]; then
    rm -rf -- "$DIR"
  elif [ -e "$DIR" ]; then
    die "$DIR is not a bench dir (no marker); left untouched"
  fi
  echo "bench radicale down"
}

cmd_status() {
  local pid
  if pid="$(running_pid)"; then echo "running (pid $pid) on 127.0.0.1:$PORT"; else echo "not running"; return 1; fi
}

case "${1:-}" in
  up) cmd_up ;;
  down) cmd_down ;;
  status) cmd_status ;;
  *) echo "usage: $0 up|down|status" >&2; exit 2 ;;
esac
