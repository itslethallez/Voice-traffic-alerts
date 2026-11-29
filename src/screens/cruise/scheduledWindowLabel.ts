import type { WazeAlert } from '../../api/waze/types';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;
const DAY_MS = 24 * 60 * 60 * 1000;

function startOfLocalDay(ms: number): number {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/**
 * "All day today" / "All day today and tomorrow" / "All day until Fri" /
 * "All day until 12 Dec" for a published police notice, whose window is
 * whole days with no times. Shown in place of the "reported X ago" age,
 * which for a notice is only the window's start (local midnight) and
 * reads as a fresh sighting. Null for anything that isn't a scheduled
 * notice, or a window already over.
 *
 * Days are compared on the phone's clock. The notice ends 23:59 in the
 * issuing state's zone, so a driver one timezone away can see the
 * boundary shift by up to an hour or two around midnight - acceptable for
 * a whole-day label.
 */
export function scheduledWindowLabel(alert: WazeAlert, nowMs: number): string | null {
  if (!alert.scheduled_until_utc) return null;
  const untilMs = Date.parse(alert.scheduled_until_utc);
  if (!Number.isFinite(untilMs) || untilMs <= nowMs) return null;

  const daysAhead = Math.round((startOfLocalDay(untilMs) - startOfLocalDay(nowMs)) / DAY_MS);
  if (daysAhead <= 0) return 'All day today';
  if (daysAhead === 1) return 'All day today and tomorrow';
  const until = new Date(untilMs);
  if (daysAhead < 7) return `All day until ${WEEKDAYS[until.getDay()]}`;
  return `All day until ${until.getDate()} ${MONTHS[until.getMonth()]}`;
}
