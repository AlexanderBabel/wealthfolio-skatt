import { describe, expect, it } from 'vitest';
import { currencyDisposals, type CashMove } from './currency';

const move = (date: string, amount: number, rate: number, currency = 'EUR'): CashMove => ({
  date,
  account: 'Depa',
  accountId: 'depa',
  currency,
  amount,
  sek: Math.abs(amount) * rate,
});
const results = (moves: CashMove[], year: number) =>
  currencyDisposals(moves, year).rows.map((r) => [r.forsaljningspris, r.omkostnadsbelopp, r.result].map(Math.round));

// The examples on Skatteverket's page "Utlandsk valuta".
describe('currencyDisposals', () => {
  const anna = [
    move('2023-02-01', 10_000, 9),
    move('2023-08-01', -5000, 10),
    move('2024-03-01', -4000, 11),
  ];

  it('declares nothing until the whole omkostnadsbelopp is used', () => {
    expect(results(anna, 2023)).toEqual([]);
  });

  it('declares what comes out beyond the omkostnadsbelopp', () => {
    expect(results(anna, 2024)).toEqual([[44_000, 40_000, 4000]]);
  });

  it('has no cost left for what is taken out after that', () => {
    expect(results([...anna, move('2025-01-10', -1000, 12)], 2025)).toEqual([[12_000, 0, 12_000]]);
  });

  it('follows the money through a share purchase and sale', () => {
    const erik = [
      move('2024-01-10', 20_000, 10.6),
      move('2024-02-10', -18_000, 10.3),
      move('2024-06-10', 21_000, 11.2),
      move('2024-07-10', -23_000, 11.6),
    ];
    expect(results(erik, 2024)).toEqual([[266_800, 261_800, 5000]]);
  });

  it('declares a loss only once the balance is empty', () => {
    const falling = [move('2023-01-10', 1000, 12), move('2023-06-10', -600, 10), move('2024-02-10', -400, 10)];
    expect(results(falling, 2023)).toEqual([]);
    expect(results(falling, 2024)).toEqual([[4000, 6000, -2000]]);
  });

  it('counts money in before money out on the same day', () => {
    expect(results([move('2024-01-10', -100, 10), move('2024-01-10', 100, 10)], 2024)).toEqual([]);
  });

  it('keeps every account and currency apart', () => {
    const moves = [
      move('2024-01-10', 100, 10),
      move('2024-01-10', 100, 9, 'USD'),
      { ...move('2024-01-10', 100, 8), accountId: 'other' },
      move('2024-02-10', -100, 11),
    ];
    expect(results(moves, 2024)).toEqual([[1100, 1000, 100]]);
  });

  it('does not calculate a balance that goes below zero, and says so', () => {
    const { rows, warnings } = currencyDisposals([move('2024-01-10', 100, 10), move('2024-02-10', -300, 20)], 2024);
    expect(rows).toEqual([]);
    expect(warnings.map((w) => w.category)).toEqual(['Currency balances that go below zero']);
  });
});
