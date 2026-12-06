import { navAppUrl, navAppsForPlatform, orderedNavApps } from '../navApps';

const OVAL = { latitude: -34.915538, longitude: 138.596086 };

describe('navApps', () => {
  it('builds driving-directions universal links for each app', () => {
    expect(navAppUrl('waze', OVAL)).toBe('https://waze.com/ul?ll=-34.915538%2C138.596086&navigate=yes');
    expect(navAppUrl('google', OVAL)).toBe(
      'https://www.google.com/maps/dir/?api=1&destination=-34.915538%2C138.596086&travelmode=driving&dir_action=navigate'
    );
    expect(navAppUrl('google', OVAL, 'Adelaide Oval, Adelaide 5006, Australia')).toBe(
      'https://www.google.com/maps/dir/?api=1&destination=Adelaide%20Oval%2C%20Adelaide%205006%2C%20Australia&travelmode=driving&dir_action=navigate'
    );
    expect(navAppUrl('apple', OVAL)).toBe('https://maps.apple.com/?daddr=-34.915538,138.596086&dirflg=d');
  });

  it('offers Apple Maps on iOS only', () => {
    expect(navAppsForPlatform('ios')).toEqual(['waze', 'google', 'apple']);
    expect(navAppsForPlatform('android')).toEqual(['waze', 'google']);
  });

  it('puts the last-used app first, ignoring one the platform lacks', () => {
    expect(orderedNavApps('android', 'google')).toEqual(['google', 'waze']);
    expect(orderedNavApps('android', 'apple')).toEqual(['waze', 'google']);
    expect(orderedNavApps('ios', 'apple')).toEqual(['apple', 'waze', 'google']);
  });
});
