@AGENTS.md

# SHOTGUN — standing brief

> **Source of truth: [`design-reference/BUILD-PLAN.md`](design-reference/BUILD-PLAN.md)**
> (30 Nov 2026) - product brief, rules, stage order and status, every
> decision so far, and the brand rollout list. Brand and the new look:
> [`design-reference/shotgun-design-spec.md`](design-reference/shotgun-design-spec.md),
> logo files in `design-reference/brand/`, approved mockups in
> `design-reference/screens/` (layout and copy; BUILD-PLAN's brand palette
> wins where colours differ). Where this file disagrees with BUILD-PLAN.md,
> BUILD-PLAN.md wins. The older `design_handoff_*` folders are superseded.

## Product

Shotgun is a **co-pilot, not a navigation app**.

- **Cruise mode is the core and the default.** No destination needed. It is
  what the app opens into and what every other feature is built around.
- A destination is **optional**. When the driver sets one, Shotgun **hands
  off** to Waze, Google Maps or Apple Maps and keeps alerting in the
  background. Shotgun does not draw the turn-by-turn.
- Launch scope is **Australia-wide**.

## Rules

- **Stage by stage.** Finish one stage, stop, and wait for my check before
  starting the next. Do not run stages together.
- **Degraded confidence is always disclosed.** If a feed is stale, a source
  is down, or coverage is thin, say so in the UI and in the voice.
  **Silence must never read as "all clear."**
- **Road awareness positioning.** Shotgun tells the driver what is ahead.
  **Never offer a reroute for police or cameras** — not as a prompt, not as
  an "avoid police/cameras" route option, not as a nudge. Shotgun never
  *suggests* it. Rerouting itself is always the driver's choice: the
  driver's own reroute control stays available whatever is ahead or behind,
  Shotgun just never proposes it because of police or cameras
  (clarified 28 Nov 2026).
- **Official/licensed sources only.** Facebook-derived data is **facts
  only**: incident type, location, time. **Never** usernames, photos,
  comments, or the original wording.
- **Keep diagnostic log tags on all new systems** (`[speech]`, `[trip]`,
  `[drive]`, `[map]`, `[perf]`, …). A new subsystem ships with its own tag
  so a drive test can be read back from logcat (Android emulator) or the
  Xcode / Console.app device log (iPhone).

## Test devices

- **The iPhone is the only physical test device.** Real drive tests,
  screen-off / locked-phone voice checks and background-location checks
  are done on the iPhone, from a TestFlight build (`eas build -p ios
  --profile production --auto-submit`; `production` is the only
  store-distribution profile with an App Store Connect app id).
- **Android is emulator-only** until the owner gets an Android phone.
  Use the emulator for screenshots, UI work and simulated GPS routes;
  never treat an emulator result as proof of real background behaviour.
- Any fix to background location, audio or screen-off speech must be
  made for **both** platforms, and checked on the iPhone.

## Approved exceptions

- **One always-on routing server (approved 21 Nov 2026).** The
  `.windsurfrules` stack rule "never introduce an always-on service" has one
  exception: a single self-hosted **Valhalla** routing server in the
  **Sydney** region, used for road matching (option C: Valhalla first,
  Mapbox Directions only as fallback when Valhalla errors or times out).
  It does not extend to any other always-on service - ask again for
  anything else. Its data is OpenStreetMap, so **"© OpenStreetMap
  contributors"** must appear on the app's attribution screen.

## Stages

Rows are in **build order** (reordered 20 Nov 2026: visual refresh moved
up to run straight after Cruise core). Stage numbers are kept as labels so
existing references to "stage 4", "stage 7" etc. stay valid.

| # | Stage | Status |
|---|-------|--------|
| 1 | Strip Navigate (PR #6) | merged |
| 2 | Feed fixes (PRs #7, #8) | merged |
| 3 | Cruise core | merged (PRs #14, #5); Valhalla follow-up is **PR #16** |
| 3c | Direction-aware warning zone (see below) | **PR #17** (on #16); awaiting iPhone drive test |
| 8 | Visual refresh + brand rollout | **signed off 30 Nov 2026** (emulator) - PR #18; brand rollout + nav-app strip PR #20 |
| 4 | Handoff (Waze / Google Maps / Apple Maps) | **signed off 30 Nov 2026** (emulator) - PR #19; iPhone checks open |
| 5 | Reroute | built 30 Nov (`stage-5-reroute`, on #20); awaiting owner check |
| 6 | National data | |
| 7 | Community pipeline | plan approved; code only after stages 3–5 |

## Stage 3c - direction-aware warning zone (agreed 28 Nov 2026)

Replaces the 20 Nov "behind is silent" call. **Cruise mode only** (not
Navigate). Every alert inside the driver's warning zone is announced with
its direction - this is a selling point over other apps:

| Where the alert is | Spoken |
|---|---|
| On my road, in front | "ahead on [road], X away" (unchanged) |
| Direction not certain / road matching down | "in your warning area, X away" (replaces "nearby") |
| Behind me / needs a U-turn - **police and mobile cameras only** | "behind you, X away", **once** per alert |
| Behind me - any other type (crash, roadwork, hazard...) | silent, as now |

Shotgun still never *suggests* a reroute for police or cameras, behind or
ahead - but the driver's own reroute control is always available.

**Built 28 Nov (branch `stage-3c-warning-zone`, on top of #16).** "Behind
you" is only said when the alert is more than 90 degrees off the driver's
heading: a police/mobile-camera report the router reaches only by a U-turn
but that is in front (the SDB Drive case) is "in your warning area", never
"behind you". Logic in `src/road/applyRoadContext.ts`
(`ANNOUNCED_BEHIND_TYPES`, `BEHIND_YOU_MIN_BEARING_DEG`); Cruise
pre-selects the full circle in `src/trip/tripRuntime.ts` (no extra
lookups). 849/849 tests. iOS build 59 is built, but TestFlight upload is
blocked on an unsigned Apple agreement (App Store Connect -> Business);
resend with `eas submit -p ios --id d137230b-5c2c-4571-b375-f3e7ed9c1410`
once it is signed. Awaiting the iPhone drive test.

## Stage 5 - reroute (built 30 Nov 2026)

Owner decisions 30 Nov: **buttons now, voice later** ("Tap reroute", not
"Say reroute"); **two-leg handoff** for apps whose links take no via point;
a **Reroute button while riding** for the driver's own reroute.

- Offered only for crashes, closures, floods, fires (animals behind the
  roadkill flag) on the ridden route, 0.8-5 km ahead, once per alert.
  **Never police or cameras** (`src/reroute/rerouteRules.ts`
  `NEVER_OFFERED`, tested).
- Detour: two Mapbox Directions calls (normal + `exclude=point(...)` on the
  alert and 150 m either side); used only if it really stays 120 m+ clear
  (exclusion is best-effort), adds <= 20 min, and has a via point 150 m+
  off the normal route. `src/reroute/planDetour.ts`.
- Google Maps gets the via point as `waypoints=`; Waze and Apple Maps are
  sent to the via point, then "Carry on" sends them to the destination.
  Leaving the detour is spoken + bannered (never silent).
- Shown as: spoken line, Shotgun card (`RerouteCard`), and over the nav
  app: on Android the strip takes over with native **Reroute / Keep going**
  (then **Carry on / Done**) buttons (`modules/ride-overlay`, `onAction`
  event; "Display over other apps" lets Shotgun open the nav app from the
  background); otherwise an actionable notification with the same buttons
  (iPhone always). `[reroute]` log tag.
- No new offer on a stale or offline feed. An offer is withdrawn inside
  400 m, or once its alert has been missing for 5 fixes in a row (the
  feed's ids shift between polls - one missing poll cancelled a real
  offer on the emulator).
- Owner chose this version over a parallel one pushed the same day
  (`db639d0`, kept as branch `backup/stage-5-reroute-other`); its native
  strip buttons and stale-feed rule were brought across.
- Emulator 30 Nov: real closure offered over Google Maps (voice in
  background, notification buttons, strip hint), card Reroute opened Google
  with the via point, driver Reroute replanned. Rebuilt with the native
  strip buttons: strip Reroute opened Google Maps, which **does show the
  via stop** (Your location -> detour stop -> destination). Screens in
  `design-reference/stage-5-screens/`. iPhone checks open.

### Stage 5 change - voice coaching (owner decision 6 Dec 2026)

Sending a new route to the nav app always made Google Maps ask "Exit
navigation?" (emulator 6 Dec; no link, intent or bring-to-front avoided
it), and drivers keep their own nav app. So Shotgun **never sends a route
to the nav app** any more. Reroute (strip, card, notification - none of them
opens anything) starts **voice coaching** (`src/reroute/detourCoach.ts`):
Shotgun speaks the detour's turns (500/200/50 m) and shows the next turn on
the strip until the driver is back on their route past the alert, then
says "you're back on your route, your nav app takes it from here". The nav
app stays in front and reroutes itself; it may say "turn around" - the
first coaching line warns about that. Leaving the detour is spoken and
shown. The two-leg Waze / Apple handoff and "Carry on" are gone. The
driver's own Reroute coaches a different way past the next 1 km (never
looks at alerts). Cameras: warnings only, never a reroute. Police reroute
offers: pending owner decision (App Store 1.4.4 risk). Voice "say
reroute" (mic): planned after coaching is checked.

## Current status (as of 30 Nov 2026)

**PRs #6, #14 and #5 are merged** into `claude/voice-traffic-alerts-os1jef`
(in that order). Stage 3 Cruise core is done apart from Valhalla (PR #16).

**Stage 3 Cruise core (PR #14, merged).** Road matching (`src/road/`,
`[road]` tag): "ahead on X" only when Mapbox Directions confirms the alert is
on the driver's road with no turn off it; otherwise "nearby, X away";
behind / U-turn is silent. Per-type distances behind one Close / Normal / Far
setting. Speech fixes: call-detection screen-off crash, native timers for
prefetch / briefing gaps / 20s watchdog, silent device-voice warm-up, 2s
Google wait, suburb resolved before briefing prefetch. Audit cases A-F (+D)
are fixtures in `src/road/__tests__/aheadCases.test.ts`. 754/754 tests.

**21 Nov follow-up (same branch):** road-match cost cut (route reused
per road segment, lookups only inside the warn radius, 30s per-target
spacing, shared server cache `server/api/road/forward-route.ts` - **live since
28 Nov** at `https://shotgun-api-zeta.vercel.app/api/road/forward-route`,
verified miss -> Mapbox, then hit for the next driver). Divided-road reports ("on [road], X" with no side),
2x detour. Screen-off cold start now alerts (background location at
launch + expo-location patch, built from source via
`expo.autolinking.android.buildFromSource`). Briefing sentences frozen
before prefetch; `EXPO_PUBLIC_BRIEFING_FIXTURE=1` forces a 3-item briefing
in drive-test builds only. 778/778 tests.

**PR #5 (merged):** native puck/follow, 30s background silence fixed
(background fixes are only ignored while the app is on screen).

**Vercel backend (28 Nov):** project `shotgun-api` in team `insanelysmart`,
root `server/`, functions in `syd1`. Production now builds from
`claude/voice-traffic-alerts-os1jef` (it was `main`, which is stale, so
prod had been 70 days old). `MAPBOX_ACCESS_TOKEN` set for Production +
Preview (the app's pk. token); Upstash via the `KV_REST_API_*` vars.
`server/` is linked locally (`server/.vercel`, git-ignored).

**Valhalla (branch `stage-3b-valhalla`, on top of #5 + main):** case C
(same-named report within 60m of my road is "on [road]" whatever the
router does) and case F (camera on another road is silent; unknown road
still warns). Valhalla-first road matching with Mapbox fallback
(`server/lib/valhalla.ts`), server + weekly OSM update + runbook in
`infra/valhalla/`, watchdog probe, Settings -> MAP DATA credits. Code
complete and tested (841/841), **PR #16**, checks green. **Server not
provisioned yet** - waiting only on `DIGITALOCEAN_TOKEN` reaching the
session. After that: `VALHALLA_URL` + `VALHALLA_SHARED_SECRET` in Vercel,
the GitHub secrets/variables in `infra/valhalla/README.md`, then merge #16.
Until then production road matching runs on Mapbox only.

**Open PRs:**

| PR | What it is | State |
|----|-----------|-------|
| #16 | Stage 3b Valhalla-first road matching (Mapbox fallback), cases C and F | open, checks green; merge once Valhalla is provisioned |
| #17 | Stage 3c direction-aware warning zone (on #16) | open, checks green; awaiting iPhone drive test (TestFlight blocked on Apple agreement) |
| #18 | Stage 8 visual refresh - theme, Cruise screen, live alert card, Settings | open, checks green; signed off 30 Nov (emulator) |
| #19 | Stage 4 handoff + banner over the nav app (on #18) | open, checks green; signed off 30 Nov (emulator) |
| #20 | Stage 8b brand rollout, Android "Riding shotgun" strip, drive simulation (on #19) | open, checks green; 871/871 tests |

Two stacks: **#16 -> #17** (base `claude/voice-traffic-alerts-os1jef`) and
**#18 -> #19 -> #20** (same base). Merge each stack bottom-up.

**Still open (owner):** sign the Apple agreement (App Store Connect ->
Business) so TestFlight builds upload; get `DIGITALOCEAN_TOKEN` to the
session for Valhalla; real iPhone drive test of 3c, 8 and 4. Other open
items (Navigation Connect, Stage 7 AI provider + legal, terms/privacy,
55 skipped fixed cameras) are in BUILD-PLAN.md.

Merged: #5, #6, #7, #8, #9, #12, #13, #14. #15 closed (duplicate of #14).
