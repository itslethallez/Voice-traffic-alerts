# Shotgun Build Plan

Updated 30 Nov 2026. This is the working brief for the build: what Shotgun is, the rules, the stage order, and every decision made so far.

## Product

Shotgun is a co-pilot, not a navigation app. "Keep your maps. Shotgun watches the road."

- **Cruise mode** (no destination) is the core and default. The app opens straight into it.
- **Optional destination:** hand off to Waze, Google Maps or Apple Maps (iPhone). Shotgun runs in the background and alerts on hazards along the route.
- **Launch:** Australia-wide. Target February to March 2027.

## Standing rules

- Stage by stage. Stop after each for a device check. Web sim or emulator passing is not full verification.
- Test device is an iPhone (TestFlight). Android is emulator-only until a phone is available.
- Degraded confidence is always disclosed. Silence must never read as "all clear". If location, route or a feed drops, say so.
- Positioning is road awareness, never police evasion. Never offer reroute for police or cameras; those are alert-only.
- Official and licensed sources only. Facebook data: facts only (event type, location, time). Never store usernames, photos, comments or wording.
- Keep diagnostic log tags on every new system.
- One approved always-on service: the Valhalla routing server. Nothing else.

## Stage order and status

| Order | Stage | Status |
| --- | --- | --- |
| 1 | Strip in-app Navigate (PR #6) | Built, merge pending |
| 2 | Feed fixes (PR #7, #8) | Merged |
| 3 | Cruise core and road matching (PR #14, PR #5) | Built, merge pending |
| 3b | Valhalla routing server, Mapbox fallback | Built on branch, needs DigitalOcean + Vercel |
| 8 | Visual refresh and brand rollout | **signed off 30 Nov 2026** - Cruise, alert card, Settings (PR #18); brand rollout and nav-app strip (PR #20) |
| 4 | Handoff to Waze, Google Maps, Apple Maps | Signed off 30 Nov 2026 on the emulator (PR #19), incl. banner over the nav app. iPhone checks open |
| 5 | Voice reroute | Built on `stage-5-reroute` (tap to accept; saying "reroute" later), awaiting check |
| 6 | National data (all states) | Source table done |
| 7 | Community pipeline | Plan approved, code after 3 to 5 |

Merge order: #6, then #14, then #5. Delete #6's branch after merging.

## Decisions made

### Alerts and road matching
- "Ahead on [road]" only when confident it's on your road. Otherwise "nearby, X away". Never say ahead when it isn't.
- Alerts behind you, or needing a U-turn: silent.
- Divided roads: a report on the same road name within ~60 m of your carriageway is announced as "on [road], X km" with no side claimed.
- Camera on a road you're not on: silent.
- Detour limit: along-road distance up to 2x straight-line, plus no turn off your road before the alert.
- Default distances: cameras 2 km, police and crashes 5 km, closures and jams 5 km, hazards and roadkill 2 km.
- Users see one setting: Alert distance Close / Normal / Far.

### Voice
- Device voice for speed camera warnings (instant). Other alerts wait up to 2 s for Google, then device voice.
- Prefetch audio as alerts enter the warn radius.
- Copy style: a mate in the passenger seat. "Camera 600 metres up on Main North Road. Ease off, it's a 60."

### Routing cost
- Valhalla on DigitalOcean Sydney (8 GB / 4 vCPU, ~US$48/month), Mapbox only as fallback.
- Matched Mapbox on all 13 test cases, about twice as fast.
- Weekly OpenStreetMap rebuild via GitHub Actions. Credit "© OpenStreetMap contributors" on the attribution screen.

### Handoff
- Destination search in Shotgun, then pick Waze, Google Maps or Apple Maps (Apple first on iPhone for new users, remember choice).
- Free deep links now. Google Navigation Connect later (applied for) for live route from Waze and Google Maps.
- Apple Maps: our own route, falls back to watching ahead if the driver leaves it.
- Trip ends near destination or on stop, says "Back to cruising".

### Community pipeline (Stage 7)
- Auto-publish per group, default off. All reports 60+ go to review for the first 2 weeks.
- Reviewer sees facts only, finds the post themselves in Facebook.
- AI provider behind an interface, not wired until zero-retention is in writing and legal sign-off.
- Extract inline, no queue for this source.
- Admin login: shared password plus reviewer name.
- Full plan: `stage7-community-pipeline.md`.

### Brand
- Radar ping logo, lowercase "shotgun" wordmark, "Always in your sights". No gun or crosshair imagery.
- Palette: base #0B1220, surface #151E2E, text #F4F7FA, teal #00E5D6, cameras amber #FFB547, police blue #6EA8FF, crashes coral #FF5A5F, animals #26D99A, all clear #3DDC97.
- Full spec: `shotgun-design-spec.md`. Logo files: `brand/`. Screen mockups: `screens/`.

## Brand rollout (Stage 8, first task)

Roll the logo through everything, generated from the SVGs in `brand/`:

1. App icon: iOS (all sizes, no transparency) and Android adaptive icon (ping on #151E2E) plus a monochrome version for Android 13 themed icons.
2. Splash screen: icon centred on #0B1220.
3. Notifications: Android small icon as a white single-colour ping, accent teal. iOS uses the app icon.
4. iOS Live Activity and Dynamic Island: ping as the compact icon.
5. Android "Riding shotgun" bubble and foreground-service notification: ping icon.
6. In-app: wordmark in the Cruise header and settings, replacing the old chrome logo. Ping as the loading spinner.
7. Store assets: 1024x1024 App Store icon, 512x512 Play icon, 1024x500 Play feature graphic.
8. Admin review page and attribution screen: favicon and wordmark.
9. Remove every old logo file and reference.

Then build the screens from `screens/`, Cruise and the alert card first.

## Open items

- Real iPhone drive on TestFlight.
- DigitalOcean account and token, Vercel project in Sydney, Upstash Redis, for Valhalla.
- Navigation Connect access.
- Zero-retention AI provider and legal sign-off for Stage 7.
- Terms of use and privacy policy.
- Fixed cameras: 55 sites skipped, Woolpunda-Kanni pin ~230 km off.
- Not yet designed: onboarding (3 screens), daytime light mode, Apple Maps on the handoff screen.

## Feature ideas (not scheduled)

Voice report, co-pilot personalities, wildlife zones at dusk, trip recap card, fatigue nudge, fuel heads-up, CarPlay and Android Auto. Details in `shotgun-design-spec.md`.
