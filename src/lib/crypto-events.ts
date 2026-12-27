import {
  amountOf,
  directionOf,
  isCash,
  isPaidInKind,
  quantityOf,
  grossOf,
  type Activity,
} from './activities';
import { day } from './dates';
import type { IncomeRow, SecurityEvent, Warning } from './swedish-tax';

export interface CryptoHelpers {
  /** Converts a value - the activity's own unless given - to SEK at the activity's date. */
  toSek: (activity: Activity, value?: number) => number;
  /** The other leg of this transfer, in whichever account it is. */
  pairOf: (activity: Activity) => Activity | undefined;
  isCrypto: (accountId: string) => boolean;
}

export interface CryptoEvents {
  events: SecurityEvent[];
  /** Staking, earn and airdrop receipts. Dated, so the caller picks the year. */
  rewards: (IncomeRow & { sek: number })[];
  warnings: Warning[];
}

/** Two sides of a swap are worth about the same. Further apart, they are two separate things. */
const SWAP_VALUE_RATIO = 2;

/**
 * Turns the activities of every account marked Crypto into K4 avsnitt D
 * events.
 *
 * Pure, and separate from the hook, because this is where the judgement calls
 * live - what counts as a swap, what counts as a reward - and they are worth
 * testing directly rather than through a React query.
 */
export function buildCryptoEvents(all: Activity[], helpers: CryptoHelpers): CryptoEvents {
  const { toSek, pairOf, isCrypto } = helpers;
  const events: SecurityEvent[] = [];
  const rewards: (IncomeRow & { sek: number })[] = [];
  const warnings: Warning[] = [];
  const warn = (category: string, detail: string, about: Pick<Warning, 'date' | 'symbol'>) =>
    warnings.push({ category, detail, ...about });

  const own = all.filter((a) => isCrypto(a.accountId));
  const swapFor = pairSwaps(own, helpers);

  for (const a of own) {
    const income = a.activityType === 'INTEREST' || a.activityType === 'DIVIDEND';
    // Money going in and out of an exchange is not a coin.
    if (isCash(a) && !income) continue;

    const base = {
      date: day(a.date),
      at: Date.parse(a.date),
      symbol: a.assetSymbol,
      name: a.assetName,
      account: a.accountName,
      accountId: a.accountId,
    };
    const left = { date: base.date };
    const costInDoubt = { date: base.date, symbol: a.assetSymbol };
    const quantity = quantityOf(a);
    const noValue = () =>
      warn(
        'Crypto received with no value on record',
        `${a.accountName}: ${quantity} ${a.assetSymbol} on ${base.date}, counted as worth 0.`,
        costInDoubt,
      );
    const reward = (sek: number) => {
      rewards.push({ ...base, quantity: quantity || undefined, amountSek: sek, sek, kind: income ? 'Interest' : undefined });
      if (sek === 0) noValue();
    };

    if (income) {
      const sek = toSek(a, grossOf(a));
      reward(sek);
      if (isPaidInKind(a)) events.push({ ...base, kind: 'ACQUIRE', quantity, amountSek: sek });
      continue;
    }

    if (a.activityType === 'BUY' || a.activityType === 'SELL') {
      const kind = a.activityType === 'BUY' ? 'ACQUIRE' : 'DISPOSE';
      events.push({ ...base, kind, quantity, amountSek: toSek(a) });
      continue;
    }

    if (a.activityType === 'SPLIT') {
      const ratio = amountOf(a);
      if (ratio > 0) events.push({ ...base, kind: 'SPLIT', quantity: ratio, amountSek: 0 });
      else warn('Splits without a ratio', `${a.accountName}: ${a.assetSymbol} on ${base.date}.`, costInDoubt);
      continue;
    }

    const direction = directionOf(a);
    if (!direction) continue;

    // The far side of a swap: a sale of what left, priced at what came back,
    // which is also what the new coin cost.
    const swapped = swapFor.get(a);
    if (swapped) {
      const amountSek = toSek(direction === 'IN' ? a : swapped);
      events.push({ ...base, kind: direction === 'IN' ? 'ACQUIRE' : 'DISPOSE', quantity, amountSek });
      if (amountSek === 0 && direction === 'IN') noValue();
      continue;
    }

    const other = pairOf(a);
    if (other && other.accountId === a.accountId) {
      // Re-issued or migrated in place: the leg that arrives carries the cost.
      if (direction === 'IN') {
        events.push({
          ...base,
          kind: 'REBOOK',
          quantity,
          fromSymbol: other.assetSymbol,
          replacedQuantity: quantityOf(other),
          amountSek: 0,
        });
      }
      continue;
    }

    if (other && isCrypto(other.accountId)) {
      // Between two of your own wallets: the pooled average cost carries across.
      if (direction === 'IN') continue;
      const arrived = quantityOf(other);
      events.push({ ...base, kind: 'MOVE', quantity: arrived, toAccountId: other.accountId, amountSek: 0 });
      if (quantity - arrived > 1e-9) {
        // Paying for a service with a coin is a disposal of that coin, for what the service cost.
        const fee = quantity - arrived;
        const amountSek = (toSek(a) / quantity) * fee;
        events.push({ ...base, kind: amountSek > 0 ? 'DISPOSE' : 'REMOVE', quantity: fee, amountSek });
        warn(
          'Network fees paid in crypto',
          `${a.accountName}: ${a.assetSymbol} on ${base.date}, ${arrived} arrived of ${quantity} sent. The ` +
            `difference is ${amountSek > 0 ? 'counted as sold for what it was worth' : 'taken off the holding, with no value to count it as sold for'}.`,
          left,
        );
      }
      continue;
    }

    if (direction === 'OUT') {
      events.push({ ...base, kind: 'REMOVE', quantity, amountSek: 0 });
      warn(
        'Crypto that left without a traceable destination',
        `${a.accountName}: ${a.assetSymbol} left on ${base.date} and arrived in no tracked ` +
          `account. Removed from the holding, not counted as a sale - check whether it was one.`,
        left,
      );
      continue;
    }

    const sek = toSek(a);
    events.push({ ...base, kind: 'ACQUIRE', quantity, amountSek: sek });
    if (other) {
      warn(
        'Crypto from an account not marked Crypto',
        `${a.accountName}: ${a.assetSymbol} arrived on ${base.date} from ${other.accountName}. The value on ` +
          `the row is used as what it cost.`,
        costInDoubt,
      );
    } else {
      // Nothing left it could have come from: a staking, earn or airdrop
      // reward. Taxed as capital income the year it lands, and that same
      // value becomes the coin's omkostnadsbelopp.
      reward(sek);
    }
  }

  return { events, rewards, warnings };
}

/**
 * A crypto-to-crypto swap arrives as a transfer out of one coin and a transfer
 * in of another, same account, same day. Unless the two are linked, each
 * outgoing leg takes the incoming leg closest to it in value: several can land
 * on one day, such as a monthly reward beside a real swap.
 */
function pairSwaps(activities: Activity[], { toSek, pairOf }: CryptoHelpers): Map<Activity, Activity> {
  const swaps = new Map<Activity, Activity>();
  const link = (a: Activity, b: Activity) => swaps.set(a, b).set(b, a);
  // An asset conversion is linked too, but it is a migration, not a trade.
  const transfers = activities.filter((a) => directionOf(a) && a.activityType !== 'ADJUSTMENT' && !isCash(a));
  const keyOf = (a: Activity) => `${a.accountId}|${day(a.date)}`;
  const arrivals = new Map<string, Activity[]>();
  for (const a of transfers) {
    if (directionOf(a) !== 'IN' || pairOf(a)) continue;
    arrivals.set(keyOf(a), [...(arrivals.get(keyOf(a)) ?? []), a]);
  }

  for (const out of transfers.filter((a) => directionOf(a) === 'OUT')) {
    const linked = pairOf(out);
    if (linked) {
      if (linked.accountId === out.accountId && linked.assetSymbol !== out.assetSymbol && !isCash(linked)) {
        link(out, linked);
      }
      continue;
    }
    const outSek = toSek(out);
    const gap = (a: Activity) => Math.abs(toSek(a) - outSek);
    const [best] = (arrivals.get(keyOf(out)) ?? [])
      .filter((a) => {
        if (swaps.has(a) || a.assetSymbol === out.assetSymbol) return false;
        const inSek = toSek(a);
        // Without a value on one side there is nothing to compare.
        if (!inSek || !outSek) return true;
        return Math.max(inSek, outSek) / Math.min(inSek, outSek) <= SWAP_VALUE_RATIO;
      })
      .sort((a, b) => gap(a) - gap(b));
    if (best) link(out, best);
  }
  return swaps;
}
