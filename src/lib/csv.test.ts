import { describe, expect, it } from 'vitest';
import { k4Csv } from './csv';

describe('k4Csv', () => {
  const row = { symbol: 'AAA', name: 'A "B" C', quantity: 1, forsaljningspris: 1500, omkostnadsbelopp: 1600, vinst: 0, forlust: 100 };

  it('writes the K4 columns, semicolon-separated and quoted', () => {
    expect(k4Csv([row])).toBe(
      'Beteckning;Antal;Försäljningspris;Omkostnadsbelopp;Vinst;Förlust\r\n"AAA - A ""B"" C";1;1500;1600;0;100',
    );
  });

  it('writes small and imprecise quantities as plain comma decimals', () => {
    const quantity = (n: number) => k4Csv([{ ...row, quantity: n }]).split('\r\n')[1].split(';')[1];
    expect(quantity(0.0000001)).toBe('0,0000001');
    expect(quantity(0.1 + 0.2)).toBe('0,3');
    expect(quantity(1200)).toBe('1200');
  });
});
