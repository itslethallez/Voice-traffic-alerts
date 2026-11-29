import type { RecentAnnouncement } from '../speech/types';
import type { Banner } from './bannerPresenter';

/**
 * The banner says exactly what the voice just said - the spoken sentence
 * already carries the road-matching wording rules ("ahead" only when
 * confirmed, otherwise "nearby"), so the banner can't overstate it.
 * The second line adds what a glance needs: on the handed-off route or
 * not, and the street.
 */
export function alertBanner(entry: RecentAnnouncement, onRoute: boolean): Banner {
  const street = entry.candidate.alert.street?.trim() || null;
  const parts = [onRoute ? 'On your route' : null, street].filter((part): part is string => Boolean(part));
  return {
    kind: 'alert',
    title: entry.text,
    body: parts.length > 0 ? parts.join(' · ') : null,
  };
}

export function noticeBanner(text: string): Banner {
  return { kind: 'notice', title: text, body: null };
}
