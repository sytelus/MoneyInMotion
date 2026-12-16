# Data and imports

## Storage layout

`dataRoot` in `~/.moneyinmotion/config.json` is the parent of username
folders (default `~/mim_root`; the username defaults to the OS user). One
server process serves one username.

```text
<dataRoot>/<username>/
├── Statements/
│   ├── Amex/
│   │   ├── AccountConfig.json
│   │   ├── 2025.csv
│   │   └── archive/2024.csv
│   └── Amazon-Orders/
│       ├── AccountConfig.json
│       └── orders.csv
├── staging/<batch-id>/{files/…, manifest.json}
└── Merged/
    ├── LatestMerged.json          rebuildable snapshot
    ├── LatestMergedEdits.json     corrections and rules: the precious file
    ├── CategorySuggestions.json   loaded category suggestions, until used
    └── LatestMergedEdits.<UTC yyyyMMddHHmmssffff>.json   earlier edits files
```

All JSON writes use a shared atomic write (temporary file, then rename; the
rename retries briefly on Windows lock errors). Saving rules keeps the
previous edits file under a timestamped name, only when its content changed.

## Accounts

An account is exactly one top-level folder `Statements/<folder>/` that
contains `AccountConfig.json`. Subfolders may hold statements, scanned
recursively unless `scanSubFolders` is false. A nested `AccountConfig.json` is
ignored and never defines another account. The config holds:

- a stable **account ID** (letters, digits, `.`, `_`, `-`; no `..`, no
  trailing dot, no device name such as `CON`). It is part of every
  transaction ID, so it is locked once files or transactions exist. Adding
  an account creates `Statements/<id>/`, and changing the ID while that is
  still allowed renames the folder;
- a display title, institution (which chooses the parser), and account type;
- whether order lines require a parent charge. The Accounts page sets this
  for order history (which also needs at least one matching tag); a
  hand-written config defaults to false;
- matching name tags for transfers and parent charges; and
- case-insensitive file filters, default `["*.csv"]`. A filter is `*`,
  `*.<ending>`, or an exact filename; anything else, such as `2024*.csv`, is
  treated as an exact name and matches nothing. `scanSubFolders` defaults to
  true.

Account IDs and folder names must each be unique ignoring case. Config
symlinks and duplicates fail discovery visibly. Fields are camelCase; a
PascalCase field, as the old C# app wrote, is reported as an error.

**Lifecycle in the Accounts page:**

- **Add**, or **Duplicate**, which opens an unsaved copy with a blank ID and
  never saves on its own.
- **Edit** → **Save and rebuild**: saves the config, then rebuilds. If the
  rebuild fails, the settings stay saved and the previous snapshot stays live.
- **Remove account**: deletes only `AccountConfig.json`, and the folder only
  if it is empty. Statements are never deleted. The next rebuild drops the
  account's transactions; its rules remain, with unavailable targets.
- **Configure account** for a folder that has statements but no config, such
  as one just removed: the original account ID is recovered from the current
  snapshot when it is unambiguous, and no other ID is accepted. If none is
  found, you supply the settings. If several are found, MiM refuses: restore
  the original `AccountConfig.json` from a backup. MiM never guesses.

## Uploading a folder

The browser can't hand the server a local path, so the Imports page uploads
file bytes with their relative paths. The selection may include one wrapper
folder (`MyStatements/Amex/…`), which is stripped when it isn't itself an
account folder. Account folders match case-insensitively.

**Preflight** (in the browser, `lib/import-preflight.ts`, then repeated on the
server):

1. Every path must sit under a configured account folder. One misspelled
   folder blocks the whole upload and **no bytes are sent**.
2. Config files, files outside the account's filters, and subfolders the
   account doesn't scan are listed as excluded and are not sent.
3. Limits: 200 files, 20 MiB per file, 100 MiB per request. Split larger
   selections.

The server also rejects absolute, duplicate, empty, `..`, or control-character
paths, names Windows would store differently (reserved characters such as
`:`, device names such as `CON`, a trailing dot or space), and symlinked or
non-directory destination parents, before creating a batch.

**Staging and promotion:** every accepted file is copied to
`staging/<batch>/files`. The manifest records each file's path, account, size,
SHA-256, decision (promoted, duplicate, or rejected), destination, the file
it duplicates, and a message, plus one `stagedAt` time for the batch. A file
whose SHA-256 matches a file the account already reads (within its filters
and subfolder setting), or another file in the same upload, is a duplicate
and is not promoted, whatever its name. New files keep their relative path. A name
collision with different content becomes `name (1).ext`, so existing files
are never overwritten. Deduplication is per account, so the same bytes in two
accounts are kept for both.

**Result:** the response separates file handling (received, new, duplicate,
rejected) from the rebuild (previous and new record counts, failed sources,
rules processed, unavailable rule targets). Record counts include order
parents and children, so they are not spending totals. **Import history**
lists retained manifests, and each receipt can be downloaded as JSON.

**Take statements out, and put them back**
(`services/statement-removal-service.ts`). It makes no difference whether a
file was uploaded or copied in by hand:

- **Undo this upload** in Import history takes out every file an upload stored.
- **Remove file…** in the Statement explorer takes out any one stored file. The
  app first copies it to `staging/<batch>/files` and adds a receipt.
- **Put back** in Import history returns the same bytes to the same place.

Each one rebuilds, so the transactions leave and return with their files, and
corrections that name them apply again when they return. If the rebuild fails,
every file goes back to where it was. `undoneAt` in the manifest means the
batch is currently taken out; `source` is `removal` for a file removed in the
explorer. A file stays in place, with the reason shown, when it was changed
since the upload, its staging copy is missing or damaged, or a later upload
contained the same file. **Put back** never replaces a file that is there.
Deleting a file in your file manager and choosing **Rebuild** works too, but
then the app has no copy to put back.

## Rebuild

Every upload is followed by a full, deterministic rebuild over all
discoverable statements:

1. Choose the institution parser, falling back to the generic parser.
2. Parse rows, attaching account and import metadata. Files are read in
   sorted path order, those recognized by their contents last. Identical rows
   within one file are kept, because they are separate purchases. A row in a
   later, overlapping file is merged into the first copy when its content is
   already known (so a later file with more identical copies than the earlier
   one loses the extras), or when the institution's reference says it is the
   same row ([domain-rules.md](domain-rules.md#the-same-row-in-two-files)).
3. Match relationships (orders to charges, transfers) and synthesize small
   adjustment children ([domain-rules.md](domain-rules.md)).
4. Replay the saved rules, moving exact-ID targets whose transactions got new
   IDs ([edits-and-rules.md](edits-and-rules.md#targets-after-an-id-change)).
5. Commit both JSON files only if everything succeeded.

If any file fails, the previous snapshot stays live and the response names
every failing path. That includes a file that matches the account's filters
but holds no statement a parser reads, and a JSON or IIF file in an account
whose parser reads only CSV. If matching or replay fails
(for example, two order records for one line item), the request fails with
that error and nothing is committed. Promotion never overwrites a file, so
uploading a
corrected export does not remove the bad one. Fix or move the bad file on
disk, then use **Rebuild transactions** (Imports or Settings). The same
button rebuilds after statements are copied in directly or a data folder is
restored.

## Supported sources

The parser is chosen by the account's institution name, compared ignoring
case and punctuation, and its account type (`getStatementParser()` in
`parsers/statement/index.ts`):

| Source             | Chosen when                                        | Inputs     | Specialized behavior                                                                                                                                                 |
| ------------------ | -------------------------------------------------- | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| American Express   | `Amex` or `American Express`                       | CSV        | Three layouts (below)                                                                                                                                                |
| Barclaycard        | `Barclaycard` or `Barclay Bank`                    | CSV        | Banner lines before the header                                                                                                                                       |
| PayPal             | `PayPal` and type E-Payment                        | CSV or IIF | Statement date (time kept as an attribute); skips holds, authorizations, and denied, cancelled, failed, removed, placed, and "Update to…" rows; IIF `TRNS` rows only |
| Amazon orders      | `Amazon` and type Order History                    | CSV        | Shipment date; skips planned shipments; one order record per order and shipment, with its lines; matched to card charges                                             |
| Etsy buyer history | `Etsy` and type Order History                      | JSON       | Receipt and item reconciliation; item amount is price × quantity                                                                                                     |
| Generic bank/card  | Anything else, or the right name with another type | CSV only   | Known header names (below); debit/credit conversion                                                                                                                  |

**Formats.** A `.csv`, `.json`, or `.iif` ending is trusted. Any other file
that the account's filters include is recognized by its contents
(`parsers/file-format/detect.ts`), as UTF-8 or the Windows encoding older bank
exports use. PDF, Excel, OFX/QFX/QBO, QIF, and web pages are refused by name.
OFX, QFX, and QBO files next to the statements are still worth keeping: the
balance they state is used to
[check the history](financial-reports.md#your-banks-balance).

**American Express** exports come in three layouts, told apart row by row. A
purchase reads the same from each:

- simple: no header; date, reference, amount, description, other info;
- detailed: no header; 16 or 17 columns with the weekday after the date,
  cardmember, merchant, and address. Amounts have the opposite sign. A row
  whose date, amount, or reference isn't where it should be fails the rebuild;
- with a header, as Amex exports now: Date, Description, Amount, and optional
  columns such as Reference and Category, also with the opposite sign. This one
  is written from the known column names and hasn't been tried on a real file yet, so
  check the amounts after the first import.

Besides the amounts, the detailed and current layouts give the cardholder,
merchant, address, phone, the amount in the original currency (`foreign`), and
notes such as a flight's route or the type of store. Any CSV can name
the person in a "Card Member", "Cardmember", "Cardholder", or "Cardholder
Name" column.

**Amazon** has separate reports for orders, items, refunds, and returns; they can
share one account folder or have one each. Every completed refund becomes a
record of its own, for the amount including tax, that matches the credit on a
card ([matching](domain-rules.md#relationship-matching)). The returns report
says only what was sent back, not how much came back, so it adds no records. A
report that says "No data found for this time period" is empty, not an error.

The generic parser reads these headers, ignoring case: `date`, `trans date`
or `transaction date`; `post date`; `description`, `title` or `payee`;
`amount`; `debit` (negated) and `credit`; `type`; `reference`; `category`;
`chkref`; `account`; and `balance`, the running balance, which is kept only for
the balance check. Any other column is kept as a provider attribute. Without a `type` column it infers the type from the
name (fee, ATM, loan, interest, points credit, refund or return) or a check
number. A `type` value must be one it knows (sale, payment, adjustment,
return, fee, cash advance, or a number), or the rebuild fails. The
specialized parsers read any file their filters match as their own format,
whatever its extension.

Excel files must be exported to CSV first. A date with a two-digit year
means 1950 to 2049. Parsing is strict: duplicate or
ambiguous columns, non-empty overflow cells, numbers with trailing text, and
impossible dates fail the rebuild instead of being silently truncated. One
narrow recovery exists for legacy rows whose unquoted final amount contains a
thousands separator. Add a sanitized fixture before changing any parser.

## Missing statements

The **Missing statements** tab (`lib/statement-coverage.ts` in the website)
lists the date ranges to download, largest estimated spending first, and a
month-by-month grid for each bank and card account. A gap is:

- for a card, a payment whose billing period has no lines (consecutive
  periods are joined), or lines that add up to less than was paid; and
- for a bank account, or a card with at least 5 records in a typical month, a
  whole month without a single record between its first and last one. Nothing
  stands in for that spending ("Not counted"), because no payment shows how
  much it was.

Nothing after an account's last record is listed, only that nothing newer is
imported. Order history and PayPal have no regular statements to miss.

## What the stored evidence can and cannot prove

The Imports page shows a **Statement explorer** (live folder tree with counts
and parse eligibility), **Imported transactions by file**, and **Upload
history**. Keep these distinctions in mind:

| Shown                         | Comes from                                 | Means                                               |
| ----------------------------- | ------------------------------------------ | --------------------------------------------------- |
| Source file, format, row      | `ImportInfo` on current records            | Current provenance, not an import journal           |
| Transaction-date coverage     | Earliest and latest record date per source | Record coverage, not the statement's billing period |
| File created/modified         | `ImportInfo.createDate/updateDate`         | Filesystem times; copying a file changes them       |
| Upload time, SHA-256, outcome | Staging manifest                           | That browser upload only; copied-in files have none |
| `ImportInfo.contentHash`      | Derived from the path                      | **Not** a content checksum                          |

A file that the folder's `fileFilters` leave out is `ignored` when it is a
sync or system file, another format of a file that is imported (same name,
different extension, such as `Export 2014.QFX` next to `Export 2014.CSV`), or
a known export or document type (OFX, QFX, QBO, QIF, PDF, XLS, DOC, TXT,
HTML, XML, images, ZIP and similar). A `.csv`, `.json`, or `.iif` file
outside the filters is `ignored` too. Anything else is `unrecognized`: it may be a statement with an unusual name.
This status uses names only. Symbolic links are shown as `symlink` and never
read by a rebuild.

**Skipped files** (`services/skipped-files-service.ts`). The Imports page reads
each unrecognized file, without saving anything, and says how many of its rows
aren't in the history yet, with their dates and sums, or why it can't be read.
**Import this file** adds the file's exact name to the account's filters and
rebuilds; the file is neither changed nor renamed, and a failed rebuild
restores the settings. A file without new rows is still offered when it adds
[details](domain-rules.md#the-same-row-in-two-files) to rows already imported.
Files that add nothing are listed
separately, and the Review page mentions only files with new rows.

First-import times and past rebuild outcomes were never recorded, and the UI
says so rather than inventing them. The statement explorer lists at most
20,000 entries and 40 folder levels, and says so when it is truncated.
Staging batches are never expired automatically.
