# Shotgun Design Spec

Nov 30, 2026 · Mick

## Overview

Shotgun's new look is dark, warm and on your side: a co-pilot that sits beside the driver's own nav app, not a tactical instrument panel. The design covers six phone screens (390 x 844) plus the live alert card as a standalone component, ready to build.

- **Dark by default.** It's used in a car, often at night, so the ground stays near-black to protect night vision.
- **Friendly through shape, not brightness.** Rounded cards, soft shadows and generous spacing replace the old flat, sharp-cornered instrument look.
- **Colour means something.** Teal is Shotgun itself; each alert type has its own colour so a glance tells you what's ahead.
- **Glanceable while driving.** Big distances, bold headlines, two-button choices, touch targets 48 px or larger.

Source canvas: [Shotgun Redesign](https://claude.ai/artifact/JAYRibrd2k9pGk9uLtLVDb).

## Brand

![Shotgun logo](brand/shotgun-logo-horizontal.png)

The logo is the radar ping: a solid teal dot with two expanding rings and an amber dot for the alert Shotgun just picked up. It leans into the passenger-seat meaning of "shotgun", not the gun, because gun or crosshair imagery reads aggressive and gets flagged by Meta and Google ad policies.

- **Wordmark:** lowercase "shotgun" in Plus Jakarta Sans ExtraBold. Lowercase and rounded shapes do a lot of the inviting work.
- **Tagline:** Always in your sights.
- **App icon:** the radar ping on a rounded dark tile (#151E2E), which scales down cleanly.
- **Other concepts kept in reserve:** co-pilot seat (car seat with a soundwave off the headrest), S-road (the S as a winding road with a ping on the bend), speech-bubble eye (most mascot-ready if a character comes later).
- **Logo files:** `design-reference/brand/` holds the icon and horizontal logo as SVG and PNG, plus the brand PDF.

### Palette: brand guide vs screens

The brand guide and the screen mockups use slightly different colours. Pick one set before the build so tokens.ts has a single source.

| Role | Brand guide | Screen mockups |
| --- | --- | --- |
| Teal (brand) | #00E5D6 | #00E5D6 |
| Base | #0B1220 (navy) | #10171A |
| Surface | #151E2E | #1A2328 |
| Text | #F4F7FA | #F2F5F4 |
| Police | #FFB547 (amber, shared with cameras) | #6EA8FF (blue, own colour) |
| Cameras | #FFB547 | #FFB547 |
| Crashes, hazards | #FF5A5F | #FF7A59 |
| Animals, wildlife | #26D99A (roadkill green) | not shown |
| All clear | not shown | #3DDC97 |

Recommendation: take the brand guide's navy base, surface, text and coral, keep blue for police so police and cameras can be told apart at a glance, and add roadkill green for animals.

## Design system

One font, one brand colour, four alert colours, and a dark ground in three steps. Every value below is taken straight from the canvas.

### Colours

| Token | Hex | Used for |
| --- | --- | --- |
| Background | #10171A | Screen and map ground |
| Surface | #1A2328 | Top pill, bottom sheet, buttons |
| Raised | #1E2A2F / #26343A | Alert cards, inset panels |
| Text | #F2F5F4 | Primary text |
| Text secondary | #A3B1B5 | Labels, metadata |
| Brand teal | #00E5D6 | Shotgun, your position, primary buttons (text on teal #062724) |
| Camera amber | #FFB547 | Speed cameras (tile #3A2C12) |
| Police blue | #6EA8FF | Police reports (tile #15223A) |
| Hazard coral | #FF7A59 | Crashes, closures, hazards |
| All clear green | #3DDC97 | Zero hazards, reassurance (tile #13302B) |
| Route line | #FFD940 | Route on the map, with a soft yellow glow |
| Known camera site | #8A7240 dashed ring | Approved site with no live sighting |

### Type and shape

| Element | Spec |
| --- | --- |
| Font | Plus Jakarta Sans: 800 for headlines and numbers, 700 for labels, 400 to 500 for body |
| Alert distance | 48 px, weight 800 |
| Alert headline | 22 px, weight 800 |
| Body and list rows | 14 to 15 px |
| Metadata | 12 px, secondary colour |
| Pill buttons | 48 to 52 px tall, radius 24 to 26 |
| Cards and sheets | Radius 24 to 28 |
| Icon tiles | 36 to 56 px, radius 12 to 18 |
| Shadows | Soft and dark, e.g. 0 8px 24px at 35% black. No hard rules or borders, except the alert card's colour outline |
| Icons | Simple rounded stroke icons, 2.2 px stroke |

## Screens

Six screens follow a drive from cruising to arrival, plus the alert card on its own. Cruise is the home screen; everything else layers on top of it or on top of the driver's nav app.

### 1. Cruise

The default screen, no destination needed.

- **Top pill:** teal dot, "Cruising", "Watching 4 km around you". Mute button beside it.
- **Map:** dark roads with street labels, police and camera markers as coloured circles, a dashed ring for a known camera site, your position as a teal dot with a soft halo.
- **Speed bubble** bottom left: current speed and the limit ("58 km/h · 60").
- **"Ahead of you" sheet:** each item has a coloured tile, title, source line and distance ("Speed camera · Main North Rd, Here today · SAPOL schedule, 1.4 km").
- **"Going somewhere? Add a destination"** button. Optional, never a gate.

### 2. Live alert

The Cruise map dimmed behind a dark overlay. The alert card itself now sits on the canvas as its own component (below), so it can be placed over any screen.

### Alert card (component)

358 px wide, amber outline for a camera.

- Icon tile, "Speed camera ahead", "Main North Rd · limit 60"
- Distance in large type ("600 metres") with a progress bar counting down
- The spoken line shown in italics: "Camera 600 metres up on Main North Road. Ease off, it's a 60."
- Source tag ("Official · SAPOL", "Scheduled here today")
- Two buttons: **Still there** (teal) and **Not there**, so drivers confirm or clear reports

### 3. Where to? Handoff

After picking a destination.

- Glowing yellow route line on the map
- Destination, time and distance ("14 min · 9.2 km via Main North Rd")
- Three count tiles: cameras, police reports, hazards on the route
- **Drive with:** Waze (marked "Last used") and Google Maps as large buttons
- Reassurance line: "Shotgun rides along in the background and calls out anything on your route."

### 4. Alert over Waze or Maps

Shotgun on top of the driver's nav app (shown as a grey placeholder, not a copy of any real app).

- Banner: "Police reported 1.2 km ahead, On your route · Prospect Rd · 3 locals, 8 min ago"
- Floating "Riding shotgun" bubble with the count of alerts on route (Android only)

### 5. Reroute prompt

Coral outline for a crash.

- "Crash 2.1 km ahead, Port Rd · two lanes blocked · Waze + 4 locals"
- Voice hint: "Say 'reroute' and I'll send you around it. Adds about 3 min."
- Two buttons: **Reroute** and **Keep going**

### 6. Lock screen

Live trip card while the phone is locked.

- "Riding shotgun to Adelaide Oval, 11 min · via Waze"
- Next alert in an amber strip: "Next: speed camera, 4.3 km"
- Footer: "2 alerts on route" and "All feeds live"

## Voice and copy

Shotgun talks like a mate in the passenger seat: short, plain, friendly, and only says "ahead" when it's really on your road.

| Instead of | Shotgun says |
| --- | --- |
| SPEED CAMERA 600M | "Camera 600 metres up on Main North Road. Ease off, it's a 60." |
| REROUTE AVAILABLE | "Say 'reroute' and I'll send you around it. Adds about 3 min." |
| ALERT: POLICE | "Police reported 1.2 km ahead" |

- Every alert names its source: Official, Waze or locals, with how many and how long ago.
- Reroute is offered for crashes, closures, floods, fires and animals. Never for police or cameras.
- Lead with road awareness. Police is one alert type among many, not the headline.

## Platform notes and open items

The floating bubble is Android only; iPhone gets the same information through banners and the lock screen card.

- **iPhone:** no overlays allowed. Use notifications plus a Live Activity on the lock screen and Dynamic Island.
- **Android:** the "Riding shotgun" bubble needs overlay permission. Ask with a clear reason, and everything works without it.
- **Light mode:** optional auto light mode in daytime, dark by default. Not yet designed.
- **Apple Maps:** the handoff screen shows Waze and Google Maps only. Add Apple Maps on iPhone, listed first for new users.
- **Onboarding:** a three-screen intro before permission requests is planned but not yet designed.
- **Live alert screen:** the card was split out as its own component, so the screen currently shows the dimmed map only. Put the card back on it, or keep it as a reusable overlay.
- **Blank artboard:** the canvas has an empty white artboard on the far left that can be deleted.

## Feature ideas

Seven ideas from the brand guide, all built around Cruise mode and the hand-off to Waze or Google Maps. None are in the current build plan yet.

1. **Voice report:** "Shotgun, cops on the left." Drivers add data hands-free, not just receive it.
2. **Co-pilot personalities:** Aussie larrikin, calm, minimal. Pre-cached phrases per voice also cut the voice bill.
3. **Wildlife zones at dusk:** kangaroo hotspot warnings on country runs ("Roo zone at dusk, next 8 km, slow it down").
4. **Trip recap card:** "Dodged 3 cameras, 1 crash, 2 roos." Shareable to socials for free growth.
5. **Fatigue nudge:** after two hours of driving, suggests the next Driver Reviver stop or servo.
6. **Fuel heads-up:** cheapest servo ahead from state fuel price open data, spoken only in quiet moments.
7. **CarPlay and Android Auto:** probably the biggest unlock for retention. Shotgun lives on the dash, not the phone.
