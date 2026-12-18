#!/usr/bin/env bash
# DiiL Autos auto-update for cPanel / DirectAdmin hosting (Go54).
# Runs from cron every 5 minutes. It checks the GitHub release for a new
# DiiL-Autos-cPanel.zip and, if there is one, installs it, restarts the app and
# checks /health. If the new version doesn't come up, it puts the old one back.
# data/ and .env are never touched.
#
# One-time setup, in the hosting terminal:
#   bash ~/domains/diilautos.com/diilautos/auto-update.sh --install
set -u
REL=${DIIL_RELEASE_URL:-https://github.com/AbuBkrrr/safestores/releases/download/diil-autos-apps}
APP_REL=${DIIL_APP_ROOT:-domains/diilautos.com/diilautos}   # app root, relative to $HOME
APP="$HOME/$APP_REL"
URL=${DIIL_HEALTH_URL:-https://diilautos.com/health}
WORK="$HOME/.diil-update"
LOG="$WORK/update.log"
mkdir -p "$WORK"
log() { echo "$(date '+%F %T') $*" >> "$LOG"; }

if [ "${1:-}" = "--install" ]; then
  LINE="*/5 * * * * bash $APP/auto-update.sh >/dev/null 2>&1"
  ( crontab -l 2>/dev/null | grep -v 'diilautos/auto-update.sh'; echo "$LINE" ) | crontab - \
    && echo "Auto-update is on: checks every 5 minutes. Log: $LOG" \
    || echo "Could not set cron here. Add this in the panel's Cron Jobs instead: $LINE"
  exec bash "$APP/auto-update.sh" --now
fi

# one run at a time
exec 9> "$WORK/lock"; flock -n 9 || exit 0

NEW=$(curl -fsSL --max-time 30 "$REL/DiiL-Autos-cPanel.version" 2>/dev/null | tr -dc 'a-f0-9' | head -c 40)
[ -n "$NEW" ] || { [ "${1:-}" = "--now" ] && echo "Could not reach GitHub."; exit 0; }
OLD=$(cat "$APP/.version" 2>/dev/null)
if [ "$NEW" = "$OLD" ]; then [ "${1:-}" = "--now" ] && echo "Already up to date (${NEW:0:7})."; exit 0; fi
[ "${1:-}" != "--now" ] && [ "$NEW" = "$(cat "$WORK/failed" 2>/dev/null)" ] && exit 0   # this version already failed once; wait for the next one
log "updating ${OLD:0:7} -> ${NEW:0:7}"

rm -rf "$WORK/new" "$WORK/prev" && mkdir -p "$WORK/new" "$WORK/prev"
curl -fsSL --max-time 300 -o "$WORK/app.zip" "$REL/DiiL-Autos-cPanel.zip" || { log "download failed"; exit 1; }
( cd "$WORK/new" && { unzip -qo ../app.zip 2>/dev/null || python3 -m zipfile -e ../app.zip . ; } ) || { log "unzip failed"; exit 1; }
[ -f "$WORK/new/src/index.js" ] && [ -f "$WORK/new/public/index.html" ] || { log "zip looks wrong, skipped"; exit 1; }

restart() {  # Passenger restarts the app on its next request when tmp/restart.txt changes (no panel lock needed)
  mkdir -p "$APP/tmp" && touch "$APP/tmp/restart.txt"
}
hard_restart() {  # only if the soft restart didn't work; timeout so a stuck panel lock can't hang cron
  timeout 90 cloudlinux-selector restart --json --interpreter nodejs --app-root "$APP_REL" >> "$LOG" 2>&1
}
HOST=$(echo "$URL" | sed -E 's#^https?://([^/:]+).*#\1#')
healthy() {  # up to 2 minutes; also asks this server directly, in case it can't reach its own domain from inside
  local out
  for _ in $(seq 24); do
    sleep 5
    out=$(curl -sSL --max-time 10 "$URL" 2>&1) && echo "$out" | grep -q '"ok":true' && return 0
    curl -ksSL --max-time 10 --resolve "$HOST:443:127.0.0.1" "$URL" 2>/dev/null | grep -q '"ok":true' && return 0
  done
  log "health check failed: $(echo "$out" | head -c 300 | tr '\n' ' ')"; return 1
}
npm_install() {
  local venv; venv=$(ls -d "$HOME/nodevenv/$APP_REL"/*/bin/activate 2>/dev/null | tail -1)
  [ -n "$venv" ] || return 0
  ( set +u; . "$venv" && cd "$APP" && npm install --omit=dev --no-audit --no-fund >> "$LOG" 2>&1 ) || log "npm install failed (see above)"
}

# keep the current version so it can be put back
for f in src public package.json package-lock.json auto-update.sh .version; do [ -e "$APP/$f" ] && cp -a "$APP/$f" "$WORK/prev/"; done
LOCK_CHANGED=1; cmp -s "$WORK/new/package-lock.json" "$APP/package-lock.json" && LOCK_CHANGED=0

swap_in() {  # $1 = folder to install from
  rm -rf "$APP/src" "$APP/public"
  cp -a "$1/." "$APP/"
}
swap_in "$WORK/new"
echo "$NEW" > "$APP/.version"
[ "$LOCK_CHANGED" = 1 ] && npm_install
restart
if healthy || { hard_restart; healthy; }; then
  log "ok, now on ${NEW:0:7}"; [ "${1:-}" = "--now" ] && echo "Updated to ${NEW:0:7}."
else
  echo "$NEW" > "$WORK/failed"
  log "new version did not start; putting ${OLD:0:7} back"
  swap_in "$WORK/prev"; [ -n "$OLD" ] || rm -f "$APP/.version"
  [ "$LOCK_CHANGED" = 1 ] && npm_install
  restart; healthy || hard_restart
  [ "${1:-}" = "--now" ] && echo "New version failed to start, kept the old one. See $LOG"
  exit 1
fi
