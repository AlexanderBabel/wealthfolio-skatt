import { describe, expect, it } from 'vitest';
import type { Activity } from './activities';
import { valueOf } from './activities';
import { buildCryptoEvents } from './crypto-events';
import { pairTransfers } from './transfers';

/**
 * Fixtures are synthetic on purpose: placeholder tickers, a placeholder
 * exchange, and round numbers. This is a public repository, so a test must
 * never carry anyone's real holdings, tickers, quantities or account names.
 * The *shapes* here are what matters, and they are what an exchange export
 * produces: a recurring reward drip, a dust conversion landing on the same
 * day as one, a token rebrand, and plain sales.
 */
// The SDK type keeps amounts as strings and the date as a Date. Writing the
// fixtures the way the importer actually produces them is more readable than
// satisfying that shape, so the cast happens once, here.
const activity = (a: Record<string, unknown>): Activity =>
  ({
    accountId: 'exchange-1',
    accountName: 'Exchange',
    assetId: 'x',
    assetSymbol: 'AAA',
    currency: 'EUR',
    fee: 0,
    quantity: 1,
    amount: 1,
    date: '2026-01-15T23:00:00+00:00',
    ...a,
  }) as unknown as Activity;

// One EUR is ten SEK here, so a converted amount is obvious at a glance.
const helpers = {
  toSek: (a: Activity, value = valueOf(a)) => value * 10,
  pairOf: () => undefined,
  isCrypto: () => true,
};

/** With the transfers paired the way the page does it. */
const paired = (activities: Activity[], isCrypto: (accountId: string) => boolean = () => true) => {
  const pairs = pairTransfers(activities, () => 0.02);
  return buildCryptoEvents(activities, { ...helpers, pairOf: (a) => pairs.get(a), isCrypto });
};

describe('buildCryptoEvents', () => {
  it('turns a plain sale into a disposal', () => {
    const { events } = buildCryptoEvents(
      [activity({ id: '1', activityType: 'SELL', assetSymbol: 'AAA', quantity: 2, amount: 15 })],
      helpers,
    );

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ kind: 'DISPOSE', symbol: 'AAA', amountSek: 150 });
  });

  it('books an unmatched incoming transfer as a reward, at its value on arrival', () => {
    const { events, rewards } = buildCryptoEvents(
      [
        activity({
          id: '1',
          activityType: 'TRANSFER_IN',
          quantity: 50,
          amount: 3,
          date: '2026-05-31T22:00:00+00:00',
        }),
      ],
      helpers,
    );

    expect(rewards).toHaveLength(1);
    expect(rewards[0].date).toBe('2026-06-01');
    expect(rewards[0].sek).toBeCloseTo(30, 9);
    // Also enters the pool at that value, so it is not taxed twice on sale.
    expect(events[0]).toMatchObject({ kind: 'ACQUIRE' });
    expect(events[0].amountSek).toBeCloseTo(30, 9);
  });

  it('pairs a same-day swap and prices the disposal at what came back', () => {
    const { events, rewards } = buildCryptoEvents(
      [
        activity({ id: 'out', activityType: 'TRANSFER_OUT', assetSymbol: 'BBB', quantity: 4, amount: 5 }),
        activity({ id: 'in', activityType: 'TRANSFER_IN', assetSymbol: 'AAA', quantity: 9, amount: 6 }),
      ],
      helpers,
    );

    const disposal = events.find((e) => e.kind === 'DISPOSE');
    const acquire = events.find((e) => e.kind === 'ACQUIRE');
    // Value of what was received (6), not what the coin given up was quoted at (5).
    expect(disposal).toMatchObject({ symbol: 'BBB', amountSek: 60 });
    expect(acquire).toMatchObject({ symbol: 'AAA', amountSek: 60 });
    // The incoming leg is the other half of a swap, so it is not also a reward.
    expect(rewards).toEqual([]);
  });

  it('does not mistake a reward drip for the other half of a swap', () => {
    // A rebrand (BBB -> CCC) with a small recurring reward landing the same
    // day. Matching on list order alone would pair BBB with the reward and
    // leave CCC looking like income.
    const { events, rewards } = buildCryptoEvents(
      [
        activity({ id: 'drip', activityType: 'TRANSFER_IN', assetSymbol: 'AAA', quantity: 1, amount: 0.5 }),
        activity({ id: 'old', activityType: 'TRANSFER_OUT', assetSymbol: 'BBB', quantity: 20, amount: 140 }),
        activity({ id: 'new', activityType: 'TRANSFER_IN', assetSymbol: 'CCC', quantity: 20, amount: 110 }),
      ],
      helpers,
    );

    const disposal = events.find((e) => e.kind === 'DISPOSE');
    expect(disposal).toMatchObject({ symbol: 'BBB', amountSek: 1100 }); // paired with CCC
    expect(rewards).toHaveLength(1); // only the drip, not CCC
    expect(rewards[0].sek).toBeCloseTo(5, 9);
    expect(events.filter((e) => e.kind === 'ACQUIRE').map((e) => e.symbol).sort()).toEqual([
      'AAA',
      'CCC',
    ]);
  });

  it('treats a move between two of your own wallets as neither sale nor reward', () => {
    const { events, rewards } = paired(
      [
        activity({ id: 'out', activityType: 'TRANSFER_OUT', assetSymbol: 'AAA', quantity: 1, amount: 500 }),
        activity({
          id: 'in',
          accountId: 'wallet-2',
          activityType: 'TRANSFER_IN',
          assetSymbol: 'AAA',
          quantity: 1,
          amount: 500,
        }),
      ],
    );

    expect(events.map((e) => [e.kind, e.toAccountId])).toEqual([['MOVE', 'wallet-2']]);
    expect(rewards).toEqual([]);
  });

  it('warns rather than guessing when a coin leaves for nowhere traceable', () => {
    const { events, warnings } = buildCryptoEvents(
      [activity({ id: '1', activityType: 'TRANSFER_OUT', assetSymbol: 'AAA', quantity: 300, amount: 75 })],
      helpers,
    );

    expect(events[0]).toMatchObject({ kind: 'REMOVE', amountSek: 0 });
    expect(warnings[0].category).toBe('Crypto that left without a traceable destination');
  });

  it('takes the booked amount as final, fee included', () => {
    const { events } = buildCryptoEvents(
      [
        activity({ activityType: 'BUY', quantity: 1, amount: 101, fee: 1 }),
        activity({ activityType: 'SELL', quantity: 1, amount: 118, fee: 2 }),
      ],
      helpers,
    );
    expect(events.map((e) => e.amountSek)).toEqual([1010, 1180]);
  });

  it('ignores money moving through the account', () => {
    const cash = { assetId: '', assetSymbol: '', quantity: 0, amount: 50 };
    const { events, rewards, warnings } = paired([
      activity({ ...cash, activityType: 'TRANSFER_IN' }),
      activity({ ...cash, activityType: 'TRANSFER_OUT', subtype: 'FXEXCHANGE', sourceGroupId: 'g' }),
      activity({ ...cash, activityType: 'TRANSFER_IN', subtype: 'FXEXCHANGE', sourceGroupId: 'g', currency: 'USD' }),
      activity({ ...cash, activityType: 'TRANSFER_OUT', assetSymbol: '$CASH-EUR' }),
    ]);
    expect([events, rewards, warnings]).toEqual([[], [], []]);
  });

  it('books a staking reward as income and as coins bought at that value', () => {
    const { events, rewards } = buildCryptoEvents(
      [activity({ activityType: 'INTEREST', subtype: 'STAKING_REWARD', quantity: 3, amount: 6 })],
      helpers,
    );
    expect(rewards.map((r) => [r.quantity, r.sek])).toEqual([[3, 60]]);
    expect(events).toMatchObject([{ kind: 'ACQUIRE', quantity: 3, amountSek: 60 }]);
  });

  it('counts interest paid in money as income only', () => {
    const { events, rewards } = buildCryptoEvents(
      [activity({ activityType: 'INTEREST', assetId: '', assetSymbol: '', quantity: 0, amount: 6 })],
      helpers,
    );
    expect(rewards.map((r) => r.sek)).toEqual([60]);
    expect(events).toEqual([]);
  });

  it('does not sell a withdrawn coin for a small reward that landed the same day', () => {
    const { events, rewards } = paired([
      activity({ activityType: 'TRANSFER_OUT', assetSymbol: 'BBB', quantity: 1, amount: 5000 }),
      activity({ activityType: 'TRANSFER_IN', assetSymbol: 'AAA', quantity: 1, amount: 2 }),
    ]);
    expect(events.map((e) => [e.kind, e.symbol])).toEqual([['REMOVE', 'BBB'], ['ACQUIRE', 'AAA']]);
    expect(rewards.map((r) => r.sek)).toEqual([20]);
  });

  it('follows a linked swap whatever the two sides are booked at', () => {
    const { events, rewards } = paired([
      activity({ activityType: 'TRANSFER_OUT', assetSymbol: 'BBB', quantity: 1, amount: 100, sourceGroupId: 's' }),
      activity({ activityType: 'TRANSFER_IN', assetSymbol: 'AAA', quantity: 1, amount: 900, sourceGroupId: 's' }),
    ]);
    expect(events.map((e) => [e.kind, e.symbol, e.amountSek])).toEqual([
      ['DISPOSE', 'BBB', 9000],
      ['ACQUIRE', 'AAA', 9000],
    ]);
    expect(rewards).toEqual([]);
  });

  it('sells the coins that paid the network fee of a wallet move, and only those', () => {
    const { events, rewards, warnings } = paired([
      activity({ activityType: 'TRANSFER_OUT', quantity: 1, amount: 1000 }),
      activity({ activityType: 'TRANSFER_IN', accountId: 'wallet-2', quantity: 0.99, amount: 990 }),
    ]);
    expect(rewards).toEqual([]);
    expect(events.map((e) => e.kind)).toEqual(['MOVE', 'DISPOSE']);
    expect(events[0].quantity).toBeCloseTo(0.99, 12);
    expect(events[1].quantity).toBeCloseTo(0.01, 12);
    // A hundredth of a coin worth 10 000 SEK.
    expect(events[1].amountSek).toBeCloseTo(100, 6);
    expect(warnings.map((w) => w.category)).toEqual(['Network fees paid in crypto']);
  });

  it('carries the cost over a coin that was migrated in place', () => {
    const leg = { activityType: 'ADJUSTMENT', sourceGroupId: 'g' };
    const { events, rewards } = paired([
      activity({ ...leg, subtype: 'CONVERSION_OUT', assetSymbol: 'OLD', quantity: 5, amount: 100 }),
      activity({ ...leg, subtype: 'CONVERSION_IN', assetSymbol: 'NEW', quantity: 50, amount: 100 }),
    ]);
    expect(events.map((e) => [e.kind, e.fromSymbol, e.replacedQuantity, e.symbol, e.quantity])).toEqual([
      ['REBOOK', 'OLD', 5, 'NEW', 50],
    ]);
    expect(rewards).toEqual([]);
  });

  it('swaps a coin for the arrival closest to it in value', () => {
    const { events } = paired([
      activity({ activityType: 'TRANSFER_OUT', assetSymbol: 'AAA', amount: 100 }),
      activity({ activityType: 'TRANSFER_IN', assetSymbol: 'BBB', amount: 60 }),
      activity({ activityType: 'TRANSFER_IN', assetSymbol: 'CCC', amount: 98 }),
    ]);
    expect(events.find((e) => e.kind === 'DISPOSE')?.amountSek).toBe(980);
  });

  it('takes a network fee off the holding when nothing says what it was worth', () => {
    const { events } = paired([
      activity({ activityType: 'TRANSFER_OUT', quantity: 1, amount: 0 }),
      activity({ activityType: 'TRANSFER_IN', accountId: 'wallet-2', quantity: 0.99, amount: 0 }),
    ]);
    expect(events.map((e) => e.kind)).toEqual(['MOVE', 'REMOVE']);
  });

  it('does not tax coins that came from an account of your own outside crypto', () => {
    const { events, rewards, warnings } = paired(
      [
        activity({ activityType: 'TRANSFER_OUT', accountId: 'other', quantity: 1, amount: 10 }),
        activity({ activityType: 'TRANSFER_IN', quantity: 1, amount: 10 }),
      ],
      (id) => id !== 'other',
    );
    expect(rewards).toEqual([]);
    expect(events).toMatchObject([{ kind: 'ACQUIRE', amountSek: 100 }]);
    expect(warnings.map((w) => w.category)).toEqual(['Crypto from an account not marked Crypto']);
  });

  it('warns about a coin that arrives with no value on it', () => {
    const { warnings } = buildCryptoEvents(
      [activity({ activityType: 'TRANSFER_IN', quantity: 1, amount: null })],
      helpers,
    );
    expect(warnings.map((w) => w.category)).toEqual(['Crypto received with no value on record']);
    const swap = paired([
      activity({ activityType: 'TRANSFER_OUT', assetSymbol: 'BBB', amount: 5 }),
      activity({ activityType: 'TRANSFER_IN', amount: null }),
    ]);
    expect(swap.warnings.map((w) => w.category)).toEqual(['Crypto received with no value on record']);
  });

  it('warns about a split with no ratio', () => {
    const { events, warnings } = buildCryptoEvents([activity({ activityType: 'SPLIT', amount: 0 })], helpers);
    expect(events).toEqual([]);
    expect(warnings.map((w) => w.category)).toEqual(['Splits without a ratio']);
  });
});
