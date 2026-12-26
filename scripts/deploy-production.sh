#!/usr/bin/env bash
# Run detached from SSH so a lost connection cannot interrupt a Docker build.
set -Eeuo pipefail
sha="${1:?commit required}"
no_cache="${2:-0}"
[[ "$sha" =~ ^[0-9a-f]{40}$ ]] || exit 2
base="/tmp/pass24-deploy-$sha"
finish() {
  result="${1:-$?}"
  printf '%s\n' "$result" > "$base.exit.tmp"
  mv -f "$base.exit.tmp" "$base.exit"
  echo "Deployment exit: $result"
}
trap finish EXIT
exec 9>/tmp/pass24-production-deploy.lock
flock -w 1800 9
cd /opt/pass24front
git fetch origin main
if [ "$(git rev-parse origin/main)" != "$sha" ]; then
  echo "A newer main commit exists; skipping stale deployment."
  exit 3
fi
COMPOSE=(docker compose -f docker-compose.yml -f docker-compose.prod.yml --env-file .env)
if [ "$(docker inspect --format '{{.State.Running}}' pass24-mongo)" = "false" ]; then
  "${COMPOSE[@]}" start --wait --wait-timeout 120 mongo
  "${COMPOSE[@]}" start backend frontend
fi
if sudo -n true 2>/dev/null; then
  sudo -n bash ./scripts/mongo-backup.sh
else
  bash ./scripts/mongo-backup.sh
fi
update=$(mktemp /tmp/pass24-update.XXXXXX)
trap 'result=$?; rm -f "$update"; finish "$result"' EXIT
git show "$sha:scripts/update.sh" > "$update"
chmod +x "$update"
export COMPOSE_PARALLEL_LIMIT=1
APP_DIR="$PWD" BRANCH=main NO_CACHE="$no_cache" bash "$update"
"${COMPOSE[@]}" exec -T backend node scripts/check-integrations.cjs
