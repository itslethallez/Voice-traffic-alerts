# Shotgun Stage 7 - Community reports pipeline: architecture and data flow (no code)

Legal model (fixed): store event type, location, time. Never store usernames, photos, comments, screenshots or original wording.

## 1. Data flow

```
 ~20 FB groups --notifications--> Dedicated Android phone (intake build of Shotgun)
                                    | NotificationListener (existing facebookNotificationIntake.android.ts)
                                    | parse title+text IN MEMORY ONLY, drop images, hash notificationKey
                                    v
                         POST /api/community/extract   (HTTPS, device token, text in body, never logged)
                                    |
                                    | 1. dedupe on hashed notificationKey
                                    | 2. LLM extraction -> {type, place_text, observed_at, model_confidence}
                                    | 3. geocode place_text (Mapbox, AU bbox, group's state bias)
                                    | 4. score = f(model_confidence, geocode quality, age, corroboration)
                                    | 5. TEXT DISCARDED here - only facts continue
                                    v
             +---------------- score >= 85 --------------> publish (user_reports, source='community')
             |                  60-84 ---------------> review_queue (facts only)
             |                  < 60  ---------------> drop (counter only)
             v
   Admin page (/admin/review on the existing Vercel API) -- approve / reject / edit type / edit pin
             |                                            every action -> review_decisions log
             v
   Published community report -> /alerts/nearby -> Cruise + trip alerts, labelled "Community"
             ^
             | Stage 3 "Still there / Not there" -> report_confirmations -> extend or kill
   Weekly GitHub Actions job -> accuracy + per-state/per-group report (GitHub issue, like the feed watchdog)
```

## 2. Components

| Component | Where | Notes |
|---|---|---|
| Intake device | Dedicated Android phone, separate "intake" build flag | Reuses the existing notification listener. The consumer app's own FB intake gets switched off (it would read each user's personal notifications). Sends a heartbeat every 5 min; feed watchdog alerts if silent > 30 min, 6am-10pm |
| Extract endpoint | `server/api/community/extract.ts` (Vercel) + `server/sources/communityAgent.ts` | Repo rule says ingestion is queue-based via QStash. The device call returns 202 at once and QStash runs the extraction, so the text sits in QStash's queue for seconds until it's delivered; QStash's message retention must be set as short as possible (see question 6). Text lives only in the request/queue message. No request-body logging, Sentry scrubbing on. Diagnostic tag `[community]` logs ids, type, score, latency only |
| AI extraction | LLM API called from the endpoint | Strict JSON output. Must use a zero-data-retention setting. **Needs legal sign-off**: post text leaves our system transiently |
| Geocoder | Mapbox (already used by the police scraper) | Reuse the suburb-mismatch check from the police scraper: wrong suburb = big score penalty |
| Store | Neon: `community_groups`, `community_candidates`, `review_decisions`, `community_daily_stats`; published rows go into `user_reports` with `source='community'` | Lets existing confirmations/corroboration logic work unchanged. All alerts still pass `shared/alert-schema.ts` |
| Admin page | Server-rendered page under the existing Vercel project, single password (env secret) + rate limit | Built for one reviewer on a phone or laptop |
| Weekly report | `.github/workflows/community-weekly.yml` + `scripts/communityWeeklyReport.js` | Fits the repo rule: GitHub Actions cron, plain CommonJS |

## 3. What is stored (complete list)

- `community_groups`: internal id, your label (e.g. "SA 3"), state, `auto_publish` flag, active flag. No group URL needed.
- `community_candidates`: id, group id, hashed notification key (dedupe), type, lat/lng, observed_at, received_at, model confidence, final score, status (published/queued/dropped/approved/rejected/expired/killed), expires_at.
- `review_decisions`: candidate id, reviewer, action, type before/after, location before/after, queue wait time, timestamp.
- `community_daily_stats`: per group per day: received, extracted, auto-published, queued, approved, rejected, dropped, killed by "Not there".
- Never stored: text, title, poster name, images, post URL, comments.

## 4. Scoring and routing

- `score = model_confidence`, then: geocode below suburb precision -20; suburb mismatch -40; older than 30 min at receipt -10; corroborated +15 (see below). Clamp 0-100.
- >= 85 auto-publish, 60-84 queue, < 60 drop. Thresholds live in one config file so the weekly report can tune them.
- Audit sample: 5% of >= 85 items also go to the queue (already published) so we measure auto-publish accuracy, not just the queue's.

## 5. Corroboration

Two reports of the same type within ~500 m and 15 min from **independent** sources (different groups, or group + in-app report, or group + Waze/official) = +15 and merge into one alert. Same group twice = duplicate, not corroboration. PostGIS `ST_DWithin` through `postgis-helpers.ts`.

## 6. Expiry (proposed per-type defaults; police fixed at 60 min per your brief)

| Type | Expiry | "Still there" | "Not there" |
|---|---|---|---|
| police | 60 min | +30 min, max 2 h total | 2 independent = removed |
| accident | 90 min | +30 min | 2 = removed |
| hazard / debris | 2 h | +60 min | 2 = removed |
| roadkill / animal | 4 h | +60 min | 2 = removed |
| closure | 6 h | +2 h | 2 = removed |
| traffic | 45 min | +15 min | 1 = removed |

## 7. Admin review page

- Header: pending count, oldest item age (red if > 10 min at peak).
- Each card: type, map pin, observed time, age, score, group label/state. Buttons: Approve, Reject, change type, drag pin. Keyboard shortcuts on laptop.
- Items older than their type's expiry auto-expire out of the queue (logged as "expired unreviewed").
- Reviewer sees facts only, not the post (no wording is stored). See question 2.

## 8. Weekly accuracy report

- Approval rate by score band (60-64, 65-69, ... 80-84), edit rate (type / location), audit-sample precision for >= 85.
- False-positive proxy: published reports killed by "Not there".
- Per state and per group: volume, publish rate, approval rate, median queue wait. Shows which groups pull their weight.
- Suggested threshold changes (e.g. "80-84 approved 97% over 4 weeks: lower auto-publish to 80").

## 9. Decisions I need from you

1. **Auto-publish >= 85**: `.windsurfrules` says Facebook alerts need human review "until explicitly told otherwise per group". Confirm >= 85 auto-publish for all groups (I'll update the rule), or only groups you flag (`auto_publish` per group, default off).
2. **Reviewer sees facts only**: without the original wording the reviewer is judging plausibility and fixing the pin, not checking the post. The alternative (keeping text for ~60 min) breaks "never store". I recommend facts only.
3. **LLM provider and legal sign-off** for transiently sending post text to it (zero retention).
4. **Expiry defaults** in section 6.
5. **Admin auth**: single shared password (simplest) vs GitHub login.
6. **QStash vs inline**: the repo rule wants ingestion queued through QStash, which briefly holds the text in Upstash. Extracting inline in the device request instead means the text never rests anywhere. I recommend inline for this source, as a written exception to the rule.
