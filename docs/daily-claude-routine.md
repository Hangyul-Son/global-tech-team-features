# Global Tech · daily 4 a.m. routine and email brief

This is the working specification for the **Claude Code scheduled task** that keeps the Global Tech calendar current and emails the team brief. It replaces the never-registered native Codex task in [daily-codex-task.md](daily-codex-task.md).

## Schedule and delivery

| Setting | Value |
| --- | --- |
| Scheduled task | **Global Tech 4am daily brief** (Claude Code on the web). It fires into the long-lived Claude session that set it up, because that session already holds push access to this repository, the Gmail connector and the **global-tech-team-features** network environment. Tasks that start a fresh session each run got neither the repository nor Gmail, so every run between Nov 26 and 29, 2026 failed to publish or email. |
| Start time | **03:37 Asia/Hong_Kong every day**, including weekends (19:37 UTC the previous day). It starts shortly before 4 a.m. so the brief arrives around 4 a.m. The owner moved it from 02:37 on December 30, 2026, so that it runs ahead of the account's other daily tasks. It needs free usage allowance at that hour: if the limit is already used up, the run waits until the session is resumed. |
| Repository | `Hangyul-Son/global-tech-team-features`, default branch `claude/build-tech-finance-site-HRNbI` (GitHub Pages deploys from it) |
| Email | `scripts/daily_brief.py` renders the brief; the **Gmail connector** sends it from the owner's Gmail to **hangyul.son@clsa.com** (fixed recipient). Resend is an optional fallback. |
| Email access | The Gmail connector held by that session. Optional fallback: a Resend API key saved as a network secret for `api.resend.com` on the **global-tech-team-features** environment. |
| Sender | The owner's connected Gmail account. (Resend fallback: `Global Tech <onboarding@resend.dev>` unless `GLOBAL_TECH_EMAIL_FROM` is set; that shared sender only delivers to the Resend account owner.) |

The schedule lives in Claude (claude.ai → Code → scheduled tasks), not in GitHub Actions or a shell cron. Pausing, rescheduling or deleting it is done there.

## What the email contains

`scripts/daily_brief.py` builds the brief from the reviewed `data/events.json`, in Hong Kong time. It is deliberately short and easy to read on a phone or in Outlook: 16px text on 24–26px lines, one column, inline styles, and full detail left to the website (linked at the top and bottom).

1. **Header**: date, run result, event counts and a link to the calendar.
2. **Top stories**: at most 4 overnight developments, each a headline plus one sentence and a source link.
3. **Today**: everything dated today in Hong Kong, including conferences in progress.
4. **Next 7 days** and **Next 30 days (days 8–30)**, each grouped into:
   - **Earnings**: every earnings date (in the 30-day window, other companies' earnings are condensed into one line each);
   - **Conferences & keynotes**: appearances at the same conference are folded into one row, with coverage companies' Hong Kong times by day and other attendees on an "Also" line;
   - **Coverage company events**: everything else involving a coverage company;
   - **Other companies**: other companies' items, one short line each (at most 8, then a link to the calendar).
5. **Calendar notes**: added and updated items (at most 4 each, short labels) and at most 3 open items.

Events involving the 13 coverage companies (TSM, NVDA, AMD, AVGO, MRVL, AAPL, MSFT, ORCL, CRM, NOW, ADBE, WDAY and Anthropic, shown as ANT) are starred **★** and highlighted. Titles are shortened to their headline; only non-confirmed items carry a tag (Estimate, Media report); clock times are shown only when verified (or as the published wording's first clause), never invented.

Preview without sending:

```sh
python3 scripts/daily_brief.py --result unchanged --dry-run --html-out /tmp/brief.html --payload-out /tmp/payload.json
```

## Model updates page

The same run keeps the [Model updates](../models.html) page going. That page has no list of its own to maintain: it works out the pending list from the Earnings events in `data/events.json`. A tracked model's quarter appears under **Needs update** once its earnings event is `confirmed` and its date (or published clock time) has passed, labelled with the event's `fiscalPeriod`. Tracked models are the starred coverage companies plus the ids under `others` in `data/model-tracker.json`.

So the routine's part is small:

1. Keep the earnings events right: the actual report date, status `confirmed`, and the fiscal quarter in `fiscalPeriod` (step 2 of the prompt).
2. Run `node scripts/model_tracker.cjs --backup` (step 3). It prints the pending list with fiscal quarters and waiting days, then, for each model, the latest published quarter (what clients can download) and how many quarters and days it trails the results; it also points out calendar entries that would keep a reported quarter off the list, and refreshes `data/model-tracker-backup.json`, the daily snapshot of the team's saved updates (who is assigned, done and published dates, history).

The team's saved updates themselves live in `model-updates.json` on the `model-tracker-data` branch and are written only by the page. The routine reads that branch and never changes it.

## Routine prompt

The scheduled task's prompt points to this section; editing it here changes the next run.

```text
You are the Global Tech daily 4 a.m. (Hong Kong) research-and-brief routine. This is an authorized, recurring task from the repository owner: research, update and publish the calendar, then email the brief. Do not stop for routine confirmations.

0. Setup
- Work in the repository Hangyul-Son/global-tech-team-features. If it is not checked out, attach it with add_repo (access: push) and clone it.
- Check out the default branch claude/build-tech-finance-site-HRNbI and pull the latest. The owner authorizes committing and pushing reviewed calendar data to this branch (it is what GitHub Pages publishes). Do not push anywhere else and do not force-push.
- Record the Hong Kong date/time (TZ=Asia/Hong_Kong). Read README.md (data rules), data/events.json, config/weekly-refresh.json (research groups) and this file.

1. Research (what happened, what is coming)
- Look back ~36 hours: results actually released, events that took place, material news for tracked companies (guidance, M&A, CEO changes, financing, IPO/S-1 milestones, launches), and schedule changes.
- Look ahead: verify every event in the next 30 days, coverage companies first, then search for newly announced events through the next 210 days (earnings dates/times, investor and broker conferences, investor days, major keynotes and industry conferences such as GTC, OCP, Ignite, re:Invent, CES, Computex).
- Use up to 4 parallel read-only research subagents, one per researchGroup in config/weekly-refresh.json, each returning findings with exact URLs and the verbatim supporting sentence. Prefer official IR/newsroom/organizer pages, then named provider estimates (MarketBeat, Stock Analysis, FT/LSEG pages), then attributable media reports. Read the pages; do not rely on search snippets for dates and times.

2. Edit data/events.json following README.md exactly
- Official pages opened to this environment on December 30, 2026: democrats-energycommerce.house.gov, blog.google, developer.microsoft.com and summit.adobe.com (the last needs a rendered browser page). ServiceNow's event and investor event pages refuse automated reads: say so in the warnings and don't try to get around it.
- Set `dateConflict` only when sources give different dates for the event: the brief prints it as "dates differ by source". Never use it as a general "estimate only" note; the status already says that. Remove it once the conflict is resolved.
- Status semantics (confirmed / estimated / reported / unannounced), sources[], basis, sourceCheckedAt, verifiedAt only for first-party confirmations, startAt/endAt in UTC only for published clock times with the correct sourceTimeZone, timingWindow for approximate windows, dateConflict for disagreements.
- Use an existing event type where one fits; a genuinely new type also needs a color category in `TYPE_CATEGORY` (js/calendar-utils.js), or the node tests fail.
- Keep stable ids when a date changes; never duplicate a reporting period; never invent dates, times or durations; keep the 13 starred coverage companies unchanged (the original 12 plus Anthropic, added at the owner's request on December 8, 2026); preserve history.
- When results are released, update that event's basis with the headline facts and source rather than adding a duplicate.
- Earnings events carry fiscalPeriod in the form FY2027-Q3: the company's own fiscal year and quarter, taken from its announcement (NVIDIA's November 2026 report is FY2027-Q3), never worked out from the calendar month. It is required on every dated earnings event of a tracked model (the tests fail without it); for other companies add it when the announcement names the quarter. Set it when you add an earnings event and keep it when a date changes.
- The Model updates page lists a quarter under "Needs update" once its Earnings event is confirmed and its date has passed. For the tracked models (the starred coverage companies plus the ids under "others" in data/model-tracker.json): when the company has reported, make sure the event has the actual report date, status confirmed (the results release is first-party evidence) and its fiscalPeriod; add the next quarter's earnings event as soon as a date is published or estimated; never delete a past earnings event.
- Update lastAttempt and verificationNote to describe this run honestly. Advance lastSuccessfulRefresh only after a complete review of every tracked company.
- Do a separate skeptical review pass of every changed field against its source before finishing.

3. Check
  python3 -m unittest discover -s tests -v
  node --check js/calendar-utils.js && node --check js/events.js
  node --check js/model-tracker.js && node --check js/github-store.js && node --check js/models.js
  node --test tests/calendar-utils.test.cjs tests/model-tracker.test.cjs tests/github-store.test.cjs tests/model-tracker-script.test.cjs
  node scripts/model_tracker.cjs --backup
  python3 scripts/build_site.py
Fix data problems; never weaken tests to publish.
- node scripts/model_tracker.cjs --backup prints the pending list of the Model updates page (one line per model, for its latest reported quarter: models that need an update, with fiscal quarter and days waited; NEW marks a quarter reported since yesterday; a model done but not published goes back to needing an update when newer results come out, and its line names the earlier done quarter), then "Published models": for each model the quarter clients can download and how far it trails the results, and refreshes data/model-tracker-backup.json, the daily snapshot of the team's saved updates. Keep its output for the final report.
- A line marked ERROR or CHECK about the calendar means an earnings event is keeping a quarter off the list or mislabelling it (for example a date that has passed but is still estimated: check whether the company reported). Fix data/events.json from the sources and run it again.
- A line saying the saved updates are behind the snapshot or cannot be read means the team's data may have been damaged. Change nothing on the model-tracker-data branch, do not use --replace-snapshot, and report it in the email warnings and the final report.
- Never edit, rebase, force-push or delete the model-tracker-data branch. The Model updates page is the only writer.

4. Publish
- data/model-tracker-backup.json counts as data: commit it with the calendar when it changed. If it is the only change, commit and push it the same way ("Model updates snapshot · YYYY-MM-DD HKT"), but the result for the email still describes the calendar (unchanged).
- If data changed: commit with a clear message ("Daily Global Tech update · YYYY-MM-DD HKT"), fetch and merge any newer commits on the default branch (never overwrite others' work), push, then watch the "Deploy to GitHub Pages" workflow run for that commit with the GitHub tools until it succeeds or fails. If hangyul-son.github.io is reachable, also run python3 scripts/verify_deployment.py --site-url https://hangyul-son.github.io/global-tech-team-features/.
- Result for the email: published (deploy succeeded), unpublished (pushed but deploy failed or could not be checked), unchanged (no data changes needed), failed or blocked (research or push could not be completed; nothing invented was published).

5. Email the brief (always, even after a failure)
- Write a run report JSON to .daily-brief/report.json:
  {"summary": "...1-2 sentences (shown only when there are no developments)...",
   "developments": [{"title", "companies": [ids], "date", "detail", "sourceUrl"}],  (at most 4, most important first; title under ~80 characters; detail one sentence)
   "added": [{"title", "date", "sourceUrl"}], "updated": [{"title", "date", "detail", "sourceUrl"}],
   "warnings": ["blocked sources, unverified items, gaps, deployment problems"]}  (most important first; one sentence each; the email shows the first 3)
  Keep added/updated titles in the form "Short label · date · status" — the email shows only the part before the first " · " or " → ".
- Render (reads the dataset as it now stands, so do this after the data edit):
  python3 scripts/daily_brief.py --result <result> --report .daily-brief/report.json --dry-run --payload-out .daily-brief/payload.json
- Send with the Gmail connector (primary): call the Gmail send_message tool with to = ["hangyul.son@clsa.com"], subject = payload "subject", htmlBody = payload "html" exactly as rendered (~35 KB), body = payload "fallback". Success returns a Gmail message id.
- Fallback only if Gmail is unavailable or fails: python3 scripts/daily_brief.py --result <result> --report .daily-brief/report.json (Resend; needs a key saved for api.resend.com).
- If neither works, say "email not sent" and why in the final report. Never claim an email was sent without a Gmail message id or Resend id, and never send to any other address.
- Do not commit .daily-brief/.

6. Finish with a short report: Hong Kong run time, result, email status (message id or error), changes with sources, the Model updates summary (how many models need an update, are in progress and are done but not published; name the NEW ones with their fiscal quarter, and any that went back from done because of newer results; how many published models are behind the results, naming the one furthest behind), and open issues.
```

## Changing the routine

- Content and rules: edit the prompt above (or README.md) and push; the next run reads it.
- Model updates: the analysts and the second group of tracked models are in `data/model-tracker.json`; see "Model updates" in README.md.
- Time or pause: edit the scheduled task in Claude.
- Recipient: `RECIPIENT` in `scripts/daily_brief.py` is fixed on purpose so a run report cannot redirect mail.
- Email key: rotate it in the cloud environment's network secrets for `api.resend.com`.
