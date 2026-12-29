# Global Tech

A public, read-only research calendar for semiconductor, software and AI infrastructure catalysts. Calendar and list views share the same dataset and filters. Visitors can browse, filter and open source briefs; the calendar has no write endpoints, event editors or credentials in the client.

A second page, **Model updates** (`models.html`), tracks which earnings models need updating, who is doing each one and when it was done and published. It is the only part of the site that saves anything, and only for teammates who hold the team key; see [Model updates](#model-updates).

A third page, **Broker picks** (`broker-picks.html`), lists each major broker's top picks for the year in the order the broker gave, with its target prices, its reasons and dated changes; see [Broker picks](#broker-picks).

## Run locally

Use the existing checkout. Cloud tasks are already isolated; do not create a worktree for setup.

```sh
cd /workspace/train-me-to-be-a-better-financial-analyst
python3 -m http.server 8000 --bind 127.0.0.1
```

Python 3.10+ is sufficient to serve, validate, build and refresh sources. There is no npm install or application build dependency. Node.js is used for JavaScript syntax and timezone/ICS checks in CI. Serve over HTTP; opening `index.html` directly does not support dataset fetching.

```sh
python3 -m unittest discover -s tests -v
node --check js/calendar-utils.js
node --check js/events.js
node --check js/model-tracker.js && node --check js/github-store.js && node --check js/models.js
node --check js/broker-picks-core.js && node --check js/broker-picks.js
node --test tests/calendar-utils.test.cjs tests/model-tracker.test.cjs tests/github-store.test.cjs tests/model-tracker-script.test.cjs tests/broker-picks.test.cjs
python3 scripts/broker_picks.py check
python3 scripts/build_site.py
```

The build writes ignored `_site/` assets. Only the earnings and events application is published. The former research library, semiconductor article and Chinese-learning application have been removed. The build recreates `_site` to prevent removed pages from remaining in the public artifact.

Optional browser checks use Python Playwright and `/usr/bin/chromium`, already available in the current cloud machine. With the server running:

```sh
python3 tests/browser_smoke.py
python3 tests/timezone_export_smoke.py
```

These checks exercise both views, priority filtering, source details, keyboard dismissal, empty states, safe text rendering, cross-month events and the mobile layout. They freeze the browser clock to the dataset's seed month. They do not validate external websites or licensed feeds.

The Model updates page has its own browser check, which needs Node Playwright with Chromium and no running server:

```sh
node tests/models_smoke.cjs
```

It drives the page against an in-memory stand-in for GitHub (`tests/fake-github.cjs`): view-only mode, unlocking, assign → done → published with undo, planning, keyboard use, two people saving at once, a lost connection, a key that stops working, earlier quarters added by hand, the Lag view (order, bars, tooltips, quarters covered by a later update), the daily snapshot fallback and the phone layout. Nothing is sent to the real GitHub.

The Broker picks page has one as well (`node tests/broker_picks_smoke.cjs`, 14 checks on a desktop and a phone screen); add `--shots DIR` to save screenshots.

## Coverage

The 13 coverage companies are TSMC (TSM), NVIDIA, AMD, Broadcom, Marvell Technology, Apple, Microsoft, Oracle, Salesforce, ServiceNow, Adobe and Workday (the original 12), plus Anthropic (Nasdaq: ANT), which the owner added to coverage on December 8, 2026, after its November 19 listing. Stars identify their events in both views and event briefs. Multi-company events are priority events if at least one covered company participates.

The wider universe includes ASML, Lam Research, Samsung, SK hynix, Micron, MediaTek, Amazon, Alphabet, Anthropic (Nasdaq: ANT), CoreWeave, Nebius, Cloudflare, OpenAI, Meta, Intel, Arm, Qualcomm, Snowflake, CrowdStrike, Palo Alto Networks and SpaceX (Nasdaq: SPCX). SpaceX completed its IPO in June 2026 and is tracked as a public issuer for quarterly earnings, Starlink, Starship, AI infrastructure, spectrum and government contracts. Anthropic completed its IPO in November 2026 and is tracked for post-IPO filings, earnings and compute economics. Hyperscaler earnings are included for capex context. GTC, OCP, re:Invent, Ignite and investor days are monitoring targets. An undated watch item does not assert that an event or IPO is scheduled. Dividends and routine corporate actions are not seeded.

## Browsing and presentation

The calendar/list switch is at the top, without a hero banner or statistics cards. Only Calendar view is month-based. List view is one chronological, scrollable timeline containing every event across all months and years. It initially scrolls to a today marker; scroll upward for history and downward for future events. “Jump to today” restores that position. Search and filters apply to the full timeline, not a selected month. The sidebar lists every tracked company in two sections: 12 starred coverage companies and 21 other companies in research scope. On mobile, the company-universe menu exposes the same lists without pushing the calendar down.

The undated watchlist uses one compact card per company, sorted alphabetically. Expand **details & sources** for its monitoring topics, source links and event briefs. A company with several watch topics, including SpaceX, receives the same initial space as every other company. Topic count does not increase research-scope priority; only the original coverage companies receive stars. Existing dated events and the full list timeline remain available, and absent dates are never invented to populate other companies' cards.

Color shows one of four event categories, so every event has a box and the key stays short: **blue** for earnings; **teal** for conferences & keynotes (conferences, keynotes, investor days and events, product events); **amber** for capital markets & corporate (financing, IPOs and lock-ups, filings, M&A, investments, shareholder meetings, governance); and **purple** for business & product (operating updates, partnerships, launches, products, AI infrastructure). The mapping lives in `TYPE_CATEGORY` in `js/calendar-utils.js`; a new event type must be added there (a unit test enforces this). The Event filter uses the same four categories. Coverage adds a star and bolder text, not a different background. Within each calendar day, coverage (★) events are listed first, then earnings, then everything else, each by time. Weekends are hidden by default (Monday–Friday grid); a **Show weekends** toggle brings Saturday and Sunday back and is remembered in the browser, and a small "+N on Sat–Sun" chip on Friday flags any weekend-only events while they are hidden. Unconfirmed dates and timing windows (estimated, media-reported or unannounced) have dotted borders. Officially confirmed events have solid borders, including events in the future. This is independent of whether an event is past or upcoming. The legend spells out these meanings.

The compact calendar shows event titles, coverage stars and short clock times when verified; earnings use ticker labels. It omits source links and repeated status/lifecycle labels from the grid. Hover for the full title or open an event brief for full timing and evidence. Timing-window cards are compact too. Every list row and undated watch item exposes all its evidence links, deduplicated by URL, without opening a dialog. Provider estimates link to the provider calendar; company announcements and event schedules link to their evidence. Opening a brief still shows status, check timestamps, source discrepancies and all sources. Outbound URLs must use HTTPS and are rendered safely.

Multi-day conferences appear as connected bands across consecutive calendar days, with a continuation when they cross a week boundary. The band opens one event brief and represents one selectable/exportable event. Oracle AI World 2026 combines its keynote sessions, including Clay Magouyrk’s keynote, into the conference entry. Their source links and published session times remain in the brief, without separate session cards. The 2025 conference remains a separate historical edition.

CoreWeave's November 10 and Nebius's November 12, 2026 earnings calls are now **company-confirmed**, replacing earlier provider estimates of November 9 and November 10 respectively. CoreWeave's call is at 17:00 Eastern; Nebius will release results before the U.S. market opens November 12 and holds its call at 08:00 Eastern. NVIDIA's November 17 call at 14:00 Pacific was likewise verified from its October 28 issuer announcement. Historical provider discrepancies remain in the event briefs.

## Timezones and Outlook export

Hong Kong (`Asia/Hong_Kong`) is the initial default, even if the browser runs elsewhere. The user can choose Browser timezone or a named city; the preference is saved locally in that browser. Verified UTC `startAt`/optional `endAt` values drive the displayed date, time, calendar cell and list ordering. For example, Apple's November 2, 2026 14:00 Pacific call is November 3 at 06:00 in Hong Kong. The original source date/time remains in its event brief. AMD's November 3, 2026 Q3 call is normalized to 14:00 Pacific / 17:00 Eastern (06:00 Hong Kong on November 4) using its official October 6 release; the IR calendar's inconsistent PDT suffix is not used. Estimated dates with no verified clock time remain date-only.

To export, click **Select events**, check several events, then click **Download .ics**. **Select shown** selects the current filtered list or calendar month; **Clear selection** resets it. Selected events remain selected across views, months, filters and timezone changes. A multi-day conference spanning several calendar dates is selected and exported once. The website remains read-only: selection/export does not edit the public dataset.

The generated RFC 5545 `.ics` uses stable event UIDs, UTC timestamps for timed calls, exclusive end dates for all-day ranges, CRLF line endings, escaped text and UTF-8-aware 75-octet folding. Outlook displays timed events in Outlook's own timezone. No unannounced duration is invented. Date-only events export as all-day markers. Forecasts and reports are marked tentative; month/year timing windows explicitly say TIMING WINDOW and export as transparent all-day ranges so they do not mark the user busy. Truly unsourced timing cannot be selected. Import or open the downloaded file in Outlook; this is a downloadable snapshot, not a subscription or an ongoing sync.

Pure Node tests cover DST, cross-day/month/year conversion, source-time conflicts, all-day boundaries, stable IDs, deduplication, escaping, folding and uncertain-window semantics. Browser checks download actual files, test default Hong Kong on a simulated New York browser, and exercise mobile and desktop selection. Downloaded test files were also parsed with an independent iCalendar parser; access to a running Outlook client was not available.

## Data integrity and maintenance through Codex

`data/events.json` is the reviewed event store. Public visitors cannot modify it. Ask Codex to add, update or delete events, then validate and deploy the change.

- **confirmed**: a date checked against an official company announcement, event organizer page or participant schedule. The record includes source links, a check timestamp and evidence in `basis`. Release times and conference-call times are distinguished.
- **estimated**: an actual day-level estimate published by a named public provider, not our own reporting-month assumption. Sources include MarketBeat, Stock Analysis and FT Markets (whose page credits LSEG). A checked estimate is still unconfirmed; `sourceCheckedAt` is populated, but `verifiedAt` is null. Do not infer a precise release time from an estimated calendar date.
- **reported**: an attributable media-reported date when primary confirmation was not verified. This includes Anthropic’s October 14 investor day, reported by Bloomberg and read through Yahoo Finance/Stocktwits. `verifiedAt` is null. A scheduled past date does not independently prove attendance.
- **unannounced**: an undated monitoring target. IPO/public-market monitoring remains undated unless an issuer or regulator publishes a concrete milestone; do not invent a year, quarter, scenario window or listing date from commentary. Do not confuse an investor day or proposed marketing week with a listing date.

Every dated entry includes `sourceCheckedAt`, `sourceUrl`, `sourceLabel`, a `sources` array and a rationale. `dateConflict`, when present, exposes discrepancies in the event brief. Official company announcements override older provider estimates. Examples found in this review include official ServiceNow after-close timing versus a vendor's before-open label; an AMD timezone label requiring verification; MediaTek calendars disagreeing; and ASML provider confirmation flags disagreeing.

All 12 coverage companies have a sourced day-level next earnings date as of October 15, 2026. Unsourced January–March reporting-month placeholders were removed. Do not fill future quarters by extrapolating cadence. Check a public provider or company announcement first.

Dates and optional `endDate` use `YYYY-MM-DD` in the published event calendar. Conference sessions can be combined into their parent event, preserving their evidence and timing details in its brief; Oracle AI World uses this presentation. Other separately tracked keynotes remain distinct events. Published clock times are normalized to UTC instants with an IANA source timezone. The client converts those instants and their dates to the selected timezone, accounting for daylight saving. Hong Kong is the default, with an explicit Browser timezone option and common cities. Date-only entries retain their published source date; a clock time or day rollover is never invented for them. The today indicator follows the selected timezone. Past scheduled dates stay in their historical month and display “Past date”; they cannot appear in the undated radar. The October 14 ASML results, October 14 Anthropic investor day, October 12–15 OCP edition and October 6 Marvell investor day are dated entries. Future GTC editions, CEO keynotes, Ignite and re:Invent use published schedules.

Earnings events also carry `fiscalPeriod` in the form `FY2027-Q3`: the company's own fiscal year and quarter, taken from its announcement and never worked out from the calendar month (NVIDIA's November 2026 report is `FY2027-Q3`; TSMC's October 2026 report is `FY2026-Q3`). The Model updates page uses it to name the quarter that needs a model update, so it is required on every dated earnings event of a tracked model (coverage or Others): the tests fail without it, and when two events claim the same quarter. For other companies it is added when the announcement names the quarter.

Dates checked more than 14 days ago display a recheck label. Check timestamps prove a source review, not a guarantee that the schedule cannot change. Status labels distinguish estimates and media-reported dates without changing event-type colors.

### Approximate timing is distinct from an exact date

An event with `timingWindow` has `date: null` and `endDate: null`. Its window records `start`, `end`, `precision` and a human-readable `label`. Range boundaries define an uncertainty period, not scheduled event days. The list displays the label and sorts by the window start; the month calendar shows overlapping windows in a separate panel rather than filling calendar cells with a fabricated IPO date.

Anthropic's IPO is completed: the offering was priced at $83 on November 18, Nasdaq ANT trading began November 19, and the IPO plus concurrent Class N placement closed November 20. These are separate confirmed historical events; no Anthropic IPO timing window remains. OpenAI remains an undated public-market financing/IPO monitoring target only. No issuer-confirmed S-1, roadshow, pricing, trading debut, listing timetable, year, quarter or scenario window is assumed; commentary is not a calendar event.

An industry event may have no tracked company: it then requires an `organizer` and primary event evidence. MIT AI Conference is such an event. Do not imply that tracked companies are participants merely to populate a company field. Newly verified conference dates include MIT AI Conference (October 17, 2026), Cloudflare Connect (October 19–21, 2026) and Oracle AI World (October 25–28, 2026). Oracle's October 13–16, 2025 edition is retained as a separate historical event. “Agenti Conference” remains to be identified rather than guessing its organizer or date.

### Check public sources

```sh
python3 scripts/refresh_events.py
```

This dependency-free command checks company pages, official event metadata and cited provider calendars with TLS verification, at most four concurrent requests and 20-second timeouts. It writes `data/source-checks.json` with retrieval results, candidate evidence and explicitly published estimates in `publishedEstimate`.

The provider parser only accepts explicitly labeled next earnings estimates from supported providers. It rejects unlabeled historic earnings dates and dates already in the past. Company dates must still be checked against primary announcements: a provider can retain an estimate label after a company has announced its date. JSON event metadata is staged for review; its date may refer to an earnings call rather than a release time.

The command never automatically modifies reviewed events or promotes a publication date to an event date. Review the staged evidence in Codex, resolve conflicting sources and update the relevant record. Do not add duplicates when replacing a provider estimate with a company-confirmed date. Update review timestamps only for evidence actually checked. A partial source-check run is explicitly partial; HTTP 200 alone does not prove a JavaScript calendar was rendered.

The source-check report is linked from the website footer. Current reviewed earnings sources and their timestamps are also included in each event brief, including multiple sources where useful. Static publisher pages can lag; vendor estimates are not promises.

There is no live licensed Bloomberg or Refinitiv API connection. Bloomberg reporting is attributed through public reporting; FT Markets' public forecasts page credits LSEG for data. Neither is represented as authenticated terminal access. Visitors cannot edit events (the Model updates page saves only its own file, on its own branch). Manual changes remain available through Codex or Claude; the daily 3 a.m. Claude routine below is the recurring maintenance path.

## Model updates

`models.html` loads its styles and scripts with a version tag (`?v=…`), so a browser never pairs a new page with yesterday's script; change the tag in `models.html` whenever its CSS or JS changes.

`models.html` answers one question for the team: **which earnings models still need updating, and who has them?** It uses the calendar's theme and only looks at earnings.

**Which models.** The calendar's own coverage companies (marked ★; a company added to coverage there is tracked here from then on, as Anthropic was) plus a second group, **Others**, listed in `data/model-tracker.json`: Qualcomm, Arm, Cloudflare, CrowdStrike and Palo Alto Networks.

**Where the pending list comes from.** Nobody maintains it by hand. Each Earnings event of a tracked model is one quarter, named by the event's `fiscalPeriod`. A quarter counts as reported once its event is `confirmed` and its date has passed (the published clock time if there is one, otherwise the end of that Hong Kong day). An estimated or media-reported date never counts as reported. The daily routine keeps those events current, so the list follows the calendar.

**One card per model.** The board tracks models, not quarters: each model has exactly one card, for its latest reported quarter (its *current* quarter; a quarter marked as needing no update is passed over). A model is ready to publish only when it has the latest results, so the card's column is the status of that quarter. When a company reports, the model's card moves to **Needs update** for the new quarter, even if the previous quarter was done but not yet published: that model is no longer ready to publish. The card notes the earlier work (*Q3 FY2026 done 9 Dec · Shaun Sarker, not published*), and History shows that quarter as *Rolled into Q4 FY2026*. If the model was still in progress when the new results came out, it stays in progress with the same analyst (*Carried over from Q3 FY2026*); that analyst is saved with the new quarter at the next click on the card.

**The steps.** Needs update → *choose an analyst* → In progress → **Mark done** → Done · to publish → **Mark published** → Published. Published means the updated model is published and converted to the final model, so the Published column holds the models whose clients have the latest results. Each step records its Hong Kong date, and the model that has waited longest is always at the top. Mistakes are easy to take back: every click can be undone from the message that follows it, and the small **‹** and **›** at the top right of each card move it one step back or forward at any time without opening it (back: In progress → Needs update, Done → In progress, Published → Done; forward on a Needs update card opens the list of names). The analyst's name on a card is a menu, so a wrong name can be corrected in place, also after the update is done or published (the assigned date stays). Open a card to correct a date, change the analyst, add a note, move a quarter back further, or mark it as needing no update.

Every unfinished quarter earlier than a model's current quarter (under Needs update, In progress or Done) is rolled into the current one and stays only in History and the model's page; a quarter already published stays published. If an earlier quarter was in fact published before the newer results came out, open it and set its published date.

**Lag.** Clients can only download published models, so the Lag view (next to Board; `models.html#lag`) shows for each model the latest published quarter and how far it trails the results: one horizontal bar per model on a shared time axis that ends today, with a segment for each quarter reported since, starting on its Hong Kong report date and coloured by where its update stands (needs update, in progress, done but not published). Next to it: how many quarters behind, for how many days, and the next step. The longest lag is at the top; models with nothing behind say *Up to date*, and Others that have never been published are listed separately as being built. Hover over or tab to a segment for its dates; click it to open that quarter. A quarter reported before the tracker started and not yet updated can be added from the model's page with its report date, so the lag is measured from the right day.

**Plan.** Upcoming earnings can be given to an analyst ahead of time; the workload table shows what each analyst has in progress, planned, done and recently published. A planned quarter moves to In progress by itself once the company reports. The address `models.html#plan` opens this view directly.

**History.** Every quarter of every model stays on record with its analyst and its assigned, done and published dates, and each quarter keeps a change log of who changed what and when. History from before the tracker can be added from a model's page (*Add an earlier quarter*); a past quarter can be recorded as published even when the analyst or the done date was not kept. The History view downloads as CSV.

### Saving and the team key

The site has no server. Saved updates live in one file, `model-updates.json`, on the **`model-tracker-data`** branch of this repository, and the page writes to it through the GitHub API. Every change is a commit under the analyst's name, so nothing is ever overwritten without a trace; the page's *Full change log* link opens that history. If two people save at the same moment, both changes are kept.

Viewing needs nothing. Editing needs the **team key**, a GitHub fine-grained personal access token that each teammate pastes once per browser (*Unlock editing*) together with their name. The key stays in that browser's storage and is only ever sent to `api.github.com`.

To create the key (repository owner, once):

1. GitHub → **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**.
2. Repository access: **Only select repositories** → `global-tech-team-features`.
3. Permissions → Repository permissions → **Contents: Read and write**. Nothing else.
4. Choose the longest expiry offered, generate, and share the `github_pat_…` value with the team privately. Never commit it.

The first save creates the `model-tracker-data` branch by itself. When the key expires or is revoked, the page says so and asks for the current one; unsaved changes wait and are saved after unlocking again. To take access away from someone, revoke the key on the same GitHub page and share a new one.

What the key allows: reading and changing files in this one repository, including the published site, and nothing else on the account. Share it only with people who may do that. The repository is public, so the saved updates (analyst names, dates and notes) are public too; do not put anything confidential in a note.

To change the analysts or the Others group, edit `data/model-tracker.json`. A model taken off the list keeps its history.

### Daily snapshot

`node scripts/model_tracker.cjs --backup`, run by the daily routine, copies the saved updates into `data/model-tracker-backup.json` on the default branch. The page falls back to that snapshot, view-only and saying so, when GitHub cannot be reached, and it is a second copy of the team's history. The script only replaces the snapshot with data that is at least as complete: if the saved file is damaged, older or missing quarters, it keeps the snapshot and fails with an explanation. Without `--backup` it just prints the pending list, the lag of each published model (the quarter clients can download and the quarters reported since) and the calendar checks.

### If updates go missing

Nothing is deleted by the page, so the data can always be put back.

- **A wrong change:** open the quarter and correct it, or use its *Move back* buttons. The change log keeps both.
- **The saved file was damaged or reset:** on GitHub, open `model-updates.json` on the `model-tracker-data` branch → *History*, open the last good version, and commit its contents as the file again.
- **The branch was deleted:** restore it from GitHub's *Branches* page if it is still offered there. Otherwise rebuild it from the snapshot (yesterday's, or an earlier one from that file's history on the default branch):

  ```sh
  git show origin/claude/build-tech-finance-site-HRNbI:data/model-tracker-backup.json > /tmp/snapshot.json
  git switch --orphan model-tracker-data
  python3 -c "import json; json.dump(json.load(open('/tmp/snapshot.json'))['state'], open('model-updates.json', 'w'), indent=1)"
  git add model-updates.json && git commit -m "Restore model updates from the daily snapshot" && git push origin model-tracker-data
  ```

After putting back an earlier version, teammates reload the page (a page that had already loaded newer data refuses to save over an older file), and the next snapshot run needs `--replace-snapshot` once to accept it.

## Broker picks

`broker-picks.html` answers: **which stocks does each major broker like best this year, in what order, at what target price, and why?** It has three views over one reviewed file, `data/broker-picks.json`:

- **By broker:** each broker's lists (US chips, Asia memory, software, its house list…), with the stocks in the broker's order. Open a list for the target, rating, reason and source of every stock.
- **By stock:** how many brokers prefer each stock, which of them put it first, and the range of their targets.
- **Changes:** every dated change: a new first choice, a stock added or dropped, a target moved.

A number appears next to a stock only when the broker itself stated an order or named a first choice. A plain Buy rating is not a pick. Each target carries its date, each list its public sources, and a list known only from blogs or social posts has a dotted border. Missing details say "Not reported". The information comes from public reports of the brokers' notes; there is no terminal feed and no broker PDF behind it, so a list can be incomplete or late. CLSA's own picks are left out.

Lists stay as they are until a broker changes them. `python3 scripts/broker_picks.py check` tests the dataset against these rules, `… log` compares it with the last commit and writes the changes into the change log, and `… private-copy --out DIR` builds a copy that can be published on its own. The full rules and the scheduled check are in [docs/broker-picks-routine.md](docs/broker-picks-routine.md).

## Daily 3 a.m. routine and email brief

The calendar is maintained by a **Claude Code scheduled task, "Global Tech 3am daily brief"**, which starts at **02:37 Asia/Hong_Kong every day** in a fresh cloud session. It researches what happened overnight and what is coming, edits `data/events.json` under the rules above, runs the checks, refreshes the Model updates snapshot and prints that page's pending list, pushes the reviewed data to the default branch (which triggers `.github/workflows/deploy-pages.yml`), and then emails the team brief to `hangyul.son@clsa.com`.

The brief (`scripts/daily_brief.py`) covers **Today**, the **next 7 days** and the **next 30 days (days 8–30)** in Hong Kong time, plus up to four overnight top stories and short calendar notes. It is written for quick reading: large type, generous line spacing, and each window grouped into Earnings, Conferences & keynotes (one row per conference), Coverage company events and Other companies (condensed). Coverage-company events are starred ★ and highlighted, as on the website, which keeps the full detail. The routine sends it from the owner's connected Gmail account through the Gmail connector attached to the scheduled task; the Resend API (key saved as a network secret for `api.resend.com`, never in the repository) is an optional fallback. Preview it with `python3 scripts/daily_brief.py --result unchanged --dry-run --html-out /tmp/brief.html`.

The full routine prompt, schedule, email setup and how to change them are in [docs/daily-claude-routine.md](docs/daily-claude-routine.md). The earlier native Codex specification ([docs/daily-codex-task.md](docs/daily-codex-task.md)) was never registered and is superseded; do not register it alongside the Claude routine. Legacy `scripts/weekly_refresh.py` and `scripts/send_weekly_email.py` remain inactive. An incomplete source review is reported in the email's exceptions rather than hidden; no routine guarantees exhaustive or error-free coverage.

## Public hosting

The site can be served worldwide without an application server, database or visitor login. It is prepared for either hosting option:

- **GitHub Pages:** the existing `deploy-pages.yml` validates and builds the static artifact, then deploys on pushes to `main` or `claude/build-tech-finance-site-HRNbI`, or manual workflow dispatch. Configure the repository's Pages source to **GitHub Actions**. The redundant Jekyll deployment was removed because the site has no Jekyll dependency.
- **Netlify:** connect this repository; `netlify.toml` runs the static copy build and publishes `_site`.

The public calendar is deployed through GitHub Pages at https://hangyul-son.github.io/global-tech-team-features/. Source updates require a repository change and successful deployment; the daily 3 a.m. Claude routine performs both automatically (see docs/daily-claude-routine.md). Deployments also ensure the Pages source is GitHub Actions where the token permits it, so an unrelated branch does not replace the calendar. If GitHub refuses that setting change, a repository administrator must select **Settings > Pages > Source > GitHub Actions** once. The cloud development environment's Publish action snapshots the development machine; it does not publish this website to GitHub Pages or Netlify.

## Targeted source additions · October 18, 2026

Sixteen official-source events were added without changing the 12/20 company universe: TSMC monthly revenue publication dates (October, November and December revenue), Adobe MAX and its opening keynote, Adobe Summit 2027, Workday Rising US and EMEA, ServiceNow Knowledge 2027, three Oracle AI World keynotes, Salesforce TDX and Dreamforce 2027, CES 2027, and Workday's October 13 financial analyst day. The NVIDIA GTC 2027 entry now displays the official FAQ's broader March 14–18 range as a discrepancy alongside the March 15–18 core conference dates. The dataset retains October 15 as the last complete universe review; October 18 is marked as a targeted update, not an exhaustive recheck. Monthly revenue is shown as a separate **Operating update** type and never misrepresented as an earnings call.

The previous Workday investor-relations events URL returned HTTP 404 in the October 15 source check. The company-universe link now points to the working official investor-relations homepage; the historical source-check report retains the original failed retrieval.
