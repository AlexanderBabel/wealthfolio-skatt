import type { ActivityDetails } from '@wealthfolio/addon-sdk';

/** The host sends the link between the two legs of a transfer; the SDK type leaves it out. */
export type Activity = ActivityDetails & { sourceGroupId?: string | null };

/**
 * Wealthfolio stores amounts and quantities as strings. Reading them anywhere
 * else in this addon goes through these, so a missing or unparseable value is
 * 0 everywhere rather than NaN in one place and undefined in another.
 */
export const amountOf = (a: Activity) => Number(a.amount ?? 0) || 0;
export const quantityOf = (a: Activity) => Number(a.quantity ?? 0) || 0;
export const feeOf = (a: Activity) => Number(a.fee ?? 0) || 0;
export const taxOf = (a: Activity) => Number(a.tax ?? 0) || 0;

/** Drafts, pending and voided rows are in the list too, but nothing happened. */
export const isPosted = (a: Activity) => !a.status || a.status === 'POSTED';

/** Money rather than a security: no asset, or Wealthfolio's own cash symbols. */
export const isCash = (a: Activity) =>
  (!a.assetId && !a.assetSymbol) || /^\$?CASH[-_:]/i.test(a.assetSymbol || a.assetId);

/**
 * What the row is worth in its own currency. For a trade that is the cash that
 * moved: since Wealthfolio 3.8 `amount` has the fee and tax in it, so adding
 * the fee again counts it twice. A securities transfer usually has no amount,
 * and its unit price is what the shares cost, not what they are worth.
 */
export function valueOf(a: Activity): number {
  if (amountOf(a) !== 0) return amountOf(a);
  const gross = quantityOf(a) * (Number(a.unitPrice ?? 0) || 0);
  if (a.activityType === 'BUY') return gross + feeOf(a) + taxOf(a);
  if (a.activityType === 'SELL') return gross - feeOf(a) - taxOf(a);
  return gross;
}

/** A dividend or interest payment before anything was held back from it. */
export const grossOf = (a: Activity) => valueOf(a) + feeOf(a) + taxOf(a);

/** Income paid out as units of the asset: taxed as income, and bought at that value. */
export const isPaidInKind = (a: Activity) =>
  quantityOf(a) > 0 && ['DRIP', 'DIVIDEND_IN_KIND', 'STAKING_REWARD'].includes(a.subtype ?? '');

/** Which way a transfer or an asset conversion goes. */
export function directionOf(a: Activity): 'IN' | 'OUT' | undefined {
  if (a.activityType === 'TRANSFER_IN' || a.subtype === 'CONVERSION_IN') return 'IN';
  if (a.activityType === 'TRANSFER_OUT' || a.subtype === 'CONVERSION_OUT') return 'OUT';
  return undefined;
}

/** Whether a row puts money into the account (1), takes it out (-1), or moves none (0). */
export function cashSign(a: Activity): 1 | -1 | 0 {
  if (directionOf(a)) return isCash(a) && a.activityType !== 'ADJUSTMENT' ? (directionOf(a) === 'IN' ? 1 : -1) : 0;
  if (isPaidInKind(a)) return 0;
  if (['DEPOSIT', 'SELL', 'DIVIDEND', 'INTEREST', 'CREDIT'].includes(a.activityType)) return 1;
  return ['WITHDRAWAL', 'BUY', 'FEE', 'TAX'].includes(a.activityType) ? -1 : 0;
}
