# Changelog

All notable changes to the Skatt addon will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.3.1] - 2026-12-27

### Fixed
- **Layout on Wealthfolio 3.14.** Section headings were centred with no space before the count, and
  numbers in tables were not right-aligned.
- **Coin swaps read as something else.** A swap on the day its coin was withdrawn, and small balances
  converted to another coin, could be read as a split or as coins that disappeared. They are sales.
  This can change earlier years in avsnitt D.
- **Foreign cash short for up to a week** while a sale settles no longer stops the calculation for
  that currency.

### Changed
- **Fewer warnings.** One about something that left or was sold shows only in the year it happened. One
  about what something cost shows for as long as you hold it. A coin purchase or fee that its note
  already explains is no longer flagged.

## [1.3.0] - 2026-12-26

**Several figures were wrong in earlier versions, in the K4 export too. If you filed with them,
compare the year again.**

### Fixed
- **Fees were counted twice.** Since Wealthfolio 3.8 the amount on a trade includes the fee, and the
  addon added it again. Every gain on shares and crypto came out too low, and every loss too high,
  by the fees. All tax years, both K4 sections.
- **The ISK rate for 2025 was 3.06 %, and should be 2.96 %.** Statslåneräntan on 30 November 2024
  was 1.96, not 2.06.
- **Moves from a depå to an ISK** used the cost of the shares as the price. They are a sale at
  market value, and that is also what the ISK counts as deposited.
- **ISK deposits.** Splits, renames, linked currency conversions and cash from your own ISKs were
  counted as deposits, and a real deposit on the day of a conversion was not.
- **ISK quarter values** were read at the end of the day, so a deposit on that day counted twice.
- **Crypto, one row per coin,** netted losses against gains, which avsnitt D does not allow. Gains and
  losses now have a row each.
- Cash moved between accounts could show up as a sale or a crypto reward.
- A purchase and a sale on the same day could be read in the wrong order, and a split was applied
  once for every account that recorded it.
- Drafts, pending and voided activities were counted.
- Reinvested dividends, staking rewards, conversions and interest paid in a coin were left out.
- Dividends are counted before withholding tax when the import kept the tax.
- A rename used the cost on the transfer row instead of the average cost.
- Dates follow Stockholm, not the computer's time zone.
- **SRU files** with fractions of a share, or of a coin before 2025, did not follow Skatteverket's
  format. Neither did names with characters outside ISO 8859-1 or with a `#`, or an export with
  nothing in it.

### Added
- **K4 avsnitt C**, on the Depå tab and in the SRU export: gains and losses on foreign cash in a
  depå, by the method in Skatteverket's own examples, and sales of Swedish bonds and räntefonder,
  whose losses count in full.
- **Interest paid** is deducted, with a warning about the security the loan needs from 2025.
- Coins that pay the network fee of a wallet move are booked as sold.
- The rate for 2027: 3.88 %, from statslåneräntan on 30 November 2026.
- Tax withheld on dividends, on its own line.
- Warnings for what the addon has to assume or cannot calculate: missing and old rates and prices,
  transfers without a market value, prices from before a split, fund switches, securities
  that may belong in avsnitt C, currency balances that do not add up, return of capital, interest
  paid and network fees.

### Changed
- **Needs Wealthfolio 3.13.0 or newer.** Built with the 3.14.1 SDK and the interface library that
  Wealthfolio moved to.
- CI runs a linter (oxlint).

## [1.2.1] - 2026-09-27

### Fixed
- **EUR amounts could be converted at the wrong rate.** When Wealthfolio holds a currency
  pair both ways round (EUR→SEK and SEK→EUR), both were written to the same series and
  whichever request finished last won - so the rate could change from one load to the next.
  The inverse is stored rounded (0.08801 turns into 11.362 against a real 11.296), about
  0.6 % off. The direct pair now always wins.

### Changed
- **The page loads about twice as fast.** Everything is requested in one go instead of four
  rounds one after the other. Full valuation history is only read for ISK accounts, the only
  ones whose quarter starts are used, and price history only for funds, the only holdings it
  prices - together roughly a third of the data. Measured on a real instance: the addon's
  own load went from about 9 s to under 5 s.
- **No second load right after opening.** Wealthfolio syncs market data on every start and
  announces it a few seconds after the page has loaded, which used to throw the figures
  away, blank the page and read everything again. Now it only marks them out of date, and
  they are re-read the next time the page is opened. The refresh button still re-reads on
  the spot.
- Switching tax year is about ten times faster: rate and price lookups use a binary search,
  and a transfer is only matched against transfers of the same security.

## [1.2.0] - 2026-08-25

### Added
- **Every table section collapses.** A year with disposals, dividends, rewards and fund
  holdings in it can be folded down to its headings. The export button sits outside the
  toggle, so clicking it no longer collapses the section under it.
- **Sortable table headers.** Click any header to sort; click again to reverse. Amounts,
  quantities and dates start at the big end, so one click on Result gives the biggest gains
  and a second gives the biggest losses. Text columns start alphabetically. Rows with nothing
  in the sorted column stay at the bottom either way, rather than sorting as if they were 0.
  Applies to disposals, dividends and rewards, fund holdings and the ISK account table.
- The ISK account table now sits in a section of its own with a caption, like every other
  table, and its empty state matches the rest of the page.

## [1.1.0] - 2026-08-25

### Fixed
- Classifying an account did nothing visible. The dropdown was bound to the portfolio
  query, so saving a wrapper invalidated the whole thing — every account valuation,
  quote history and exchange-rate series — and the control snapped back to the previous
  value until that finished. The wrapper map is now its own cheap storage-backed query,
  written optimistically on click, with the portfolio re-read running behind it.
  Changing several accounts in a row no longer races.

### Changed
- **One export, in one place.** The Skatteverket export moved out of the Depå and Crypto
  tabs into the page header. There was only ever one K4 — avsnitt A and D share the same
  blanketter in a single `BLANKETTER.SRU` — but offering the button on two tabs implied
  two filings. The dialog now states what it is about to write: rows per section, and
  how many blanketter that comes to.
- The crypto row-granularity choice (per disposal or per coin) moved into that dialog,
  next to the file it actually affects. The Crypto tab's CSV always mirrors its table.
- An empty avsnitt D now says so, and points at the Accounts tab, instead of silently
  exporting a K4 with only the depå rows in it.
- Dropped the bitcoin icon from the Crypto tab; it now matches the other tab labels.

### Added
- **Dividends and interest** are now listed on the Depå tab, and **staking, earn and airdrop
  rewards** on the Crypto tab — one row per payment behind each summary figure, rather than
  only the total.
- Every table now carries a caption saying what it is and where its figures come from.
- Account classification is staged: set several accounts, then **Save and re-read portfolio**
  once. Unsaved rows are marked, and the previous read is cancelled before a new one starts,
  so the progress bar no longer jumps backwards when two reads overlap.
- Re-reading the portfolio after an account change shows the progress bar again and puts
  the four summary cards into a skeleton state, rather than leaving stale figures on
  screen looking settled.
- `buildCryptoEvents` is now a pure exported function with its own tests, covering swap
  pairing against a same-day reward drip, own-wallet moves, and untraceable transfers out.

### Changed
- Split the two files that had grown to hold most of the addon. `tax-page.tsx` went from
  1 400 lines to a 250-line composition root, with each tab, the export dialog and the shared
  presentational pieces in their own module; the data hook split into the portfolio read and
  the per-year computation. `buildCryptoEvents`, the date and activity helpers and addon
  storage moved to `lib/`, which now imports nothing from `hooks/` or `pages/` — so every tax
  rule is testable without React. Tests moved next to the code they cover.
- `noUnusedLocals`, `noUnusedParameters` and `noFallthroughCasesInSwitch` are on, so CI fails
  on dead imports rather than accumulating them.
- Tests run pinned to `Europe/Stockholm`. A Swedish tax year is a local calendar year, so the
  date handling is timezone dependent by nature — a trade at 22:00Z on 31 May is a 1 June trade
  in Stockholm, and a CI runner on UTC was reading it as May.
- Renamed the internal table heading component to `SectionHeading`; it had been shadowing the
  UI kit's own `TableCaption` export.

### Security
- Test fixtures and code comments no longer carry real tickers, amounts or account names, and
  the contributing notes now require fixtures to be synthetic. Nothing beyond a single vendor
  name in one comment had reached the public repository.

## [1.0.1] - 2026-08-25

### Changed

- Addon id renamed from `wealthfolio-addon-skatt` to `wealthfolio-skatt`, matching
  the repository name. The sidebar route moves to `/addons/wealthfolio-skatt` and
  the release zip is now `wealthfolio-skatt-<version>.zip`. Wealthfolio keys an
  installed addon by its id, so an existing install is not upgraded in place —
  remove the old one and install this build from file.
- Author is now the GitHub handle `AlexanderBabel`, matching the directory listing.

## [1.0.0] - 2026-08-25

First public release.

### Added

**ISK**
- Schablonintäkt per calendar year: kapitalunderlag from the four quarter-start
  values plus deposits, quoted at the year's rate.
- Historic statslåneräntan table (`SLR_NOV_30`) back to 2011, with the per-era rate
  rules applied as they stood: 2012–2015 the bare rate, 2016–2017 plus 0.75 points
  with a 1.25 % floor, 2018– plus a full point.
- Fribelopp (150 000 kr for 2025, 300 000 kr for 2026), shared across accounts in
  proportion to each one's underlag and never exceeding it.

**Depå**
- Genomsnittsmetoden cost basis, pooled per security across every depå account and
  recomputed from the full imported history rather than the reported year alone.
- Schablonmetoden (20 % of proceeds) flagged per disposal where it would beat the
  average cost, and used as the fallback when no purchase is on record.
- 0.4 % fund schablonintäkt on fund and ETF units held on 1 January, with the
  fund/ETF classification taken from Wealthfolio's own taxonomy first, the market
  data provider second, and the security's name last.
- Detection of depå-to-ISK transfers as disposals, ISK-to-ISK transfers as
  non-events, currency-conversion pairs, splits, and broker re-issues.

**Crypto (K4 avsnitt D)**
- A third account classification, `Crypto`, with its own genomsnittsmetoden pool per
  coin, kept separate from the depå pool.
- Avsnitt D loss rule: gains taxed in full, losses deductible at 70 %, and no netting
  between them — unlike avsnitt A.
- Schablonmetoden suppressed, since the 20 % rule does not exist for andra tillgångar;
  a sale with no purchase on record gets an omkostnadsbelopp of 0 and a warning.
- Crypto-to-crypto swaps detected from same-day transfer pairs and booked as a
  disposal at the market value of what was received, plus an acquisition of the new
  coin. Where several transfers land on one day, each outgoing leg takes the incoming
  leg closest to it in value.
- Staking, earn and airdrop rewards booked as capital income on receipt and carried
  into the pool at that value, with a warning covering mined coins and true airdrops.

**Export**
- K4 CSV export, semicolon-separated and comma-decimal.
- SRU export (`INFO.SRU` + `BLANKETTER.SRU`) for K4 avsnitt A and avsnitt D, using
  Skatteverket's own field codes: A at 3100–3185 with totals 3300/3301/3304/3305,
  D at 3410–3475 with totals 3500/3501/3503/3504. Nine rows per blankett for A,
  seven for D, both sections sharing the same pages.
- Per-disposal or per-coin K4 rows for crypto, switchable, driving both CSV and SRU.

**Everything else**
- Account classification (ISK / Depå / Crypto / not taxed) as a one-time setup step.
- Combined kapitalöverskott, tax at 30 %, and skattereduktion on a deficit
  (30 % of the first 100 000, 21 % above).
- Per-date FX conversion, so a 2019 trade is converted at the 2019 rate.
- Warnings grouped by category rather than listed one per activity.
