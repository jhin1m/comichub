#!/usr/bin/env bash
set -euo pipefail

# Run import scripts inside a temporary container with devDeps + TypeScript source.
# Uses the backend build stage (has tsx, drizzle, all deps).
#
# Usage:
#   ./deploy/run-import.sh mangaball --recent --from 1 --to 5  # hourly cron
#   ./deploy/run-import.sh mangaball --from 1 --to 5 --sort 6  # bulk popular
#   ./deploy/run-import.sh mangaball <slug>                    # single title
#   ./deploy/run-import.sh comix --from 1 --to 5               # legacy bulk
#   ./deploy/run-import.sh weebdex --lang vi                   # pass any flags
#   ./deploy/run-import.sh mangabaka --dry                     # dry run
#   ./deploy/run-import.sh atsumaru
#   ./deploy/run-import.sh seed                                # seed database

GREEN='\033[0;32m'; RED='\033[0;31m'; NC='\033[0m'
info()  { echo -e "${GREEN}[✓]${NC} $1"; }
error() { echo -e "${RED}[✗]${NC} $1"; exit 1; }

# Load config
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ENV_FILE="${SCRIPT_DIR}/.env.deploy"
[ -f "$ENV_FILE" ] || error ".env.deploy not found"
set -a; source "$ENV_FILE"; set +a

APP_DIR="${APP_DIR:-/var/www/comichub}"
cd "$APP_DIR" || error "APP_DIR not found: $APP_DIR"

SOURCE="${1:-}"
[ -n "$SOURCE" ] || error "Usage: $0 <source> [args...]
  Sources: mangaball, comix, weebdex, mangabaka, atsumaru, seed"
shift

# Build import image from backend build stage (cached if no changes)
IMAGE="${COMPOSE_PROJECT_NAME}-import"
info "Building import image (build stage)..."
docker build --target build -t "$IMAGE" ./backend -q

# Determine argv — pass as exec-form to preserve arg boundaries.
if [ "$SOURCE" = "seed" ]; then
  set -- npx tsx --env-file=.env src/database/seed/seed.ts "$@"
else
  set -- npx tsx --tsconfig tsconfig.json "src/scripts/${SOURCE}-import.ts" "$@"
fi

info "Running: $*"
DOCKER_TTY=""
[ -t 0 ] && DOCKER_TTY="-it"

# Checkpoint volume — persist comix-import progress across container runs.
# Host /data/comix → container /data (comix-import.ts default --checkpoint-file ./comix-checkpoint.json
# is overridden via --checkpoint-file /data/comix-checkpoint.json from the orchestrator).
CHECKPOINT_MOUNT=()
if [ "$SOURCE" = "comix" ]; then
  mkdir -p /data/comix 2>/dev/null || true
  [ -d /data/comix ] && CHECKPOINT_MOUNT=(-v /data/comix:/data)
fi

docker run --rm $DOCKER_TTY \
  --network "${COMPOSE_PROJECT_NAME}_default" \
  -e DATABASE_URL="postgresql://comichub:${DB_PASSWORD}@postgres:5432/comichub" \
  -e REDIS_URL="redis://redis:6379" \
  -e USE_PROXY="${USE_PROXY:-0}" \
  -e PROXY_URL="${PROXY_URL:-}" \
  -e PAGE_RETRY_MAX="${PAGE_RETRY_MAX:-3}" \
  -e PAGE_RETRY_BACKOFF="${PAGE_RETRY_BACKOFF:-5,15,45}" \
  "${CHECKPOINT_MOUNT[@]}" \
  "$IMAGE" "$@"
