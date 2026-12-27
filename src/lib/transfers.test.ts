import { describe, expect, it } from 'vitest';
import type { Activity } from './activities';
import { pairRenames, pairTransfers } from './transfers';

const leg = (activityType: string, a: Record<string, unknown> = {}) =>
  ({
    accountId: 'one',
    activityType,
    assetSymbol: 'AAA',
    assetId: 'aaa',
    currency: 'SEK',
    quantity: '10',
    date: '2025-03-10T12:00:00Z',
    ...a,
  }) as unknown as Activity;
const out = (a?: Record<string, unknown>) => leg('TRANSFER_OUT', a);
const into = (a?: Record<string, unknown>) => leg('TRANSFER_IN', a);
const cash = { assetSymbol: '', assetId: '', quantity: '0', amount: '100' };

describe('pairTransfers', () => {
  it('pairs both ways, and prefers a link over a lookalike', () => {
    const from = out({ sourceGroupId: 'g' });
    const lookalike = into({ accountId: 'two' });
    const linked = into({ accountId: 'three', sourceGroupId: 'g' });
    const pairs = pairTransfers([from, lookalike, linked]);
    expect(pairs.get(from)).toBe(linked);
    expect(pairs.get(linked)).toBe(from);
    expect(pairs.has(lookalike)).toBe(false);
  });

  it('gives each arrival to one departure only', () => {
    const [a, b, c] = [out(), out(), into({ accountId: 'two' })];
    const pairs = pairTransfers([a, b, c]);
    expect([a, b].filter((x) => pairs.has(x))).toHaveLength(1);
  });

  it('matches between accounts within seven days, and not later', () => {
    const from = out();
    expect(pairTransfers([from, into({ accountId: 'two', date: '2025-03-17T12:00:00Z' })]).size).toBe(2);
    expect(pairTransfers([from, into({ accountId: 'two', date: '2025-03-18T12:00:00Z' })]).size).toBe(0);
  });

  it('allows for a network fee only where asked to', () => {
    const legs = [out(), into({ accountId: 'two', quantity: '9.9' })];
    expect(pairTransfers(legs).size).toBe(0);
    expect(pairTransfers(legs, () => 0.02).size).toBe(2);
  });

  it('reads the same security in the same account as a split', () => {
    expect(pairTransfers([out(), into({ quantity: '40', date: '2025-03-12T12:00:00Z' })]).size).toBe(2);
  });

  it('keeps cash in one currency away from cash in another', () => {
    const from = out(cash);
    expect(pairTransfers([from, into({ ...cash, accountId: 'two' })]).size).toBe(2);
    expect(pairTransfers([from, into({ ...cash, accountId: 'two', currency: 'EUR' })]).size).toBe(0);
  });
});

describe('pairRenames', () => {
  const renamed = (from: Activity, to: Activity) => {
    const pairs = new Map<Activity, Activity>();
    pairRenames([from, to], pairs);
    return pairs.size;
  };

  it('pairs two securities on the same day with the same quantity, and nothing else', () => {
    expect(renamed(out(), into({ assetSymbol: 'BBB' }))).toBe(2);
    expect(renamed(out(), into({ assetSymbol: 'BBB', quantity: '11' }))).toBe(0);
    expect(renamed(out(), into({ assetSymbol: 'BBB', accountId: 'two' }))).toBe(0);
    expect(renamed(out(), into({ assetSymbol: 'BBB', date: '2025-03-11T12:00:00Z' }))).toBe(0);
  });
});

describe('pairTransfers with notes', () => {
  describe('on coins', () => {
    const pair = (legs: Activity[]) => pairTransfers(legs, () => 0.02, () => true);

    it('reads two coins under the same note as one swap, whatever they are priced at', () => {
      const [gone, came] = [out({ comment: 'Convert Dust' }), into({ assetSymbol: 'BBB', comment: 'Convert Dust' })];
      expect(pair([gone, came]).get(gone)).toBe(came);
    });

    it('keeps a swap and a withdrawal of what it bought apart', () => {
      const sold = out({ comment: 'AAA > BBB' });
      const bought = into({ assetSymbol: 'BBB', comment: 'AAA > BBB' });
      const withdrawn = out({ assetSymbol: 'BBB', comment: 'Withdraw BBB' });
      const pairs = pair([withdrawn, bought, sold]);
      expect(pairs.get(sold)).toBe(bought);
      expect(pairs.has(withdrawn)).toBe(false);
    });

    it('still pairs a coin re-issued under one note', () => {
      const [gone, came] = [out({ comment: 'Conversion' }), into({ comment: 'Conversion', quantity: '20' })];
      expect(pair([gone, came]).get(gone)).toBe(came);
    });
  });

  it('does not read a shared note on two shares as a swap', () => {
    expect(pairTransfers([out({ comment: 'x' }), into({ assetSymbol: 'BBB', comment: 'x' })]).size).toBe(0);
  });
});
