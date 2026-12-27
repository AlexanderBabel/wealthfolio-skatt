import type { ActivityDetails } from '@wealthfolio/addon-sdk';
import { describe, expect, it } from 'vitest';
import type { TaxData } from './use-tax-data';
import { computeTaxYearView } from './use-tax-year';

/**
 * Synthetic fixtures only - placeholder tickers and round numbers. What is
 * under test is the glue between the loaded portfolio and the tax engine:
 * currency conversion at the trade's own date, pairing the two legs of a
 * transfer, and reading quarter-start values.
 */
const activity = (a: Record<string, unknown>): ActivityDetails =>
  ({
    id: Math.random().toString(36).slice(2),
    accountId: 'depa',
    accountName: 'Depa',
    assetId: 'AAA',
    assetSymbol: 'AAA',
    currency: 'SEK',
    fee: 0,
    quantity: 1,
    amount: 0,
    ...a,
  }) as unknown as ActivityDetails;

const data = (overrides: Partial<TaxData>): TaxData =>
  ({
    accounts: [
      { id: 'depa', name: 'Depa' },
      { id: 'isk', name: 'Isk' },
      { id: 'isk2', name: 'Isk 2' },
    ],
    wrappers: { depa: 'DEPA', isk: 'ISK', isk2: 'ISK' },
    activities: [],
    series: {},
    baseCurrency: 'SEK',
    rates: {},
    assets: {},
    years: [2024],
    ...overrides,
  }) as TaxData;

const view = (d: Partial<TaxData>) => computeTaxYearView(data(d), 2024).result!;

/** Every fixture ISK lacks valuations unless a test adds them, so that warning is noise here. */
const categories = (result: ReturnType<typeof view>) =>
  result.warnings.map((w) => w.category).filter((c) => c !== 'Quarter starts with no valuation');

const priced = (closes: Record<string, number>, symbol = 'AAA'): TaxData['assets'] => ({
  [symbol]: {
    currency: 'SEK',
    isFund: false,
    typeKnown: true,
    quotes: Object.entries(closes).map(([date, close]) => ({ date, close })),
  },
});

const deposits = (result: ReturnType<typeof view>, id = 'isk') =>
  result.isk.accounts.find((a) => a.accountId === id)!.deposits;

describe('computeTaxYearView', () => {
  it('converts each trade at the rate on its own date', () => {
    const result = view({
      rates: {
        EUR: [
          { date: '2024-01-01', rate: 11 },
          { date: '2024-03-01', rate: 12 },
          { date: '2024-06-01', rate: 13 },
        ],
      },
      activities: [
        activity({ activityType: 'BUY', date: '2024-03-10', currency: 'EUR', quantity: 10, amount: 100 }),
        activity({ activityType: 'SELL', date: '2024-06-05', currency: 'EUR', quantity: 10, amount: 150 }),
      ],
    });
    expect(result.depa.rows).toHaveLength(1);
    expect(result.depa.rows[0].omkostnadsbelopp).toBeCloseTo(1200);
    expect(result.depa.rows[0].forsaljningspris).toBeCloseTo(1950);
  });

  it('counts only deposits from outside the ISKs as insattningar', () => {
    const result = view({
      activities: [
        activity({ accountId: 'isk', activityType: 'DEPOSIT', date: '2024-02-01', amount: 1000 }),
        // Between two of your own ISKs: not an insattning. The legs settle days apart.
        activity({ accountId: 'isk2', activityType: 'TRANSFER_OUT', date: '2024-04-01', quantity: 3, amount: 300 }),
        activity({ accountId: 'isk', activityType: 'TRANSFER_IN', date: '2024-04-04', quantity: 3, amount: 300 }),
        // From nowhere tracked: an insattning.
        activity({ accountId: 'isk', activityType: 'TRANSFER_IN', date: '2024-05-01', assetSymbol: 'BBB', quantity: 2, amount: 50 }),
      ],
    });
    const isk = result.isk.accounts.find((a) => a.accountId === 'isk')!;
    expect(isk.deposits).toBe(1050);
  });

  // Wealthfolio stores what the shares cost on a transfer, never what they are worth.
  const intoIsk = [
    activity({ activityType: 'BUY', date: '2024-01-10', quantity: 5, amount: 500 }),
    activity({ activityType: 'TRANSFER_OUT', date: '2024-05-01', quantity: 5, unitPrice: 100, amount: null }),
    activity({ accountId: 'isk', activityType: 'TRANSFER_IN', date: '2024-05-03', quantity: 5, unitPrice: 100, amount: null }),
  ];

  it('treats a move from a depa into an ISK as a sale at market value', () => {
    // 5 x 160, the close on the day the shares are entered in the ISK.
    const result = view({
      activities: intoIsk,
      assets: priced({ '2024-05-02': 150, '2024-05-03': 160, '2024-05-06': 170 }),
    });
    expect(result.depa.rows[0].date).toBe('2024-05-03');
    expect(result.depa.rows.map((r) => [r.forsaljningspris, r.omkostnadsbelopp])).toEqual([[800, 500]]);
    expect(result.isk.accounts.find((a) => a.accountId === 'isk')!.deposits).toBe(800);
  });

  it('warns when a move into an ISK has no price, and falls back to the stored cost', () => {
    const result = view({ activities: intoIsk });
    expect(result.depa.rows.map((r) => r.forsaljningspris)).toEqual([500]);
    expect(categories(result)).toContain('Transfers valued at cost, not at market value');
  });

  it('warns when the price may already be adjusted for a later split', () => {
    const result = view({
      activities: [
        ...intoIsk,
        activity({ accountId: 'isk', activityType: 'SPLIT', date: '2024-09-01', amount: 4 }),
      ],
      assets: priced({ '2024-05-03': 40 }),
    });
    expect(categories(result)).toContain('Prices from before a split');
  });

  it('reads a same-account transfer out and in as a re-booking, not a sale', () => {
    const result = view({
      activities: [
        activity({ activityType: 'BUY', date: '2024-01-10', quantity: 1, amount: 1000 }),
        activity({ activityType: 'TRANSFER_OUT', date: '2024-03-01', quantity: 1, amount: 1100 }),
        activity({ activityType: 'TRANSFER_IN', date: '2024-03-02', quantity: 20, amount: 1100 }),
        activity({ activityType: 'SELL', date: '2024-06-01', quantity: 20, amount: 1500 }),
      ],
    });
    expect(result.depa.rows.map((r) => [r.quantity, r.omkostnadsbelopp])).toEqual([[20, 1000]]);
    expect(result.warnings.map((w) => w.category)).not.toContain('Transfers out that went nowhere traceable');
  });

  it('takes each quarter start from the last valuation before that day', () => {
    const point = (valuationDate: string, totalValueBase: number) => ({ valuationDate, totalValueBase });
    const result = view({
      series: {
        isk: {
          baseCurrency: 'SEK',
          points: [
            point('2023-12-29', 100),
            point('2024-03-28', 200),
            // The evening of 1 April: already holds what was paid in that day.
            point('2024-04-01', 250),
            point('2024-06-15', 300),
            point('2024-09-30', 400),
          ] as TaxData['series'][string]['points'],
        },
      },
    });
    expect(result.isk.accounts.find((a) => a.accountId === 'isk')!.quarterValues).toEqual([100, 200, 300, 400]);
  });

  it('prices a fund held on 1 January at the last quote before it, in SEK', () => {
    const result = view({
      rates: { EUR: [{ date: '2023-12-01', rate: 11 }] },
      assets: {
        FND: {
          currency: 'EUR',
          isFund: true,
          typeKnown: true,
          quotes: [
            { date: '2023-12-28', close: 9 },
            { date: '2023-12-29', close: 10 },
            { date: '2024-01-02', close: 99 },
          ],
        },
      },
      activities: [activity({ activityType: 'BUY', date: '2023-06-01', assetSymbol: 'FND', quantity: 4, amount: 400 })],
    });
    expect(result.depa.fundHoldings.map((f) => [f.symbol, f.valueSek])).toEqual([['FND', 440]]);
  });

  it('takes the booked amount as final, fees and tax included', () => {
    // Since Wealthfolio 3.8 `amount` is the cash that moved. Bought for 1 000
    // plus 10 in courtage: 1 010 left the account. Sold for 1 500 less 15.
    const result = view({
      activities: [
        activity({ activityType: 'BUY', date: '2024-01-10', quantity: 10, amount: 1010, fee: 10 }),
        activity({ activityType: 'SELL', date: '2024-06-10', quantity: 10, amount: 1485, fee: 15 }),
      ],
    });
    expect(result.depa.rows.map((r) => [r.forsaljningspris, r.omkostnadsbelopp, r.result])).toEqual([[1485, 1010, 475]]);
  });

  it('works out the final amount when a trade has none', () => {
    const result = view({
      activities: [
        activity({ activityType: 'BUY', date: '2024-01-10', quantity: 10, unitPrice: 100, amount: null, fee: 10, tax: 5 }),
        activity({ activityType: 'SELL', date: '2024-06-10', quantity: 10, unitPrice: 150, amount: null, fee: 15 }),
      ],
    });
    expect(result.depa.rows.map((r) => [r.forsaljningspris, r.omkostnadsbelopp])).toEqual([[1485, 1015]]);
  });

  it('only counts posted activities', () => {
    const result = view({
      activities: [
        activity({ activityType: 'BUY', date: '2024-01-10', quantity: 1, amount: 100, status: 'POSTED' }),
        activity({ activityType: 'SELL', date: '2024-02-10', quantity: 1, amount: 900, status: 'DRAFT' }),
        activity({ activityType: 'DIVIDEND', date: '2024-03-10', amount: 50, status: 'VOID' }),
        activity({ activityType: 'DIVIDEND', date: '2024-03-11', amount: 60, status: 'PENDING' }),
      ],
    });
    expect(result.depa.rows).toEqual([]);
    expect(result.depa.dividends).toBe(0);
  });

  it('ignores accounts that are not classified', () => {
    const result = view({
      wrappers: {},
      activities: [
        activity({ activityType: 'SELL', date: '2024-02-10', quantity: 1, amount: 900 }),
        activity({ activityType: 'DIVIDEND', date: '2024-03-10', amount: 50 }),
        activity({ accountId: 'isk', activityType: 'DEPOSIT', date: '2024-03-10', amount: 50 }),
      ],
    });
    expect(result.kapitalOverskott).toBe(0);
    expect(result.isk.accounts).toEqual([]);
  });

  it('files a trade under its Stockholm date, whatever clock the machine runs on', () => {
    const result = view({
      activities: [
        activity({ activityType: 'BUY', date: '2023-06-01', quantity: 2, amount: 200 }),
        // 00:30 on 1 January 2024, and 00:30 on 1 January 2025.
        activity({ activityType: 'SELL', date: '2023-12-31T23:30:00+00:00', quantity: 1, amount: 150 }),
        activity({ activityType: 'SELL', date: '2024-12-31T23:30:00+00:00', quantity: 1, amount: 150 }),
      ],
    });
    expect(result.depa.rows.map((r) => r.date)).toEqual(['2024-01-01']);
  });

  describe('insattningar', () => {
    const inIsk = (a: Record<string, unknown>) => activity({ accountId: 'isk', assetId: '', assetSymbol: '', quantity: 0, ...a });
    const rates = { EUR: [{ date: '2024-01-01', rate: 11 }] };

    it('leaves out a conversion booked as a withdrawal and a deposit', () => {
      const result = view({
        rates,
        activities: [
          inIsk({ activityType: 'WITHDRAWAL', date: '2024-02-01', amount: 1105 }),
          inIsk({ activityType: 'DEPOSIT', date: '2024-02-01', currency: 'EUR', amount: 100 }),
        ],
      });
      expect(deposits(result)).toBe(0);
    });

    it('leaves out a conversion booked as a linked transfer pair', () => {
      const result = view({
        rates,
        activities: [
          inIsk({ activityType: 'TRANSFER_OUT', subtype: 'FXEXCHANGE', date: '2024-02-01', amount: 1105, sourceGroupId: 'g' }),
          inIsk({ activityType: 'TRANSFER_IN', subtype: 'FXEXCHANGE', date: '2024-02-01', currency: 'EUR', amount: 100, sourceGroupId: 'g' }),
        ],
      });
      expect(deposits(result)).toBe(0);
    });

    it('keeps a real deposit made on the day of a conversion', () => {
      const result = view({
        rates,
        activities: [
          inIsk({ activityType: 'DEPOSIT', date: '2024-02-01', amount: 5000 }),
          inIsk({ activityType: 'WITHDRAWAL', date: '2024-02-01', amount: 1105 }),
          inIsk({ activityType: 'DEPOSIT', date: '2024-02-01', currency: 'EUR', amount: 100 }),
        ],
      });
      expect(deposits(result)).toBe(5000);
    });

    it('counts a deposit that no withdrawal that day comes close to', () => {
      const result = view({
        rates,
        activities: [
          inIsk({ activityType: 'WITHDRAWAL', date: '2024-02-01', currency: 'EUR', amount: 10 }),
          inIsk({ activityType: 'DEPOSIT', date: '2024-02-01', amount: 5000 }),
        ],
      });
      expect(deposits(result)).toBe(5000);
    });

    it('leaves out a split or a rename inside the ISK', () => {
      const shares = (a: Record<string, unknown>) => activity({ accountId: 'isk', unitPrice: 100, amount: null, ...a });
      const result = view({
        activities: [
          shares({ activityType: 'TRANSFER_OUT', date: '2024-02-01', quantity: 10 }),
          shares({ activityType: 'TRANSFER_IN', date: '2024-02-01', quantity: 40, unitPrice: 25 }),
          shares({ activityType: 'TRANSFER_OUT', date: '2024-03-01', assetSymbol: 'OLD', quantity: 7 }),
          shares({ activityType: 'TRANSFER_IN', date: '2024-03-01', assetSymbol: 'NEW', quantity: 7 }),
        ],
      });
      expect(deposits(result)).toBe(0);
    });

    it('leaves out cash moved from another ISK of your own', () => {
      const result = view({
        activities: [
          inIsk({ accountId: 'isk2', activityType: 'TRANSFER_OUT', date: '2024-02-01', amount: 700 }),
          inIsk({ activityType: 'TRANSFER_IN', date: '2024-02-02', amount: 700 }),
        ],
      });
      expect(deposits(result)).toBe(0);
    });

    it('matches each transfer out only once', () => {
      const result = view({
        activities: [
          inIsk({ accountId: 'isk2', activityType: 'TRANSFER_OUT', date: '2024-02-01', amount: 700 }),
          inIsk({ activityType: 'TRANSFER_IN', date: '2024-02-02', amount: 700 }),
          inIsk({ activityType: 'TRANSFER_IN', date: '2024-02-03', amount: 700 }),
        ],
      });
      expect(deposits(result)).toBe(700);
    });

    it('points out a deposit that looks like it came from your other ISK', () => {
      const result = view({
        activities: [
          inIsk({ accountId: 'isk2', activityType: 'WITHDRAWAL', date: '2024-02-01', amount: 700 }),
          inIsk({ activityType: 'DEPOSIT', date: '2024-02-02', amount: 700 }),
        ],
      });
      expect(deposits(result)).toBe(700);
      expect(categories(result)).toContain('Deposits that may come from your own ISK');
    });
  });

  it('does not turn cash moved from a depa to an ISK into a sale', () => {
    const cash = { assetId: '', assetSymbol: '', quantity: 0, amount: 700 };
    const result = view({
      activities: [
        activity({ ...cash, activityType: 'TRANSFER_OUT', date: '2024-02-01' }),
        activity({ ...cash, accountId: 'isk', activityType: 'TRANSFER_IN', date: '2024-02-01' }),
      ],
    });
    expect(result.depa.rows).toEqual([]);
    expect(deposits(result)).toBe(700);
    expect(categories(result)).toEqual([]);
  });

  describe('avsnitt C', () => {
    const cash = { assetId: '', assetSymbol: '', quantity: 0 };
    const link = { ...cash, sourceGroupId: 'g', subtype: 'FXEXCHANGE' };
    const rates = { EUR: [{ date: '2023-12-29', rate: 10 }, { date: '2024-06-03', rate: 12 }] };
    const conversionIn = [
      activity({ ...link, activityType: 'TRANSFER_OUT', date: '2024-01-02', amount: 1010 }),
      activity({ ...link, activityType: 'TRANSFER_IN', date: '2024-01-02', currency: 'EUR', amount: 100 }),
    ];

    it('taxes the gain on a foreign balance, at what was paid for it', () => {
      const result = view({
        rates,
        activities: [
          ...conversionIn,
          activity({ ...cash, activityType: 'WITHDRAWAL', date: '2024-06-03', currency: 'EUR', amount: 100 }),
        ],
      });
      expect(result.sectionC.rows.map((r) => [r.symbol, r.forsaljningspris, r.omkostnadsbelopp])).toEqual([
        ['EUR', 1200, 1010],
      ]);
      expect(result.kapitalOverskott).toBeCloseTo(190);
      expect(categories(result)).toEqual([]);
    });

    it('sees a purchase and a sale as money leaving and entering the balance', () => {
      const result = view({
        rates,
        activities: [
          ...conversionIn,
          activity({ activityType: 'BUY', date: '2024-01-02', currency: 'EUR', quantity: 1, amount: 100 }),
          activity({ activityType: 'SELL', date: '2024-06-03', currency: 'EUR', quantity: 1, amount: 110 }),
          activity({ ...cash, activityType: 'WITHDRAWAL', date: '2024-06-03', currency: 'EUR', amount: 110 }),
        ],
      });
      // 100 EUR bought for 1010 and spent at 1000: the 10 is lost when the balance empties.
      expect(result.sectionC.rows.map((r) => Math.round(r.result))).toEqual([-10]);
      expect(result.depa.netResult).toBeCloseTo(320);
    });

    it('leaves an ISK alone', () => {
      const result = view({
        rates,
        activities: [
          activity({ ...cash, accountId: 'isk', activityType: 'DEPOSIT', date: '2024-01-02', currency: 'EUR', amount: 100 }),
          activity({ ...cash, accountId: 'isk', activityType: 'WITHDRAWAL', date: '2024-06-03', currency: 'EUR', amount: 100 }),
        ],
      });
      expect(result.sectionC.rows).toEqual([]);
    });

    const sold = (assetName: string) =>
      view({
        activities: [
          activity({ activityType: 'BUY', date: '2024-01-10', assetName, amount: 200 }),
          activity({ activityType: 'SELL', date: '2024-03-10', assetName, amount: 100 }),
        ],
      });

    it('puts a Swedish fixed-income fund there, with the loss counted in full', () => {
      const result = sold('Korta räntefonden');
      expect(result.depa.rows).toEqual([]);
      expect(result.sectionC.rows).toHaveLength(1);
      expect(result.kapitalOverskott).toBe(-100);
    });

    it('keeps an equity-linked bond in avsnitt A', () => {
      expect(sold('Aktieindexobligation 12').depa.rows).toHaveLength(1);
    });

    it('asks about the ones that can go either way', () => {
      const result = sold('Global Bond UCITS ETF');
      expect(result.depa.rows).toHaveLength(1);
      expect(categories(result)).toEqual(['Sales that may belong in avsnitt C']);
    });
  });

  it('carries the cost over a rename booked as a transfer pair', () => {
    // The transfer carries 90 a share. The pooled cost, 100, is what counts.
    const result = view({
      activities: [
        activity({ activityType: 'BUY', date: '2023-01-10', assetSymbol: 'OLD', quantity: 10, amount: 1000 }),
        activity({ activityType: 'TRANSFER_OUT', date: '2024-02-01', assetSymbol: 'OLD', quantity: 10, unitPrice: 90, amount: null }),
        activity({ activityType: 'TRANSFER_IN', date: '2024-02-01', assetSymbol: 'NEW', quantity: 10, unitPrice: 90, amount: null }),
        activity({ activityType: 'SELL', date: '2024-06-01', assetSymbol: 'NEW', quantity: 10, amount: 1500 }),
      ],
    });
    expect(result.depa.rows.map((r) => [r.symbol, r.omkostnadsbelopp])).toEqual([['NEW', 1000]]);
    expect(categories(result)).toEqual(['Securities exchanged with the cost carried over']);
  });

  it('carries the cost over a fund conversion', () => {
    // Half of 10 OLD at 1 000 kr becomes 20 NEW.
    const result = view({
      activities: [
        activity({ activityType: 'BUY', date: '2023-01-10', assetSymbol: 'OLD', quantity: 10, amount: 1000 }),
        activity({ activityType: 'ADJUSTMENT', subtype: 'CONVERSION_OUT', date: '2024-02-01', assetSymbol: 'OLD', quantity: 5, amount: null, sourceGroupId: 'c' }),
        activity({ activityType: 'ADJUSTMENT', subtype: 'CONVERSION_IN', date: '2024-02-01', assetSymbol: 'NEW', quantity: 20, amount: null, sourceGroupId: 'c' }),
        activity({ activityType: 'SELL', date: '2024-06-01', assetSymbol: 'NEW', quantity: 20, amount: 1500 }),
      ],
    });
    expect(result.depa.rows.map((r) => [r.symbol, r.omkostnadsbelopp])).toEqual([['NEW', 500]]);
  });

  it('warns about shares that arrive with nothing to match', () => {
    const result = view({
      activities: [
        activity({ activityType: 'TRANSFER_IN', date: '2024-02-01', quantity: 10, unitPrice: 30, amount: null }),
        activity({ activityType: 'SELL', date: '2024-06-01', quantity: 10, amount: 500 }),
      ],
    });
    expect(result.depa.rows.map((r) => r.omkostnadsbelopp)).toEqual([300]);
    expect(categories(result)).toEqual(['Transfers in at the cost on the row']);
  });

  it('reports dividends before withholding tax, and the tax beside them', () => {
    const result = view({
      activities: [
        // 100 declared, 15 withheld: 85 arrived.
        activity({ activityType: 'DIVIDEND', date: '2024-03-10', amount: 85, tax: 15 }),
        // Another broker books the tax on a row of its own.
        activity({ activityType: 'DIVIDEND', date: '2024-04-10', amount: 200 }),
        activity({ activityType: 'TAX', subtype: 'WITHHOLDING', date: '2024-04-10', amount: 30 }),
      ],
    });
    expect(result.depa.dividends).toBe(300);
    expect(result.depa.withholding).toBe(45);
    expect(result.tax).toBeCloseTo(90, 6);
  });

  it('gives reinvested dividend shares their cost', () => {
    const result = view({
      activities: [
        activity({ activityType: 'BUY', date: '2024-01-10', quantity: 10, amount: 1000 }),
        activity({ activityType: 'DIVIDEND', subtype: 'DRIP', date: '2024-03-10', quantity: 2, amount: 300 }),
        activity({ activityType: 'SELL', date: '2024-06-10', quantity: 12, amount: 2000 }),
      ],
    });
    expect(result.depa.dividends).toBe(300);
    expect(result.depa.rows.map((r) => r.omkostnadsbelopp)).toEqual([1300]);
  });

  it('points out payments that hand capital back', () => {
    const result = view({
      activities: [
        activity({ activityType: 'DIVIDEND', subtype: 'RETURN_OF_CAPITAL', date: '2024-03-10', amount: 40 }),
        activity({ activityType: 'ADJUSTMENT', subtype: 'RETURN_OF_CAPITAL', date: '2024-03-11', amount: 40 }),
      ],
    });
    expect(result.depa.dividends).toBe(40);
    expect(categories(result)).toEqual([
      'Return of capital and notional distributions',
      'Return of capital and notional distributions',
    ]);
  });

  it('deducts interest paid, and says what it takes', () => {
    const result = view({
      activities: [activity({ activityType: 'FEE', subtype: 'INTEREST_CHARGE', date: '2024-03-10', amount: 40 })],
    });
    expect(result.interestPaid).toBe(40);
    expect(result.depa.fees).toBe(0);
    expect(result.kapitalOverskott).toBe(-40);
    expect(categories(result)).toEqual(['Interest paid, deducted in full']);
  });

  describe('exchange rates', () => {
    const bought = (extra: Record<string, unknown>) => [
      activity({ activityType: 'DIVIDEND', date: '2024-03-10', currency: 'EUR', amount: 100, ...extra }),
    ];

    it('uses the rate the broker applied when the trade carries one', () => {
      const result = view({
        rates: { EUR: [{ date: '2024-03-08', rate: 11 }] },
        activities: bought({ accountCurrency: 'SEK', fxRate: '11.25' }),
      });
      expect(result.depa.dividends).toBeCloseTo(1125, 6);
    });

    it('converts pence as a hundredth of a pound', () => {
      const result = view({
        rates: { GBP: [{ date: '2024-03-08', rate: 13 }] },
        activities: bought({ currency: 'GBp', amount: 5000 }),
      });
      expect(result.depa.dividends).toBeCloseTo(650, 6); // 50 pounds
    });

    it('says so when there is no rate at all', () => {
      const result = view({ activities: bought({}) });
      expect(result.depa.dividends).toBe(100);
      expect(categories(result)).toEqual(['Missing exchange rate']);
    });

    it('says so when the history starts too late or has a gap', () => {
      const late = view({ rates: { EUR: [{ date: '2024-05-01', rate: 11 }] }, activities: bought({}) });
      const gap = view({ rates: { EUR: [{ date: '2024-01-01', rate: 11 }] }, activities: bought({}) });
      expect(categories(late)).toEqual(['Exchange rate from another date']);
      expect(categories(gap)).toEqual(['Exchange rate from another date']);
    });
  });

  it('warns about a fund with no price on 1 January', () => {
    const result = view({
      assets: { FND: { currency: 'SEK', isFund: true, typeKnown: true, quotes: [{ date: '2024-01-02', close: 9 }] } },
      activities: [activity({ activityType: 'BUY', date: '2023-06-01', assetSymbol: 'FND', quantity: 4, amount: 40 })],
    });
    expect(result.depa.fundHoldings).toEqual([]);
    expect(categories(result)).toEqual(['Fund holdings with no price on 1 January']);
  });

  it('treats an ISK that opened on a quarter start as empty until then', () => {
    const result = view({
      activities: [
        activity({ accountId: 'isk', assetId: '', assetSymbol: '', activityType: 'DEPOSIT', date: '2024-04-01', amount: 1000 }),
      ],
      series: {
        isk: {
          baseCurrency: 'SEK',
          points: [{ valuationDate: '2024-04-01', totalValueBase: 1000 }] as TaxData['series'][string]['points'],
        },
      },
    });
    const isk = result.isk.accounts.find((a) => a.accountId === 'isk')!;
    expect(isk.quarterValues).toEqual([0, 0, 1000, 1000]);
    expect(isk.kapitalunderlag).toBe(750); // (0 + 0 + 1 000 + 1 000 + 1 000) / 4
  });

  it('warns about crypto trades that a cash row cancels', () => {
    // An importer that has no wallet move books one as a trade plus the
    // opposite cash row, so no money appears to have moved.
    const result = view({
      accounts: [{ id: 'w', name: 'Wallet' }] as TaxData['accounts'],
      wrappers: { w: 'CRYPTO' },
      activities: [
        activity({ accountId: 'w', activityType: 'SELL', date: '2024-02-01', assetSymbol: 'BTC', quantity: 1, amount: 900 }),
        activity({ accountId: 'w', activityType: 'WITHDRAWAL', date: '2024-02-01', assetId: '', assetSymbol: '', amount: 900 }),
      ],
    });
    expect(categories(result)).toContain('Crypto trades with the cash cancelled out');
  });

  describe('warnings about other years', () => {
    const yearly = (activities: ActivityDetails[], year: number) =>
      computeTaxYearView(data({ activities, wrappers: { depa: 'DEPA', w: 'CRYPTO' } }), year)
        .result!.warnings.map((w) => w.category);

    it('shows something that left only in the year it left', () => {
      // At the average cost, so what remains costs the same a share either way.
      const left = [
        activity({ activityType: 'BUY', date: '2022-01-10', quantity: 10, amount: 100 }),
        activity({ activityType: 'TRANSFER_OUT', date: '2023-02-01', quantity: 5, unitPrice: 10, amount: null }),
      ];
      expect(yearly(left, 2022)).toEqual([]);
      expect(yearly(left, 2023)).toEqual(['Transfers out that went nowhere traceable']);
      expect(yearly(left, 2024)).toEqual([]);
    });

    it('shows an uncertain cost for as long as it is held', () => {
      const arrived = [
        activity({ activityType: 'TRANSFER_IN', date: '2022-02-01', quantity: 10, unitPrice: 30, amount: null }),
        activity({ activityType: 'SELL', date: '2023-06-01', quantity: 10, amount: 500 }),
      ];
      expect(yearly(arrived, 2022)).toEqual(['Transfers in at the cost on the row']);
      expect(yearly(arrived, 2023)).toEqual(['Transfers in at the cost on the row']);
      expect(yearly(arrived, 2024)).toEqual([]);
    });

    it('trusts a note that says the coin was bought', () => {
      const bought = (comment: string) => [
        activity({ accountId: 'w', activityType: 'BUY', date: '2024-02-01', assetSymbol: 'CCC', amount: 90, comment }),
        activity({ accountId: 'w', activityType: 'DEPOSIT', date: '2024-02-01', assetId: '', assetSymbol: '', amount: 90 }),
      ];
      expect(yearly(bought('deposit'), 2024)).toEqual(['Crypto trades with the cash cancelled out']);
      expect(yearly(bought('Bought CCC'), 2024)).toEqual([]);
      expect(yearly(bought('withdrawal fee'), 2024)).toEqual([]);
    });
  });
});
