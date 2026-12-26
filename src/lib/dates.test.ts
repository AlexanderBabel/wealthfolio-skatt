import { describe, expect, it } from 'vitest';
import { day, dayBefore, lastOnOrBefore } from './dates';

describe('day', () => {
  it('formats a Date the way the host API parses dates', () => {
    // `String(date).slice(0, 10)` yields "Sun Aug 09", which the host rejects
    // as an invalid date - the reason this helper exists.
    expect(day(new Date('2026-08-09T10:00:00Z'))).toBe('2026-08-09');
  });

  it('leaves a plain date string alone', () => {
    expect(day('2026-07-02')).toBe('2026-07-02');
  });

  it('reads a stored timestamp in Stockholm, summer and winter', () => {
    // Midnight in Stockholm is stored as the UTC instant before it. Read in
    // UTC, a 1 January trade would land in the previous tax year.
    expect(day('2025-12-31T23:00:00Z')).toBe('2026-01-01');
    expect(day('2025-12-31T22:59:59Z')).toBe('2025-12-31');
    expect(day('2026-07-01T22:00:00+00:00')).toBe('2026-07-02');
  });
});

describe('dayBefore', () => {
  it('crosses months, years and leap days', () => {
    expect(dayBefore('2024-01-01')).toBe('2023-12-31');
    expect(dayBefore('2024-03-01')).toBe('2024-02-29');
    expect(dayBefore('2024-04-01')).toBe('2024-03-31');
  });
});

describe('lastOnOrBefore', () => {
  const points = ['2024-01-02', '2024-01-05', '2024-01-05', '2024-02-01'].map((date, i) => ({ date, i }));
  const at = (date: string) => lastOnOrBefore(points, date, (p) => p.date)?.i;

  it('finds the closest earlier entry, taking the last of equal dates', () => {
    expect(at('2024-01-01')).toBeUndefined();
    expect(at('2024-01-02')).toBe(0);
    expect(at('2024-01-04')).toBe(0);
    expect(at('2024-01-05')).toBe(2);
    expect(at('2030-01-01')).toBe(3);
    expect(lastOnOrBefore([], '2024-01-01', String)).toBeUndefined();
  });
});
