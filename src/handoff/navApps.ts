import type { GeoPoint } from '../geo/types';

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

/**
 * Universal https links, not custom schemes: each opens the installed app
 * directly and falls back to the web version when it isn't installed -
 * no LSApplicationQueriesSchemes / Android <queries> entries, so no native
 * rebuild is needed to ship this. All three start driving directions.
 */
export function navAppUrl(app: NavAppId, destination: GeoPoint, placeQuery?: string | null): string {
  const lat = destination.latitude.toFixed(6);
  const lng = destination.longitude.toFixed(6);
  switch (app) {
    case 'waze':
      return `https://waze.com/ul?ll=${lat}%2C${lng}&navigate=yes`;
    case 'google':
      // dir_action=navigate starts driving straight away instead of the
      // route preview (owner, 6 Dec 2026).
      // Google snaps bare coordinates to the nearest business ("Adelaide
      // Oval Turf Solutions" for the Oval) - the name + address resolves to
      // the place the driver actually picked. Coordinates are the fallback.
      return `https://www.google.com/maps/dir/?api=1&destination=${
        placeQuery ? encodeURIComponent(placeQuery) : `${lat}%2C${lng}`
      }&travelmode=driving&dir_action=navigate`;
    case 'apple':
      return `https://maps.apple.com/?daddr=${lat},${lng}&dirflg=d`;
  }
}
