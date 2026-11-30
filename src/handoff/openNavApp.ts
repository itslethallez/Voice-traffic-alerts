import { Linking } from 'react-native';
import type { GeoPoint } from '../geo/types';
import { navAppUrl, type NavAppId } from './navApps';

/** Opens the app; false (and a [handoff] log) if the OS refused. */
export async function openNavApp(
  app: NavAppId,
  destination: GeoPoint,
  placeQuery?: string | null,
  via?: GeoPoint | null
): Promise<boolean> {
  const url = navAppUrl(app, destination, placeQuery, via);
  try {
    await Linking.openURL(url);
    console.log(`[handoff] opened ${app}${via ? ' (via detour point)' : ''}`);
    return true;
  } catch (error) {
    console.warn(`[handoff] could not open ${app}`, error);
    return false;
  }
}
