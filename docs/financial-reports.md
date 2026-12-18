# Overview and financial reports

The Overview is a read-only projection of the saved transaction graph. It does
not create a second ledger, change imported values, or persist a reporting
schema. All drill-downs lead to the same transaction explorer through the shared
`transaction-navigation.ts` URL contract.

Everything here is calculated in the browser from the loaded graph, by pure
modules in `packages/web/src/lib` (see [Modules and tests](#modules-and-tests)).
Refund links, card statements, and duplicate rows are derived on load and
never stored.

## Questions the overview answers

- How much did I earn, spend, and save in a clearly stated period?
- Where did the money go, by category and merchant, after refunds?
- Where did income come from?
- Which credits can't be classified, and which records need review?
- Which source accounts contributed, and which transfers are linked?
- Which transactions support each number, and how can I export the result?

The initial period is the **latest available month**, not the computer's current
month. Users can pick a recorded month, the latest year (January to December of
the latest month's year), all dates, or custom dates. Every figure follows that
scope and the account filter. Period and account are URL state, so drill-down,
Back, reload, and bookmarks keep them. The available-record dates are shown
separately and don't prove that every statement for the period was imported.

## Reporting grain

`lib/financial-reports.ts` and `lib/cash-flow.ts` use the explorer's grain:

1. Start with top-level records.
2. For a complete payment/order hierarchy, use the children instead of the
   parent, so nothing is counted twice. For an incomplete one, count the parent
   payment once. [Card statements](#card-statements) add the level above: a
   bank payment to a card, whose details are the card's lines for the period
   it paid.
   An order no payment is linked to isn't replaced by its items, and neither
   is one side of a transfer (a card charge that funded a PayPal purchase):
   that money is counted elsewhere.
3. Use corrected dates, amounts, types, categories, and names. A refund counts
   on its charge's date ([Refunds](#refunds)).
4. Compare UTC calendar days against the inclusive selected range, and filter by
   the item's source `accountId` if one is selected.

## Income, spending, savings

`cash-flow.ts` classifies each reporting item:

| Kind       | Rule                                                                                                                                                                                                                                      |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Spending   | Any expense-type record: purchase, fee, check, ATM, loan payment, cash advance. Returns, discounts, and match-adjustment credits are expense types with positive amounts, so they **reduce** spending.                                    |
| Income     | Interest, plus deposits (other credit, check or payment received, credit adjustment) into a **checking or savings** account. Any income-type record whose type the user set explicitly, or whose amount is zero or negative (a reversal). |
| Undecided  | Other income-type credits, such as card statement credits, PayPal receipts, or reward points. They are excluded from both totals and listed for the user to decide.                                                                       |
| Investment | Any record whose type is _Investment transfer_: money the user moved between these accounts and an investment or other account that isn't imported. Shown on its own, in and out, outside all three totals.                               |
| Excluded   | Transfers and account payments (inter-account types), card payments matched to a statement (whatever their type), duplicate rows, and unmatched order details.                                                                            |

**Income** is the sum of income items. **Spending** is gross spending minus the
offsets (refunds, returns, discounts). **Savings** (shown as **Deficit** when
negative) is income minus spending. None of these is an account balance.

**Investment transfers.** Earnings that were later invested were counted as
income when they arrived, so money brought back from investments is neither
income nor spending, and money sent to them is not spending. No parser sets
this type; the user sets it on a record or through a rule. The Overview then
shows the amount in from and out to investments (`flow=investment`), and a
period funded by investments may show a deficit, which is correct.

**Deciding unclear credits.** The Overview shows how many credits are undecided
and links to them (`flow=undecided`). Selecting them shows **Count as income**
(sets the type to _Other credit_) and **Count against spending** (sets the type
to _Return_). Both open the normal preview-and-save edit flow, so a decision is
an ordinary saved correction. It can be broadened into a rule (for example, all
"AMEX STATEMENT CREDIT" rows) or deleted later. Any explicit type correction
counts as a decision, even one that keeps the same type.

Amounts are USD; see [Foreign currency](#foreign-currency).

## Refunds

`cash-flow.ts` links each spending credit to the charge it most likely
reverses: same merchant, on or before the refund, within two years (730
days), with enough unrefunded amount left. An exact amount wins, then the
nearest date, then the ID. Several partial refunds may share one charge but
never exceed it. Order details already under a payment are skipped, except an
Amazon item's refund: its report names the order and the product, so it links to
exactly that item, even when tax makes it larger than the item's price. The
links are used to:

- count the refund **on the charge's date**: a return months later lowers the
  month of the purchase (its net cost) instead of making a later month look
  cheap. Reports and the transaction list's period both use this date, so a
  past period's figure can drop when a late refund arrives. A refund with no
  linked charge counts on its own date;
- count an uncategorized refund against the **category of the charge**, so a
  returned jacket reduces "Clothing"; and
- show "Likely refund of …" on the refund and "Refunded … · net cost …" on the
  charge in the transaction details.

## Card statements

`lib/card-statements.ts`. Card lines give the dates and categories of
spending, so any period, from a few days to years, shows purchases when they
happened. Payments to the card check that the lines are complete; a payment
is a transfer, never spending itself. Order details (Amazon, Etsy) sit under
the card lines. Any level may be missing.

### Payments

A debit from a checking or savings account is a card payment when it is
linked to a record in a credit card account, or its imported name has a
card's name tag at the start of a word. A card record with a positive amount
and an inter-account type is the card side of a payment ("Payment, thank
you"). An unlinked bank payment and card-side payment of the same amount
within 7 days are one payment. When the bank side isn't imported, the card
side stands for the payment. The user's type on a card payment doesn't change
how it counts, except that a bank debit typed _Investment transfer_ is never a
card payment. A card-side payment that no billing period takes is still a
transfer and counts nowhere.

### Billing periods

Lines are ordered by post date (transaction date when there is none). Each
card's closing day (1–28) is learned: the day of the month that lets the most
payments equal their period's lines exactly. A closing may move up to 5 days
to make a period add up, and a payment pays the latest period that closed in
the 50 days before it (card-side date when known), preferring one that isn't
paid exactly yet. When two neighbouring periods are off by opposite amounts,
the cut between them moves if that makes both add up. A bank payment with no
card lines near it pays a period that closed at least 14 days before it on
the card's closing day (25 days before it for a card with no lines at all).

### Running balance

Statements are reconciled the way the issuer computes autopay: after paying
statement _k_, everything paid so far equals all lines up to its closing, less
refunds posted after that closing but before the payment (the autopay
collects that much less, and the refund shows on the next statement). The gap
stays constant when everything is consistent, so only a statement that
changes it for good (not made up within the next two statements) is flagged.
When the change grows over neighbouring statements, each one carries its own
part; otherwise the first statement that changes it carries the difference. A
statement with no lines owed its payment plus the refunds that reduced it, so
that is what its estimates add up to, and those refunds (lines of the next
statement) don't count as a difference there.

### Statuses

| Statement status                | Meaning                                                                                                                  | Counted                               |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------- |
| Adds up                         | The running balance is unchanged                                                                                         | The lines                             |
| Adds up with the next statement | The balance moves and comes back within two statements: a refund, line, or extra payment landed in a neighbouring period | The lines                             |
| Lines missing                   | More was paid than the lines show, and later statements don't make it up                                                 | The lines, plus the rest as estimates |
| More lines than paid            | The lines exceed the payments for good (a duplicate line, or a payment from an account that isn't imported)              | The lines                             |
| No payment found                | Like the above, with no payment at all for the statement although the bank data covers it                                | The lines                             |
| No lines imported               | A payment, but no card lines for its period (including payments before a card's first statement)                         | The payment, as estimates             |
| Payment not imported            | The payment would fall after the imported bank data ends                                                                 | The lines                             |

**Lines missing**, **More lines than paid**, and **No payment found** are
flagged for review (`FLAGGED` in the code).

### Estimates

Where lines are missing, the missing amount is spread evenly over the billing
period as one derived record per day, so a week of the period gets a week's
share rather than the whole payment landing on one day. Each is a _Purchase_
with ID `estimate:<statement>:<day>`, import `mim-statement-check`, category
"Card spending (estimated)", merchant "Estimated card spending", and an
`Estimate` attribute giving the reason. `loadTransactions()` adds them when a
snapshot loads, and importing the lines replaces them on the next load. They
can't be edited or marked, and the statement explorer and source inventory
leave them out.

### Statement details

A statement's details panel (`components/transactions/CardStatementPanel.tsx`)
shows its lines, payments, refunds before payment, difference, and estimates,
and links to all of them (`statement=<card>:<closing>` in the transaction
list).

### Checked statements

A flagged statement can be marked as checked, with a note on what you found (a
credit missing from the export, say), from the Review page or its details
panel (`lib/statement-checks.ts`, `components/transactions/StatementCheck.tsx`).
The check is a rule on the statement's last line that holds the accepted
difference ([edits-and-rules.md](edits-and-rules.md#what-a-rule-is)). While the
statement's difference is still that amount, it leaves the review list and
the Overview's count, and the Review page lists it under checked statements,
where the note can be changed or the check undone. If a later import changes
the difference, the statement is flagged again and shows the earlier note.
Checking changes no totals.

## Duplicate rows

`lib/duplicates.ts`. The core merges rows whose content is identical. A row
exported in two overlapping files with slightly different text (a bank
download and a hand-made file, say) is caught here: same account, different
files, same transaction date and amount, and one of:

- **Certain:** the same check number, or the same name ignoring case, spacing,
  and punctuation. The Review page doesn't ask about these.
- **Likely:** one name starts with the other. The Review page asks.

Different check numbers are always two payments. Each row pairs with at most one
other, so two real purchases stay two when both files list both. The copy
with a real post date (or with order details, or from the earlier file)
counts; the other is left out of every total and statement and shows as
"Duplicate row: not counted". Its details panel can count both copies after
all. Files are never changed.

## Breakdowns and drill-downs

Category and merchant panels show spending net of refunds; groups whose net
spending is zero or negative are hidden. Shipping, tax, and discount lines of
an order take the category of its largest categorized item. "Where income comes from" groups
income by payer. Every figure links to the transaction list with the same
population (`flow=income|spending|undecided|investment|cashflow`), and a
spending drill-down by category uses the same inherited refund category.

**Who spent it** groups spending by [person](domain-rules.md#people), with what
no statement attributes to anyone as "Not recorded" (`person=none`). The panel
appears when the period has at least one named person. Orders count for the
buyer, not for whoever the item was for.

**Recorded credits and debits.** The older measures remain available in the
export, the account table, and the transaction filters
(`flow=credits|debits|activity`). They cover everything except transfers and
unmatched items, and they count refunds as credits.

### Trends and chart accessibility

When the scope contains one active month, the chart shows daily activity;
broader histories show monthly activity. At most the latest 12 active periods
are drawn, with an explicit truncation notice. The exact-value table includes
all active periods at the displayed granularity. The aggregate export includes
both monthly and daily rows.

The chart shows income and spending per period. Periods with neither are
omitted, not presented as confirmed zero activity or missing imports. Bar
sizes share one scale across income and spending within the drawn chart.
Color is supplemented by labeled legends, distinct bar positions, exact
accessible link names, hover hints, and a table alternative. Chart links
retain the account scope and intersect their period with the custom range, so
a partial-month view does not silently widen its dates.

## Review page and review queues

The **Review page** (`/review`, `pages/ReviewPage.tsx`) lists what needs a
look after an import, and the import and rebuild results link to it:

1. statement files that aren't imported
   ([data-and-imports.md](data-and-imports.md#what-the-stored-evidence-can-and-cannot-prove));
2. card statements: a table per card with counts by status ("Adds up"
   includes "Adds up with the next statement", and "More lines than paid"
   includes "No payment found"), then the flagged statements, largest
   difference first, each with **Checked…**, then the checked ones;
3. checking and savings against [your bank's balance](#your-banks-balance);
4. rows found in two files that aren't certainly the same purchase;
5. the Overview's review queues (below) for all dates;
6. the [suggested answers](#suggested-answers); and
7. Rule Studio's issue count. It adds up the counts on the
   [rule health](edits-and-rules.md#rule-health) cards, so a rule with two
   issues counts twice, and category conflicts count merchants.

The **Overview's review queues** (`components/reports/ReviewQueue.tsx`) follow
the selected period and account:

| Queue                             | Counts                                                                             | Links with        |
| --------------------------------- | ---------------------------------------------------------------------------------- | ----------------- |
| Income or refund?                 | Undecided credits                                                                  | `basis=reporting` |
| Card statements that don't add up | Flagged, unchecked statements whose **closing date** is in the period              | `/review`         |
| Marked for review                 | Records marked for review, including parent payments                               | `basis=records`   |
| Needs a category                  | Spending with neither your category nor the statement's; not shipping or tax lines | `basis=reporting` |
| Unmatched order details           | Order records without a linked payment                                             | `basis=records`   |
| Incomplete payment details        | Payments whose linked order amounts don't cover them (the payment is counted once) | `basis=records`   |

`basis=records` queues inspect the **full source graph**, including parent
records replaced by details in reporting; their counts are not financial
totals. `basis=reporting` queues use the reporting population, so their counts
agree with the visible items. `reviewTests()` in `lib/financial-reports.ts`
defines each queue for the counts and the transaction filter alike. Records
you accepted as they are (`reviewed`) are in none of them, except your own
review marks.

### Your bank's balance

`lib/balance-check.ts` compares the history of each checking, savings, and
card account with balances the bank itself stated. Between two balance dates, the
transactions must add up to the change in the balance. When they do, nothing in
between is missing or counted twice; this is the only check here that doesn't
depend on the imported rows themselves.

- **Where balances come from:** OFX, QFX, and QBO files in the statement
  folders, and the running balance column of a CSV (a day's closing balance).
  When two sources give different balances for one day, that day is skipped.
- **Matches:** to the cent, leaving out duplicate rows as the totals do. A
  transaction that the bank dates up to 5 days apart from the statement still
  matches, and "All periods checked" says so.
- **Settles:** a stated balance often includes charges still pending (on a
  card) or money on its way. One period then differs and a later one differs
  by the opposite amount. A period matches when a longer stretch around it
  adds up exactly. A difference in the newest period may still be pending and
  is shown as such until the next download.
- **Differs:** shows the amount, and the one transaction or left-out duplicate
  of exactly that amount, if there is one.
- **Doesn't show:** anything before the first balance or after the last one, or
  two errors in one period that cancel.

For a card this complements the check through its [payments](#card-statements):
it needs no payment, and it also covers the newest charges. A balance that is
zero on a day with a real one is ignored: some cards export each cardholder
separately.

### Suggested answers

`lib/review-suggestions.ts` works out answers from fixed rules each time the
page loads. **Nothing about a suggestion is stored.** Accepting one saves an
ordinary rule and "leave" saves a `reviewed` rule; either way the item is no
longer pending, so it and its suggestion disappear, and there is nothing to
clean up. Answers that match an existing quick rule are added to it
(`lib/record-rules.ts`), so hundreds of decisions stay a handful of rules.
Each save offers **Undo**.

| Item                   | Suggestion                                                                                                  | Alternatives               |
| ---------------------- | ----------------------------------------------------------------------------------------------------------- | -------------------------- |
| Merchant, no category  | See below. Saved for the merchant, so future imports are covered                                            | Type another, or **Leave** |
| Income or refund       | Against spending when it equals an earlier charge on the account (120 days) or is on a card                 | **Income**                 |
| Order, possible charge | An unused charge from the store within 5 days and 10% of the amount; linking adds an adjustment for the gap | **Leave unmatched**        |
| Orders, no charge      | **Leave unmatched** per reason: before your first statement, card lines missing, gift card, or none found   | Link it from its details   |
| Details don't add up   | An adjustment for the difference when it is at most 10% of the payment                                      | **Leave as one payment**   |
| Row in two files       | **Same purchase** (one copy counts)                                                                         | **Two purchases**          |
| Card statement         | A note that explains the likely cause, ready to edit                                                        | Your own note              |

**Suggestions from a file.** "Fill in categories from a file" downloads the
merchants without a category as CSV (`lib/suggestion-file.ts`) and loads the
filled-in list back, so many can be decided at once in a spreadsheet. Loaded
suggestions are kept in `Merged/CategorySuggestions.json` and win over the
ones worked out below. They categorize nothing until you save them; a
merchant that no longer needs one is left out, and the next rebuild drops it
from the file.

**Categories** (`lib/category-suggestions.ts`) use, in order: a merchant you
already categorized under another spelling; a word in the name that at least
three of your merchants share and 90% of them agree on; the type of store
printed in the card's details ("SHOE STORE"); and a built-in word list, the last
two translated to the closest category you use. When the evidence agrees
only on a broader category, that one is suggested. Stores that sell
everything (Amazon, PayPal, checks) get none. To measure a change to these
rules, use `suggest(name, except)`, which leaves one merchant out of the
evidence, and compare with the category you gave it; when written, 92% of
same-merchant, 100% of shared-word (12 cases), and 80% of word-list
suggestions gave the right category or a broader one.

**Personal categories** (`lib/people.ts`). Some category endings stand for a
person ("Eating Out / Sam"). An ending belongs to someone when it closes at
least two different categories and either is their first name or is used on at
least 5 records that say who, 90% of them theirs; so "Mom" can be learned. A
suggestion then uses the person's own version of the category when there is
one, and never somebody else's. Such merchants get a row per person, saved
with a person condition so that future imports follow.

## Transfers and linked accounts

Transfer interactions use only existing `relatedTransferId` relationships; this
view does not infer or persist a new match. A pair is deduplicated by its sorted
transaction IDs and appears once when either endpoint is in the selected scope.
Both sides are available in the drill-down even if a counterpart is outside the
selected dates/account. The UI marks out-of-period counterparts. If effective
amounts are no longer opposite, the direction is unclear, or the backlink is
inconsistent, it asks for review rather than presenting a movement total.

Linked pairs remain historical relationships even if a user changes a record's
classification. Activity exclusion follows the current transaction type, not
the mere existence of a relationship. The transfer panel explains that condition.

## Export and print

`financialReportCsv()` exports clearly labeled sections: the cash-flow summary
(income, spending with its gross and refund parts, savings, undecided credits,
investment transfers), months and days (income, spending, savings), spending
categories and merchants, income sources, credit types, and source-account
activity. Each row includes the selected UTC dates and source-account scope.
Rows in different sections are alternate breakdowns of the same population and
must not be summed together. Text cells are quoted and spreadsheet-formula
escaped; numeric negatives remain numeric. Transfers/review counts are not
added to the activity export as if they were money amounts.

The shared `downloadText()` helper creates the local browser download and
releases its object URL. No export is uploaded to another service. Transaction
exports remain separate from aggregate reports and use the explorer's explicit
scope/basis controls.

Print uses the current report presentation and browser Print / Save as PDF.
Navigation and action controls are hidden; the selected scope and explanatory
labels remain. Expand details or groups before printing if they should appear.
For every group and numeric row, including those not currently expanded, use the
aggregate CSV. Printing is not a second calculation implementation.

## Modules and tests

| Module                                           | Responsibility                                                                                   |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| `lib/financial-reports.ts`                       | Reporting grain, periods, filters, totals, breakdowns, review queues, transfer projections, CSV. |
| `lib/cash-flow.ts`                               | Income, spending, undecided, and investment classification; refund links.                        |
| `lib/card-statements.ts`                         | Payments, billing periods, running balance, statuses, estimates; `loadTransactions()`.           |
| `lib/duplicates.ts`                              | Duplicate rows across overlapping files.                                                         |
| `lib/statement-checks.ts`                        | The rule change that marks a statement as checked or undoes it.                                  |
| `lib/review-suggestions.ts`                      | Suggested answers for the Review page.                                                           |
| `lib/people.ts`                                  | Who records belong to, and which categories are personal.                                        |
| `lib/category-suggestions.ts`                    | Category suggestions from your own choices, store types, and a word list.                        |
| `lib/balance-check.ts`                           | Checking and savings against the bank's own balance.                                             |
| `lib/statement-coverage.ts`                      | Which statements are missing, by account.                                                        |
| `pages/ReportsPage.tsx`                          | API loading/empty/error states, date/account scope, overview composition, export/print actions.  |
| `pages/ReviewPage.tsx`                           | The Review page.                                                                                 |
| `components/reports/ActivityChart.tsx`           | Bounded trend chart, accessible exact-value table, period drill-downs.                           |
| `components/reports/BreakdownPanel.tsx`          | Bounded category/merchant/type groups with exact-value links and progressive disclosure.         |
| `components/reports/ReviewQueue.tsx`             | Counted exception queues and explanation of their reporting/source basis.                        |
| `components/reports/AccountActivity.tsx`         | Source-account table and existing transfer-pair inspection.                                      |
| `components/reports/ReportPanel.tsx`             | Shared section headings, boundaries, and layout.                                                 |
| `components/reports/reports.css`                 | Print-only presentation.                                                                         |
| `components/transactions/CardStatementPanel.tsx` | A statement's details in the transaction list.                                                   |
| `components/transactions/StatementCheck.tsx`     | Marking a statement as checked, editing its note, and undoing it.                                |

Keep new calculations in the pure modules, with tests. Reuse the shared
reporting grain and navigation contract rather than reproducing financial
filtering inside JSX.

Tests live in `packages/web/__tests__/`:

- `lib/financial-reports.test.ts`: complete and incomplete parents, hidden
  parent flags, effective edits, UTC and custom boundaries, source-account
  attribution, transfer deduplication and changed or out-of-period
  counterparts, and CSV safety;
- `lib/cash-flow.test.ts`: classification and refund links;
- `lib/card-statements.test.ts`: payments, billing periods, statuses, the
  running balance, estimates, duplicate rows, and statement checks;
- `lib/review-suggestions.test.ts`: suggestions, the rules they save and
  undo, manual links, missing statements, renaming a category, and the bank
  balance check;
- `pages/ReportsPage.test.tsx`: the initial period, exact URL drill-downs,
  daily and monthly charts, exports, print, and loading, error, and empty
  states;
- `pages/ReviewPage.test.tsx`: the Review page and marking a statement as
  checked.

A browser review should also check 320 px and desktop layouts, keyboard
operation, chart and table readability, the print layout, and the actual
result counts after following each drill-down.

## Foreign currency

All reporting is in USD, as the institution converted it. When the statement
also gives the original amount (detailed Amex exports do), it is kept as
`foreign` and shown with the transaction, next to the rate it implies, and in
the transaction export. It never enters a total.

**Planned:** statements that are themselves in another currency. The import should
look up the rate for the transaction date from a public exchange-rate service
(only the currency pair and date are sent) and ask the user to confirm it. The
original amount, currency, rate, and rate source stay visible in the
transaction details so every USD value can be explained. This needs new
persisted fields, which is a schema change.
