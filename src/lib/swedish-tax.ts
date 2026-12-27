/**
 * Swedish capital income tax, for two account wrappers:
 *
 *   ISK  - investeringssparkonto. Taxed on a notional yield (schablonintakt)
 *          derived from the account value, not on what it actually earned.
 *   Depa - ordinary taxable account. Taxed on realised gains, dividends and
 *          interest.
 *
 * Everything in this file is pure: amounts in SEK, no I/O, no host API. The
 * glue that turns Wealthfolio data into these inputs lives in
 * `hooks/use-tax-year.ts`, and the numbers are estimates - see README.
 */

export type Wrapper = 'ISK' | 'DEPA' | 'CRYPTO' | 'IGNORE';

/**
 * Statslaneräntan on 30 November, in percent, keyed by the year measured.
 * The value for year Y sets the ISK rate for tax year Y+1. Riksgalden
 * publishes it in early December - add one line per year. Starts at 2011,
 * the earliest year schablonRate ever looks up (ISK's first tax year is
 * 2012); depa does not use this table at all.
 */
export const SLR_NOV_30: Record<number, number> = {
  2011: 1.65,
  2012: 1.49,
  2013: 2.09,
  2014: 0.9,
  2015: 0.65,
  2016: 0.27,
  2017: 0.49,
  2018: 0.51,
  2019: -0.09,
  2020: -0.1,
  2021: 0.23,
  2022: 1.94,
  2023: 2.62,
  2024: 1.96,
  2025: 2.55,
  2026: 2.88,
};

/** ISK exists from 1 January 2012; earlier years have no schablonintakt. */
const ISK_FIRST_YEAR = 2012;

/**
 * Schablonintakt pa fondandelar (42 kap. 43-44 SS IL): a holder of fund units
 * - Swedish or foreign, ETFs included - pays 0.4 % of their value at 1
 * January as capital income, on top of any gain realised on sale. It exists
 * only outside ISK and kapitalforsakring, since those wrappers are already
 * taxed on their whole balance under a separate schablon. Unlike the ISK
 * rate this one has not changed since it was introduced in 2012.
 */
const FUND_SCHABLON_RATE = 0.004;
const FUND_SCHABLON_FIRST_YEAR = 2012;

/** Fribelopp: kapitalunderlaget is reduced by this before the rate applies (42 kap. 48 § IL). */
const FRIBELOPP: Record<number, number> = {
  2025: 150_000,
  2026: 300_000,
  2027: 300_000,
};

/**
 * The rate applied to the kapitalunderlag. The rule has changed twice since
 * ISK was introduced, so an old year is not just an old number:
 *
 *   2012-2015  statslaneräntan as it stands, no addition and no floor
 *   2016-2017  plus 0.75 percentage points, never below 1.25 %
 *   2018-      plus 1.00 percentage points, never below 1.25 %
 */
export function schablonRate(year: number): number | null {
  const slr = SLR_NOV_30[year - 1];
  if (slr === undefined || year < ISK_FIRST_YEAR) return null;
  if (year <= 2015) return slr / 100;
  return Math.max(slr + (year <= 2017 ? 0.75 : 1), 1.25) / 100;
}

/**
 * One allowance per person, shared across every ISK (and kapitalforsakring,
 * which this addon does not model). Introduced in 2025.
 */
export function fribelopp(year: number): number | null {
  if (year < 2025) return 0;
  return FRIBELOPP[year] ?? null;
}

export interface IskAccount {
  accountId: string;
  name: string;
  /** Value in SEK at the start of Q1..Q4. null when no valuation is known. */
  quarterValues: (number | null)[];
  /** Indices of quarters that have not started yet (filled with today's value). */
  projectedQuarters: number[];
  /** Insattningar during the year, SEK. Withdrawals do not reduce this. */
  deposits: number;
}

export interface IskAccountResult extends IskAccount {
  kapitalunderlag: number;
  fribeloppShare: number;
  taxableUnderlag: number;
  schablonintakt: number;
  /** Quarters with no valuation, counted as 0 - makes the year an estimate. */
  unknownQuarters: number[];
}

/**
 * A warning carries its category so the page can group a hundred of them into
 * a handful of lines instead of an unreadable list.
 */
export interface Warning {
  category: string;
  detail: string;
  /** The day it is about, YYYY-MM-DD. Without one it is shown every year. */
  date?: string;
  /**
   * Set when the cost of this is in doubt, so it matters for as long as any is
   * held. A dated warning without it matters only the year it happened: what
   * leaves goes at the average cost, and changes nothing for what remains.
   */
  symbol?: string;
}

export interface SecurityEvent {
  /** YYYY-MM-DD */
  date: string;
  symbol: string;
  name?: string;
  account: string;
  /** Tells accounts apart where names repeat. Falls back to `account`. */
  accountId?: string;
  /** Milliseconds, to order events within a day. */
  at?: number;
  /**
   * REMOVE takes shares out of the pool without a taxable disposal. REBOOK is a
   * split or a broker re-issue booked as a pair of transfers: the share count
   * changes, the cost does not. SPLIT is the same event booked as a ratio.
   * MOVE shifts shares to another account in the same pool, which only matters
   * for a later SPLIT: that applies to the shares in its own account.
   */
  kind: 'ACQUIRE' | 'DISPOSE' | 'REMOVE' | 'REBOOK' | 'SPLIT' | 'MOVE';
  /** MOVE: where the shares went. */
  toAccountId?: string;
  /** REBOOK: the security that was replaced, when it is not `symbol` itself. */
  fromSymbol?: string;
  /** SPLIT: the ratio - 4 for a 4:1 split, 1/12 for a 1:12 reverse split. */
  quantity: number;
  /** REBOOK: how many shares the new `quantity` replaces. */
  replacedQuantity?: number;
  /**
   * ACQUIRE: everything paid, courtage included (adds to omkostnadsbelopp).
   * DISPOSE: proceeds after courtage (forsaljningspris, 44 kap. 13 § IL).
   * The other kinds ignore it.
   */
  amountSek: number;
}

export interface K4Row {
  date: string;
  symbol: string;
  name?: string;
  account: string;
  quantity: number;
  forsaljningspris: number;
  omkostnadsbelopp: number;
  result: number;
  /** 20 % of the proceeds - allowed instead of average cost for listed shares. */
  schablonOmkostnad: number;
  schablonBetter: boolean;
  note?: string;
}

/** One line of K4 avsnitt A: a security's whole year, not one row per trade. */
export interface K4Summary {
  symbol: string;
  name?: string;
  quantity: number;
  forsaljningspris: number;
  omkostnadsbelopp: number;
  vinst: number;
  forlust: number;
}

/**
 * Amounts go on K4 in whole kronor, to the nearest: Skatteverket's own example
 * (Anela, 0.4 of 0.7 bitcoin for 30 000) writes 17 142.86 as 17 143. And a row's result has to
 * follow from what is printed on it.
 */
function k4Line(row: Pick<K4Row, 'symbol' | 'name' | 'quantity' | 'forsaljningspris' | 'omkostnadsbelopp'>): K4Summary {
  const forsaljningspris = Math.round(row.forsaljningspris);
  const omkostnadsbelopp = Math.round(row.omkostnadsbelopp);
  const result = forsaljningspris - omkostnadsbelopp;
  return {
    symbol: row.symbol,
    name: row.name,
    quantity: row.quantity,
    forsaljningspris,
    omkostnadsbelopp,
    vinst: Math.max(result, 0),
    forlust: Math.max(-result, 0),
  };
}

/**
 * One line per security for the whole year. In avsnitt A gains and losses
 * offset each other in full anyway, so they share the line. In avsnitt D they
 * do not - a loss counts at 70 % - so `separateLosses` keeps a line for each.
 */
export function summarizeK4(rows: K4Row[], options: { separateLosses?: boolean } = {}): K4Summary[] {
  const groups = new Map<string, K4Row>();
  for (const row of rows) {
    const key = options.separateLosses ? `${row.symbol}|${row.result < 0}` : row.symbol;
    const sum = groups.get(key);
    if (!sum) {
      groups.set(key, { ...row });
      continue;
    }
    sum.quantity += row.quantity;
    sum.forsaljningspris += row.forsaljningspris;
    sum.omkostnadsbelopp += row.omkostnadsbelopp;
  }
  return [...groups.values()]
    .map(k4Line)
    .sort((a, b) => a.symbol.localeCompare(b.symbol) || b.vinst - a.vinst);
}

/**
 * One K4 line per disposal rather than per security. Skatteverket asks for
 * crypto that way - each avyttring on its own row - where avsnitt A is
 * summarised per security for the whole year.
 */
export const detailK4 = (rows: K4Row[]): K4Summary[] => rows.map(k4Line);

/**
 * A single payment that is capital income in its own right rather than the
 * result of a disposal: a dividend, an interest credit, a staking reward.
 * Carried alongside the totals purely so the page can show the working.
 */
export interface IncomeRow {
  /** YYYY-MM-DD */
  date: string;
  symbol?: string;
  name?: string;
  account: string;
  /** Units received, where that means anything - a reward has some, a dividend does not. */
  quantity?: number;
  amountSek: number;
  /** e.g. "Dividend", "Interest". Shown as-is. */
  kind?: string;
}

export interface TaxYearInput {
  year: number;
  isk: IskAccount[];
  /** All-time disposals across every depa account, so average cost is right. */
  events: SecurityEvent[];
  dividendsSek: number;
  interestSek: number;
  /** The payments behind dividendsSek and interestSek, for display only. */
  incomeRows?: IncomeRow[];
  /** Withholding tax seen on ISK dividends. Informational only. */
  iskWithholdingSek: number;
  /** Tax held back from depa dividends and interest. Informational only. */
  depaWithholdingSek?: number;
  /** Symbols in `events` that are declared in avsnitt C: Swedish fixed-income funds and bonds. */
  sectionCSymbols?: Set<string>;
  /** Gains and losses on foreign cash during the year, avsnitt C. */
  currencyRows?: K4Row[];
  /** Interest paid on loans, SEK. */
  interestPaidSek?: number;
  /** Depa fees. Forvaltningsutgifter, not deductible since 2016. */
  depaFeesSek: number;
  /** One entry per fund/ETF symbol held in a depa on 1 January. */
  fundHoldings: FundHolding[];
  /**
   * All-time crypto acquisitions and disposals, pooled per coin across every
   * crypto account. Kept apart from `events` because avsnitt D has its own
   * pool, its own loss rule and no schablonmetoden.
   */
  cryptoEvents?: SecurityEvent[];
  /** Staking, earn and airdrop rewards received during the year, SEK. */
  cryptoRewardsSek?: number;
  /** The receipts behind cryptoRewardsSek, for display only. */
  cryptoRewardRows?: IncomeRow[];
}

export interface FundHolding {
  symbol: string;
  name?: string;
  /** Human label for the detected type, e.g. "ETF" or "Mutual Fund". */
  typeLabel?: string;
  /** Held on 1 January of the tax year. */
  quantity: number;
  /** Price per unit in SEK, on or before 1 January. */
  priceSek: number;
}

export interface FundHoldingRow extends FundHolding {
  valueSek: number;
  /** 0.4 % of valueSek - see FUND_SCHABLON_RATE. */
  schablonintakt: number;
}

export interface TaxYearResult {
  year: number;
  rate: number;
  /** False when no statslaneranta is on record - the ISK half reads 0. */
  rateAvailable: boolean;
  fribelopp: number;
  isk: {
    accounts: IskAccountResult[];
    kapitalunderlag: number;
    /** The part of the fribelopp actually used - never more than the underlag. */
    fribeloppApplied: number;
    taxableUnderlag: number;
    schablonintakt: number;
    withholding: number;
  };
  depa: {
    rows: K4Row[];
    gains: number;
    losses: number;
    /** Gains and losses on listed delagarratter offset each other in full. */
    netResult: number;
    /** A residual net loss counts at 70 % against other capital income. */
    deductibleResult: number;
    dividends: number;
    interest: number;
    /** Tax held back from those payments - may be credited, never deducted here. */
    withholding: number;
    fees: number;
    /** One row per fund/ETF symbol, valued and taxed individually. */
    fundHoldings: FundHoldingRow[];
    /** Sum of fundHoldings[].valueSek. */
    fundHoldingsSek: number;
    /** Sum of fundHoldings[].schablonintakt. */
    fundSchablonintakt: number;
    /** Dividend and interest payments making up those two totals. */
    incomeRows: IncomeRow[];
  };
  /** K4 avsnitt C: foreign cash, Swedish bonds and fixed-income funds. */
  sectionC: {
    rows: K4Row[];
    /** Goes to ruta 7.2. */
    gains: number;
    /** Goes to ruta 8.1, where it is deducted in full rather than at 70 %. */
    losses: number;
  };
  /** Ranteutgifter, deducted in full (ruta 8.1). */
  interestPaid: number;
  crypto: {
    /** One row per disposal - Skatteverket asks for crypto that way. */
    rows: K4Row[];
    gains: number;
    losses: number;
    /**
     * Gains count in full, losses only to 70 %, and - unlike avsnitt A - they
     * do not offset each other first: a +10 000 and a -10 000 in the same year
     * still leave 3 000 to be taxed.
     */
    deductibleResult: number;
    /** Rewards booked as capital income in the year they were received. */
    rewards: number;
    /** The individual receipts making up `rewards`. */
    rewardRows: IncomeRow[];
  };
  kapitalOverskott: number;
  /** Tax to pay, SEK. Zero when the year is a deficit. */
  tax: number;
  /** Skattereduktion, SEK. Zero when the year is a surplus. */
  taxReduction: number;
  warnings: Warning[];
}

/** Relative tolerance on share counts, to absorb accumulated float error. */
const QUANTITY_EPSILON = 1e-6;

function computeIsk(accounts: IskAccount[], rate: number, allowance: number) {
  const withUnderlag = accounts.map((a) => {
    const quarters = a.quarterValues.reduce<number>((sum, v) => sum + (v ?? 0), 0);
    return {
      ...a,
      kapitalunderlag: (quarters + a.deposits) / 4,
      unknownQuarters: a.quarterValues.flatMap((v, i) => (v === null ? [i] : [])),
    };
  });

  const total = withUnderlag.reduce((sum, a) => sum + a.kapitalunderlag, 0);
  // The allowance can never exceed the underlag, so shares stay non-negative
  // and sum to exactly max(0, total - allowance).
  const applied = Math.min(allowance, total);

  const results: IskAccountResult[] = withUnderlag.map((a) => {
    const fribeloppShare = total > 0 ? (a.kapitalunderlag / total) * applied : 0;
    const taxableUnderlag = a.kapitalunderlag - fribeloppShare;
    return {
      ...a,
      fribeloppShare,
      taxableUnderlag,
      schablonintakt: taxableUnderlag * rate,
    };
  });

  return {
    accounts: results,
    kapitalunderlag: total,
    fribeloppApplied: applied,
    taxableUnderlag: total - applied,
    schablonintakt: results.reduce((sum, a) => sum + a.schablonintakt, 0),
  };
}

export interface DisposalOptions {
  /** Default true. False for K4 avsnitt D, where the 20 % rule does not exist. */
  schablonmetoden?: boolean;
}

interface Position {
  quantity: number;
  cost: number;
  /** How much of `quantity` sits in each account. */
  byAccount: Map<string, number>;
}

const accountOf = (e: SecurityEvent) => e.accountId ?? e.account;

/** A split counts first: a trade on the split date is already in new shares. */
const KIND_ORDER = { SPLIT: 0, REBOOK: 0, ACQUIRE: 1, MOVE: 2, DISPOSE: 3, REMOVE: 3 } as const;

const chronological = (a: SecurityEvent, b: SecurityEvent) => {
  const byDay = a.date.localeCompare(b.date);
  if (byDay) return byDay;
  const order = KIND_ORDER[a.kind] - KIND_ORDER[b.kind];
  if (KIND_ORDER[a.kind] === 0 || KIND_ORDER[b.kind] === 0) return order;
  return (a.at ?? 0) - (b.at ?? 0) || order;
};

/**
 * Replays every event in order over the pooled holdings. `onDispose` sees each
 * sale with the holding as it was just before it.
 */
function replay(
  events: SecurityEvent[],
  onDispose: (e: SecurityEvent, pos: Position) => void,
  onUnknownHolding: (e: SecurityEvent) => void = () => {},
): Map<string, Position> {
  const held = new Map<string, Position>();
  const positionOf = (symbol: string): Position => {
    let pos = held.get(symbol);
    if (!pos) held.set(symbol, (pos = { quantity: 0, cost: 0, byAccount: new Map() }));
    return pos;
  };
  const add = (pos: Position, account: string, quantity: number, cost: number) => {
    pos.quantity += quantity;
    pos.cost += cost;
    pos.byAccount.set(account, (pos.byAccount.get(account) ?? 0) + quantity);
  };
  /** Takes shares out at the average cost and returns what they cost. */
  const take = (pos: Position, account: string, wanted: number): number => {
    const quantity = Math.min(wanted, pos.quantity);
    const cost = pos.quantity > 0 ? (pos.cost / pos.quantity) * quantity : 0;
    add(pos, account, -quantity, -cost);
    return cost;
  };

  for (const e of [...events].sort(chronological)) {
    const pos = positionOf(e.symbol);
    const account = accountOf(e);
    switch (e.kind) {
      case 'ACQUIRE':
        add(pos, account, e.quantity, e.amountSek);
        break;
      case 'DISPOSE':
        onDispose(e, pos);
        take(pos, account, e.quantity);
        break;
      case 'REMOVE':
        take(pos, account, e.quantity);
        break;
      case 'MOVE':
        add(pos, account, -e.quantity, 0);
        add(pos, e.toAccountId ?? account, e.quantity, 0);
        break;
      case 'SPLIT': {
        // More shares (or fewer) for the same money: only the count changes.
        const inAccount = pos.byAccount.get(account) ?? 0;
        if (inAccount <= 0) onUnknownHolding(e);
        else add(pos, account, inAccount * (e.quantity - 1), 0);
        break;
      }
      case 'REBOOK': {
        // Whatever came out is replaced by what went in, at the same cost.
        const from = positionOf(e.fromSymbol ?? e.symbol);
        if (from.quantity <= 0) onUnknownHolding(e);
        const cost = take(from, account, e.replacedQuantity ?? 0);
        add(pos, account, e.quantity, cost);
        break;
      }
    }
  }
  return held;
}

/**
 * Genomsnittsmetoden (48 kap. 7 § IL): omkostnadsbeloppet for a sale is the
 * average cost of every share of that security held, pooled across accounts.
 * Needs the full history, not just the year being reported, so `events` is
 * all-time.
 */
export function computeDisposals(
  events: SecurityEvent[],
  year: number,
  options: DisposalOptions = {},
): { rows: K4Row[]; warnings: Warning[] } {
  // Schablonmetoden is a rule for marknadsnoterade delagarratter only (48 kap.
  // 15 § IL). Crypto is an "annan tillgang" (K4 avsnitt D), where it does not
  // exist at all.
  const schablonAllowed = options.schablonmetoden !== false;
  const rows: K4Row[] = [];
  const warnings: Warning[] = [];

  const onDispose = (e: SecurityEvent, pos: Position) => {
    const schablonOmkostnad = schablonAllowed ? e.amountSek * 0.2 : 0;
    let omkostnadsbelopp: number;
    let note: string | undefined;

    // Below this it is what float error leaves of a holding sold in full.
    if (pos.quantity <= 1e-12) {
      // Nothing on record to sell from - an acquisition is missing from the
      // imported history. Schablonmetoden is the defensible fallback where it
      // is allowed; where it is not, the whole proceeds are taxed and the gap
      // has to be closed by hand.
      omkostnadsbelopp = schablonOmkostnad;
      note = schablonAllowed
        ? 'no purchase on record, schablonmetoden (20 %) used'
        : 'no purchase on record, omkostnadsbelopp 0 - fill in by hand';
      warnings.push({
        date: e.date,
        category: 'Sales with no purchase on record',
        detail: schablonAllowed
          ? `${e.account}: ${e.symbol} sold ${e.date}, omkostnadsbelopp set to 20 % of the proceeds.`
          : `${e.account}: ${e.symbol} sold ${e.date}, and schablonmetoden does not apply to ` +
            `andra tillgangar - omkostnadsbelopp counted as 0, so the whole sale is taxed.`,
      });
    } else {
      // Share counts accumulate float error over years of fractional trades, so
      // "2 against 1.9999999999999998" is the same holding, not an overdraft.
      const overdraft = e.quantity - pos.quantity;
      if (overdraft > Math.max(QUANTITY_EPSILON, pos.quantity * QUANTITY_EPSILON)) {
        note = 'sold more than the recorded holding';
        warnings.push({
          date: e.date,
          category: 'Sales larger than the recorded holding',
          detail:
            `${e.account}: ${e.symbol} sold ${e.date}, ${e.quantity} sold against ` +
            `${pos.quantity} on record.`,
        });
      }
      omkostnadsbelopp = (pos.cost / pos.quantity) * Math.min(e.quantity, pos.quantity);
    }

    if (e.date.slice(0, 4) === String(year)) {
      rows.push({
        date: e.date,
        symbol: e.symbol,
        name: e.name,
        account: e.account,
        quantity: e.quantity,
        forsaljningspris: e.amountSek,
        omkostnadsbelopp,
        result: e.amountSek - omkostnadsbelopp,
        schablonOmkostnad,
        schablonBetter: schablonOmkostnad > omkostnadsbelopp,
        note,
      });
    }
  };

  replay(events, onDispose, (e) =>
    warnings.push({
      date: e.date,
      symbol: e.symbol,
      category: 'Splits and exchanges with no purchase on record',
      detail: `${e.account}: ${e.fromSymbol ?? e.symbol} on ${e.date}, with no holding to carry the cost over from.`,
    }),
  );
  return { rows, warnings };
}

/**
 * Quantity held per symbol immediately before `cutoff` (YYYY-MM-DD), pooled
 * the same way as computeDisposals. Used to value fund holdings at 1 January
 * for the fund schablonintakt.
 */
export function quantityBefore(events: SecurityEvent[], cutoff: string): Map<string, number> {
  const held = replay(events.filter((e) => e.date < cutoff), () => {});
  return new Map([...held].map(([symbol, pos]) => [symbol, pos.quantity]));
}

export function computeTaxYear(input: TaxYearInput): TaxYearResult {
  const configuredRate = schablonRate(input.year);
  const configuredAllowance = fribelopp(input.year);
  const rateAvailable = configuredRate !== null && configuredAllowance !== null;

  const rate = configuredRate ?? 0;
  const allowance = configuredAllowance ?? 0;

  const isk = computeIsk(input.isk, rate, allowance);
  const listed = computeDisposals(input.events, input.year);
  const { warnings } = listed;
  const inSectionC = (r: K4Row) => !!input.sectionCSymbols?.has(r.symbol);
  const rows = listed.rows.filter((r) => !inSectionC(r));
  const sectionCRows = [...listed.rows.filter(inSectionC), ...(input.currencyRows ?? [])];
  const sectionCGains = sectionCRows.reduce((s, r) => s + Math.max(r.result, 0), 0);
  const sectionCLosses = sectionCRows.reduce((s, r) => s + Math.max(-r.result, 0), 0);
  const interestPaid = input.interestPaidSek ?? 0;

  // A year without a published rate is still a perfectly good depa year, so it
  // is reported rather than refused - only the ISK half goes missing.
  if (!rateAvailable && input.isk.length > 0) {
    warnings.push({
      category: 'No ISK rate for this year',
      detail:
        input.year < ISK_FIRST_YEAR
          ? `ISK did not exist in ${input.year}, so no schablonintakt is calculated.`
          : `No statslaneranta on record for 30 November ${input.year - 1}. Add it to ` +
            `SLR_NOV_30 in src/lib/swedish-tax.ts; the ISK figures are 0 until then.`,
    });
  }

  const gains = rows.filter((r) => r.result > 0).reduce((s, r) => s + r.result, 0);
  const losses = rows.filter((r) => r.result < 0).reduce((s, r) => s - r.result, 0);
  const netResult = gains - losses;
  // Within listed delagarratter a loss offsets a gain in full; only what is
  // left over is quoted down to 70 % before it meets other capital income.
  const deductibleResult = netResult >= 0 ? netResult : netResult * 0.7;

  // Crypto is an "annan tillgang": its own average-cost pool, no schablonmetoden.
  const cryptoDisposals = computeDisposals(input.cryptoEvents ?? [], input.year, {
    schablonmetoden: false,
  });
  const cryptoGains = cryptoDisposals.rows
    .filter((r) => r.result > 0)
    .reduce((s, r) => s + r.result, 0);
  const cryptoLosses = cryptoDisposals.rows
    .filter((r) => r.result < 0)
    .reduce((s, r) => s - r.result, 0);
  // 52 kap. 5 § IL: a loss on andra tillgangar is deductible to 70 %, and
  // there is no full quittning against gains in the same section first.
  const cryptoDeductible = cryptoGains - cryptoLosses * 0.7;
  const cryptoRewards = input.cryptoRewardsSek ?? 0;
  warnings.push(...cryptoDisposals.warnings);

  const fundRateApplies = input.year >= FUND_SCHABLON_FIRST_YEAR;
  const fundHoldings: FundHoldingRow[] = input.fundHoldings.map((f) => {
    const valueSek = f.quantity * f.priceSek;
    return { ...f, valueSek, schablonintakt: fundRateApplies ? valueSek * FUND_SCHABLON_RATE : 0 };
  });
  const fundHoldingsSek = fundHoldings.reduce((sum, f) => sum + f.valueSek, 0);
  const fundSchablonintakt = fundHoldings.reduce((sum, f) => sum + f.schablonintakt, 0);

  const kapitalOverskott =
    isk.schablonintakt +
    deductibleResult +
    input.dividendsSek +
    input.interestSek +
    fundSchablonintakt +
    cryptoDeductible +
    sectionCGains -
    sectionCLosses -
    interestPaid +
    cryptoRewards;

  let tax = 0;
  let taxReduction = 0;
  if (kapitalOverskott >= 0) {
    tax = kapitalOverskott * 0.3;
  } else {
    const underskott = -kapitalOverskott;
    taxReduction = 0.3 * Math.min(underskott, 100_000) + 0.21 * Math.max(0, underskott - 100_000);
  }

  // Quarters still in the future are not warned about: the table marks them and
  // the page already says the year is running.
  for (const a of isk.accounts) {
    if (a.unknownQuarters.length > 0) {
      warnings.push({
        category: 'Quarter starts with no valuation',
        detail: `${a.name}: ${a.unknownQuarters.length} quarter start(s) counted as 0.`,
      });
    }
  }

  return {
    year: input.year,
    rate,
    rateAvailable,
    fribelopp: allowance,
    isk: { ...isk, withholding: input.iskWithholdingSek },
    depa: {
      rows,
      gains,
      losses,
      netResult,
      deductibleResult,
      dividends: input.dividendsSek,
      interest: input.interestSek,
      withholding: input.depaWithholdingSek ?? 0,
      fees: input.depaFeesSek,
      fundHoldings,
      fundHoldingsSek,
      fundSchablonintakt,
      incomeRows: [...(input.incomeRows ?? [])].sort((a, b) => b.date.localeCompare(a.date)),
    },
    sectionC: { rows: sectionCRows, gains: sectionCGains, losses: sectionCLosses },
    interestPaid,
    crypto: {
      rows: cryptoDisposals.rows,
      gains: cryptoGains,
      losses: cryptoLosses,
      deductibleResult: cryptoDeductible,
      rewards: cryptoRewards,
      rewardRows: [...(input.cryptoRewardRows ?? [])].sort((a, b) => b.date.localeCompare(a.date)),
    },
    kapitalOverskott,
    tax,
    taxReduction,
    warnings,
  };
}
