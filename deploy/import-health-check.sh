#!/usr/bin/env bash
# Periodic health monitor for the hourly MangaBall import (and any ad-hoc
# import container that happens to be running).
# Install via crontab: `*/30 * * * * /path/to/deploy/import-health-check.sh`
# Alerts via Telegram on: repeated 403/429 in daily log, stuck import container,
# high disk, DB down.
set -u

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ENV_FILE="${SCRIPT_DIR}/.env.deploy"
[ -f "$ENV_FILE" ] || exit 0
set -a; source "$ENV_FILE"; set +a

notify() { "${SCRIPT_DIR}/telegram-notify.sh" "$1" || true; }

LOG_DIR="/var/log/comichub"
DISK_ALERT_PCT="${DISK_ALERT_PCT:-85}"
COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-comichub}"

# 1. Error-rate check — count NEW 403/429 lines since previous health run in
# the current day's daily-import log. Stateful: persist last-seen line count
# so we only alert on fresh errors.
LATEST_LOG=$(ls -1t "$LOG_DIR"/import-daily-*.log 2>/dev/null | head -1 || true)
STATE_DIR="/tmp/comichub-health"
mkdir -p "$STATE_DIR"
if [ -n "${LATEST_LOG:-}" ] && [ -f "$LATEST_LOG" ]; then
  STATE_FILE="${STATE_DIR}/$(basename "$LATEST_LOG").lastline"
  LAST_LINE=$(cat "$STATE_FILE" 2>/dev/null || echo 0)
  TOTAL_LINES=$(wc -l < "$LATEST_LOG" 2>/dev/null | tr -dc '0-9' || echo 0)
  if [ "${TOTAL_LINES:-0}" -gt "${LAST_LINE:-0}" ]; then
    NEW_ERR=$(tail -n "+$((LAST_LINE + 1))" "$LATEST_LOG" 2>/dev/null | grep -cE "API (403|429)" || true)
    echo "$TOTAL_LINES" > "$STATE_FILE"
    if [ "${NEW_ERR:-0}" -gt 10 ]; then
      notify "🚨 Import health: ${NEW_ERR} new API 403/429 since last check — IP may be blocked. Check proxy rotation / rotate PROXY_URLS."
    fi
  fi
fi

# 2. Stuck import container — running for >30 min. MangaBall hourly is
# normally <5 min; anything past 30 min is almost certainly hung.
RUNNING_IMPORT=$(docker ps --format "{{.Names}}\t{{.CreatedAt}}" 2>/dev/null \
  | grep "${COMPOSE_PROJECT_NAME}-import" | head -1 || true)
if [ -n "${RUNNING_IMPORT:-}" ]; then
  CONTAINER=$(echo "$RUNNING_IMPORT" | awk '{print $1}')
  STARTED=$(docker inspect -f '{{.State.StartedAt}}' "$CONTAINER" 2>/dev/null || echo "")
  if [ -n "$STARTED" ]; then
    AGE=$(( $(date +%s) - $(date -d "$STARTED" +%s 2>/dev/null || echo 0) ))
    if [ "$AGE" -gt 1800 ]; then
      notify "⏱ Import health: ${CONTAINER} running for ${AGE}s — STUCK?"
    fi
  fi
fi

# 3. Disk usage
PCT=$(df --output=pcent / 2>/dev/null | tail -1 | tr -dc '0-9' || echo 0)
if [ -n "$PCT" ] && [ "$PCT" -ge "$DISK_ALERT_PCT" ]; then
  notify "💾 Import health: disk ${PCT}% — critical. Upgrade VPS."
fi

# 4. DB connectivity
if ! docker exec "${COMPOSE_PROJECT_NAME}-postgres-1" psql -U comichub -d comichub -c "SELECT 1" > /dev/null 2>&1; then
  notify "🔌 Import health: DB unreachable."
fi

exit 0
