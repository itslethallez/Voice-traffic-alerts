import type { WazeAlert } from '../../../api/waze/types';
import { scheduledWindowLabel } from '../scheduledWindowLabel';

function notice(untilLocal: Date | null): WazeAlert {
  return {
    alert_id: 'corridor:x',
    type: 'MOBILE_CAMERA',
    subtype: null,
    reported_by: null,
    description: null,
    image: null,
    publish_datetime_utc: new Date(2026, 10, 29, 0, 0).toISOString(),
    country: 'AU',
    city: '',
    street: null,
    latitude: -34.9,
    longitude: 138.6,
    num_thumbs_up: 0,
    alert_reliability: 8,
    alert_confidence: 8,
    near_by: null,
    comments: [],
    num_comments: 0,
    scheduled_until_utc: untilLocal ? untilLocal.toISOString() : null,
  };
}

// Sunday 29 Nov 2026, 3pm on the phone's clock.
const NOW = new Date(2026, 10, 29, 15, 0).getTime();

describe('scheduledWindowLabel', () => {
  it('says all day today for a notice ending tonight', () => {
    expect(scheduledWindowLabel(notice(new Date(2026, 10, 29, 23, 59, 59)), NOW)).toBe('All day today');
  });

  it('names tomorrow, a weekday within the week, then a date', () => {
    expect(scheduledWindowLabel(notice(new Date(2026, 10, 30, 23, 59, 59)), NOW)).toBe('All day today and tomorrow');
    expect(scheduledWindowLabel(notice(new Date(2026, 11, 4, 23, 59, 59)), NOW)).toBe('All day until Fri');
    expect(scheduledWindowLabel(notice(new Date(2026, 11, 12, 23, 59, 59)), NOW)).toBe('All day until 12 Dec');
  });

  it('is null for live reports and for a window already over', () => {
    expect(scheduledWindowLabel(notice(null), NOW)).toBeNull();
    expect(scheduledWindowLabel(notice(new Date(2026, 10, 28, 23, 59, 59)), NOW)).toBeNull();
  });
});
