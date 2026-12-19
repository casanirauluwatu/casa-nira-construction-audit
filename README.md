# Casa Nira — Construction Report

Two tabs on one page for the Casa Nira Uluwatu build:

- **Construction Audit** — the **Time Schedule** feeds across all villas:
  progress, weekly pace, deviation, and target-vs-projected delivery. Reads the
  same `CONSTRUCTION_FEEDS` the main dashboard uses, so figures match.
- **Laporan Harian** — the daily site report: month + date pickers for any day the
  sheet covers, day-by-day manpower charted per unit or across all 19 villas with
  value labels, field weather (live from Open-Meteo), head-count per unit vs plan,
  per-block attendance, daily site photos from the Rekap Drive folder — one row
  per unit showing every photo that unit has, each with a supervisor note that
  prints with the report — and auto-generated notes. One attendance
  colour code (≥100 / 75–99 / 50–74 / 1–49 / 0%) runs across the chart points, the
  table bars and the % cells. The chosen day and unit live in the URL (`?d=&mp=`),
  so a link reopens the same view.

**Zero dependencies** (Node 18+) — with one exception: the Client Report
batch-PDF renderer (`api/klien/render.js`) uses headless Chromium, see
[batch export](#batch-export-zip). Everything else runs dep-free. Three ways
to run it: **CLI** (audit only), a **plain Node server**, or **Vercel**.

### One source per figure

Progress percentages, deviation, target and projected dates live **only** in the
audit tab — they are never restated in the daily report. Where the daily report
needs a unit's progress (the photo rows), it reads the audit data already loaded
in the page, so the two tabs cannot disagree. The daily report owns labour,
weather, photos and notes; the audit owns everything schedule-derived.

## Typed-in text lives on the device

The supervisor notes on the daily photo rows — like the Client Report's photo
captions and Highlights — are typed into the page and saved in that browser's
`localStorage`, keyed by the day being shown. The feeds are read-only, so there
is nowhere upstream to put them. A note typed on the site phone is **not** visible
on the office laptop: whoever prints the PDF should be the one who types, or the
notes should be entered on the machine that prints.

## Send ✦ (Client Report, one unit)

For the weekly owner report in the B3 style: pick **one unit**, click **✕** on
any photo that does not show the work (↺ brings it back; dropped photos never
print, batch or send), type each photo's description and the unit's
Highlights / Lowlights / Next Steps **in Indonesian** (one item per line),
then **Send ✦**.

1. `/api/klien/rapikan` sends the notes to Claude (`KLIEN_MODEL`, default
   `claude-sonnet-5-5`, structured JSON output). Claude tidies and translates
   them: a short "Area · Status" label per photo, a one sentence caption, and
   the three lists. It may not add facts, and it writes no hyphens or dashes.
   Each kept photo is sent along too (its Drive thumbnail, fetched server
   side), and Claude puts **one yellow marker box** with a short tag around
   the thing the note is about (0..1000 image coordinates; the page maps
   them into the 3:4 or 3:2 crop the card shows).
2. The English comes back as an **editable preview** in the B3 layout. Fix any
   word in place. Marker boxes: drag to move, drag the bottom right corner to
   resize, × to delete, double click a photo to add one. Neither × nor the
   handle prints.
3. **Simpan ke Drive** → `/api/klien/kirim` prints the preview to PDF with the
   batch export's Chromium and posts it to `batch-export.gs` (`action:"simpan"`,
   script v5), which files it in `Casa Nira — Client Reports/<unit>/` and
   answers the link. Re-sending the same unit and week replaces the old file
   (the old one goes to the Drive trash).

Both endpoints require the team code header (`KLIEN_KODE`, asked once per
device), because the page and this repo are public and step 1 spends API
credit. Setup: set `ANTHROPIC_API_KEY` and `KLIEN_KODE` in the Vercel project,
then paste the current `apps-script/batch-export.gs` and deploy a **New
version** (it must report `v5-simpan`). Per-unit Highlights / Lowlights / Next
Steps are stored per unit on the device (`h:<unit>`, `l:<unit>`, `f:<unit>`);
"All units" keeps the shared strip.

### Send semua (All units)

Pick **All units**: every unit shows its own Highlights / Lowlights / Next
Steps boxes and a fill status ("6 foto · 4 berdeskripsi"). The supervisor
fills the units in, drops duplicates with ✕, then **Send semua ✦**. Units with
nothing typed are skipped. Claude processes three units at a time; the
preview stacks one report per unit, and **Simpan semua ke Drive** files one
PDF per unit (two renders at a time), each with its own status and link.
Tick **Langsung simpan** to skip the preview and file straight to Drive.

### Isi dari checklist

**Isi dari checklist** fills Highlights / Lowlights / Next Steps from the Hub
field checklist (`/api/klien/checklist`, read through this server because the
Hub API has no CORS). The rules are:
- Highlights: tasks finished in the report week, plus tasks waiting for the SPV check.
- Lowlights: tasks on hold (with their last note) and open tasks past their target.
- Next Steps: tasks in progress, plus tasks due in the next 14 days.

With All units, only units whose three boxes are still empty are filled. With one
unit, the page asks before it replaces what is already there. Claude then merges
similar lines and drops people and vendor names when Send runs.

### Photo descriptions from WhatsApp captions

The daily photo feed (`daily-labour.gs`, v6-photo-desc) returns each Drive
file's **description** as `desc`. The WA → Drive automation writes the
WhatsApp caption into that description. The Client Report uses it as the photo
note unless one was typed on the device (an emptied box stays empty), so Send
receives the team's own description.

## Variables

| Variable | Required | Meaning |
| --- | --- | --- |
| `CONSTRUCTION_FEEDS` | yes | JSON map of villa → Apps Script `/exec` URL. Keep it out of git — those URLs are effectively credentials. |
| `DAILY_FEED` | no | Apps Script `/exec` URL for the labour sheet — deploy `apps-script/daily-labour.gs`, see [`apps-script/README.md`](apps-script/README.md). Unset = serve the snapshot committed in `daily-data.mjs`. |
| `BATCH_FEED` | no | Apps Script `/exec` URL for the Client Report batch export — deploy `apps-script/batch-export.gs` on the batch Google Sheet, see [batch export](#batch-export-zip). Unset = the **Batch Export ZIP** button reports it is not configured. Keep it out of git — this URL reads the sheet and can still park oversized PDFs in Drive. |
| `STALE_DAYS` | no | Staleness threshold in days (default 10). |
| `CACHE_TTL_MIN` | no | Node-server in-memory cache, minutes (default 360). |

See `.env.example`.

## Updating the daily labour numbers

Two options:

- **Live (recommended)** — deploy `apps-script/daily-labour.gs` on the *Daily
  Mapping Labour on Site* sheet as a web app and set `DAILY_FEED` to its `/exec`
  URL. The dashboard then follows the sheet with no redeploys.
  See [`apps-script/README.md`](apps-script/README.md).
- **Snapshot** — without `DAILY_FEED`, head-counts come from `daily-data.mjs`
  (`plan`, `workers`, `comp` per unit, plus `date`). Edit and redeploy.

Either way the page says which source it used, and an unreachable or erroring
feed falls back to the snapshot rather than showing an empty site.

Villa **type**, **batch** and **Drive photo folder** always come from
`daily-data.mjs` — the labour sheet doesn't carry them, so `daily-core.mjs`
merges them onto the feed rows. Add a villa there when one is added to the sheet.

Head-line figures cover the whole site — the 19 villas **plus** the sheet's
non-villa blocks (Utilities / Infrastruktur / Fabrikasi) — so the scorecard, the
labour table's TOTAL row and the chart all equal the spreadsheet's own Total row
(123 / 325 on 30 Jul 2026). The villa-only subset is stated in the caption under
the scorecard and in the per-block rollups, since unit counts and block
attendance are villa concepts.

Actuals on dates after today are reported as absent rather than as measurements;
see [days that haven't happened](apps-script/README.md#days-that-havent-happened).

## Batch export ZIP

**Batch Export ZIP** on the Client Report tab replaces saving one print dialog
per unit: one click renders every unit to its own PDF and **downloads them as
one ZIP** — assembled in the browser, nothing left on Drive. The report window
is always the **last 7 days ending on the date picked on the tab**.

Each unit's **Highlights** and **Lowlights** come from a dedicated Google
Sheet, **“Casa Nira — Batch Export Laporan Klien”**
(`1mPOm4EtN2j93cMwx4BRVWXQLiNjRwExuad2V-KWIZvA`). Its `Batch` tab is an
**append-only log**: *Tanggal Mulai · Tanggal Akhir · Unit · Highlights ·
Lowlights*, one row per unit per period — each week ops add fresh rows below
the old ones and never delete anything. A unit exports when one of its rows
**contains the picked date** (Mulai ≤ date ≤ Akhir; several containing rows:
bottom-most wins). Units whose rows don't cover the date are skipped and
named. *Tanggal Akhir* is required; an empty *Tanggal Mulai* means the 7 days
ending on it.

Each PDF **is the printed report**: the unit's section is built with the same
templates and stylesheet as the page and printed by headless Chromium at
`/api/klien/render` — the same engine as the browser's own print dialog — so
the batch output matches **Print for Owner** exactly, minus the S-curve,
which the owners' batch copies leave out. It carries the report strip with
the row's Highlights (green) and Lowlights (amber), every photo the unit
has in the 7-day window with the captions typed on the exporting device
(captions live in `localStorage`; Highlights/Lowlights travel on the sheet),
and the **Amenities, Furniture P1 and Communal** sections. Units render
three at a time with two automatic retries each.

The renderer is the repo's one exception to "zero dependencies":
`puppeteer-core` + `@sparticuz/chromium`, pinned in `package.json`. Vercel
installs them automatically; on the plain Node server set `CHROME_PATH` to a
local Chrome binary (or `npm install`) — without either, only that route
reports itself unavailable and everything else stays dep-free. The Apps
Script (`BATCH_FEED`) is now used solely to read the batch sheet.

Setup once (±10 minutes, click-by-click, in Indonesian):
**[`docs/PANDUAN-DEPLOY-BATCH.md`](docs/PANDUAN-DEPLOY-BATCH.md)** — paste
`apps-script/batch-export.gs` on the batch sheet, deploy as a web app, set
**`BATCH_FEED`** to its `/exec` URL on Vercel, redeploy, press the button.
Mechanics and payload details:
[`apps-script/README.md`](apps-script/README.md#batch-export--client-report-pdfs-to-drive).

## CLI

```bash
cp .env.example .env          # fill in CONSTRUCTION_FEEDS
set -a; . ./.env; set +a

npm run audit                 # print the audit table
npm run audit -- 14 8         # stale threshold 14 days, 8-week pace window
npm run audit:html            # also write docs/construction-audit.html
```

## Plain Node server (Render, Railway, a VPS, a container)

```bash
set -a; . ./.env; set +a
npm run serve                 # http://localhost:3000
```

Set `CONSTRUCTION_FEEDS` in the host's environment and run `npm run serve`.

## Vercel

Import this repo as a Vercel project and add one Environment Variable:

- **`CONSTRUCTION_FEEDS`** = the JSON map (paste the `{…}` only, no quotes).

Deploy. Vercel serves `public/index.html` at `/` and runs the two serverless
functions, `api/construction/audit.js` and `api/daily/report.js`. Open the site
root — the page pulls the feeds and re-pulls on **Refresh data**. No token
required. Deep links: `/#audit` and `/#harian`.

> The report shows every unit — including the Drive photo-folder links — and is
> public to anyone with the URL. If you want it locked down, put it behind
> Vercel's password protection (Project → Settings → Deployment Protection) or a
> reverse proxy.

## Caching

Construction data moves ~weekly and labour once a day, so both endpoints are
cached rather than refetched on every open:

- **Vercel** — responses carry `s-maxage=21600` (6h edge cache) + stale-while-revalidate, so most opens are served from the CDN without invoking the function.
- **Node server** — an in-memory cache per endpoint (`CACHE_TTL_MIN`, default 360 = 6h).

Site photos are the exception: only a **past** day that already returned photos
gets the 6h hold. Today's folder is still being uploaded to, and an empty answer
usually means "not yet", so both are held 60s — otherwise one lookup made before
the morning upload would hide the photos for the rest of the day.

Weather is served from `/api/weather` (Open-Meteo, no API key) with a 15-minute
edge cache, rather than fetched by each visitor — so it is consistent for everyone
and still works on networks that block third-party calls.

The **Refresh data** button requests `?fresh=1` for the active tab, which
bypasses both and re-pulls — and for the daily tab it propagates as `?nocache=1`
to the Apps Script, so Refresh really means refresh all the way down. The Apps
Script caches its own answers too; see
[`apps-script/README.md`](apps-script/README.md#speed). A weather outage degrades to a clear "unavailable" state; the rest of the daily
report still renders.

### Rain classification

Open-Meteo reports WMO code 51 ("light drizzle") for any trace of precipitation,
so classifying days on the code alone marked **23 of 31 July days as rain when
only 5 saw 2mm or more**. Days are classified on measured rainfall instead:

| | |
| --- | --- |
| ≥ 10mm | work stops (`bad`) |
| ≥ 2mm | **Hujan** — pours at risk (`warn`) |
| ≥ 0.2mm | **Gerimis** — drizzle, work continues |
| below that | classified by cloud cover: Cerah / Cerah Berawan / Mendung |

## Column reference

| Column | Meaning |
| --- | --- |
| **Last reported** | End date of the latest week with an actual filled in (Sunday close). |
| **Δ this wk / −1w / −2w** | Actual progress in each of the last three reported weeks. |
| **Req Δ/wk** | Weekly progress now required to still hit the target date (remaining ÷ weeks to target). Red = faster than last week's pace. |
| **Target delivery** | Planned completion (S-curve hits 100%), at week-end. |
| **Projected (recent pace)** | Completion extrapolated from the average weekly gain over the last 6 weeks. |
