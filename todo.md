# TODO

A short list of known work, tied to the [README goals](README.md#goals). Not
a schedule. Add items when real use shows a need.

## Product goals not yet implemented

- [ ] **Amazon refund/return reports.** `Statements/Amazon-returns` has no
      `AccountConfig.json` and no parser, so those files aren't imported. Card
      refunds are already linked to their charges.
- [ ] **Foreign-currency transactions:** keep the original amount, currency,
      and rate; use the institution's conversion or a confirmed lookup by date
      ([plan](docs/financial-reports.md#planned-foreign-currency-transactions)).
      Decide on a rate source first.

## Known gaps

- [ ] Extend the Playwright journey (`e2e/`) to Rule Studio, the Review page,
      restore, and account removal/reconfiguration. It already covers a quick
      category rule and its Undo.
- [ ] Explain reconciliation decisions (why an order or transfer was linked),
      and allow durable manual link/unlink.
- [ ] Staging retention: remove old upload batches (Upload history already
      lists them).
- [ ] Bound upload memory while decoding chunked multipart bodies.
- [ ] Coverage gaps: flag missing months per account so incomplete totals are
      visible.
- [ ] Undo a mistaken import (remove a batch's promoted files and rebuild).
- [ ] **Parsing decisions that may change existing IDs** (check against real
      data with a rebuild comparison first): the IIF parser keeps an empty
      quoted field `""` as two quote characters; statement order uses
      locale-dependent `localeCompare`; the Amex, Barclay, Amazon and Etsy
      parsers ignore the file type; Papaparse guesses the delimiter.
- [ ] `GET /api/config` can rewrite the config file; a read should not write.
- [ ] Web: one shared `Transactions` graph per snapshot instead of one per
      page (store, Overview, Review, Rules, Imports each rebuild it), and Rule
      Studio's search, filters, sort and page in the URL (only `?rule=` is
      there now).
- [ ] UI consistency: give the hover-only explanations on Rule Studio's
      health cards and issue badges and on the Review table's status cells a
      keyboard and touch path, and move hard-coded `amber-*`, `emerald-*` and
      `red-*` status colors to shared tokens.

## Ideas, only if real use calls for them

Subscriptions and recurring-charge detection, anomaly and fee alerts,
category management, split transactions, budgets, OFX/QFX import, dark theme,
server-side queries for much larger histories.
