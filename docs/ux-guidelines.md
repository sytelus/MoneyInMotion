# UX guidelines

These guidelines distill the owner's feedback on earlier versions. Use them
when designing or reviewing any screen. They describe the result to aim for,
not a review process.

## Orientation and truth

- **Scope is always visible.** Every list, total, and chart shows its period,
  account filter, and basis (reporting items vs. all source records). The
  default view is the **latest month that has data**, not today's month,
  which may be empty.
- **Summary first, detail on demand.** Open on collapsed totals and groups.
  Skip a wrapper group that holds a single child; it adds a click and no
  information.
- **Never double count.** Order details replace their parent charge in
  reporting. Transfers are neither income nor spending. Source-record views
  show parents and children together but never sum them.
- **Never invent facts.** Distinguish zero from unknown, filesystem dates from
  import dates, and a path-derived ID from a checksum. Recorded activity is
  not a balance. Show missing evidence as missing.
- **Existing data is never treated as an empty setup.** If statements exist
  but no snapshot does, offer **Rebuild**, not onboarding. A failed read is an
  error, not "no records".
- **One source per setting.** App settings live only in `config.json`
  (editable in Settings). Account settings live only in each
  `AccountConfig.json`. No environment variables override them.

## Efficiency at real scale

- Design for years of history and hundreds of rules. Provide search, filters,
  stable sorting, visible result counts, and paging, and say whether an action
  applies to the page, the selection, or all filtered results. Paged lists use
  the shared `Pagination` control with a visible "x–y of N" range.
- Use tables for many similar items, cards only for a few distinct summaries,
  and trees for hierarchy. A one-transaction correction gets a compact row,
  not a card.
- On wide screens use the width: stats on the left, work in the center,
  attention items on the right. On narrow screens, collapse side panels
  without hiding blockers.
- Count the clicks on common paths and remove needless steps, but keep the
  safety steps for risky actions.
- Drill-downs keep their context. Back, reload, and bookmarks restore the
  same view (state lives in the URL), and returning from a preview keeps the
  draft. Known exception: Rule Studio keeps only `?rule=` in the URL, not its
  search, filters, sort, or page ([todo.md](../todo.md)).

## Language and visuals

- Use direct task labels: "View transactions", "Configure account",
  "Mark for review", "Save and rebuild". Avoid internal terms such as
  "reconnect", "resettable", "parent-charge", or endpoint names; server
  errors are shown as the server's plain message, never as "API POST … failed".
- Write for people: "October 2026", "Oct 8, 2026", "1 item", "3.4 KB", not
  "2026-10", "1 items" or "0.00 MiB". Name things so different figures can't
  be confused: the Overview's net **Income/Spending** versus the Transactions
  page's recorded **Money in/Money out**.
- Explain inputs with concrete, truthful examples. For instance: "file
  filters are comma-separated patterns such as `*.csv`; other files are
  ignored." Never advertise an unsupported format such as Excel.
- Every unfamiliar badge or count explains what it means, why it is there,
  whether money is affected, and what to do. The explanation is reachable by
  keyboard and touch, not only by hover (use `HelpHint`). A few places still
  explain only on hover ([todo.md](../todo.md)).
- Use color and icons generously to aid recognition, with real contrast. Pair
  color with text or icons, never signal status by color alone, and check
  actual rendered contrast, including tinted panels and charts. Status colors
  should come from the shared `Notice` and `Badge` tones; some components
  still hard-code `amber-*` and `emerald-*` classes.
- Use accessible labels and visible keyboard focus on every control. The app
  has one complete light theme.
- Size a warning to its risk. Routine consequences belong in the button label;
  large warnings are for real risks such as excluding history or changing
  many records.

## Actions and results

- **Preflight before sending.** A misspelled folder or an over-limit
  selection blocks the action, names the offending item, and sends nothing.
- **Close the loop.** After an action, separate what was received, skipped,
  duplicate, saved, and rebuilt, and link to the affected records. Report
  partial success honestly, for example "settings saved, rebuild failed".
- **Duplicate opens an unsaved draft. Cancel never writes.** Locked fields
  explain why they are locked.
- **Name the real removal boundary.** Removing an account removes its
  configuration, not its statements. Say what happens on the next rebuild,
  and don't imply an undo that doesn't exist.
- **The everyday edit is one step.** Setting a category takes one dialog with
  suggestions and a clear "this merchant, now and in future imports" choice,
  then offers Undo. Primary actions sit on the screen (the selection panel),
  never only in a menu or a keyboard shortcut.
- **Other bulk and single edits use the same safe flow**: an explicit count,
  mixed values left empty rather than guessed, a preview, Back keeping the
  draft, and stale previews refreshed.
- **Lead to the next step.** After creating an account, offer the import;
  after an import, offer the Overview; when spending is mostly uncategorized,
  offer categorizing. Empty pages say what to do and have the button for it.
- **Rules are explainable**: conditions, matched records, fields this rule
  controls, fields that later rules override, and unavailable targets
  explained with the next steps. Rule Studio names each kind of
  [problem](edits-and-rules.md#rule-health) and offers its fix, always
  through a preview.

## Checking your work

Look at the actual rendered screens with realistic data: existing history,
long names, hundreds of rules, empty and error states, and narrow and wide
widths. Passing tests and old screenshots don't prove a screen is usable.
Fix the cause, then check sibling screens for the same problem.
