/**
 * Asia/Yangon calendar-day helpers for Daily Picks.
 *
 * Myanmar keeps a fixed UTC+06:30 offset year-round (no DST), so the
 * next Yangon midnight is always 17:30 UTC on the previous UTC day.
 * The date key itself is derived via Intl so it stays correct even if
 * the tz database ever changes the offset; only the midnight instant
 * relies on the fixed offset.
 */
export const YANGON_TIME_ZONE = 'Asia/Yangon';
const YANGON_OFFSET_MS = (6 * 60 + 30) * 60_000;

const dateKeyFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: YANGON_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** YYYY-MM-DD calendar date in Asia/Yangon for the given instant. */
export function yangonDateKey(now: Date = new Date()): string {
  // en-CA renders as YYYY-MM-DD.
  return dateKeyFormat.format(now);
}

/** Instant of the next Asia/Yangon midnight strictly after `now`. */
export function nextYangonMidnight(now: Date = new Date()): Date {
  const [year, month, day] = yangonDateKey(now).split('-').map(Number);
  // Midnight at the end of the current Yangon day, expressed in UTC.
  return new Date(Date.UTC(year, month - 1, day + 1) - YANGON_OFFSET_MS);
}

/** Whole seconds from `now` until the next Yangon midnight (>= 0). */
export function secondsUntilYangonMidnight(now: Date = new Date()): number {
  return Math.max(0, Math.floor((nextYangonMidnight(now).getTime() - now.getTime()) / 1000));
}
