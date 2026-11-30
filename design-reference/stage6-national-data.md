# Stage 6: Australia-wide data (plan, 30 Nov 2026)

Status: **decisions made 30 Nov 2026; slice 1 (NSW official hazards) built** - see
"Progress" at the bottom.

Goal: every state and territory's official road hazards (crashes, closures,
floods, fires, roadworks) and official camera sites reach the app through
the one alert schema, with the source named on every alert. Today only South
Australia is wired up (SAPOL mobile-camera notices, SA fixed cameras, and the
crowd feed for an SA box).

## Official sources found (30 Nov 2026 research - verify each before coding)

| State | Hazards / closures feed | Access | Licence | Notes |
|---|---|---|---|---|
| NSW | Transport for NSW **Live Traffic Hazards API** (incidents, fires, floods, alpine, major events, roadworks; GeoJSON) | Free API key, TfNSW Open Data Hub | CC BY | Cleanest feed in the country |
| VIC | DTP **Unplanned Disruptions - Road** (v2/v3), plus Planned Disruptions | Free API key, VicRoads Data Exchange Platform | CC BY (3.0 vs 4.0 listings disagree) | Refreshed every 60 s; v1 retired, use v3 |
| QLD | TMR **QLDTraffic GeoJSON API** (hazards, crashes, congestion, flooding, roadworks, events) | Key "optional but preferred" | CC BY 4.0 on data.qld.gov.au; data.gov.au says "not specified" | Confirm terms with TMR |
| WA | Main Roads **WebEOC Road Incidents** and **Road Closures** (ArcGIS, GeoJSON) | Open | CC BY 4.0 | Closure types include bushfire and flooding |
| ACT | Live **unplanned** and **planned road closures** (ArcGIS JSON, data.gov.au) | Open | Check listing | |
| NT | **Road Report NT** (`roadreport.nt.gov.au` obstruction endpoint) | Open, undocumented | Check | Catalogue entry last updated 2022; site has outages |
| TAS | **State-wide Road Closures** (The List) is a map download, not a clear live feed; emergency closures are a Tasmania Police web page | No clean API found | Check | Weakest coverage - must be disclosed in the app |
| SA | Already have: SAPOL mobile cameras, fixed cameras | - | - | Add SA road incidents/closures (Traffic SA) if a feed exists |

Cameras outside SA (approved site lists, not live positions):

| State | Source | Update |
|---|---|---|
| NSW | TfNSW **NSW Speed Cameras** (fixed, mobile sites by street and suburb) | Annual |
| QLD | **Active mobile speed camera sites** (QPS Road Safety Camera Office) | Quarterly |
| VIC | Government camera location list (web page, no open-data format found) | Check |
| WA | WA Police fixed list on website; mobile locations published but change without notice | Check |

Per the roadmap: camera **sites** outside SA are shown as known sites, and
only become live alerts when confirmed (crowd or community report).

## How it fits the stack

- **One source per file**, mapping each feed into `shared/alert-schema.ts`
  and posting through the existing `POST /api/ingest` (per-source secret,
  schema enforced). New schema source value: `official` (state road
  agency), so every alert can say "Official · Transport for NSW".
- **The app reads one server endpoint** (`/alerts/nearby`) for everything,
  instead of polling the paid crowd feed itself. The crowd feed moves
  server-side too: fetched once per area and shared, so its cost stops
  growing with every user (investor update item 4).
- **Health:** each feed gets a watchdog entry (`feed-health.yml`); a dead
  or stale feed is disclosed in the app per state ("NSW alerts not
  updating"), never silent.
- **Coverage disclosure:** where a state has thin official data (TAS, NT),
  the app says so when the driver is there ("Official alerts limited in
  Tasmania"). Silence must never read as "all clear".
- **Log tags:** `[feed:nsw]`, `[feed:vic]` and so on, plus `[official]` in the app.

## Build order (proposed)

1. Server-side crowd feed + app reads `/alerts/nearby` for everything (3-5 days)
2. NSW, VIC, QLD hazards (about 1 week - three quarters of drivers)
3. WA, ACT, NT, TAS hazards, with coverage disclosure (about 1 week)
4. Camera site lists for NSW, QLD, VIC, WA (3-5 days)
5. Per-state feed health in the app + watchdog (2-3 days)

## Decisions needed from the owner

1. **How often feeds are pulled.** GitHub Actions cron (the existing
   pattern) runs at most every 5 minutes and often runs late, so a crash
   could reach drivers 5-15 minutes after the state publishes it. QStash
   schedules (already in the stack) can trigger the ingest function every
   1-2 minutes.
2. **Confidence for official alerts** (touches the scoring engine). Proposed:
   official hazards start at 90, official camera sites at 95, and official
   alerts are not removed by "Not there" votes from drivers.
3. **API keys.** NSW and VIC keys must be registered by you (free); QLD
   optional. Terms to be read and accepted by you.

## Owner decisions (30 Nov 2026)

1. **Refresh: QStash schedule every 1-2 minutes** triggering
   `POST /api/feeds/official` (QStash-signed).
2. **Confidence: official hazards 90, camera sites 95, vote-proof.** Nothing
   on the server lets driver votes remove a row from `alerts`, so official
   alerts are vote-proof as built; Stage 7 must keep it that way.
3. **Order: NSW, VIC, QLD first**, then WA, ACT, NT, TAS.

## Crowd feed design (rule-compliant)

The stack rule forbids fetching a source inline in an app request, so the
crowd feed won't be fetched on demand. Instead `/alerts/nearby` notes the
map tiles drivers are in, and a QStash-scheduled job fetches the crowd feed
only for active tiles into `alerts`. Cost follows the area being driven,
not the number of drivers. Not built yet.

## Progress

**Slice 1 - NSW official hazards (built 30 Nov, branch `stage-6-national-data`):**
- Schema: source `official`; optional `street`, `subtype`, `authority`.
  Migration `1796100000000_official-source-and-labels.js` (not yet run:
  no dev branch database on this machine).
- `server/sources/nswHazards.ts`: public Live Traffic layers (no key),
  crash / flood / fire / road damage / breakdown / closures. Planned
  roadworks count as a closure only inside a window where the road is fully
  "Closed" (Sydney time) - most roadworks only narrow lanes. Dry run on the
  live feed, 30 Nov 9:46pm Sydney: 59 alerts (37 flooding, 13 closures).
- `server/api/feeds/official.ts`: QStash-signed runner, shared write path
  (`lib/upsertAlert.ts`, also used by `/api/ingest`), closes cleared alerts
  only after a complete run, records `feedhealth:nsw` in Redis.
- App: official alerts carry their road ("on Hume Highway"), kind (FLOOD /
  FIRE feeds reroute) and "Official · Transport for NSW".

**To go live (owner):** run the migration (dev branch first, then prod);
create the QStash schedule and add `QSTASH_CURRENT_SIGNING_KEY` /
`QSTASH_NEXT_SIGNING_KEY` to Vercel; deploy.

**Next:** in-app per-state feed health ("NSW alerts not updating"), then VIC
and QLD (need your API keys), then the crowd feed move.
