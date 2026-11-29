import { presentBanner, setBannerPresenter, type Banner } from '../bannerPresenter';
import { alertBanner, noticeBanner } from '../bannerText';
import { isOnRiddenRoute } from '../../handoff/onRouteCounts';
import type { RecentAnnouncement } from '../../speech/types';

function entry(text: string, street: string | null): RecentAnnouncement {
  return {
    alertId: 'a1',
    text,
    announcedAtMs: 0,
    candidate: { alert: { street, latitude: -34.9, longitude: 138.6 } },
  } as unknown as RecentAnnouncement;
}

describe('alertBanner', () => {
  it('uses the spoken sentence as the title, so it never overstates "ahead"', () => {
    const banner = alertBanner(entry('Police reported nearby, 800 metres away.', 'Prospect Rd'), false);
    expect(banner).toEqual({
      kind: 'alert',
      title: 'Police reported nearby, 800 metres away.',
      body: 'Prospect Rd',
    });
  });

  it('says "On your route" when the alert is on the handed-off route', () => {
    expect(alertBanner(entry('Hazard ahead.', 'Main North Rd'), true).body).toBe('On your route · Main North Rd');
  });

  it('has no second line with no street and not on route', () => {
    expect(alertBanner(entry('Hazard nearby.', null), false).body).toBeNull();
  });

  it('notices are their own kind', () => {
    expect(noticeBanner('Alerts may be late.')).toEqual({ kind: 'notice', title: 'Alerts may be late.', body: null });
  });
});

describe('presentBanner', () => {
  afterEach(() => setBannerPresenter(null));

  it('is a no-op with no presenter (tests, web)', () => {
    expect(() => presentBanner({ kind: 'alert', title: 'x' })).not.toThrow();
  });

  it('hands the banner to the presenter and swallows its errors', () => {
    const seen: Banner[] = [];
    setBannerPresenter((banner) => seen.push(banner));
    presentBanner({ kind: 'notice', title: 'n' });
    expect(seen).toEqual([{ kind: 'notice', title: 'n' }]);

    setBannerPresenter(() => {
      throw new Error('boom');
    });
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(() => presentBanner({ kind: 'alert', title: 'x' })).not.toThrow();
    warn.mockRestore();
  });
});

describe('isOnRiddenRoute', () => {
  const route = { polyline: [{ latitude: -34.9, longitude: 138.6 }, { latitude: -34.88, longitude: 138.6 }] };

  it('is only true while riding', () => {
    const point = { latitude: -34.89, longitude: 138.6 };
    expect(isOnRiddenRoute(point, { status: 'riding', route })).toBe(true);
    expect(isOnRiddenRoute(point, { status: 'ready', route })).toBe(false);
    expect(isOnRiddenRoute(point, { status: 'riding', route: null })).toBe(false);
  });

  it('is false well off the route', () => {
    expect(isOnRiddenRoute({ latitude: -34.89, longitude: 138.62 }, { status: 'riding', route })).toBe(false);
  });
});
