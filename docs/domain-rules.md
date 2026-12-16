# Domain rules

This is the behavioral map for maintainers. The implementation and tests are
authoritative; this document explains the invariants behind them so a cleanup
does not accidentally change financial meaning.

## Identity and source metadata

- Account IDs are stable and participate in transaction identity. Changing
  an account's ID after import is therefore prohibited; its title can change.
- Import IDs are deterministic hashes of portable statement addresses: the
  path below `Statements/`, including the account folder, with `/`
  separators. Files are discovered in sorted order, so server OS differences
  do not reorder the model. Moving or renaming a file changes its import ID
  but not its transactions' IDs.
- Transaction identity is derived from imported content and source metadata
  (account, type, amount, name, dates, institution reference, and line
  number); it is not a database sequence or UI row index.
- Persisted IDs and rule scope hashes are lowercase hexadecimal MD5.
  Transaction content hashes use symbolic
  reason names, and transaction IDs hash the canonical content fields plus line
  number and provider reference—not the already-derived content hash.
- Account, import, children, and provider-attribute maps are plain JSON
  objects. The old C# key/value-array form is rejected.
- Dictionary keys must agree with the IDs of their values, referenced account
  and import metadata must exist, and transaction IDs must be unique across the
  whole parent/child graph. Invalid runtime field types are rejected at load.

## Sign and reason semantics

`TransactionReason` is a numeric flag set with the C# enum's values. `Purchase` is
zero and is nevertheless an outgoing reason by convention. Other values group
into outgoing, incoming, and inter-account masks. Preserve the numeric values,
including historically misspelled member names, because they are persisted.

UI totals and grouping use corrected amount and corrected reason. Positive and
negative sums are tracked separately; negative magnitudes are presented as
expenses where appropriate. Parent and child transactions must not both be
interpreted as independent cash flow in a top-level financial total.

## Entity normalization

Merchant/payee normalization removes noisy leading punctuation, words with
no letters (store numbers, dates), and trailing digit runs of four or more,
collapses whitespace, and standardizes casing while
preserving meaningful mixed case. All-uppercase domain-like names are lowered;
other all-uppercase names become title case. If cleanup would produce an empty
name, the trimmed import value is retained.

Exact-name rules and normalized-name rules are intentionally different. Do not
silently normalize a scope that claims exact matching.

**Shown name.** Some exports name the merchant separately from the statement
text. `cleanMerchantName()` uses that name for display when both start with
the same word and it has no phone number run into it; otherwise it may be a
billing company or a city, and only the details panel shows it. Name
conditions in rules always test the statement's own text.

## People

A record belongs to the cardholder or buyer its statement prints
(`subAccountName`), or else to that of the order or payment it is under
(`Transactions.personOf()`). Institutions write names differently, so a person
is their first and last name, ignoring case, middle names, and suffixes
(`personKey()`). Account numbers, single words, and gift cards are nobody.

## Account discovery and parsing

- `Statements/<account>/AccountConfig.json` defines one top-level account.
- A configured account may scan statement subfolders; a disabled setting stops
  traversal beneath that account directory. Nested config files are ignored.
- File filters are case-insensitive to preserve Windows-created data behavior
  on Linux servers.
- Institution name and account type choose the parser. Unknown institutions
  use the generic parser, which reads CSV only (see
  [Supported sources](data-and-imports.md#supported-sources)).
- Ambiguous extra CSV fields are an error rather than grounds to truncate data.
  The parser has a narrow recovery for legacy rows whose unquoted final amount
  contains a thousands separator. It recognizes the narrow numeric shape before
  the statement parser validates the reconstructed amount.
- Date parsing and amount sign conversion are provider-specific and require
  regression fixtures before change.

## The same row in two files

Besides identical content, a row is recognized in another file by its
institution's reference: same account, same reference, same amount to the
cent, and dates at most 7 days apart (one export may give the posting date).
The first copy stays, and exact-ID rules that name the other are moved to it.
To keep two real purchases apart:

- orders never take part, because one reference covers a whole order;
- a reference that occurs more than once with that amount in either file
  doesn't identify a row, and is ignored; and
- rows within one file are never merged.

The kept copy gains what the other one knows and it doesn't: cardholder or
buyer, clean merchant name, statement category, phone, address, and provider
attributes (`Transaction.addDetails()`). Nothing it already has is replaced,
and amount, date, name, and type are never touched, so its identity and the
rules about it stay the same.

Rows without a reference whose text differs slightly are handled later, in the
browser ([Duplicate rows](financial-reports.md#duplicate-rows)).

## Relationship matching

Order-history accounts set `requiresParent`. Their records are not ordinary
top-level cash flow; they are matched beneath card or payment transactions.
Each order-history account gets its own Amazon or Etsy matcher, chosen by
institution name compared as parser selection does (ignoring case and
punctuation), and using that account's own name tags.

- A line item attaches to the order record in the same account with the same
  order identifier (for Amazon, order ID plus carrier and tracking, so each
  shipment is its own order; for Etsy, the receipt ID). More than one such
  order record is an error.
- An order attaches to a charge, and a store refund to a credit, in a non-order
  account whose name contains one of the order account's name tags. A charge parents at most one order, and a
  charge that already has children is not reused.

Links the user made (`link` rules) are applied before anything else: an order
goes to the chosen charge, which several orders may share, and an order or
transfer the user unlinked is left out of automatic matching.

Exact amount-and-date pairs are settled first, for all orders; when several
charges match an order exactly, the first in import order wins. The fallback
then tolerates an amount difference of at most one currency unit and a date
difference of at most two days; a refund with the exact amount may be up to seven
days away, because cards post refunds late. It ranks every candidate pair across all
remaining orders by amount difference, then date distance, then IDs, and
assigns the best pair first, so the order in which orders are seen never
decides the match.

Incomplete matched parents may receive synthetic discount, shipping, tax, or
rounding-adjustment children, built first from the order's promotion,
shipping, and tax values. The remaining residual is tolerable only when it is
strictly below two percent of the parent's corrected absolute amount (rounded
to cents) or below 0.50 in absolute currency units. Larger gaps stay
incomplete unless the user asks for an adjustment (`adjustDetails`). An
adjustment equals the charge minus its details, so the details then add up. Synthetic imports have
stable source IDs.

Transfer matching runs next, over top-level records outside order-history
accounts. A record pairs with the closest-dated unpaired record in another
account that has exactly the opposite imported amount, in two passes:

1. Account payments, transfers, and other credits, within 5 days (a bank
   debit can post after a long weekend). If the record's account has name
   tags, the counterpart's name must contain one at the start of a word, so
   the tag "chase" doesn't match "POS Purchase".
2. Records whose name contains "transfer", within half a day, with a
   counterpart at the same institution (the names compared exactly, ignoring
   case, so "Amex" and "American Express" differ) whose name also contains
   "transfer".

Both records then get the Transfer type unless they are already an account
payment or transfer, so they land in their own net group rather than
inflating income and expense. Each record is in at most one pair.

## Aggregation and presentation

- The explorer summary (`NetAggregator`) groups reporting items into Income
  (every incoming type, so returns and discounts too), Expenses, Transfers,
  and Unmatched order records, then by first category segment, then by
  corrected name. The Overview's income/spending split is different; see
  [Overview and financial reports](financial-reports.md).
- Every displayed group counts transactions, accumulates its effective net
  amount, and counts effective transaction reasons for its summary label.
- Group ordering is deterministic: top-level groups have a fixed order and
  lower groups are ordered by total, ties keeping first-seen order.
- Parent/child display preserves hierarchy; top-level counts and all-node counts
  answer different questions and must be labeled accordingly.
- Month navigation is derived from effective transaction dates. A date edit can
  therefore move a transaction to a different period after the query refreshes.

## Derived in the browser

Three things are derived from the loaded graph in `web/src/lib` and never
stored: refund links (same merchant, within 730 days), duplicate rows across
overlapping files, and card statement reconciliation with its daily
estimates. See [Overview and financial reports](financial-reports.md).

## Corrections

Corrections are rules replayed over the imported values after relationship
matching. See [Edits and rules](edits-and-rules.md).

## Failure policy

Invalid configuration, unsafe paths, ambiguous input, and parse errors are
reported rather than ignored. A full rebuild is a candidate until every source
parses and all matching/edit replay succeeds. Existing statements and the last
known-good snapshot survive a failed rebuild for diagnosis and recovery.
