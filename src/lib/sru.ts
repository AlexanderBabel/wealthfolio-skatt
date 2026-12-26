/**
 * BLANKETTER.SRU / INFO.SRU for K4 - the file pair Skatteverket's
 * e-service accepts as an upload alongside Inkomstdeklaration 1.
 *
 * Field codes and types are from Skatteverket's own K4 faltnamnstabell, read for
 * 2017P4-2026P4 in the zips under "Teknisk information om
 * filoverforing". Three sections are modelled:
 *
 *   A  marknadsnoterade delagarratter - listed shares, ETFs included.
 *      Nine rows per blankett, totals to ruta 54 / 81.
 *   C  marknadsnoterade obligationer, valuta m.m. - currency gains and
 *      Swedish fixed-income funds. Seven rows per blankett, to ruta 7.2 / 8.1.
 *   D  ovriga vardepapper, andra tillgangar - where kryptovaluta belongs.
 *      Only SEVEN rows per blankett, and the totals carry their own codes
 *      to ruta 64 / 83, where Skatteverket applies the 70 % on the loss.
 *
 * Avsnitt B (uppskov) is left out rather than guessed at.
 */

import { plainNumber } from './csv';
import type { K4Summary } from './swedish-tax';

/**
 * The form-version suffix on the blankett id (K4-<year>P4). Stable since at
 * least 2014 per Skatteverket's own document history - if a future year's
 * form changes it, this is the one constant to update.
 */
const K4_BLANKETT_SUFFIX = 'P4';

/**
 * How each modelled section is laid out on one blankett. `first` is the field
 * code of the first row's Antal; every row is 10 codes further on, and within
 * a row the six codes run Antal, Beteckning, Forsaljningspris,
 * Omkostnadsbelopp, Vinst, Forlust. `sum` is [forsaljningspris,
 * omkostnadsbelopp, vinst, forlust] - not contiguous, and not the same offsets
 * in both sections, so they are spelled out.
 */
const SECTIONS = {
  A: { first: 3100, rowsPerPage: 9, sum: [3300, 3301, 3304, 3305] },
  C: { first: 3310, rowsPerPage: 7, sum: [3400, 3401, 3403, 3404] },
  D: { first: 3410, rowsPerPage: 7, sum: [3500, 3501, 3503, 3504] },
} as const;

/** Str_80 in Skatteverket's field table - beteckning is truncated to fit. */
const BETECKNING_MAX_LENGTH = 80;

/**
 * From tax year 2025 the Antal field in avsnitt D takes decimals (Decimal12_8).
 * Before that, and in avsnitt A and C still, it is a whole number (Numeriskt_B).
 */
const DECIMAL_ANTAL_D_FROM = 2025;

const CRLF = '\r\n';

/** `#` starts a post and a line break ends one, so neither can be inside a value. */
const text = (value: string) => value.replace(/[#\s]+/g, ' ').trim();

/** The files are ISO 8859-1. What it cannot write loses its accent, or becomes a question mark. */
export function toLatin1(content: string): Uint8Array {
  const plain = content
    .replace(/[\u2010-\u2015]/g, '-')
    .replace(/[\u0100-\u{10ffff}]/gu, (c) => {
      const base = c.normalize('NFKD').replace(/[\u0100-\u{10ffff}]/gu, '');
      return base || '?';
    });
  return Uint8Array.from(plain, (c) => c.charCodeAt(0));
}

/** The Antal value, or null when it has to be left out: the field is optional, and 0 sold is wrong. */
export function antalFor(section: keyof typeof SECTIONS, year: number, quantity: number): string | null {
  const decimals = section === 'D' && year >= DECIMAL_ANTAL_D_FROM;
  const value = plainNumber(decimals ? quantity : Math.round(quantity));
  return value === '0' ? null : value;
}

export interface FilerInfo {
  /** 12 digits, no dashes - use normalizePersonnummer() first. */
  personnummer: string;
  name: string;
  postnr: string;
  postort: string;
}

export const normalizePersonnummer = (input: string): string => input.replace(/\D/g, '');

export const isValidPersonnummer = (personnummer: string): boolean => /^\d{12}$/.test(personnummer);

export function validateFiler(filer: FilerInfo): string[] {
  const errors: string[] = [];
  if (!isValidPersonnummer(filer.personnummer)) {
    errors.push('Personnummer must be 12 digits (ÅÅÅÅMMDDXXXX), no dashes.');
  }
  if (!filer.name.trim()) {
    errors.push('Name is required.');
  }
  if (!/\d/.test(filer.postnr)) {
    errors.push('Postnummer is required.');
  }
  if (!filer.postort.trim()) {
    errors.push('Postort is required.');
  }
  return errors;
}

export function buildInfoSru(filer: FilerInfo): string {
  return (
    [
      '#DATABESKRIVNING_START',
      '#PRODUKT SRU',
      '#FILNAMN BLANKETTER.SRU',
      '#DATABESKRIVNING_SLUT',
      '#MEDIELEV_START',
      `#ORGNR ${filer.personnummer}`,
      `#NAMN ${text(filer.name)}`,
      `#POSTNR ${filer.postnr.replace(/\D/g, '')}`,
      `#POSTORT ${text(filer.postort)}`,
      '#MEDIELEV_SLUT',
    ].join(CRLF) + CRLF
  );
}

/** yyyyMMdd HHmmss in the local clock - the format #IDENTITET wants. */
function stamp(date: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())} ` +
    `${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`
  );
}

const paginate = <T>(items: T[], perPage: number): T[][] => {
  const pages: T[][] = [];
  for (let i = 0; i < items.length; i += perPage) pages.push(items.slice(i, i + perPage));
  return pages;
};

const sumK4 = (rows: K4Summary[]) =>
  rows.reduce(
    (sum, r) => ({
      forsaljningspris: sum.forsaljningspris + r.forsaljningspris,
      omkostnadsbelopp: sum.omkostnadsbelopp + r.omkostnadsbelopp,
      vinst: sum.vinst + r.vinst,
      forlust: sum.forlust + r.forlust,
    }),
    { forsaljningspris: 0, omkostnadsbelopp: 0, vinst: 0, forlust: 0 },
  );

/** The six #UPPGIFT lines of one row, plus the section totals for the page. */
function sectionLines(section: keyof typeof SECTIONS, year: number, page: K4Summary[] = []): string[] {
  const { first, sum } = SECTIONS[section];
  const lines: string[] = [];

  page.forEach((row, i) => {
    const code = first + i * 10;
    const beteckning = text(row.name ? `${row.symbol} - ${row.name}` : row.symbol).slice(
      0,
      BETECKNING_MAX_LENGTH,
    );
    const antal = antalFor(section, year, row.quantity);
    if (antal !== null) lines.push(`#UPPGIFT ${code} ${antal}`);
    lines.push(`#UPPGIFT ${code + 1} ${beteckning}`);
    lines.push(`#UPPGIFT ${code + 2} ${row.forsaljningspris}`);
    lines.push(`#UPPGIFT ${code + 3} ${row.omkostnadsbelopp}`);
    lines.push(`#UPPGIFT ${code + 4} ${row.vinst}`);
    lines.push(`#UPPGIFT ${code + 5} ${row.forlust}`);
  });

  if (page.length > 0) {
    const totals = sumK4(page);
    const values = [totals.forsaljningspris, totals.omkostnadsbelopp, totals.vinst, totals.forlust];
    sum.forEach((code, i) => lines.push(`#UPPGIFT ${code} ${values[i]}`));
  }

  return lines;
}

/**
 * One blankett carries all sections, so they paginate together: a filing
 * with 12 share rows and 3 crypto rows is two blanketter, the crypto rows
 * riding along on the first.
 */
export function buildBlanketterSru(
  rows: K4Summary[],
  filer: FilerInfo,
  year: number,
  now: Date,
  cryptoRows: K4Summary[] = [],
  sectionCRows: K4Summary[] = [],
): string {
  const pagesA = paginate(rows, SECTIONS.A.rowsPerPage);
  const pagesC = paginate(sectionCRows, SECTIONS.C.rowsPerPage);
  const pagesD = paginate(cryptoRows, SECTIONS.D.rowsPerPage);
  const pageCount = Math.max(pagesA.length, pagesC.length, pagesD.length);
  const identitet = `${filer.personnummer} ${stamp(now)}`;
  const lines: string[] = [];

  for (let pageIndex = 0; pageIndex < pageCount; pageIndex++) {
    lines.push(`#BLANKETT K4-${year}${K4_BLANKETT_SUFFIX}`);
    lines.push(`#IDENTITET ${identitet}`);
    lines.push(`#NAMN ${text(filer.name)}`);
    lines.push(...sectionLines('A', year, pagesA[pageIndex]));
    lines.push(...sectionLines('C', year, pagesC[pageIndex]));
    lines.push(...sectionLines('D', year, pagesD[pageIndex]));
    lines.push(`#UPPGIFT 7014 ${pageIndex + 1}`);
    lines.push('#BLANKETTSLUT');
  }

  lines.push('#FIL_SLUT');
  return lines.join(CRLF) + CRLF;
}
