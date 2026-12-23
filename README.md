# Trip Budget Planner

Plan a budget for any trip, record spending as it happens, and see budget against actual at all
times. It is an installable web app (PWA) for Chrome or Safari on macOS and for Safari on iPhone and
iPad. Each device keeps its own copy and works offline, and all devices stay in sync through one JSON
file in your Google Drive.

It is built the same way as the budget app in `../budget-app-update-2/`: plain HTML, CSS and
JavaScript, no build step and no runtime dependencies. SheetJS loads from a CDN only when you use Excel.

| File | What it is |
|---|---|
| `index.html`, `styles.css`, `app.js` | Screens, storage on the device, Drive sync |
| `core.js` | Pure logic with no DOM: schema, amounts, calculations, merge, import and export. Used by the page and by the tests |
| `config.js` | **The two placeholders you fill in** (Google client ID, Drive folder link) |
| `sw.js`, `manifest.webmanifest`, `icons/` | Installing and offline use |
| `tests/core.test.js` | Logic tests: `node tests/core.test.js` (no npm needed) |
| `tests/e2e_check.py` | Optional browser check with Playwright: screens at 390 px and 1440 px, plus two-browser sync against a fake Drive |
| `PLAN.md` | The build plan: schema, merge rules and assumptions |

The app files contain no personal data, so they are safe to publish. Your data stays on your devices and in your Drive.

## What it does

- **Trips**: name, destination, dates, number of travellers (with optional names), home currency, an optional trip currency with a rate you type in, status (planning / ongoing / done) and an optional total budget cap. You can duplicate a trip as a template (this copies the categories, budget lines and standard expenses, but not the spending), archive it or delete it.
- **Plan**: one or more budget lines per category. Each line is a total, per day, per person, or per person per day. For example, 3,000 per person per day becomes 3,000 × days × travellers, worked out from the trip dates. Lines can be in the home currency or the trip currency.
- **Spending**: a quick-add form. The amount field accepts sums like `450+120`. The category and date default to the last ones you used, and the date falls back to today after 30 minutes. Each expense records the currency and the exact rate used, who paid, the payment mode, a note and a "prepaid / booked" flag. The list is grouped by day and can be filtered by category. You can also set up **standard daily expenses** (for example a metro pass) and use **Apply now**, which adds them for a date and never adds the same one twice.
- **Spent for whom** (new): every expense (and standard daily expense) has a *Spent for* choice next to *Paid by*:
  - **Everyone (split)** – the default; shared through the trip's equal or custom split, as before.
  - **Only the payer** – your own spending. It counts in the trip totals but is never split, so nobody owes anything for it.
  - **Specific people** – tick one or more people (or type a name that isn't a traveller). Only they carry the cost, in equal parts. If you paid for someone else, they owe you the **whole** amount.
  The form shows in words what will happen (for example "Sam owes Alex the full amount"). The list marks these expenses *Personal* or *For Sam*, and Reports → Per-person split shows how much was shared and how much was spent for specific people.
- **Overview**: planned, spent, remaining and % used. While a trip is *ongoing* it also shows a projection: prepaid items count once and the rest is scaled by days elapsed ÷ trip length. A category table shows Budget | Actual | Variance | % used. Over-budget items are always marked with text ("Over", a minus sign) as well as colour.
- **Checklist** (new): a to-do list per trip – passports, visas, bookings, forex, packing. Each item belongs to a section and is assigned either to **all travellers** or to **specific people**; each person ticks it for themselves, and an item is complete once everyone assigned has ticked it. Optional due dates flag items as *Overdue* or *due soon*. The checklist **dashboard** shows overall % done, items complete, open tasks, overdue, progress **by person** (tap a name to filter) and **by section**. Filter the list by person, section and To do / Done. **Add starter checklist** adds 15 common items (never twice). The Overview screen has a small checklist card too. Duplicating a trip copies the checklist items but not the ticks. Renaming a traveller in *Edit trip* keeps their ticks.
- **Trip folder and documents in Drive** (new): when you create a trip, the app makes a folder for it in Drive, inside your Trip Budget folder, named like `Japan in spring (2026-03-01)`. The **Documents** card at the top of the Checklist screen lists the files in that folder and has **Upload files** (PDFs, photos, anything; several at once) and **Open in Drive**. The paperclip on a checklist item uploads a file into the folder and attaches it to that item, so "Visa" links straight to the visa PDF. Files you drop into the folder from Drive itself show up too. Renaming a trip renames its folder. Older trips get a **Create Drive folder** button. Deleting a trip never deletes its folder or documents. Turn the automatic folder off under Settings → Google Drive sync. The sample trip never gets a folder.
- **Reports**: spending per day, each category's share, cumulative actual against the plan, and a per-person split (equal or custom weights) with who owes whom.
- **Settings**: Drive sync, currencies and rates, Excel template/export/import, JSON backup and restore, a **sample trip** (all figures made up), and erasing this device's copy.

Money rules: amounts are stored exactly as entered, in the currency entered. Expenses keep the rate
they were saved with. Budget lines in the trip currency use the trip's current rate. Amounts are
rounded only for display. Two currencies are never added together without conversion. Anything in a
currency with no rate is left out of the totals and flagged.

## 1. Publish on GitHub Pages (https is required)

Google sign-in, service workers and "install as app" all need an `https://` address.

1. Create a repository, for example `trip-budget`, and upload **the contents of this `trip-planner/` folder**. Leave out `tests/screens/` (screenshots). The tests folder itself is harmless to publish.
2. Repository → **Settings → Pages** → Source: *Deploy from a branch* → `main`, folder `/ (root)` → Save.
3. After a minute the app is at `https://YOUR-NAME.github.io/trip-budget/`.

## 2. Google Cloud setup (once)

1. Go to <https://console.cloud.google.com/>, create a project (for example "Trip Budget").
2. **APIs & Services → Library** → search **Google Drive API** → **Enable**.
3. **APIs & Services → OAuth consent screen** (in newer consoles: *Google Auth Platform → Branding / Audience*):
   - User type **External**. App name "Trip Budget", your email as support and developer contact.
   - Under **Audience / Test users**, add the Google account you will sign in with. Leave the app in *Testing*.
   - Scopes: add `https://www.googleapis.com/auth/drive` (or `.../drive.file`, see below).
4. **Credentials → Create credentials → OAuth client ID → Web application**:
   - **Authorised JavaScript origins:** `https://YOUR-NAME.github.io`
   - **Authorised redirect URIs:** `https://YOUR-NAME.github.io/trip-budget/`

   The redirect URI is the app's own address: the page address up to and including the last `/`, without `index.html`. The app shows the exact value under **Settings → Google Drive sync**. It must match exactly, including the trailing slash.
5. In Google Drive, create a folder (for example "Trip Budget") and copy its link.
6. Open `config.js` and replace the two placeholders:
   ```js
   GOOGLE_CLIENT_ID: '1234567890-abc.apps.googleusercontent.com',
   GOOGLE_DRIVE_LINK: 'https://drive.google.com/drive/folders/1AbC…',
   ```
7. Upload the changed `config.js` and bump `VERSION` in `sw.js` (see "Ship an update").

There is no client secret: the app uses the browser-only token flow. Never put a secret, a token or your data into any file here.

### Which permission (scope) and why

The narrowest scope is `drive.file`. With it, the app can only see files that it created itself or
that you opened with it through Google's file picker. **A folder you created in Drive yourself is not
visible under `drive.file`**, so the folder-link approach (finding or creating the data file inside
*your* folder) fails with "File not found". Making it work would need the Google Picker, which means
an extra library and an API key. So `config.js` uses the same full `drive` scope as the reference app.

If you prefer the narrower scope and don't need a particular folder, set `GOOGLE_DRIVE_LINK: ''` and
`GOOGLE_SCOPE: 'https://www.googleapis.com/auth/drive.file'`. The app then creates
`trip-budget-data.json` in *My Drive* itself. Every device that signs in through the same client ID
can see it, because `drive.file` access belongs to the app (client ID), not to one device. (This
variant is written but has not been tested against real Google; see "What was verified".)

## 3. First run on the Mac

1. Open `https://YOUR-NAME.github.io/trip-budget/` in Chrome or Safari.
2. Tap **New trip**, or **Settings → Load sample trip** to look around first.
3. Tap the chip at the top right (**Sign-in needed**), or **Settings → Connect Google Drive**, and sign in. Google shows an "unverified app" notice the first time because the OAuth client is your own. Choose *Continue*. The app creates `trip-budget-data.json` in your folder.
4. Install it: **Chrome** → ⋮ → *Cast, save and share* → **Install page as app**. **Safari (macOS 14+)** → File → **Add to Dock**.

## 4. Install on iPhone and iPad

1. Open the address in **Safari** → Share → **Add to Home Screen**.
2. Open the app **from the Home Screen icon** and tap **Sign-in needed** once. A Home Screen app has its own storage, separate from Safari tabs, so it has to connect to Drive once from inside the app.
3. Sign-in uses Google's *redirect* flow, not a pop-up, because Home Screen apps block pop-ups. After Google returns, the app reopens on the same screen and trip you were on.

## 5. How sync and conflicts behave

- Every change is saved on the device first, then uploaded about 2.5 seconds later.
- The app checks Drive when it opens, when you come back to it, every minute while it is open, and when the connection comes back.
- The chip at the top shows **Synced**, **Syncing…**, **Offline**, **Sign-in needed**, **Sync problem**, or *Saved on this device* when sync is not set up.
- Every trip, category, budget line, expense and standard expense carries a timestamp. Sync merges item by item, so different edits on two devices are all kept. If the *same* item was changed on both, the later change wins. Deleted items are kept as tombstones, so deletions sync too.
- Working offline is fine. Changes wait on the device and merge when you are back online.
- Google sign-ins last about an hour. The app renews silently when it opens. If Google asks you to confirm, the chip says **Sign-in needed**: tap it once.
- **Restore backup** in Settings uses the same merge, so it never overwrites newer changes.

## 6. Excel

- **Download template**: an empty *Expenses* sheet plus *Categories* and *How to use* sheets.
- **Download expenses**: all expenses of the current trip, each with its ID.
- **Import from Excel…**: shows a summary first (new, updated, deleted, unchanged, problems) and lets you add unknown categories. Rows without an ID get an ID built from their content, so importing the same file twice never creates duplicates. To delete an expense, type `yes` in Delete on a row that has an ID.
- Columns: Date, Category, Amount (sums allowed), Currency (empty means home currency), Rate (empty means the trip rate), Paid by, For, Mode, Note, Prepaid, ID, Delete.
- **For**: empty = shared by everyone; the payer's own name = personal, not split; other names (comma separated) = only they pay. Old Excel files without a For column still import (every row is shared).

## 7. Upgrading to the checklist and trip-folder version (no change to your Drive file)

The checklist adds two new lists to the data, `chk` (items) and `chkd` (ticks, one record per item and person). Your existing `trip-budget-data.json` in Drive does **not** need to be replaced or edited: the new app reads the old file as it is and adds the two lists the first time it syncs. Upload the new app files (with `sw.js` at `trip-v3` or later) and open the app on every device so they all update. Trip folders work the same way: the folder ID and attachment links are new fields added to the same file. Existing trips do not get a folder automatically – use **Create Drive folder** on their Checklist screen. A device still on the old version ignores the checklist until it updates; it does not delete it from Drive for good, because the next sync from an updated device puts it back.

`trip-budget-data-checklist-demo.json` (next to the zip) is an optional demo: **Settings → Restore backup…** merges it in as an extra "Sample trip – Bangkok" with a filled-in checklist. Delete that trip afterwards. Never upload it over your Drive file.

### Trip folders: how they work

- Folders need Drive sync to be set up and signed in. A trip created offline or before sign-in gets its folder at the next successful sync.
- The folder is tagged with the trip's ID (a Drive *app property*), so if two devices try at the same time, the second one finds the first one's folder instead of making another.
- Works with both scopes: with full `drive` scope the folders go inside the folder from `config.js`; with `drive.file` (empty folder link) they go in My Drive, and the app can see them because it created them. Files you add to the folder by hand are visible only with the full `drive` scope.
- Uploads up to about 4.5 MB go in one request; bigger files use Drive's resumable upload. The documents themselves stay in Drive; only the folder ID and attachment links are stored in `trip-budget-data.json`.

## 8. Upgrading to "spent for whom" (`trip-v4`, no change to your Drive file)

Expenses get one optional new field, `for` (a list of names). Existing expenses have none, so they stay shared and every balance is unchanged until you mark something. Replace `app.js`, `core.js`, `index.html`, `styles.css`, `sw.js` (now `trip-v4`), `README.md`, `PLAN.md` and `tests/core.test.js`, then open the app on each device. A device still on the old version shows these expenses as shared until it updates, but it keeps the field when it syncs.

## 9. Ship an update

1. Edit the files and upload them.
2. In `sw.js`, change `VERSION` (for example `trip-v4` → `trip-v5`). Without this step, installed copies keep serving the old files.
3. The next time each device opens the app, it fetches the new files and shows "App updated – close and reopen it". Data is not affected.

## Tests

```sh
node tests/core.test.js                      # 35 logic tests, no packages needed
pip install playwright && python -m playwright install chromium
python tests/e2e_check.py                     # optional: screens + sync check, screenshots in tests/screens/
```
The browser check intercepts every Google request and answers from an in-memory fake Drive. It never contacts Google.

## What was verified

Verified: the logic tests; the browser check at 390 px and 1440 px (creating a trip, the per-person
per-day calculator, sums in amounts, last-used defaults, over-budget labels, escaping of user text,
grouping by day, duplicating a trip, opening offline through the service worker, 44 px touch targets,
no sideways scrolling); two browsers syncing through the fake Drive, one of them offline, ending up
with identical data with adds, a delete and a rename from both sides kept; and the sign-in return
restoring the screen.

Not verified, because it needs your Google account and a real device: real Google sign-in and Drive
calls, the `drive.file` variant, and installing on iOS.
