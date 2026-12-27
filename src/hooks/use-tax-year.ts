import { useMemo } from 'react';
import {
  amountOf,
  cashSign,
  directionOf,
  feeOf,
  grossOf,
  isCash,
  isPaidInKind,
  isPosted,
  quantityOf,
  taxOf,
  valueOf,
  type Activity,
} from '../lib/activities';
import { buildCryptoEvents } from '../lib/crypto-events';
import { currencyDisposals, type CashMove } from '../lib/currency';
import { day, dayBefore, daysBetween, lastOnOrBefore, today } from '../lib/dates';
import {
  computeTaxYear,
  quantityBefore,
  type FundHolding,
  type IncomeRow,
  type IskAccount,
  type SecurityEvent,
  type TaxYearResult,
  type Warning,
  type Wrapper,
} from '../lib/swedish-tax';
import { pairRenames, pairTransfers } from '../lib/transfers';
import { FUND_NAME_PATTERN, valuationAt, type TaxData } from './use-tax-data';

export interface TaxYearView {
  result?: TaxYearResult;
  /** True while the year is still running - quarter starts are projected. */
  partial: boolean;
  baseCurrencyWarning?: string;
}

export function useTaxYear(data: TaxData | undefined, year: number): TaxYearView {
  return useMemo(() => (data ? computeTaxYearView(data, year) : { partial: false }), [data, year]);
}

/** A rate or price older than this is not the one from the day itself or the bank day before. */
const STALE_DAYS = 10;
/** How far apart the two sides of a conversion can be, counting the spread and a day's drift. */
const CONVERSION_TOLERANCE = 0.03;
/** Network fees take a sliver of a coin that moves between wallets. */
const NETWORK_FEE_TOLERANCE = 0.02;
/**
 * Bonds and fixed-income funds in SEK, which Skatteverket's table puts in K4
 * avsnitt C. Equity-linked bonds are in A, and premium bonds in D.
 */
const SWEDISH_FIXED_INCOME = /r[äa]ntef|(?<!index|premie)obligation|statsskuldv/i;
/** Foreign ones can be either A or C, and exchange-traded notes depend on the prospectus. */
const SECTION_C_PATTERN = /r[äa]ntef|obligation|\bbonds?\b|treasur|\bgilts?\b|money market|\bET[CN]\b|certifi[ck]at/i;

/** The whole year, from the loaded portfolio. Pure, so it can be tested and timed without React. */
export function computeTaxYearView(data: TaxData, year: number): TaxYearView {
  const now = today();
  const partial = String(year) === now.slice(0, 4);
  const warnings: Warning[] = [];
  const warn = (category: string, detail: string, about?: Pick<Warning, 'date' | 'symbol'>) =>
    warnings.push({ category, detail, ...about });

  const wrapperOf = (accountId: string): Wrapper => data.wrappers[accountId] ?? 'IGNORE';
  const activities: Activity[] = data.activities.filter(isPosted);
  const inYear = activities.filter((a) => day(a.date).slice(0, 4) === String(year));

  /** The rate on `date`, or the closest earlier one the history holds. */
  const rateOn = (currency: string, date: string): number | undefined => {
    if (currency === data.baseCurrency) return 1;
    // GBp / GBX is pence, a hundredth of the GBP the history is kept in.
    const pence = currency === 'GBp' || currency === 'GBX';
    const points = data.rates[pence ? 'GBP' : currency];
    if (!points?.length) return undefined;

    // Before the history starts, its first rate is the best there is.
    const found = lastOnOrBefore(points, date, (p) => p.date) ?? points[0];
    if (Math.abs(daysBetween(found.date, date)) > STALE_DAYS) {
      warn(
        'Exchange rate from another date',
        `${currency} on ${date} is converted at the rate from ${found.date}, the closest on record.`,
      );
    }
    return pence ? found.rate / 100 : found.rate;
  };

  const toSek = (a: Activity, value = valueOf(a)): number => {
    if (a.currency === data.baseCurrency || value === 0) return value;

    // The rate the broker converted at, when the import kept it. Skatteverket
    // asks for that one first, and for the Riksbank's only without it.
    const booked = Number(a.fxRate ?? 0);
    if (a.accountCurrency === data.baseCurrency && booked > 0) return value * booked;

    const rate = rateOn(a.currency, day(a.date));
    if (rate !== undefined) return value * rate;

    warn(
      'Missing exchange rate',
      `No ${a.currency} to ${data.baseCurrency} history. Those amounts are counted unconverted.`,
    );
    return value;
  };

  const isCoin = (a: Activity) => wrapperOf(a.accountId) === 'CRYPTO';
  const pairs = pairTransfers(activities, (a) => (isCoin(a) ? NETWORK_FEE_TOLERANCE : 0), isCoin);
  pairRenames(
    activities.filter((a) => wrapperOf(a.accountId) !== 'CRYPTO'),
    pairs,
  );

  /** Dates on which the share count of a security changed for the same money. */
  const splitDates = new Map<string, string[]>();
  for (const a of activities) {
    const other = pairs.get(a);
    const reissued =
      directionOf(a) === 'IN' &&
      other?.accountId === a.accountId &&
      other.assetSymbol === a.assetSymbol &&
      quantityOf(other) !== quantityOf(a);
    if (isCash(a) || (a.activityType !== 'SPLIT' && !reissued)) continue;
    splitDates.set(a.assetSymbol, [...(splitDates.get(a.assetSymbol) ?? []), day(a.date)]);
  }

  /** The close on `date`, or the last one before it, in SEK. */
  const priceOn = (symbol: string, date: string): number | undefined => {
    const info = data.assets[symbol];
    const quote = info && lastOnOrBefore(info.quotes, date, (q) => q.date);
    if (!quote) return undefined;
    if (daysBetween(quote.date, date) > STALE_DAYS) {
      warn('Price from another date', `${symbol} on ${date} is valued at the close on ${quote.date}.`);
    }
    // Some providers restate old prices after a split and some do not, and a
    // quote does not say which.
    if (splitDates.get(symbol)?.some((d) => d > date)) {
      warn(
        'Prices from before a split',
        `${symbol} on ${date}: if your price source restates old prices after a split, this value is ` +
          `too low by the split ratio. Check it against your broker.`,
      );
    }
    const rate = rateOn(info.currency, quote.date);
    if (rate === undefined) {
      warn('Missing exchange rate', `No ${info.currency} to ${data.baseCurrency} history to price ${symbol}.`);
      return undefined;
    }
    return quote.close * rate;
  };

  /**
   * What transferred securities are worth on the day they are entered in the
   * receiving account. The row itself only says what they cost.
   */
  const marketValue = (a: Activity): number => {
    const price = priceOn(a.assetSymbol, day(a.date));
    if (price !== undefined) return price * quantityOf(a);
    const cost = toSek(a);
    warn(
      'Transfers valued at cost, not at market value',
      `${a.accountName}: ${quantityOf(a)} ${a.assetSymbol} on ${day(a.date)} has no price on record, so the ` +
        `${Math.round(cost)} ${data.baseCurrency} on the row is used. Look up the market value that day.`,
    );
    return cost;
  };

  // --- ISK -------------------------------------------------------------

  /** Money that came in from one of your own ISKs or by converting money already there. */
  const notDeposited = new Set<Activity>();
  const cashByDay = new Map<string, Activity[]>();
  for (const a of activities) {
    const isMoney = a.activityType === 'DEPOSIT' || a.activityType === 'WITHDRAWAL' || (directionOf(a) && isCash(a));
    if (!isMoney) continue;
    const key = `${a.accountId}|${day(a.date)}`;
    cashByDay.set(key, [...(cashByDay.get(key) ?? []), a]);
  }
  const cashByAccountDay = (a: Activity) => cashByDay.get(`${a.accountId}|${day(a.date)}`) ?? [];

  /** The two legs of every conversion, each pointing at the other. */
  const converted = new Map<Activity, Activity>();
  for (const [key, group] of cashByDay) {
    // Foreign cash in a depa has a history; for the rest only this year matters.
    if (key.slice(-10, -6) !== String(year) && wrapperOf(group[0].accountId) !== 'DEPA') continue;
    const isIn = (a: Activity) => a.activityType === 'DEPOSIT' || directionOf(a) === 'IN';
    const outs = group.filter((a) => !isIn(a));
    for (const into of group.filter(isIn)) {
      const linked = pairs.get(into);
      if (linked && linked.accountId !== into.accountId) continue;
      // Unlinked, a conversion is money out in one currency and about as much
      // back in another, the same day. The amounts have to agree: a real
      // deposit can land on the day of a conversion.
      const out =
        linked ??
        outs.find((o) => {
          if (o.currency === into.currency || pairs.has(o) || notDeposited.has(o)) return false;
          const [gone, came] = [toSek(o), toSek(into)];
          return Math.abs(gone - came) <= CONVERSION_TOLERANCE * Math.max(gone, came);
        });
      if (!out) continue;
      notDeposited.add(into).add(out);
      converted.set(into, out).set(out, into);
      if (!linked && wrapperOf(into.accountId) === 'ISK') {
        warn(
          'Deposits read as currency conversions',
          `${into.accountName}: ${into.currency} deposit on ${day(into.date)}, matching a withdrawal ` +
            `in ${out.currency} the same day.`,
        );
      }
    }
  }

  const iskWithdrawals = inYear.filter(
    (a) => a.activityType === 'WITHDRAWAL' && wrapperOf(a.accountId) === 'ISK' && !notDeposited.has(a),
  );

  /** Insattning, 42 kap. 37 and 39 SS IL: what came in from outside your own ISKs. */
  const depositedSek = (a: Activity): number => {
    if (notDeposited.has(a)) return 0;
    if (a.activityType === 'DEPOSIT') {
      const twin = iskWithdrawals.find(
        (w) =>
          w.accountId !== a.accountId &&
          w.currency === a.currency &&
          amountOf(w) === amountOf(a) &&
          Math.abs(daysBetween(day(w.date), day(a.date))) <= 7,
      );
      if (twin) {
        warn(
          'Deposits that may come from your own ISK',
          `${a.accountName}: ${amountOf(a)} ${a.currency} on ${day(a.date)} matches a withdrawal from ` +
            `${twin.accountName}. It is counted as an insattning; link the two as a transfer in ` +
            `Wealthfolio if it was a move between your own ISKs.`,
        );
      }
      return toSek(a);
    }
    if (a.activityType !== 'TRANSFER_IN') return 0;
    const other = pairs.get(a);
    if (other && (other.accountId === a.accountId || wrapperOf(other.accountId) === 'ISK')) return 0;
    return isCash(a) ? toSek(a) : marketValue(a);
  };

  const isk: IskAccount[] = data.accounts
    .filter((a) => wrapperOf(a.id) === 'ISK')
    .map((account) => {
      const series = data.series[account.id];
      const projectedQuarters: number[] = [];
      const firstActivity = activities
        .filter((a) => a.accountId === account.id)
        .reduce<string | null>((min, a) => (!min || day(a.date) < min ? day(a.date) : min), null);

      const quarterValues = ['01-01', '04-01', '07-01', '10-01'].map((suffix, index) => {
        const date = `${year}-${suffix}`;
        if (date > now) {
          // The quarter has not started. Carry the latest known value forward
          // so the year still produces a number, flagged as a projection.
          projectedQuarters.push(index);
          return series?.points.at(-1)?.totalValueBase ?? null;
        }
        // "Vid ingangen av varje kvartal" is before anything happens that day,
        // and a valuation is taken at its end - so the day before is the one.
        const point = valuationAt(series, dayBefore(date));
        if (point) return point.totalValueBase;
        // No valuation, and nothing had happened in the account yet: it was
        // genuinely empty rather than merely unrecorded.
        return firstActivity && firstActivity >= date ? 0 : null;
      });

      return {
        accountId: account.id,
        name: account.name,
        quarterValues,
        projectedQuarters,
        deposits: inYear
          .filter((a) => a.accountId === account.id)
          .reduce((sum, a) => sum + depositedSek(a), 0),
      };
    });

  // --- Depa (K4 avsnitt A) ----------------------------------------------

  const isDepa = (a: Activity) => wrapperOf(a.accountId) === 'DEPA';
  const events: SecurityEvent[] = [];
  const symbolNames = new Map<string, string>();
  const sectionCSymbols = new Set<string>();

  for (const a of activities) {
    if (!isDepa(a) || isCash(a)) continue;
    if (a.assetName && !symbolNames.has(a.assetSymbol)) symbolNames.set(a.assetSymbol, a.assetName);
    if (a.currency === 'SEK' && SWEDISH_FIXED_INCOME.test(a.assetName ?? '')) sectionCSymbols.add(a.assetSymbol);
    const date = day(a.date);
    const quantity = quantityOf(a);
    const base = {
      date,
      at: Date.parse(a.date),
      symbol: a.assetSymbol,
      name: a.assetName,
      account: a.accountName,
      accountId: a.accountId,
    };

    if (a.activityType === 'BUY') {
      events.push({ ...base, kind: 'ACQUIRE', quantity, amountSek: toSek(a) });
    } else if (a.activityType === 'SELL') {
      events.push({ ...base, kind: 'DISPOSE', quantity, amountSek: toSek(a) });
    } else if (a.activityType === 'DIVIDEND' && isPaidInKind(a)) {
      events.push({ ...base, kind: 'ACQUIRE', quantity, amountSek: toSek(a, grossOf(a)) });
    } else if (a.activityType === 'SPLIT') {
      // The ratio rides in on `amount`: 4 for a 4:1 split, 1/12 for a
      // 1:12 reverse split.
      const ratio = amountOf(a);
      if (ratio > 0) {
        events.push({ ...base, kind: 'SPLIT', quantity: ratio, amountSek: 0 });
      } else {
        warn(
          'Splits without a ratio',
          `${a.accountName}: ${a.assetSymbol} split on ${date} carries no ratio, so the ` +
            `cost basis per share is left as it was.`,
          { date, symbol: a.assetSymbol },
        );
      }
    } else if (directionOf(a)) {
      const other = pairs.get(a);

      if (other?.accountId === a.accountId) {
        // A split, a re-issue or a rename: nothing was disposed of. The leg
        // that arrives carries the cost over from the one that left.
        if (directionOf(a) === 'OUT') continue;
        events.push({
          ...base,
          kind: 'REBOOK',
          quantity,
          fromSymbol: other.assetSymbol,
          replacedQuantity: quantityOf(other),
          amountSek: 0,
        });
        if (other.assetSymbol !== a.assetSymbol) {
          warn(
            'Securities exchanged with the cost carried over',
            `${a.accountName}: ${other.assetSymbol} became ${a.assetSymbol} on ${date}. Not a sale when the ` +
              `issuer renamed or merged it. A switch you asked for yourself is one, and belongs in K4.`,
            { date, symbol: a.assetSymbol },
          );
        }
      } else if (directionOf(a) === 'OUT') {
        const destination = other && wrapperOf(other.accountId);
        if (other && destination === 'DEPA') {
          events.push({ ...base, kind: 'MOVE', quantity, toAccountId: other.accountId, amountSek: 0 });
        } else if (other && destination === 'ISK') {
          // 44 kap. 8 a SS IL: sold for the market value when they are entered in the ISK.
          events.push({
            ...base,
            date: day(other.date),
            at: Date.parse(other.date),
            kind: 'DISPOSE',
            quantity,
            amountSek: marketValue(other),
          });
        } else {
          events.push({ ...base, kind: 'REMOVE', quantity, amountSek: 0 });
          warn(
            'Transfers out that went nowhere traceable',
            `${a.accountName}: ${a.assetSymbol} left on ${date} and arrived in ` +
              `${other ? 'an account that is not tracked here' : 'no tracked account'}. ` +
              `Removed from the holding, not counted as a sale.`,
            { date },
          );
        }
      } else if (other && wrapperOf(other.accountId) === 'DEPA') {
        // The leg that left has already moved them.
      } else if (other && wrapperOf(other.accountId) === 'ISK') {
        // 44 kap. 22 b SS IL: they cost what they are worth when they leave an ISK.
        events.push({ ...base, kind: 'ACQUIRE', quantity, amountSek: marketValue(a) });
      } else {
        events.push({ ...base, kind: 'ACQUIRE', quantity, amountSek: toSek(a) });
        warn(
          'Transfers in at the cost on the row',
          `${a.accountName}: ${quantity} ${a.assetSymbol} arrived on ${date} from no depa of yours. The cost on ` +
            `the row is used. For a spin-off (lex Asea) part of the parent's cost belongs here instead.`,
          { date, symbol: a.assetSymbol },
        );
      }
    }
  }

  for (const a of inYear.filter(isDepa)) {
    const where = `${a.accountName}: ${a.assetSymbol || a.currency} on ${day(a.date)}`;
    if (a.activityType === 'SELL' && !sectionCSymbols.has(a.assetSymbol) && SECTION_C_PATTERN.test(a.assetName ?? '')) {
      warn(
        'Sales that may belong in avsnitt C',
        `${where}, ${a.assetName}. Bonds go in avsnitt C, and foreign fixed-income funds and exchange-traded ` +
          `notes in either, with other rules for losses. Counted in avsnitt A here.`,
      );
    }
    if (a.subtype === 'RETURN_OF_CAPITAL' || a.subtype === 'NOTIONAL_DISTRIBUTION') {
      warn(
        'Return of capital and notional distributions',
        a.activityType === 'DIVIDEND'
          ? `${where} is counted as a dividend, and the cost of the shares is left alone.`
          : `${where} is not counted at all. Check how it is taxed.`,
      );
    }
  }

  // Ranteutgifter: on a loan against the securities in the account, whichever
  // wrapper they are in.
  const interestPaid = inYear.filter(
    (a) => a.subtype === 'INTEREST_CHARGE' && ['DEPA', 'ISK'].includes(wrapperOf(a.accountId)),
  );
  for (const a of interestPaid) {
    warn(
      'Interest paid, deducted in full',
      `${a.accountName}: ${amountOf(a) || feeOf(a)} ${a.currency} on ${day(a.date)}. That takes a loan with ` +
        `approved security. Without it, half is deductible for 2025 and nothing from 2026.`,
    );
  }

  // --- Foreign cash in a depa (K4 avsnitt C) ------------------------------
  // ponytail: depa accounts only. Euros parked on a crypto exchange are a claim
  // too; include CRYPTO here if imports ever keep a balance there.

  /** In SEK. What was paid for the money, or received for it, when the other side of a conversion says. */
  const cashSek = (a: Activity): number => {
    const other = converted.get(a);
    if (!other) return toSek(a, valueOf(a) || feeOf(a));
    if (other.currency === data.baseCurrency) return amountOf(other);
    return toSek(directionOf(a) === 'IN' || a.activityType === 'DEPOSIT' ? a : other);
  };
  const cashMoves: CashMove[] = activities
    .filter((a) => isDepa(a) && a.currency !== data.baseCurrency && cashSign(a) !== 0)
    .map((a) => {
      const pence = a.currency === 'GBp' || a.currency === 'GBX';
      return {
        date: day(a.date),
        account: a.accountName,
        accountId: a.accountId,
        currency: pence ? 'GBP' : a.currency,
        amount: (cashSign(a) * (valueOf(a) || feeOf(a))) / (pence ? 100 : 1),
        sek: cashSek(a),
      };
    });
  const currency = currencyDisposals(cashMoves, year);
  warnings.push(...currency.warnings);

  // --- Crypto (K4 avsnitt D) ------------------------------------------
  // Its own average-cost pool, kept apart from the depa one: a coin and a
  // share never pool together, and avsnitt D has different rules on both
  // losses and omkostnadsbelopp.
  const isCrypto = (accountId: string) => wrapperOf(accountId) === 'CRYPTO';
  const crypto = buildCryptoEvents(activities, { toSek, isCrypto, pairOf: (a) => pairs.get(a) });
  const cryptoRewardRows = crypto.rewards.filter((r) => r.date.slice(0, 4) === String(year));
  const cryptoRewardsSek = cryptoRewardRows.reduce((sum, r) => sum + r.sek, 0);
  warnings.push(...crypto.warnings);

  if (cryptoRewardsSek > 0) {
    warn(
      'Crypto rewards booked as capital income',
      `${Math.round(cryptoRewardsSek)} ${data.baseCurrency} of staking/earn/airdrop rewards are ` +
        `taxed as capital income for ${year} and carried into the pool at that value. Mined coins ` +
        `normally belong in inkomst av tjanst instead, and an airdrop you did nothing for may not be ` +
        `taxed at receipt - adjust those by hand.`,
    );
  }

  // An importer with no way to book a wallet move or a reward can write it as
  // a trade plus the opposite cash row. Here that reads as a real sale.
  for (const a of activities) {
    if (!isCrypto(a.accountId) || isCash(a)) continue;
    const mirror = a.activityType === 'SELL' ? 'WITHDRAWAL' : a.activityType === 'BUY' ? 'DEPOSIT' : undefined;
    // The note can say what the row was: a card purchase, or a network fee.
    if (!mirror || amountOf(a) === 0 || /\b(bought|sold|fee)\b/i.test(a.comment ?? '')) continue;
    const cancelled = cashByAccountDay(a).some(
      (c) => c.activityType === mirror && c.currency === a.currency && amountOf(c) === amountOf(a),
    );
    if (cancelled) {
      warn(
        'Crypto trades with the cash cancelled out',
        `${a.accountName}: ${a.assetSymbol} ${a.activityType} on ${day(a.date)}, beside a ` +
          `${mirror.toLowerCase()} of the same amount. Counted as a ${a.activityType === 'SELL' ? 'sale' : 'purchase'}: ` +
          `check that it was not a move between wallets or a reward.`,
        { date: day(a.date), symbol: a.activityType === 'BUY' ? a.assetSymbol : undefined },
      );
    }
  }

  // --- Dividends, interest and fees in a depa -----------------------------

  // The individual payments behind the dividend and interest totals, before
  // anything was withheld: that is what goes in ruta 7.2.
  const incomeRows: IncomeRow[] = inYear
    .filter((a) => isDepa(a) && (a.activityType === 'DIVIDEND' || a.activityType === 'INTEREST'))
    .map((a) => ({
      date: day(a.date),
      symbol: a.assetSymbol,
      name: a.assetName,
      account: a.accountName,
      amountSek: toSek(a, grossOf(a)),
      kind: a.activityType === 'DIVIDEND' ? 'Dividend' : 'Interest',
    }));
  const incomeSek = (kind: string) =>
    incomeRows.filter((r) => r.kind === kind).reduce((sum, r) => sum + r.amountSek, 0);

  /** Tax held back from dividends and interest, on the payment itself or on a row of its own. */
  const withheldSek = (wrapper: Wrapper) =>
    inYear
      .filter((a) => wrapperOf(a.accountId) === wrapper)
      .reduce((sum, a) => {
        if (a.activityType === 'TAX') return sum + toSek(a);
        const income = a.activityType === 'DIVIDEND' || a.activityType === 'INTEREST';
        return income ? sum + toSek(a, taxOf(a)) : sum;
      }, 0);

  // Fund schablonintakt is charged on fund/ETF units held directly in a depa
  // at 1 January - the same quantity replay computeDisposals uses, priced
  // with the last quote before that date: the value the year opened with.
  const jan1 = `${year}-01-01`;
  const fundHoldings: FundHolding[] = [];
  for (const [symbol, quantity] of quantityBefore(events, jan1)) {
    if (quantity <= 0) continue;
    const info = data.assets[symbol];
    if (!info?.isFund) {
      // Wealthfolio's own classification is trusted enough to rule a fund
      // out even when the name looks like one - but that disagreement is
      // worth a look, since it is the one place a wrong upstream
      // classification would otherwise disappear without a trace.
      if (info?.typeKnown && FUND_NAME_PATTERN.test(symbolNames.get(symbol) ?? '')) {
        warn(
          'Classified as not a fund, but the name suggests otherwise',
          `${symbol}${info.typeLabel ? ` (${info.typeLabel})` : ''}: looks like a fund/ETF by name. ` +
            `Check whether it needs the 0.4 % fund schablonintakt added by hand.`,
        );
      }
      continue;
    }
    if (!info.typeKnown) {
      warn(
        'Fund holdings of unknown type',
        `${symbol}: neither Wealthfolio's own classification nor the market data provider says ` +
          `what this is, so it is assumed not to be a fund. Check whether it needs the 0.4 % fund ` +
          `schablonintakt added by hand.`,
      );
      continue;
    }

    const priceSek = priceOn(symbol, dayBefore(jan1));
    if (priceSek === undefined) {
      warn(
        'Fund holdings with no price on 1 January',
        `${symbol}: no usable quote before ${jan1}, so its 0.4 % fund schablonintakt is left out.`,
      );
      continue;
    }

    fundHoldings.push({
      symbol,
      name: symbolNames.get(symbol),
      typeLabel: info.typeLabel,
      quantity,
      priceSek,
    });
  }

  const result = computeTaxYear({
    year,
    isk,
    events,
    dividendsSek: incomeSek('Dividend'),
    interestSek: incomeSek('Interest'),
    iskWithholdingSek: withheldSek('ISK'),
    depaWithholdingSek: withheldSek('DEPA'),
    depaFeesSek: inYear
      .filter((a) => isDepa(a) && a.activityType === 'FEE' && a.subtype !== 'INTEREST_CHARGE')
      .reduce((sum, a) => sum + toSek(a, valueOf(a) || feeOf(a)), 0),
    interestPaidSek: interestPaid.reduce((sum, a) => sum + toSek(a, valueOf(a) || feeOf(a)), 0),
    sectionCSymbols,
    currencyRows: currency.rows,
    fundHoldings,
    incomeRows,
    cryptoEvents: crypto.events,
    cryptoRewardsSek,
    cryptoRewardRows,
  });

  const heldBefore = [events, crypto.events].map((e) => quantityBefore(e, jan1));
  const matters = ({ date, symbol }: Warning) => {
    if (!date || date.slice(0, 4) === String(year)) return true;
    return date < jan1 && !!symbol && heldBefore.some((held) => (held.get(symbol) ?? 0) > 1e-6);
  };

  const seen = new Set<string>();
  const merged = [...result.warnings, ...warnings].filter(matters).filter((w) => {
    const key = `${w.category}|${w.detail}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  return {
    result: { ...result, warnings: merged },
    partial,
    baseCurrencyWarning:
      data.baseCurrency === 'SEK'
        ? undefined
        : `Your base currency is ${data.baseCurrency}. Swedish tax is assessed in SEK, so every ` +
          `figure below is in ${data.baseCurrency} and will not match a declaration.`,
  };
}
