# Deploying Regional Fail

The website and archive live on a **public** GitHub repo (free Pages + Actions). The minute-by-minute poller runs on Cloudflare's free Workers plan.

## What runs where

| Piece | Where | When | What it does |
|---|---|---|---|
| Poller (`worker/`) | Cloudflare Worker + Durable Object (free plan) | every minute | Polls SEPTA, keeps today's state, serves live data at https://regional-fail.regional-fail.workers.dev/live/latest.json |
| `nightly.yml` | GitHub Actions | ~6:30am ET (+ a retry) | Publishes per-day timetables (`data/schedule`), pulls finished days from the Worker into `data/archive` and `traces-YYYY`, one commit |
| `pages.yml` | GitHub Actions | on site changes + daily | Builds and publishes the website |
| `test.yml` | GitHub Actions | every push / PR | Runs the rule tests |
| `yearly-release.yml` | GitHub Actions | Jan 2 | Publishes last year's data as a GitHub Release |

No commits happen during the day. Health check: https://regional-fail.regional-fail.workers.dev/health (polls in the last 24 h vs. 1,440 expected).
The "Health check" workflow (`.github/workflows/health.yml`) runs hourly and fails, so GitHub sends an email, if the logger stops, SEPTA's feed is down for 30 minutes, a day can't be closed out (`stuck_days` in `/health`), the archive falls behind, or the site doesn't load.

Redeploy the Worker after changing `logger/lib` or `worker/`:

```powershell
npx wrangler deploy --cwd worker
```

## Re-scoring the archive

`logger/rescore.mjs` re-judges archived days with the no-GPS placeholder rule (`isPlaceholder` in
`logger/lib/geo.mjs`). It needs the map trails from the `traces-YYYY` branch and is safe to run more than once.
Deploy the Worker first: days it finishes on the old code are archived with the old rule, so re-score again
after the last of those days has been pulled.

```powershell
git worktree add ../rf-traces origin/traces-2026
```
```powershell
$env:TRACES_DIR = "../rf-traces"; node logger/rescore.mjs --dry-run
```

## Durable Object read budget

The free plan allows 5,000,000 SQLite rows read per UTC day. Poll history is
saved in each day's existing metadata row so a cold start does not reread
thousands of individual polling rows. Old metadata migrates automatically on
its next successful poll. The `polls` table remains available for health counts;
successful timestamps are cached in memory and expired as the 24-hour window
moves. Archive retention uses an index on `created`.

Run `npm test` for the local Workerd SQLite benchmark and regression checks.
The fixture has 600 trains and 4,320 polling records. Measured rows read:

| Operation | Before | After |
|---|---:|---:|
| Reload one day after a cold start | 4,921 | 601 |
| Repeat health request in a warm object | about 1,440 plus metadata | 1 with empty error history |
| Cleanup with 14 retained, unexpired archives | 14 | 1 |

These are fixture measurements, not account-wide production totals. At 1,440
cold starts per day, that fixture's reload falls from 7,086,240 to 865,440 reads;
other open days, requests, queries, writes, and initial migration also count.

After deploying, `/health` exposes `last_poll.sql_usage` (reads, writes, and
queries for the last poll, excluding its final telemetry write) and `sql_usage`
(totals since this object instance started, including health requests). The
latter resets on a cold start and is not an account-wide daily counter.
Check Cloudflare's Durable Objects analytics over a full UTC day to confirm the
account stays below the free limit. Keep minute polling enabled.

Deployment requires an authenticated Cloudflare session: run `npx wrangler login`
if necessary, then the deploy command above. No plan upgrade is needed to deploy.

## One-time setup

0. **Accept SEPTA's GTFS license yourself.** Read the "SEPTA License Agreement" on https://www3.septa.org/developer and accept it there if you agree. The footer states the timetable is used under that agreement, and the logger downloads the same data from SEPTA's GitHub releases. Summary of the terms is in `research/FINDINGS.md`, section 5.

1. **Repo name: `regional-fail.github.io`** (decided). The site lives at `https://regional-fail.github.io/`. `REPO` in `site/js/common.js` is already set to `regional-fail/regional-fail.github.io`.

2. **Commit identity (optional anonymity).** In this folder, set a project-only name and GitHub's private noreply email (GitHub → Settings → Emails shows it):
   ```powershell
   git init -b main
   ```
   ```powershell
   git config user.name "Regional Fail"
   ```
   ```powershell
   git config user.email "<your-id>+<username>@users.noreply.github.com"
   ```

3. **Create the repo** under the organization: public, empty (no README), named `regional-fail.github.io`.

4. **Push.**
   ```powershell
   git add -A
   ```
   ```powershell
   git commit -m "Regional Fail v1"
   ```
   ```powershell
   git remote add origin https://github.com/regional-fail/regional-fail.github.io.git
   ```
   ```powershell
   git push -u origin main
   ```

5. **Repo settings**
   - **Settings → Pages → Build and deployment → Source: GitHub Actions.**
   - **Settings → Actions → General → Workflow permissions:** "Read and write permissions" (the poller pushes to `live`, `main` and `traces-YYYY`).

6. **Start it.** Actions tab → "Poll SEPTA" → Run workflow (the schedule takes over after that), then "Deploy site" → Run workflow.
   The site appears at `https://regional-fail.github.io/`.

7. **Stop the local logger** once GitHub is polling, so you're not running two loggers. (They don't conflict, but only GitHub's data is published.)

## Things to know
- **Scheduled runs can be late or skipped** when GitHub is busy. Gaps show up as "unknown" trains, never as SEPTA failures, and each day's record lists our own polling gaps.
- **GitHub disables scheduled workflows after 60 days without repo activity.** The poller's daily archive commit counts as activity.
- **raw.githubusercontent.com caches files for up to about 5 minutes**, so the site can be up to about 10 minutes behind SEPTA.
- Pushes made by the workflows don't trigger other workflows, which is why the site also rebuilds daily (to pick up timetable changes).
- **Before going public:** check SEPTA's terms of use for its real-time API and GTFS feed (see open items in `research/FINDINGS.md`).
