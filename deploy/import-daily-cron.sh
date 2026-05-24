#!/usr/bin/env bash
# Hourly incremental MangaBall import — pulls pages 1-5 of the
# /recently-updated-chapter/ feed (12 titles/page = 60 titles whose latest
# chapter was published most recently). This is the right feed for catching
# new chapter releases — advanced-search sort=0 returns "latest-created
# TITLES" and barely moves hour-to-hour, missing chapters released on
# already-known titles. The MangaBaka cover resolver runs per-title inside
# the import (commit a57721e3).
# Install via crontab: `0 * * * * /path/to/deploy/import-daily-cron.sh`
#
# flock guard prevents overlapping runs in case a previous invocation is still
# active when the next tick fires (network slowness, image-heavy batch, etc).
set -u

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
LOG_DIR="/var/log/comichub"
LOG="${LOG_DIR}/import-daily-$(date +%Y%m%d).log"
LOCK_FILE="/var/lock/comichub-import-daily.lock"

mkdir -p "$LOG_DIR"

# Acquire non-blocking lock. If held → previous run still active → skip silently.
exec 9>"$LOCK_FILE"
if ! flock -n 9; then
  echo "[$(date -Iseconds)] Skip — previous run still active" >> "$LOG"
  exit 0
fi

echo "[$(date -Iseconds)] Incremental MangaBall import starting" >> "$LOG"

"${SCRIPT_DIR}/run-import.sh" mangaball \
  --recent \
  --from 1 --to 5 \
  --lang en \
  >> "$LOG" 2>&1
RC=$?

echo "[$(date -Iseconds)] Incremental MangaBall import exit=$RC" >> "$LOG"

# Telegram notify only when something noteworthy happened — avoids 48 silent
# pings/day. MangaBall summary line ends with: chapters=N images=M title_failures=K.
TAIL=$(tail -15 "$LOG")
CH=$(echo "$TAIL" | grep -oE 'chapters=[0-9]+' | tail -1 | grep -oE '[0-9]+' || echo 0)
FAIL=$(echo "$TAIL" | grep -oE 'title_failures=[0-9]+' | tail -1 | grep -oE '[0-9]+' || echo 0)

if [ "$RC" -ne 0 ] || [ "${FAIL:-0}" -gt 0 ] || [ "${CH:-0}" -gt 0 ]; then
  "${SCRIPT_DIR}/telegram-notify.sh" "📥 MangaBall import rc=$RC ch=$CH fail=$FAIL
\`\`\`
${TAIL}
\`\`\`" || true
fi

exit $RC
