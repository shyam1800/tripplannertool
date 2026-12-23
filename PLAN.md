# Trip Budget Planner — build plan

## Reused from the reference app (`budget-app-update-2/`)
- `core.js` pattern: pure logic, no DOM, exported for Node tests and for the page (`window.TripCore`).
- `parseAmount` (sums like `450+120`), `newId`, item-by-item merge with `t` timestamps and `del` tombstones.
- Local-first `commit()` → save to `localStorage` → upload to Drive ~2.5 s later.
- Drive sync: redirect OAuth flow (no pop-ups, works in iOS Home Screen mode), folder link in `config.js`,
  `md5Checksum` signature to skip unchanged downloads, checks on open / on return / every 60 s.
- Service worker with `VERSION` bump, cache-first app shell, SheetJS from cdnjs loaded lazily and cached.
- Excel: template, export with row IDs, preview before import, content-hash IDs so re-import never duplicates.
- Standard (recurring) records with an "Apply now" action that never adds the same day twice.

## New
- Trip-based schema (below), per-trip categories, budget lines with per-day / per-person bases,
  two-currency handling with a manual rate stored on each expense, projections, per-person split
  and who-owes-whom, trip duplicate-as-template, archive, sample trip.

## Schema (`schema: 2`, `kind: "trip-budget"`)
```
settings { home: "INR", t }
trips [ { id, name, dest, start, end, n (travellers), cur (home code), tcur (trip code or ""),
          rate (home per 1 trip unit), status planning|ongoing|done, cap (number|null), arch (0|1),
          people [names], split { mode: equal|custom, w { name: weight } }, t, del } ]
cats  [ { id, trip, name, o, t, del } ]
lines [ { id, trip, cat, amt, basis total|day|person|pday, cur, note, t, del } ]
exp   [ { id, trip, d, cat, a, cur, rate, by, for [names], mode, note, pre (0|1), rc (recurring id), t, del } ]
rec   [ { id, trip, cat, a, cur, by, for [names], mode, note, t, del } ]
trips[].folder = { id, name } (Drive folder for the trip's documents), trips[].wantFolder = 1 while it still has to be made
chk[].files   = [ { id, name, url } ]  (Drive files attached to a checklist item)
chk   [ { id, trip, text, grp (section), who [names] (empty = every traveller), due, note, o, t, del } ]   (schema 2)
chkd  [ { id: hash(item|person), trip, item, who, done 0|1, t, del } ]                                     (schema 2)
```
- Amounts are stored exactly as entered, in the currency entered. An expense keeps the rate used.
  Budget lines in the trip currency convert at the trip's current rate. Rounding happens only on display.
- Every record carries `t` (ms). Deletions are tombstones (`del: 1`, new `t`), so deletions sync.

- Checklist ticks are one record per item and person with a deterministic id, so two people ticking the
  same item on two devices both survive a merge. Schema 1 files load unchanged (missing lists become empty).

## Merge rules
For each collection: union by `id`; the copy with the larger `t` wins; on an exact tie the
JSON-larger copy wins, so every device picks the same result. `settings` is one record.
Merging is symmetric and idempotent, so two diverging copies (one offline) converge.

## Files
`index.html styles.css app.js core.js config.js sw.js manifest.webmanifest icons/ tests/ README.md`

## Assumptions (no schema question needed)
1. Multiple budget lines per category are allowed (e.g. "Food 3000 per person per day" + "Snacks 2000").
2. Projection: prepaid items and anything dated before the start count as fixed; the rest is
   extrapolated by days elapsed ÷ trip length, only while status is *ongoing*.
3. Remaining = planned − actual. The optional cap is shown separately with its own remaining.
4. Expenses without a "paid by" are treated as paid by the first traveller for the split.
5. Scope: full `drive` scope by default (the folder-link approach needs it); `drive.file` works if
   the folder link is left empty — see README.

## Spent for whom (`trip-v4`)
- `exp.for` / `rec.for`: optional list of names. Missing or empty = shared (trip split). `[payer]` = personal, not split.
  Names without the payer = those people owe the payer the full amount. Several names including the payer = equal split among them only.
- `settle()` splits only the shared pool by the trip weights; amounts "for" people are charged to them directly (equal parts).
  Returns `shared` and `direct` totals, and per person `pooled`, `direct`, `own`.
- Budget, actual, projection and reports are unaffected: the expense still counts once in the trip totals.
- Excel gets a `For` column (comma-separated names); files without it import as shared.
