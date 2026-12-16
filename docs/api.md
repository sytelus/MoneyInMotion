# HTTP API

Production API routes and the website share an origin. All endpoints are below
`/api`. JSON requests use `Content-Type: application/json`; the folder upload is
multipart form data. There is currently no authentication, so network access to
these endpoints must be restricted by deployment controls.

UI code should turn transport errors into plain guidance, preflight before
submitting, and report partial outcomes honestly (see
[UX guidelines](ux-guidelines.md)).

Errors use an HTTP error status and normally return:

```json
{
  "error": "Human-readable explanation",
  "status": 400
}
```

Invalid request fields return 400 with each failing field named
(`values.note: ...`). JSON bodies are limited to 2 MB (413 above that), and
malformed JSON returns 400 without echoing the payload. A saved file the server cannot read (the config,
`LatestMerged.json`, `LatestMergedEdits.json`, or an `AccountConfig.json`)
returns 422 naming the file. Other unexpected production errors do not expose
internal exception details.
Unknown `/api` routes return the same JSON shape with status 404; they never
fall through to the website's HTML shell.

Every response carries Helmet's default security headers (including a Content
Security Policy), and API responses use `Cache-Control: no-store`. Requests
other than GET, HEAD, and OPTIONS from a browser must have a matching `Origin`
host/port when supplied (an unparsable or non-http(s) `Origin` is rejected) and
must not carry cross-site or same-site `Sec-Fetch-Site` values; violations
return 403 before body parsing.
Proxies must preserve the public `Host`. CLI clients without browser-origin
headers still work; these checks do not replace deployment authentication.

## Health

### `GET /api/health`

Returns `status`, `environment`, `timestamp`, and `uptimeSeconds`. Use it for
liveness checks; it does not read any financial files.

## Configuration

### `GET /api/config`

Returns persisted values and derived paths together with `active*` startup
values. `restartRequired` is true when the saved port, host, root, or username
differs from the running process.

### `PUT /api/config`

Accepts one or more of:

```json
{
  "dataRoot": "/srv/moneyinmotion",
  "username": "alex",
  "port": 3001,
  "host": "127.0.0.1"
}
```

`dataRoot` must be absolute and free of parent segments; `username` is one safe
path segment; port is 1–65535; `host` (default `127.0.0.1`, this machine only)
is an IP address or hostname to listen on. The update is persisted for the next restart and
does not rebind a running repository or listener.

## Backups and restore

The [backup guide](backup-and-restore.md) defines archive contents, trust, limits,
same-location restore, and recovery. These routes require Python 3.9+ on the
server and are as sensitive as all other data/configuration endpoints.

| Endpoint                             | Request                                                                 | Result                                                                                                                                                                                                              |
| ------------------------------------ | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/backups`                   | None                                                                    | Server home directory, active username/data destination, default filename pattern, archive size limit, matching ZIPs sorted newest filename first, and `dataChangedAt` (when the history or rules were last saved). |
| `POST /api/backups`                  | Empty JSON object                                                       | 201 with archive name/path, compressed size, creation time, file count and expanded bytes. Creates a new immutable ZIP; no rebuild.                                                                                 |
| `GET /api/backups/download/:name`    | Listed basename                                                         | Attachment download; only matching regular files directly in the server home. A name that isn't a backup filename returns 400; a missing file 404.                                                                  |
| `POST /api/backups/preview`          | `{ "name": "<listed-backup>.zip" }`                                     | Validates and privately stages the saved ZIP. Returns token, expiry, archive summary, exact destination and port restart requirement. No replacement.                                                               |
| `POST /api/backups/preview-upload`   | Multipart field `archive`, one ZIP                                      | Same preview response. Disk-backed temporary upload; 2 GiB maximum; no additional form fields.                                                                                                                      |
| `DELETE /api/backups/preview/:token` | None                                                                    | Discards the matching private preview and returns `{ "cancelled": true }`; a token that doesn't match changes nothing.                                                                                              |
| `POST /api/backups/restore`          | `{ "token": "<preview-uuid>", "confirmUsername": "<active-username>" }` | Replaces the whole active data tree/config; returns `restored`, summary, `recoveryDirectory`, and `restartRequired`.                                                                                                |

Only one preview is retained per process; it expires after 15 minutes. Restore
rechecks the token, exact username, destination and current file/config revision.
These return 409: a stale or replaced preview, data changed since the preview,
missing Python, saved settings that the running server hasn't applied yet
(restart first), a data folder that contains the home folder or config, an
unfinished restore, a failed restore and rollback, and archive work running
over 10 minutes. A wrong `confirmUsername`, a preview upload without a file,
and unsafe or damaged archives return 400; multipart limit violations return 413. While maintenance runs, data API requests
return 423 with retry guidance; health remains available. Delayed JSON/multipart
requests recheck the maintenance gate before writes. A failed rollback leaves
data APIs blocked pending restart/recovery.

Preview files and uploaded ZIPs are temporary; confirmation never merges them
into existing data. Retained previous data is separate from the new active tree.
The browser reloads after success to clear cached transaction state. No new
financial fields or import/rule event history are created.

## Accounts

### `GET /api/accounts`

Returns the accounts found exactly at `Statements/<account>/AccountConfig.json`,
sorted by title, then ID, as an array of:

```json
{
  "config": {},
  "stats": { "transactionCount": 0, "lastImportedAt": null },
  "hasStatementFiles": true,
  "relativeDirectory": "Amex"
}
```

`relativeDirectory` is the top-level folder expected in browser uploads.
`lastImportedAt` is the newest record-creation time, not a reliable
first-import timestamp.

If any discovered `AccountConfig.json` is malformed or unsupported, discovery
returns 422 with its path instead of returning an incomplete account list.
Account configuration files must be regular files; symbolic links are rejected.
Duplicate account IDs and configured folder names that differ only by case are
also rejected with 422. Repair the named configs/folders before importing.

### `POST /api/accounts`

Creates an account directory and canonical `AccountConfig.json`. The JSON body
is an `AccountConfig` with `accountInfo`, `fileFilters`, and `scanSubFolders`.
Account types are restricted to the supported financial and order-history
types. Order-history configuration is currently restricted to Amazon or Etsy
and requires at least one parent-charge match tag. File filters support `*`,
`*.extension`, or one exact filename; they default to `["*.csv"]`, and
`scanSubFolders` defaults to true. `requiresParent` is derived from the account
type, and unknown fields return 400. Returns 201 with the account summary, or
409 if a top-level folder or discovered account already has the ID (compared
ignoring case).

### `PUT /api/accounts/:id`

Updates a config atomically. The account ID may change only before statement
files and transactions exist. A safe rename moves the account directory; if
the subsequent config replacement fails, the directory rename is rolled back.
Returns the updated summary. An unknown ID returns 404, an ID change after
statements or transactions exist returns 400, and a duplicate ID or existing
target folder returns 409. This endpoint does not rebuild. The website's
**Save and rebuild** command calls it first, then `POST /api/import/rebuild`,
reporting both outcomes.

### `DELETE /api/accounts/:id`

Deletes `AccountConfig.json`. It deletes the directory only if it is then
empty, and never recursively deletes source data. Returns
`{ deletedId, removedDirectory, keptStatementFiles }` (`keptStatementFiles` is
true when the folder wasn't empty), or 404 for an unknown ID.
Existing snapshot records remain until rebuild. The next rebuild excludes the
removed account, and its exact-target rules can then refer to unavailable records.

### `GET /api/accounts/disconnected`

Lists safe, unconfigured top-level folders without following symbolic links.
Returns `relativeDirectory`, `identityStatus` (`known`, `unknown`, or `ambiguous`),
and `originalAccount` when surviving snapshot source paths establish one account
identity. Unknown does not mean the folder is safe to assign an arbitrary old ID.

### `POST /api/accounts/:folder/reconnect`

Accepts an `AccountConfig` and explicitly restores only the missing configuration
in an existing real directory, returning 201 with the account summary. Raw
statements are preserved. An invalid folder name returns 400. Existing configs,
duplicate account IDs, a sibling folder whose name differs only by case,
conflicting known historical IDs, and ambiguous historical identities return 409. If no identity is retained, the user must supply it; the
UI never silently substitutes the folder name for a historical logical ID.

## Transactions and rules

### `GET /api/transactions`

Returns the serialized current transaction graph, account and import metadata,
and current saved rules. The cache lazily loads the last materialized snapshot.
Saved rules are not an immutable log of previous rule revisions.

### `POST /api/transaction-edits`

Accepts an array of validated `TransactionEditData` objects and returns:

```json
{ "affectedTransactionsCount": 12 }
```

Each edit has `id`, `auditInfo`, `scopeFilters` (1–20), `values`, and
`sourceId`; unknown fields return 400. `values` may set:

| Field               | Value                                                                  |
| ------------------- | ---------------------------------------------------------------------- |
| `transactionReason` | A `TransactionReason` number (the type)                                |
| `transactionDate`   | An ISO date-time                                                       |
| `amount`            | A finite number                                                        |
| `entityName`        | The merchant name                                                      |
| `categoryPath`      | 1–20 category segments                                                 |
| `note`              | Text                                                                   |
| `isFlagged`         | `true` or `false`: **Mark for review**                                 |
| `statementCheck`    | `{ "difference": <number>, "note": <text> }`: a checked card statement |
| `link`              | `{ "transactionId": <id> }`, or `null` as the ID for "not linked"      |
| `adjustDetails`     | `true`: adjust an order's details to the charge                        |
| `notDuplicate`      | `true`: count this row although a similar one exists                   |
| `reviewed`          | `true`: accepted as it is                                              |

The last four record decisions and follow
[edits-and-rules.md](edits-and-rules.md#what-a-rule-is). `link` and
`adjustDetails` need a transaction-ID scope, and saving or removing one
matches the statements again.

Each field is `{ "value": …, "isVoided": false }` to set it,
`{ "value": null, "isVoided": true }` to restore the imported value, or left
out. Text is limited to 10,000 characters.

The server validates every field type, date, scope parameter count, amount
range, and scope content hash. A request must have 1–100 edits, each with at
least one scope and one changed or voided field. The complete batch is
preflighted before any transaction changes. It is applied to a candidate graph,
persisted, and only then swapped into the live cache, so validation or disk
failure leaves the active graph unchanged. Resubmitting a saved rule unchanged
is a no-op. A stale exact transaction ID, a rule ID reused with different
content (saved or in the same batch), or a snapshot whose corrections lack
their rule history returns 409; malformed input returns 400.

### `POST /api/transaction-edits/manage`

Changes or deletes saved rules, or adds new ones, as one batch:

```json
{
  "preview": true,
  "expectedRevision": "<64 hex chars from an earlier preview>",
  "changes": [{ "previous": {}, "next": null }]
}
```

Each change (1–1,000) names the saved rule exactly as last read (`previous`,
or `null` to add) and its replacement (`next`, or `null` to delete). A rule
may clear a field it previously set, but an added rule must set at least one.
`preview` is required, and `expectedRevision` is lowercase hex. The whole set
is replayed against the imported baseline on a copy of the graph. The
response has `revision`, `affectedTransactionsCount`, `totalRules`, up to 10
`samples`, and `missingTargets` (the number of exact-ID targets not in the
graph). Each sample is `{ id, before, after }` with the effective `name`,
`amount`, `date`, `reason`, `category`, `note`, `flagged`, and
`statementCheck`, `linkedTo` (the charge or transfer it is linked to),
`notDuplicate`, and `reviewed`. With `preview: true` nothing is saved. A commit with `expectedRevision`
returns 409 if transactions or rules changed since that preview; a stale
`previous`, a repeated rule ID, or a newly selected transaction that no
longer exists also returns 409.

## Imports

### `GET /api/import/files`

Returns a read-only inventory of the active Statements directory:

```json
{ "entries": [], "truncated": false, "unreadableFolders": 0 }
```

Each entry has `path` (relative POSIX path), `name`, `kind` (`folder`, `file`,
`symlink`), `accountId`, `status`, `reason`, nullable `sizeBytes`/`modifiedAt`,
and descendant `fileCount`/`eligibleCount` for folders. Status is `eligible`,
`ignored`, `unsupported`, `unrecognized`, `unconfigured`, `configuration`,
`symlink`, or `unreadable`. Folder counts exclude `AccountConfig.json` and links.

Uses only top-level account settings and filesystem metadata; does not read
statement bodies, follow links, write files, or create import history.
An eligible file has not necessarily been parsed or imported. Modified dates
are filesystem dates. Missing Statements returns an empty inventory, while an
invalid top-level account configuration returns 422. Traversal stops at 20,000
entries or 40 levels and reports truncation. Partial counts are not complete
inventory totals. This endpoint has no user-supplied filesystem path parameter.

### `GET /api/import/files/skipped`

Reads up to 50 `unrecognized` files and compares them with the imported ones.
Saves nothing. Each has `path`, `error` (why it can't be read, or null),
`rows`, `newRows`, `detailRows` (rows already imported that the file adds
details to), and the `from`, `to`, `charges`, and `credits` of the new
rows.

### `GET /api/import/balances`

The balances that OFX, QFX, and QBO files in the statement folders state, oldest
first. Each has `accountId`, `date`, `balance` (negative when you owe it), and
`file`. Nothing else in these files is imported. See
[Your bank's balance](financial-reports.md#your-banks-balance).

### `POST /api/import/folder`

Multipart fields:

- `files`: repeated file parts, at least one and at most 200;
- `relativePaths`: a JSON string array positional to `files`.

Each file is limited to 20 MiB and the request to 100 MiB. Exceeding the file
count, part count, or a size limit returns 413. A missing or invalid
`relativePaths`, a count that doesn't match the files, or an unsafe path
returns 400. The website validates all selected paths against the account-folder
list before sending file bytes. The server repeats account-folder validation
before staging or promotion; an unknown or misspelled folder rejects the whole
request with no filesystem changes. Files in a subdirectory beneath a valid
top-level account are staged but rejected when that account has disabled
subfolder scanning. The response has two sections:

```json
{
  "staging": {
    "batchId": "...",
    "stagedAt": "...",
    "manifestPath": "staging/.../manifest.json",
    "promotedCount": 3,
    "duplicateCount": 1,
    "rejectedCount": 0,
    "files": []
  },
  "rebuild": {
    "committed": true,
    "previousTransactionCount": 100,
    "newTransactions": 25,
    "totalTransactions": 125,
    "importedFiles": [],
    "failedFiles": [],
    "appliedEdits": 7,
    "migratedEditTargets": 2,
    "unresolvedEditTargets": 0
  }
}
```

Each `staging.files` entry has `relativePath`, `accountId`, `status`, `sha256`,
`destinationPath`, `duplicateOf`, `message`, and `sizeBytes`.

A 201 response means staging/promotion was processed; callers must still check
`rebuild.committed`. If it is false, the response lists parse failures and the
last known-good snapshot remains authoritative.

The Imports page presents promoted, duplicate, and rejected counts after every
processed import, plus an expandable result for every file showing its decision,
message, and destination or existing duplicate where applicable.

`migratedEditTargets` counts exact-ID rule parameters whose transaction got a
new ID in this rebuild and were retargeted to its one equivalent record. `unresolvedEditTargets` counts
missing or ambiguous parameters preserved unchanged for review; MiM never
broadens or drops them silently.

### `POST /api/import/rebuild`

Runs the same full rebuild over server-side statements without an upload. This
is a maintenance operation. It returns the `rebuild` object shown above, with
status 200 even when `committed` is false, so check that field.

### `GET /api/import/history`

Read-only view of existing staging manifests. Query fields: zero-based `page`
(default 0), `pageSize` (1–50, default 10), `search` (at most 300 characters),
and `status` (`all`, the default, `promoted`, `duplicate`, or `rejected`).
Invalid values return 400, and a page past the end returns the last page. Returns `entries`, `total`, `totalRecorded`, `unreadableCount`,
`page`, and `pageSize`. Regular-file and size/schema validation prevents unsafe
or malformed receipts being presented as valid. Pagination bounds the response;
the service still scans manifests before filtering.

These receipts describe received files, byte digests, and promotion decisions.
They do not retain the later rebuild outcome or establish first-ever import time.
A batch has `source` (`upload` or `removal`), and `undoneAt` while its
statements are taken out.

### Taking statements out and putting them back

| Endpoint                                     | Request                    | Effect                                                                                         |
| -------------------------------------------- | -------------------------- | ---------------------------------------------------------------------------------------------- |
| `POST /api/import/history/:batchId/undo`     | None                       | Takes out the statements the batch stored                                                      |
| `POST /api/import/history/:batchId/put-back` | None                       | Puts them back                                                                                 |
| `POST /api/import/files/include`             | `{ "path": "Amex/a.old" }` | Imports a skipped file: adds its name to the account's filters. Returns `filter` and `rebuild` |
| `POST /api/import/files/remove`              | `{ "path": "Amex/a.csv" }` | Takes out one stored file, adding a batch                                                      |

Each rebuilds. Except for `include`, each returns `batchId`, `changed` (paths below `Statements/`),
`kept` (`{ path, reason }`), and the `rebuild` object above
([rules](data-and-imports.md#uploading-a-folder)). When `rebuild.committed` is
false, nothing was changed and `changed` is empty. An unknown batch or missing
file returns 404; a batch already in that state, or with nothing to change,
409; and a path that isn't a statement in a configured account, 400.

## Review

`/api/review/category-suggestions` holds category suggestions loaded from a
file ([Suggested answers](financial-reports.md#suggested-answers)).

- `GET` returns those still needed: `[{ merchant, path, reason }]`.
- `POST` takes `{ "suggestions": [...] }` with the same items (at most 20,000)
  and replaces earlier ones for the same merchants. Returns `added`, `unknown`
  (no such merchant needs a category; skipped), and `total`.
- `DELETE` drops them all.

## Compatibility policy

The API is currently internal to the shipped website and is not versioned.
Persisted data compatibility has higher priority: enum numbers, account config
decoding, dictionary shapes, and `LatestMergedEdits.json` replay are
covered by tests. Introduce explicit `/api/v2` routes before making a breaking
contract available to third-party clients.
