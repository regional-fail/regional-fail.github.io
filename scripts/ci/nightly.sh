#!/usr/bin/env bash
# Nightly job in GitHub Actions (the only thing that commits data):
#   1. refresh SEPTA's timetable cache and publish per-day schedules for the Worker
#   2. pull finished days from the Cloudflare Worker into the permanent archive
#   3. append map traces to `traces-YYYY` branches
#   4. one commit to main
# Needs: REPO_URL (authenticated https URL), WORKER_URL; run from the repo root with dependencies installed.
set -euo pipefail

: "${REPO_URL:?REPO_URL must be set}"
: "${WORKER_URL:?WORKER_URL must be set}"
BRANCH="${GITHUB_REF_NAME:-main}"
BOT_NAME="${BOT_NAME:-regional-fail-bot}"
BOT_EMAIL="${BOT_EMAIL:-41898282+github-actions[bot]@users.noreply.github.com}"
WORK="${RUNNER_TEMP:-$(mktemp -d)}/rf"
rm -rf "$WORK" && mkdir -p "$WORK"
commit() { git -c user.name="$BOT_NAME" -c user.email="$BOT_EMAIL" -c commit.gpgsign=false commit -q "$@"; }

# 1. Timetable + schedules
node logger/update_gtfs.mjs
node logger/build_schedules.mjs

# 2. Archive (traces land in $WORK/traces)
TRACES_DIR="$WORK/traces" node logger/pull_archive.mjs

# 3. Traces
if [ -d "$WORK/traces" ]; then
  for yeardir in "$WORK/traces"/*/; do
    year="$(basename "$yeardir")"
    branch="traces-$year"
    dest="$WORK/traces-$year"
    if ! git clone -q --depth 1 --branch "$branch" "$REPO_URL" "$dest" 2>/dev/null; then
      mkdir -p "$dest" && (cd "$dest" && git init -q -b "$branch")
    fi
    mkdir -p "$dest/$year" && cp "$yeardir"*.json.gz "$dest/$year/"
    (
      cd "$dest"
      git add -A
      git diff --cached --quiet || commit -m "traces: $(ls "$yeardir" | sed 's/\.json\.gz$//' | tr '\n' ' ')"
      git push -q "$REPO_URL" "$branch"
    )
  done
fi

# 4. One commit to main
mkdir -p data/stops
git add data/archive data/gtfs data/schedule data/stops
if git diff --cached --quiet; then echo "nothing to commit"; exit 0; fi
days="$(git diff --cached --name-only -- data/archive | sed -n 's#data/archive/\([0-9]*\)/\([0-9]*\)/\([0-9]*\)\.json\.gz#\1-\2-\3#p' | tr '\n' ' ')"
commit -m "data: ${days:+archive $days}schedules$(git diff --cached --quiet -- data/gtfs || echo ', timetable update')"
for attempt in 1 2 3; do
  if git pull -q --rebase "$REPO_URL" "$BRANCH" && git push -q "$REPO_URL" "HEAD:$BRANCH"; then echo "pushed"; exit 0; fi
  echo "push failed (attempt $attempt), retrying"; sleep 5
done
echo "could not push"; exit 1
