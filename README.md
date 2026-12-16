# MoneyInMotion

MoneyInMotion (MiM) is a personal-finance app for one person. You download
statement exports from banks, cards, PayPal, Amazon, and Etsy. MiM imports
them, connects related records into one history, lets you correct anything,
and shows where the money went. It runs on your own computer and you use it
in a browser.

## Goals

These goals decide what gets built and how. The behavior docs under
[docs/](docs/) describe how the current code meets them.

**Who and where**

- **One user:** the project owner. There is no onboarding, multi-user support,
  or login, and none is planned.
- **Your own computer, Windows first.** `run.bat` is the primary way to run
  it, and `run.sh` covers Linux and macOS. A Linux VM is an optional
  deployment ([docs/deployment.md](docs/deployment.md)).
- **Private.** Financial data stays on the machine. No machine learning, and
  no cloud service ever receives transactions. Categorization, matching, and
  insights use deterministic rules and heuristics. Asking a public service
  for a currency's exchange rate on a date is fine, because it reveals
  nothing about your finances.

**Data**

- **The app owns its data folder.** Only MiM writes `Merged/` and `staging/`.
  You manage the inputs: drop new statement files into
  `Statements/<account>/` (or delete some) in Explorer, then choose
  **Rebuild**. Uploading in the browser does exactly the same thing, adding
  files to those folders, so it is just a convenient way to copy many files
  at once.
- **Source files are never modified.** MiM never edits a statement. Every
  correction is a separate edit layered on top.
- **Every correction can be changed or removed.** Removing one replays the
  rest, and everything can be rebuilt from the statements plus the saved edits.
- **One folder per account:** `Statements/<account>/AccountConfig.json`,
  which keeps the account mapping explicit and simple.
- **Every number is traceable.** A total leads to the transactions behind it,
  and each transaction leads to its statement file, row, and corrections.
- **Nothing fails silently.** A bad file or invalid config is reported, and
  the last good state is kept.

**Meaning**

- **Line items give the timing; payments check them.** You can analyze any
  period, from a few days to years.
  - Spending is counted from the most detailed records on their own dates:
    card statement lines, and Amazon or Etsy order lines under a card line
    (receipts may add another level later).
  - A payment from a bank account to a card checks that the card's lines are
    complete. Statements are reconciled with a running balance, as the card
    issuer does, so refunds that reduce an autopay and lines in a
    neighbouring period aren't errors.
  - Any level may be missing. Where a card's lines are missing, its payment
    is spread evenly over the billing period as estimated spending. A lasting
    difference is flagged for review.
  - Transfers between accounts are not income or spending. Duplicate
    statement rows, including the same row in two overlapping files with
    different text, count once.
- **One place to review.** After an import, the Review page lists everything
  MiM couldn't settle: statements that don't add up, rows found in two files,
  unclear credits, unmatched orders, files it didn't import, and rule problems.
- **Income, spending, savings.** The Overview reports earned **Income**,
  **Spending** with refunds and discounts subtracted from the purchases they
  offset, and the difference as **Savings / deficit**. A refund is linked to
  the charge it reverses and counted on that charge's date, even months
  later. When it isn't clear whether a credit is income, MiM
  asks you to decide rather than guessing. Money you move to or from
  investments you don't import (an **Investment transfer**) is shown on its
  own, as neither income nor spending. See
  [docs/financial-reports.md](docs/financial-reports.md).
- **USD, with the original amount kept.** Amounts are USD, as the institution
  converted them. When a statement says what was charged in another currency,
  that amount and the rate it implies stay visible. Statements that are
  themselves in another currency aren't supported yet; the goal is to look up
  the rate for the date from an online service and let you confirm it.

**Engineering**

- **Keep it simple:** one Node.js process, JSON files on disk, no database or
  background services, until a measured need says otherwise.
- **One data format, no compatibility layers.** MiM began as a port of the
  C# MoneyAI app. That app's data was checked against the C# results and
  converted once; MiM now reads only its own format and reports anything else
  as an error.

## Quick start

You need Node.js 24 or newer and Git. Backup and restore also need Python
3.9+, using only its standard library.

```bat
git clone https://github.com/sytelus/MoneyInMotion.git
cd MoneyInMotion
run.bat
```

On Linux or macOS, use `./run.sh` instead. The first run installs
dependencies and builds; later runs rebuild only when the source changed.
Open the URL the server prints (`http://127.0.0.1:3001` by default).

For development with hot reload, use `run.bat dev` (or `./run.sh dev`) and
open `http://localhost:5173`.

## Configuration and data

`~/.moneyinmotion/config.json` (on Windows, `%USERPROFILE%\.moneyinmotion\config.json`)
is the only application setting source. It is created on first start, and
changes take effect after a restart.

```json
{
  "dataRoot": "E:/data/mim_root",
  "username": "you",
  "port": 3001,
  "host": "127.0.0.1"
}
```

| Key        | Default                             | Meaning                                              |
| ---------- | ----------------------------------- | ---------------------------------------------------- |
| `dataRoot` | `~/mim_root`                        | Folder that holds one folder per username            |
| `username` | Your OS user name, made folder-safe | The data folder this server uses                     |
| `port`     | `3001`                              | Port to listen on                                    |
| `host`     | `127.0.0.1` (this computer only)    | Address to listen on; see [SECURITY.md](SECURITY.md) |

**Settings** edits the first three. `host` is changed only in the file.

JSON treats a backslash as an escape character. Write Windows paths with
forward slashes or doubled backslashes (`"E:\\data\\mim_root"`). The app
reports this mistake if it can't read the file.

All data lives under `<dataRoot>/<username>/`:

```text
Statements/<account>/AccountConfig.json   one top-level folder per account
Statements/<account>/**/*.csv|json|iif    statement exports (never modified)
Merged/LatestMerged.json                  rebuilt transaction snapshot
Merged/LatestMergedEdits.json             your corrections and rules (precious)
staging/<batch>/                          upload receipts and copies
```

See [docs/data-and-imports.md](docs/data-and-imports.md) for the full
contract, and [docs/backup-and-restore.md](docs/backup-and-restore.md) for
ZIP backups from Settings.

## Using it

1. **Accounts:** create one account per statement source. The account folder
   name is what MiM expects in uploads. A statement folder that lost its
   `AccountConfig.json` is listed so you can configure it again.
2. **Imports:** pick a folder that holds one subfolder per account. MiM checks
   folder names before sending anything, stores only new content (deduplicated
   by SHA-256), rebuilds, and reports exactly what happened to each file. Its
   other tabs show which statements are missing, the statement folders on disk, the transactions imported
   from each file, and past uploads.
   You can undo an upload, remove any stored file, and put it back. **Rebuild transactions** rereads
   everything after you add or delete files directly. Files with an unusual type
   are checked for transactions you don't have, and can be imported as they are.
3. **Overview:** income, spending and savings, by category, merchant and person, for a period (the latest month
   with data by default, or any month, the latest year, all dates, or custom
   dates), with every figure linking to its transactions.
4. **Transactions:** search, filter, and inspect records. Correct one, several,
   or all filtered records, or turn a correction into a reusable rule.
5. **Review:** what needs a look after an import, whether your checking and
   savings agree with the bank's own balance, and suggested answers you
   can accept in a click or two: categories, refunds, order links, small
   adjustments. Suggestions come from fixed rules and your own past choices,
   and every answer can be undone.
6. **Rule Studio:** write (from scratch or a template), find, inspect, bulk-edit, or delete rules, see
   which records each one affects, rename a category everywhere, and fix rules that do nothing, repeat
   another, point at missing records, or disagree about a category.
7. **Settings:** configuration, rebuild, full backup, and restore.

With no data yet, the Transactions page leads to a **Welcome** page
(`/welcome`) with the first steps. Every view keeps its state in the URL, so
Back, reload, and bookmarks return to the same view.

## Commands

| Command                                       | Purpose                                                  |
| --------------------------------------------- | -------------------------------------------------------- |
| `run.bat` / `./run.sh`                        | Install if needed, rebuild if stale, start production    |
| `run.bat dev` / `./run.sh dev`                | API plus Vite website with hot reload                    |
| `npm test`                                    | Unit and integration tests (Vitest)                      |
| `npm run test:e2e`                            | Build, then the Playwright journey on synthetic data     |
| `npm run typecheck` / `lint` / `format:check` | Static checks (`npm run format` fixes formatting)        |
| `./install.sh`                                | Linux VM install: build, then prune development packages |

[docs/development.md](docs/development.md) lists every command and what the
launcher does.

## Repository layout

```text
packages/core/    Domain model, matching, aggregation, rules, serialization
packages/server/  Express API, parsers, filesystem storage, uploads, rebuilds, backups
packages/web/     React website
scripts/          run.mjs launcher, backup ZIP helper, smoke test, clean
e2e/              Playwright browser journey
deploy/           Optional systemd unit for a Linux VM
docs/             How the system works (see below)
```

The [code map](docs/architecture.md#code-map) goes one level deeper.

## Documentation

- [Architecture](docs/architecture.md): packages, code map, runtime, persistence, limits
- [Data and imports](docs/data-and-imports.md): storage layout, accounts, uploads, rebuilds, parsers
- [Domain rules](docs/domain-rules.md): parsing, matching, and aggregation invariants
- [Edits and rules](docs/edits-and-rules.md): how corrections work and are explained
- [Financial reports](docs/financial-reports.md): Overview calculations and exports
- [Backup and restore](docs/backup-and-restore.md)
- [Development](docs/development.md): setup, commands, tests, common changes
- [UX guidelines](docs/ux-guidelines.md): how the interface should behave
- [HTTP API](docs/api.md) and [optional VM deployment](docs/deployment.md)
- [TODO](todo.md) and [Security](SECURITY.md)
