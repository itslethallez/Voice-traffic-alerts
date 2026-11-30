import type { GeoPoint } from '../geo/types';
import type { NavAppId } from './navApps';

/**
 * Plain hook for reopening the nav app from code that must stay free of
 * React Native (the trip / reroute runtimes and their tests) - same pattern
 * as banner/bannerPresenter.ts. openNavApp.ts plugs the real one in; it is
 * imported from index.ts so a background relaunch has it too.
 */
export type NavAppOpener = (
  app: NavAppId,
  destination: GeoPoint,
  placeQuery?: string | null,
  via?: GeoPoint | null
) => Promise<boolean>;

let opener: NavAppOpener | null = null;

export function setNavAppOpener(next: NavAppOpener | null): void {
  opener = next;
}

export function reopenNavApp(...args: Parameters<NavAppOpener>): Promise<boolean> {
  if (!opener) {
    console.warn('[handoff] no nav app opener plugged in');
    return Promise.resolve(false);
  }
  return opener(...args);
}
