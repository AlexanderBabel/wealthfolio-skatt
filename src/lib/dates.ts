/**
 * Date handling for a Swedish tax year, which is a local calendar year.
 *
 * Kept apart from anything that reads the host API: every other module wants
 * `day()` and none of them should reimplement it.
 */

// sv-SE writes dates as YYYY-MM-DD.
const stockholm = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Stockholm' });
// Formatting is slow, and one year reads every activity's date many times over.
const days = new Map<string, string>();

/**
 * YYYY-MM-DD in Stockholm, where a Swedish tax year is counted, whatever the
 * machine's own timezone. Timestamps come back as the instant of local
 * midnight, so a trade on 18 July is stored as `2022-07-17T22:00:00Z` -
 * reading that in UTC would file it a day early, and on 1 January, a year
 * early.
 */
export const day = (d: Date | string): string => {
  if (typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d)) return d;
  if (typeof d !== 'string') return stockholm.format(d);
  let known = days.get(d);
  if (!known) days.set(d, (known = stockholm.format(new Date(d))));
  return known;
};

/** The calendar day before a YYYY-MM-DD date. */
export const dayBefore = (date: string): string =>
  new Date(Date.parse(date) - 86_400_000).toISOString().slice(0, 10);

/** Whole days from `a` to `b`, both YYYY-MM-DD. */
export const daysBetween = (a: string, b: string): number =>
  Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);

export const today = (): string => day(new Date());

/** The calendar year of a date, as a string, for comparing against a tax year. */
export const yearOf = (date: string): string => date.slice(0, 4);

/**
 * The last entry dated on or before `date`, from a list sorted ascending by
 * `dateOf`. Binary search: FX and quote histories run to thousands of days and
 * are looked up once per activity.
 */
export function lastOnOrBefore<T>(sorted: T[], date: string, dateOf: (item: T) => string): T | undefined {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (dateOf(sorted[mid]) <= date) lo = mid + 1;
    else hi = mid;
  }
  return lo > 0 ? sorted[lo - 1] : undefined;
}
