import type { GeoPoint } from '../geo/types';

/** Name + address, so a nav app resolves the place the driver picked
 * rather than whatever business sits nearest the coordinates. */
export function placeQueryFor(destination: { label: string; address?: string | null }): string {
  return destination.address ? `${destination.label}, ${destination.address}` : destination.label;
}

/**
 * Stage 4 handoff targets. Shotgun never draws turn-by-turn itself: once a
 * destination is set it opens the driver's own navigation app and keeps
 * alerting in the background.
 */
export type NavAppId = 'waze' | 'google' | 'apple';

export const NAV_APP_LABELS: Record<NavAppId, string> = {
  waze: 'Waze',
  google: 'Google Maps',
  apple: 'Apple Maps',
};

/** Apple Maps only exists on iOS. Order is the default listing order; the
 * driver's last-used app is moved to the front by `orderedNavApps`. */
export function navAppsForPlatform(platformOS: string): NavAppId[] {
  return platformOS === 'ios' ? ['waze', 'google', 'apple'] : ['waze', 'google'];
}

export function orderedNavApps(platformOS: string, preferred: NavAppId | null): NavAppId[] {
  const apps = navAppsForPlatform(platformOS);
  if (!preferred || !apps.includes(preferred)) return apps;
  return [preferred, ...apps.filter((app) => app !== preferred)];
}

/** Stage 5: only Google Maps links can carry a stop on Shotgun's detour. */
export function navAppTakesVia(app: NavAppId): boolean {
  return app === 'google';
}

/**
 * Universal https links, not custom schemes: each opens the installed app
 * directly and falls back to the web version when it isn't installed -
 * no LSApplicationQueriesSchemes / Android <queries> entries, so no native
 * rebuild is needed to ship this. All three start driving directions.
 * `via` (Stage 5 reroute) is honoured by Google Maps only.
 */
export function navAppUrl(
  app: NavAppId,
  destination: GeoPoint,
  placeQuery?: string | null,
  via?: GeoPoint | null
): string {
  const lat = destination.latitude.toFixed(6);
  const lng = destination.longitude.toFixed(6);
  switch (app) {
    // Waze and Apple Maps links take no stops (Apple has no documented
    // waypoint parameter): a reroute reopens them to the destination and
    // they pick their own way.
    case 'waze':
      return `https://waze.com/ul?ll=${lat}%2C${lng}&navigate=yes`;
    case 'google':
      // Google snaps bare coordinates to the nearest business ("Adelaide
      // Oval Turf Solutions" for the Oval) - the name + address resolves to
      // the place the driver actually picked. Coordinates are the fallback.
      // Stage 5 reroute: a stop on Shotgun's detour, and straight into
      // navigation (the driver is already driving).
      return `https://www.google.com/maps/dir/?api=1&destination=${
        placeQuery ? encodeURIComponent(placeQuery) : `${lat}%2C${lng}`
      }&travelmode=driving${
        via ? `&waypoints=${via.latitude.toFixed(6)}%2C${via.longitude.toFixed(6)}&dir_action=navigate` : ''
      }`;
    case 'apple':
      return `https://maps.apple.com/?daddr=${lat},${lng}&dirflg=d`;
  }
}
