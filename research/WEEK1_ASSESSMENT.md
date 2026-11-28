# Week 1 assessment (Nov 22–27, 2026)

Source: the six archived daily records in `data/archive/2026/11/` and the GitHub Actions run history. Written 2026-11-28.

## 1. Our own coverage was the main failure

| | Planned | Actual |
|---|---|---|
| Polls per day | 288 (every 5 min) | **about 3** (18 GitHub runs in 6 days, 2 of them manual) |
| Local backup logger | running | stopped the first night (Nov 23, about 7:28pm ET) |
| Trains with a verdict | most | **16%**. The other 84% are "unknown" because we weren't watching during their scheduled run |

The rules held up. No train became a ghost just because we missed it, and every ghost below is one SEPTA itself marked canceled. But this week's data is far too thin for grades, rankings or awards.

## 2. What the data can say (with caveats)

**Cancellations SEPTA itself confirmed: 102 train-line legs in 6 days.** This is a minimum: we only saw SEPTA's cancellation flags at the few moments we polled.

| Day | Schedule | Confirmed ghosts | Context from SEPTA's alerts |
|---|---|---:|---|
| Sun Nov 22 | Sunday | 4 | Trenton 1711, 1717, 1722, 1723 |
| Mon Nov 23 | Weekday | 1 | |
| Tue Nov 24 | Weekday | 2 | West Trenton 6338, 6383 |
| Wed Nov 25 | Weekday | 7 | 6338 and 6383 **again**; "mechanical issues" (Wilmington #9226) |
| Thu Nov 26 (Thanksgiving) | Sunday | 14 | High winds and rain; Chestnut Hill West suspended (power), Media/Wawa suspended (downed tree); Trenton 1721–1724 |
| Fri Nov 27 | Weekday | 74 | **Paoli/Thorndale suspended (tree in overhead wire), West Trenton suspended (signal issues)**, plus cancellations for crew issues and equipment availability |

**Repeat offenders:** West Trenton #6338 and #6383 were canceled two weekdays in a row. Trenton's 17xx trains were canceled on both Sunday-schedule days (Nov 22 and Thanksgiving). Trains that keep failing to show up are worth tracking as a feature.

**Reasons SEPTA gave** (unique alerts about cancellations, suspensions or delays): signals, switches or power 12 · mechanical or equipment 8 · crew 5 · trees/weather 5 · congestion 4 · no reason given 6. Crew, equipment and mechanical problems are within SEPTA's control. Signal and power problems may sit on Amtrak-owned track for some lines, and we can't tell which from the alert text.

**On-time rate, trips we saw finish:** 217 of 300 (72%) within 5 minutes, averaging 5.2 minutes late. SEPTA's own standard is 90%. **Directional only:** the sample is small and clustered at the few times GitHub happened to poll, during a holiday and storm week.

**By line:** Paoli/Thorndale (38 ghost legs) and West Trenton (32) dominated, almost entirely from the Nov 27 suspensions. West Trenton inbound trips we caught averaged 12.9 minutes late (worst 71). Per-line samples are 4–22 finished trips per direction, too few to rank.

## 3. Product problems found
- **No freshness warning.** The site said "Live" while showing data hours old. That's the biggest credibility risk.
- Awards and grades correctly said "not enough data" most of the week, but that's what visitors saw.
- Every SEPTA alert is copied into each open day's record, including ones about other days. This doesn't affect counts, since cancellations are matched to the nearest run, but it clutters the archive.

## 4. Recommendations
1. **Fix polling first.** Move it to Cloudflare Workers (every minute) or an external every-5-minute trigger. Nothing else matters until coverage is above about 95%.
2. **Add the freshness indicator** ("Updated 3 min ago," with a warning when stale).
3. **New feature, "SEPTA's excuses":** a tally of the reasons in SEPTA's own alerts. It's factual, funny, and splits SEPTA-controlled causes (crew, equipment) from the rest.
4. **New feature, "repeat ghosts":** trains canceled on several days.
5. **Treat this week as a shakedown.** Publish no rankings or claims from it beyond SEPTA's own confirmed cancellations and stated reasons.
