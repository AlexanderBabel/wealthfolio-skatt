import { daysBetween } from './dates';
import type { K4Row, Warning } from './swedish-tax';

/** Foreign money entering (+) or leaving (-) an account, and what it was worth in SEK then. */
export interface CashMove {
  /** YYYY-MM-DD */
  date: string;
  account: string;
  accountId: string;
  currency: string;
  amount: number;
  /** Always positive. */
  sek: number;
}

/** Less than this left, in the currency itself, is what rounding leaves of an empty balance. */
const EMPTY = 1;
/** A sale settles days after the purchase it pays for, and a tax is drawn before you top up. */
const SETTLEMENT_DAYS = 7;

/** Moves the money that covers the withdrawal at `i` to just before it, when it is on its way. */
function settle(balance: CashMove[], i: number, held: number): void {
  let short = -(held + balance[i].amount);
  const coming: CashMove[] = [];
  for (const m of balance.slice(i + 1)) {
    if (short < EMPTY || daysBetween(balance[i].date, m.date) > SETTLEMENT_DAYS) break;
    if (m.amount <= 0) continue;
    coming.push(m);
    short -= m.amount;
  }
  if (short >= EMPTY || !coming.length) return;
  for (const m of coming) balance.splice(balance.indexOf(m), 1);
  balance.splice(i, 0, ...coming);
}

/**
 * K4 avsnitt C for foreign cash. A balance is a claim on the bank, and every
 * withdrawal is the bank paying part of it back: it uses up omkostnadsbelopp
 * equal to its own value, so nothing is declared until all of it is used. From
 * then on whatever comes out is gain. A loss is final, and declared, when the
 * balance is empty. This is not genomsnittsmetoden, which is for claims that
 * are sold. Source, with the examples the tests use: Skatteverket, "Utlandsk
 * valuta" (skatteverket.se/privat/skatter/vardepapper/omovrigavardepapper).
 */
export function currencyDisposals(moves: CashMove[], year: number): { rows: K4Row[]; warnings: Warning[] } {
  const rows: K4Row[] = [];
  const warnings: Warning[] = [];
  const balances = new Map<string, CashMove[]>();
  for (const m of moves) {
    const key = `${m.accountId}|${m.currency}`;
    balances.set(key, [...(balances.get(key) ?? []), m]);
  }

  for (const balance of balances.values()) {
    // Money in first: a purchase and the conversion that paid for it share a day.
    const sorted = balance.sort((a, b) => a.date.localeCompare(b.date) || b.amount - a.amount);
    const found: K4Row[] = [];
    let held = 0;
    let cost = 0;
    let overdrawn: string | undefined;

    for (let i = 0; i < sorted.length; i++) {
      if (sorted[i].amount < 0) settle(sorted, i, held);
      const m = sorted[i];
      held += m.amount;
      if (m.amount >= 0) {
        cost += m.sek;
        continue;
      }
      const emptied = Math.abs(held) < EMPTY && sorted[i + 1]?.date !== m.date;
      const used = emptied ? cost : Math.min(cost, m.sek);
      cost -= used;
      if (Math.abs(m.sek - used) >= 0.5) {
        found.push({
          date: m.date,
          symbol: m.currency,
          account: m.account,
          quantity: -m.amount,
          forsaljningspris: m.sek,
          omkostnadsbelopp: used,
          result: m.sek - used,
          schablonOmkostnad: 0,
          schablonBetter: false,
        });
      }
      if (held <= -EMPTY) {
        overdrawn = m.date;
        break;
      }
    }

    if (!overdrawn) {
      rows.push(...found.filter((r) => r.date.slice(0, 4) === String(year)));
    } else if (sorted.some((m) => m.date.slice(0, 4) === String(year))) {
      const { account, currency } = sorted[0];
      warnings.push({
        category: 'Currency balances that go below zero',
        detail:
          `${account}: more ${currency} left than ever came in, by ${overdrawn}. A conversion or a deposit is ` +
          `missing from the import, or it was borrowed. No gain or loss on ${currency} is calculated there.`,
      });
    }
  }
  return { rows, warnings };
}
