/**
 * In-app turn-by-turn Navigate mode. Off: Shotgun is a co-pilot - Cruise is
 * the whole app, and destination handoff goes to Waze / Google Maps. The
 * navigation code (src/navigation/, route options, corridor and
 * routeHazardScore) stays in place for reuse; only its UI entry points are
 * gated. EXPO_PUBLIC_ENABLE_NAVIGATE=1 turns it back on for a dev build.
 */
export const NAVIGATE_MODE_ENABLED = process.env.EXPO_PUBLIC_ENABLE_NAVIGATE === '1';

/**
 * Road matching (road/roadContextRuntime.ts): on by default. Kill switch for
 * Mapbox Directions cost or an outage - with it off, every alert is spoken
 * as "nearby, X away" with straight-line distance, and nothing is called
 * "ahead". Set EXPO_PUBLIC_DISABLE_ROAD_MATCHING=1 in the build env.
 */
export const ROAD_MATCHING_ENABLED = process.env.EXPO_PUBLIC_DISABLE_ROAD_MATCHING !== '1';

/**
 * Drive-test builds only: adds dev/briefingFixture.ts's three synthetic
 * alerts to the start-of-trip briefing. Set EXPO_PUBLIC_BRIEFING_FIXTURE=1
 * in the build env; off (and compiled out) otherwise.
 */
export const BRIEFING_FIXTURE_ENABLED = process.env.EXPO_PUBLIC_BRIEFING_FIXTURE === '1';

/**
 * Roadkill / animal-on-road alerts. Off (30 Nov 2026 owner decision): to be
 * revisited as country-driving roadkill hotspots. With it off they are not
 * spoken, not on the map or list, not on the strip, and their Settings
 * toggle is hidden. EXPO_PUBLIC_ENABLE_ROADKILL=1 turns them back on.
 */
export const ROADKILL_ALERTS_ENABLED = process.env.EXPO_PUBLIC_ENABLE_ROADKILL === '1';

/**
 * Emulator drive test (owner request 6 Dec 2026): sample police, mobile
 * camera, crash and road closure on a handed-off route (src/dev/
 * rideSimulation.ts), plus the route and any coached detour in the log so
 * scripts/dev/sim_drive.py can drive them. Works in release builds, which
 * the emulator runs smoothly. Set EXPO_PUBLIC_DRIVE_SIM=1 in .env for an
 * emulator build only - never in an EAS / store build.
 */
export const DRIVE_SIM_ENABLED = process.env.EXPO_PUBLIC_DRIVE_SIM === '1';

/** Whether routes are written to the log for scripts/dev/sim_drive.py. */
export const LOG_ROUTES_FOR_SIM = (typeof __DEV__ !== 'undefined' && __DEV__) || DRIVE_SIM_ENABLED;
