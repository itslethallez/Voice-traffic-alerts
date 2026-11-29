/**
 * Shotgun's banner over another app (mockup board 4): when Shotgun calls
 * something out while Waze / Google Maps / Apple Maps is on screen, the same
 * words drop down as a system banner so the driver can glance at it.
 *
 * This module is plain TypeScript on purpose: the trip runtime (and its
 * Jest tests) import it, and must not pull in React Native or
 * expo-notifications. The real presenter (nativeBanner.ts) plugs itself in
 * at startup from index.ts, so it is there for a background relaunch too.
 */
export interface Banner {
  title: string;
  body?: string | null;
  /** 'alert' replaces the previous alert banner; 'notice' is a degraded-
   * confidence disclosure (feeds, location, road matching). */
  kind: 'alert' | 'notice';
}

export type BannerPresenter = (banner: Banner) => void;

let presenter: BannerPresenter | null = null;

export function setBannerPresenter(next: BannerPresenter | null): void {
  presenter = next;
}

export function presentBanner(banner: Banner): void {
  if (!presenter) return;
  try {
    presenter(banner);
  } catch (error) {
    console.warn('[banner] presenter threw', error);
  }
}
