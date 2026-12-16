# Edits and rules

Imported values never change. Every correction is saved as a rule in
`Merged/LatestMergedEdits.json` and replayed over the imported baseline. A
"one-off" edit is simply a rule whose condition is a list of exact
transaction IDs. Accepted changes save immediately, and previews save nothing.

## What a rule is

- **Conditions** (all must match; several values inside one condition are
  alternatives): all or no transactions, exact transaction IDs, imported
  merchant name, normalized name, any or all name words, account IDs,
  transaction types, who a record belongs to
  ([people](domain-rules.md#people)), and an amount range. An amount range has non-negative
  bounds and tests the imported amount; it matches outgoing amounts when it
  says so, and incoming amounts otherwise.
- **Changes** to any of: amount, date, type (reason), merchant name,
  category, note, and **Mark for review**. A review mark is a personal
  reminder and doesn't affect totals. In the editor each field can be left
  alone, set, or **restored to the imported value**. Restoring is an explicit
  marker that cancels earlier rules for that field. A new rule must set a
  non-empty value; an older saved rule may keep an empty one, which Rule
  Studio shows as "clear value".
- A **statement check** (`statementCheck: { difference, note }`) records that
  you looked at a card statement that doesn't add up and accept its
  difference. It is saved on the statement's last line from the Review page
  or the statement's details panel. Rule Studio shows it but doesn't edit it.
  See [Checked statements](financial-reports.md#checked-statements).

- **Decisions** set by one click on the Review page or in a transaction's
  details; Rule Studio shows them without editing them:

  | Field           | Meaning                                                                                      |
  | --------------- | -------------------------------------------------------------------------------------------- |
  | `link`          | The charge an order belongs to, or a transfer's other side; `null` keeps the record unlinked |
  | `adjustDetails` | Add an adjustment so the charge's order details add up, whatever the gap                     |
  | `notDuplicate`  | This row and the similar one in another file are two purchases: count both                   |
  | `reviewed`      | Accept the record as it is: it leaves the review lists. Totals don't change                  |

The exact request format is in [api.md](api.md#post-apitransaction-edits).

## How replay works

- Rules run after relationship matching, in saved order. A later rule wins
  per field.
- Conditions are tested against **imported** values (name words come from
  the imported normalized name), never against values an earlier rule
  produced. This applies on create, edit, delete, quick
  correction, and rebuild, so a rule can't stop matching itself by changing
  the field it tests.
- `link` and `adjustDetails` are the exception to "after matching": they
  decide the matching itself, so saving or removing one parses and matches
  the statements again (about two seconds), and they must name exact records.
  Links you made come first and automatic matching handles the rest. A link
  that can't exist is refused; one whose record is gone is ignored. See
  [domain-rules.md](domain-rules.md#relationship-matching).
- Corrected amount, date, and type drive every total. A date correction moves
  the record to another period.
- **Deleting** a rule replays the remaining rules, so an earlier rule may take
  effect again. Restoring an imported value is a separate correction, not
  "undo".
- Sorting the Rules list never changes execution order. Editing keeps a rule's
  ID and position. Duplicating appends a new rule at the end.

## Everyday edits in the website

- **Set category** (the selection panel, the row menu, or Alt+T) opens a short
  dialog: type or pick a category and apply it either to **everything from
  this merchant**, which saves a normalized-name rule that also covers future
  imports, or only to the selected records, which saves an exact-ID rule. It
  saves without a preview and offers **Undo**, which deletes that rule.
  **More options…** opens the full rule editor with preview.
- **Mark for review** on one record replaces that record's earlier
  flag-only rule (keeping its ID) rather than adding another, so toggling
  never piles up rules.
- Note, other fields, and bulk changes use the full editor with a preview.
  `TransactionEditWorkflow` is that single flow for one record, a selection,
  or all filtered records. Targets are picked by merchant, date, account, and
  amount instead of opaque IDs. When the selected records disagree on a
  field, the editor starts it empty instead of proposing one record's value
  (the type starts at the first record's type). **Back to editing** keeps the
  draft, and **Cancel** saves nothing.
- Transaction details show current and imported values, related records, the
  statement source (path, format, row, institution reference), and the
  correction chain: which rule controls which field, and which rules were
  overridden. Missing rules or targets are shown as unavailable, never
  guessed.

## Saving safely

The website saves every change through rule management,
`POST /api/transaction-edits/manage`, with
`{ preview, changes: [{ previous, next }], expectedRevision }`. `previous` is
null to create, and `next` is null to delete; a replacement keeps the rule ID.
(`POST /api/transaction-edits` still appends up to 100 rules for API
clients.) The server runs one change at a time, previews and rebuilds
included, and:

1. validates the whole batch, checks `previous` against saved rules, and
   rejects new exact-ID targets that don't exist;
2. when the request carries `expectedRevision` (every previewed save does),
   refuses to commit if transactions or rules changed since the preview, and
   refuses a snapshot with corrections but incomplete rule history;
3. replays everything on a copy, recalculates order completeness, writes each
   JSON file atomically (restoring both if either write fails), and then
   swaps the copy into memory.

The previous edits file gets a timestamped backup. There is no per-rule
history. The quick edits save without a preview and rely on the `previous`
check alone: **Set category** with its Undo, a single record's review mark,
marking a statement as checked with its **Undo check**, and the one-click
answers on the Review page and links in a transaction's details, each with
**Undo**. Every other
change, including any delete in Rule Studio, needs a preview and a
confirmation. A save rejected as stale (409) fetches a fresh preview before
it can be saved again.

## Rule Studio

Rule Studio (`/rules`) is a compact table with search, filters, impact
sorting, bulk edit and delete (up to 1,000), JSON export, and
`/rules?rule=<id>` for a rule's details and matched records. Its labels come
from `lib/rule-effects.ts`, which derives them from each transaction's
`appliedEditIdsDescending` and never changes any data:

| Term                   | Meaning                                                            |
| ---------------------- | ------------------------------------------------------------------ |
| Recorded matches       | Records whose applied-rule list contains this rule                 |
| Latest field writes    | Records where this rule is the newest writer of at least one field |
| Overridden fields      | Records where a later rule rewrites one of this rule's fields      |
| Unavailable references | Exact IDs in the rule that no longer exist. No money is missing    |

A match is not proof that a value changed, and match counts include order
parents, so they are not money totals. Each rule's **purpose** is derived,
not stored: a rule with a no-match condition is **Inactive**; otherwise a rule
with exact IDs is a **Correction** and the rest are **Automations**.

**Create rule** can start from a template (`lib/rule-templates.ts`): categorize
a merchant, count a merchant's credits against spending, treat transfers with a
name as investments, or use a person's category at a merchant. A template only
fills in the editor; what is saved is an ordinary rule.

**Rename a category…** (`lib/category-rename.ts`) changes a category in every
rule that sets it, after the usual preview. Choose one category, which takes
everything under it along, or a name used in several ("Mum" in both
"Clothing / Mum" and "Medical / Mum"). Rules keep their conditions, IDs, and
order. Loaded category suggestions are renamed too. Renaming to a category you
already use merges the two, which can't be told apart again afterwards. Categories that
come from a statement aren't in any rule, so they aren't offered.

## Rule health

`lib/rule-diagnostics.ts` (derived, never stored) walks the same chains once.
For each rule it counts matches, the records where it writes the winning
value of a field ("wins"), and which later rules replace its values and which
earlier ones it replaces. A rule can have these issues, each a card at the
top of the studio that filters the table:

| Issue                  | Meaning                                                                     | Fix offered                          |
| ---------------------- | --------------------------------------------------------------------------- | ------------------------------------ |
| No matches             | Matches no record (an automation may still match future imports)            | Delete                               |
| Overridden             | Matches records, but later rules replace every value it sets on all of them | Delete, or **Make this rule win**    |
| Duplicate              | Same conditions and changes as an earlier rule                              | Delete this copy                     |
| Unavailable references | Exact IDs not in the loaded history                                         | Remove them (or delete if none left) |
| Category conflict      | A merchant's records get different winning categories from different rules  | **Use for all**, or keep it          |

The Category conflict card counts merchants; the others count rules. A rule
with none of these is "working as expected".

- Deleting no-match or overridden rules changes no value, because no winning
  value comes from them. Deleting a duplicate can change values when another
  rule runs between the two copies.
- Choosing an issue card also offers one fix for every rule it lists, through
  one preview: **Delete N rules** (no matches, overridden, duplicate) or
  **Remove unavailable references**.
- **Make this rule win** is offered whenever a later rule replaces one of this
  rule's values. It deletes the rule and appends an identical one with a new
  ID, so it runs last. It is disabled while the rule has unavailable
  references, because new exact-ID targets must exist.
- **Use for all** appends a normalized-name rule for the merchant (imported
  normalized name), which also covers future imports; the older rules'
  category values are then overridden.

Conflicts can be intended, so nothing is changed automatically. Every fix
goes through the same preview and confirmation as any rule change.

## Targets after an ID change

After a rebuild changes transaction IDs, an exact-ID rule is retargeted only
when exactly one equivalent record exists in both the old and the new graph.
Equivalent means the same account, imported type, amount to the cent, name,
and order fields, and the same date (or, failing that, the same calendar day).
Otherwise the reference stays as it was and is reported as unavailable.

## Adding an editable field

The core effective-value logic, rule replay, the server Zod schema, and the
editor UI must all change together (the files are listed in
[development.md](development.md#common-changes)). Test create, update,
delete, narrowing scopes, precedence, missing targets, parent completeness,
concurrent requests, a failed save, and reload.
