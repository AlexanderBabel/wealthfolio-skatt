import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@wealthfolio/ui';
import { Money } from '../../components/money';
import { Section } from '../../components/section';
import { EmptyState } from '../../components/table';
import { summarizeK4, type TaxYearResult } from '../../lib/swedish-tax';

/** K4 avsnitt C, one line per currency or security, as it is written to the form. */
export function SectionC({ result, currency }: { result: TaxYearResult; currency: string }) {
  const rows = summarizeK4(result.sectionC.rows);
  return (
    <Section
      title="Currency and fixed income"
      count={rows.length > 0 ? `${rows.length} row(s)` : undefined}
      description={
        <>
          K4 avsnitt C. A foreign cash balance is a claim on the bank: nothing is declared until you
          have taken out as much as it cost you in kronor, and a loss only once it is empty. Swedish
          bonds and räntefonder are declared here too. Losses count in full.
        </>
      }
    >
      {rows.length === 0 ? (
        <EmptyState>Nothing to declare in avsnitt C for {result.year}.</EmptyState>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Currency or security</TableHead>
              <TableHead className="text-right">Quantity</TableHead>
              <TableHead className="text-right">Proceeds</TableHead>
              <TableHead className="text-right">Cost basis</TableHead>
              <TableHead className="text-right">Result</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row.symbol}>
                <TableCell className="font-medium">{row.name ?? row.symbol}</TableCell>
                <TableCell className="text-right tabular-nums">{Math.round(row.quantity)}</TableCell>
                <TableCell className="text-right">
                  <Money value={row.forsaljningspris} currency={currency} />
                </TableCell>
                <TableCell className="text-right">
                  <Money value={row.omkostnadsbelopp} currency={currency} />
                </TableCell>
                <TableCell className={`text-right font-medium ${row.forlust > 0 ? 'text-destructive' : ''}`}>
                  <Money value={row.vinst - row.forlust} currency={currency} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </Section>
  );
}
