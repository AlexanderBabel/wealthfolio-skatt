import { amountOf, directionOf, isCash, quantityOf, type Activity } from './activities';
import { day, daysBetween } from './dates';

/** Settlement puts the two legs of a move between accounts a few days apart. */
const MOVE_DAYS = 7;
/** A broker can re-issue a split over a few days. */
const SPLIT_DAYS = 5;

const unitsOf = (a: Activity) => (isCash(a) ? amountOf(a) : quantityOf(a));
const thingOf = (a: Activity) => (isCash(a) ? `cash ${a.currency}` : a.assetSymbol);
const same = (a: number, b: number) => Math.abs(a - b) < 1e-9;

/**
 * Finds the other half of every transfer, so a move, a split and a rename can
 * be told apart from something that really left or arrived. A leg is used once.
 *
 * `feeTolerance` is the share of the units that may get lost on the way: coins
 * pay their network fee out of what is sent.
 *
 * `isCoin` marks the rows where one thing leaving and another arriving is a
 * trade. An exchange writes the same note on both halves of one, which tells a
 * swap from a withdrawal of what the swap bought.
 */
export function pairTransfers(
  activities: Activity[],
  feeTolerance: (a: Activity) => number = () => 0,
  isCoin: (a: Activity) => boolean = () => false,
): Map<Activity, Activity> {
  const pairs = new Map<Activity, Activity>();
  const legs = activities
    .filter(directionOf)
    .sort((a, b) => day(a.date).localeCompare(day(b.date)));

  const match = (
    keyOf: (a: Activity) => string | null | undefined,
    fits: (out: Activity, into: Activity, days: number) => boolean,
  ) => {
    const outs = new Map<string, Activity[]>();
    for (const a of legs) {
      const key = keyOf(a);
      if (!key || pairs.has(a) || directionOf(a) !== 'OUT') continue;
      outs.set(key, [...(outs.get(key) ?? []), a]);
    }
    for (const into of legs) {
      const key = keyOf(into);
      if (!key || pairs.has(into) || directionOf(into) !== 'IN') continue;
      const date = day(into.date);
      const gap = (out: Activity) => Math.abs(daysBetween(day(out.date), date));
      const [out] = (outs.get(key) ?? [])
        .filter((o) => !pairs.has(o) && fits(o, into, gap(o)))
        .sort((a, b) => gap(a) - gap(b));
      if (!out) continue;
      pairs.set(out, into);
      pairs.set(into, out);
    }
  };

  // Linked by Wealthfolio or the importer: no guessing needed.
  match((a) => a.sourceGroupId, () => true);
  // Two coins under one note: the two halves of a swap.
  match(
    (a) => (isCoin(a) && !isCash(a) && a.comment ? `${a.accountId}|${a.comment}` : null),
    (o, i, days) => o.assetSymbol !== i.assetSymbol && days === 0,
  );
  const reissued = (o: Activity, i: Activity) =>
    !isCash(i) && o.accountId === i.accountId && (!isCoin(i) || (o.comment ?? '') === (i.comment ?? ''));
  // A split: the same security leaves and re-enters one account.
  match(thingOf, (o, i, days) => reissued(o, i) && days === 0);
  // A move between two accounts: the same units on both sides.
  match(thingOf, (o, i, days) => {
    const [sent, arrived] = [unitsOf(o), unitsOf(i)];
    return (
      o.accountId !== i.accountId &&
      days <= MOVE_DAYS &&
      (same(sent, arrived) || (arrived < sent && arrived >= sent * (1 - feeTolerance(i))))
    );
  });
  match(thingOf, (o, i, days) => reissued(o, i) && days <= SPLIT_DAYS);
  return pairs;
}

/**
 * A rename or merger booked as a transfer pair without a link: one security
 * leaves, another arrives the same day in the same account, in the same number.
 * Only for shares - between coins this is a swap, which is a sale.
 */
export function pairRenames(activities: Activity[], pairs: Map<Activity, Activity>): void {
  const loose = activities.filter((a) => directionOf(a) && !isCash(a) && !pairs.has(a));
  for (const into of loose.filter((a) => directionOf(a) === 'IN')) {
    const out = loose.find(
      (o) =>
        directionOf(o) === 'OUT' &&
        !pairs.has(o) &&
        o.accountId === into.accountId &&
        day(o.date) === day(into.date) &&
        same(quantityOf(o), quantityOf(into)),
    );
    if (!out) continue;
    pairs.set(out, into);
    pairs.set(into, out);
  }
}
