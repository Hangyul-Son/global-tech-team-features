#!/usr/bin/env node
'use strict';
/* Daily check for the Model updates page (models.html).

   Prints the pending list exactly as the page works it out, one line per model for its
   latest reported quarter: which models still need an update, with the fiscal quarter and
   the days waited; what is in progress; what is done but not yet published (a model is
   ready to publish only once it has the latest results); who
   reports next; and, for each model, the latest published quarter (what clients can
   download) and how far it trails the results. It reads the same calendar with the same rules (js/model-tracker.js),
   so the page and this list cannot disagree.

     node scripts/model_tracker.cjs            the pending list and calendar checks
     node scripts/model_tracker.cjs --backup   also copy the team's saved updates from the
                                               data branch into data/model-tracker-backup.json
     --json                print everything as JSON
     --now <ISO time>      work as if it were this moment
     --root <directory>    work in another checkout
     --remote <name>       git remote that holds the data branch (default: origin)
     --replace-snapshot    with --backup: accept saved updates that are behind the snapshot

   Exit code 1 means something needs attention (the lines marked ERROR say what);
   lines marked CHECK are reminders and do not fail the run. */

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const Tracker = require('../js/model-tracker.js');

const UPCOMING_DAYS = 14;
const BACKUP_FILE = 'data/model-tracker-backup.json';

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function parseArgs(argv) {
  const options = { backup: false, json: false, replace: false, now: new Date(), root: path.resolve(__dirname, '..'), remote: 'origin' };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const value = () => {
      index += 1;
      if (index >= argv.length) throw new Error(`${arg} needs a value.`);
      return argv[index];
    };
    if (arg === '--backup') options.backup = true;
    else if (arg === '--json') options.json = true;
    else if (arg === '--replace-snapshot') options.replace = true;
    else if (arg === '--now') {
      options.now = new Date(value());
      if (!Number.isFinite(options.now.getTime())) throw new Error('--now needs a time such as 2026-12-08T04:00:00Z.');
    } else if (arg === '--root') options.root = path.resolve(value());
    else if (arg === '--remote') options.remote = value();
    else throw new Error(`Unknown option ${arg}.`);
  }
  return options;
}

// ---- calendar checks ----
// Errors are things that are wrong whatever the date; reminders depend on today.
function checkCalendar(dataset, config, now) {
  const errors = [];
  const reminders = [];
  const companies = new Map((dataset.companies || []).map(company => [company.id, company]));
  if (!Array.isArray(config.analysts) || !config.analysts.length) errors.push('data/model-tracker.json lists no analysts.');
  for (const id of config.others || []) {
    if (!companies.has(id)) errors.push(`${id} is listed under "others" in data/model-tracker.json but is not a company in data/events.json.`);
    else if (companies.get(id).coverage) reminders.push(`${id} is a coverage company and is also listed under "others"; it is shown under coverage.`);
  }
  const built = Tracker.buildItems({ events: dataset.events, companies: dataset.companies, config, state: Tracker.emptyState(), now });
  for (const problem of built.problems) errors.push(problem.message);

  const earnings = (dataset.events || []).filter(event => event.type === 'Earnings');
  for (const model of built.models) {
    const own = earnings.filter(event => (event.companies || []).includes(model.id));
    if (!own.length) {
      reminders.push(`${model.ticker} has no earnings event in the calendar, so nothing appears for it.`);
      continue;
    }
    for (const event of own) {
      if (event.fiscalPeriod !== undefined && event.fiscalPeriod !== null && !Tracker.parsePeriod(event.fiscalPeriod)) {
        errors.push(`${event.id}: fiscalPeriod "${event.fiscalPeriod}" is not in the form FY2027-Q3.`);
      }
    }
    const dated = own.filter(event => Tracker.parsePeriod(event.fiscalPeriod) && Tracker.earningsDay(event))
      .sort((a, b) => Tracker.earningsDay(a).localeCompare(Tracker.earningsDay(b)));
    for (let index = 1; index < dated.length; index += 1) {
      const [earlier, later] = [dated[index - 1], dated[index]];
      if (Tracker.comparePeriods(later.fiscalPeriod, earlier.fiscalPeriod) < 0) {
        errors.push(`${model.ticker}: ${Tracker.formatPeriod(later.fiscalPeriod)} is dated ${Tracker.earningsDay(later)}, after ${Tracker.formatPeriod(earlier.fiscalPeriod)} on ${Tracker.earningsDay(earlier)}. One of the fiscal quarters is wrong.`);
      }
    }
    for (const event of own) {
      const day = Tracker.earningsDay(event);
      if (!day || event.status === 'confirmed' || day >= built.today) continue;
      const quarter = Tracker.parsePeriod(event.fiscalPeriod) ? Tracker.formatPeriod(event.fiscalPeriod) : event.title;
      reminders.push(`${model.ticker} ${quarter}: the ${event.status} date ${day} has passed but the event is not confirmed, so the quarter is not on the pending list. Check whether the company has reported and update the event.`);
    }
  }
  return { errors, reminders };
}

// ---- the pending list ----
function pendingList(dataset, config, state, now) {
  const built = Tracker.buildItems({ events: dataset.events, companies: dataset.companies, config, state, now });
  const tracked = built.items.filter(item => item.tracked);
  const current = Tracker.currentItems(tracked); // one per model
  const yesterday = Tracker.addDays(built.today, -1);
  const horizon = Tracker.addDays(built.today, UPCOMING_DAYS);
  const row = item => ({
    key: item.key,
    model: item.model,
    ticker: item.ticker,
    name: item.modelName,
    group: item.group,
    period: item.period,
    quarter: item.periodLabel,
    earningsDate: item.earningsDate,
    dateStatus: item.dateStatus,
    waitingDays: item.waitingDays,
    analyst: item.analyst,
    assignedAt: item.assignedAt,
    doneAt: item.doneAt,
    // Earlier work rolled into this quarter's update, e.g. a done update never published.
    earlier: item.earlier ? { quarter: item.earlier.periodLabel, step: item.earlier.baseStage, analyst: item.earlier.analyst, doneAt: item.earlier.doneAt } : null,
    carriedOver: Boolean(item.carriedFrom),
    // Reported since yesterday's run: new on the list.
    isNew: Boolean(item.reported && item.earningsDate && item.earningsDate >= yesterday && !item.manual),
  });
  // What clients can download: models being built that were never published are left out.
  const lag = Tracker.lagSummaries(built.models, built.items, built.today)
    .filter(summary => summary.group === 'coverage' || summary.status !== 'unpublished')
    .sort(Tracker.compareLag)
    .map(summary => ({
      model: summary.id,
      ticker: summary.ticker,
      name: summary.name,
      group: summary.group,
      status: summary.status,
      published: summary.published ? { quarter: summary.published.periodLabel, period: summary.published.period, publishedAt: summary.published.publishedAt } : null,
      behind: summary.behind.map(entry => entry.periodLabel),
      since: summary.since,
      sinceExact: summary.sinceExact,
      lagDays: summary.lagDays,
      newest: summary.newest ? { quarter: summary.newest.periodLabel, step: summary.status, analyst: summary.newest.item ? summary.newest.item.analyst : null } : null,
    }));
  return {
    today: built.today,
    lag,
    needs: Tracker.itemsInStage(current, 'needs').map(row),
    progress: Tracker.itemsInStage(current, 'progress').map(row),
    done: Tracker.itemsInStage(current, 'done').map(row),
    upcoming: Tracker.itemsInStage(tracked, 'upcoming').filter(item => item.earningsDate && item.earningsDate <= horizon).map(row),
  };
}

// ---- snapshot of the saved updates ----
function readSnapshot(root) {
  const empty = { snapshotAt: null, source: null, state: Tracker.emptyState() };
  const file = path.join(root, BACKUP_FILE);
  if (!fs.existsSync(file)) return empty;
  const raw = readJson(file);
  return { snapshotAt: raw.snapshotAt || null, source: raw.source || null, state: Tracker.normalizeState(raw.state) };
}

function git(root, args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000, maxBuffer: 256 * 1024 * 1024 });
}

// The saved updates as they are on the data branch right now.
function fetchSaved(root, storage, remote) {
  const firstLine = error => String((error && (error.stderr || error.message)) || '').trim().split('\n').filter(Boolean).pop() || 'unknown error';
  try {
    git(root, ['fetch', '--quiet', '--no-tags', remote, storage.branch]);
  } catch (error) {
    if (/couldn't find remote ref/i.test(String(error.stderr || ''))) return { status: 'none' };
    return { status: 'unreachable', detail: firstLine(error) };
  }
  const commit = git(root, ['rev-parse', 'FETCH_HEAD']).trim();
  try {
    return { status: 'ok', commit, text: git(root, ['show', `FETCH_HEAD:${storage.path}`]) };
  } catch (error) {
    if (/does not exist|exists on disk, but not in/i.test(String(error.stderr || ''))) return { status: 'none' };
    return { status: 'unreachable', detail: firstLine(error) };
  }
}

// Copies the saved updates into the snapshot file. The snapshot is only ever replaced by
// data that is at least as complete: a damaged, older or shorter file is reported and the
// snapshot is kept, so it stays usable for putting things back.
function refreshSnapshot(options, storage) {
  const previous = readSnapshot(options.root);
  const fetched = fetchSaved(options.root, storage, options.remote);
  if (fetched.status === 'none') {
    return { state: previous.state, changed: false, note: `nothing has been saved on the page yet (no ${storage.path} on the ${storage.branch} branch)` };
  }
  if (fetched.status === 'unreachable') {
    return { state: previous.state, changed: false, reminder: `The saved updates could not be fetched (${fetched.detail}). The snapshot was left as it is.` };
  }
  let state;
  try {
    state = Tracker.normalizeState(JSON.parse(fetched.text));
  } catch (error) {
    return { state: previous.state, changed: false, error: `${storage.path} on the ${storage.branch} branch cannot be read (${error.message}). The snapshot was kept. See "If updates go missing" in README.md.` };
  }
  const count = value => { const total = Object.keys(value.records).length; return `${total} ${total === 1 ? 'quarter' : 'quarters'}`; };
  const lost = Object.keys(previous.state.records).filter(key => !(key in state.records));
  if (!options.replace && (state.rev < previous.state.rev || lost.length)) {
    const missing = lost.length ? ` Missing: ${lost.slice(0, 6).join(', ')}${lost.length > 6 ? ` and ${lost.length - 6} more` : ''}.` : '';
    return {
      state: previous.state,
      changed: false,
      error: `The saved updates on the ${storage.branch} branch (revision ${state.rev}, ${count(state)}) are behind the snapshot (revision ${previous.state.rev}, ${count(previous.state)}).${missing} Updates may have been removed. The snapshot was kept. See "If updates go missing" in README.md.`,
    };
  }
  if (JSON.stringify(previous.state) === JSON.stringify(state)) {
    return { state, changed: false, note: 'the snapshot is up to date' };
  }
  const snapshot = { snapshotAt: options.now.toISOString(), source: { branch: storage.branch, path: storage.path, commit: fetched.commit }, state };
  fs.writeFileSync(path.join(options.root, BACKUP_FILE), `${JSON.stringify(snapshot, null, 1)}\n`);
  return { state, changed: true, note: `snapshot refreshed in ${BACKUP_FILE}` };
}

// ---- output ----
function describe(result) {
  const lines = [];
  const pad = (text, width) => String(text).padEnd(width);
  const days = count => (count === null || count === undefined ? '' : count === 1 ? '1 day' : `${count} days`);
  const earlier = item => {
    if (!item.earlier) return '';
    if (item.carriedOver) return `(carried over from ${item.earlier.quarter})`;
    if (item.earlier.step === 'done') return `(${item.earlier.quarter} done ${item.earlier.doneAt}${item.earlier.analyst ? ` by ${item.earlier.analyst}` : ''}, not published)`;
    return `(${item.earlier.quarter} was in progress${item.earlier.analyst ? ` with ${item.earlier.analyst}` : ''})`;
  };
  const line = (item, rest) => `  ${pad(item.ticker, 10)} ${pad(item.quarter, 10)} ${[...rest, earlier(item)].filter(Boolean).join('  ')}${item.isNew ? '  NEW' : ''}`;
  const { saved } = result;
  lines.push(`Model updates · ${result.today} (Hong Kong)`);
  lines.push(saved.rev
    ? `Saved updates: revision ${saved.rev}, last change ${saved.updatedAt ? Tracker.todayKey(new Date(saved.updatedAt)) : 'unknown'}${saved.updatedBy ? ` by ${saved.updatedBy}` : ''}${saved.note ? ` · ${saved.note}` : ''}`
    : `Saved updates: none yet${saved.note ? ` · ${saved.note}` : ''}`);
  lines.push('');
  lines.push(`Needs update: ${result.needs.length}${result.needs.length ? ' (one line per model, longest wait first)' : ''}`);
  for (const item of result.needs) lines.push(line(item, [`reported ${item.earningsDate || 'date not recorded'}`, days(item.waitingDays)]));
  lines.push(`In progress: ${result.progress.length}`);
  for (const item of result.progress) lines.push(line(item, [`reported ${item.earningsDate || 'date not recorded'}`, days(item.waitingDays), item.analyst]));
  lines.push(`Done, not yet published: ${result.done.length}`);
  for (const item of result.done) lines.push(line(item, [`done ${item.doneAt}`, days(item.waitingDays), item.analyst]));
  lines.push(`Reporting in the next ${UPCOMING_DAYS} days: ${result.upcoming.length}`);
  for (const item of result.upcoming) lines.push(line(item, [`${item.earningsDate} (${item.dateStatus})`, item.analyst ? `planned: ${item.analyst}` : 'not planned']));
  const published = result.lag.filter(model => model.published);
  const behind = published.filter(model => model.behind.length);
  const unrecorded = result.lag.length - published.length;
  lines.push(`Published models (what clients can download): ${behind.length} of ${published.length} behind the results${behind.length ? ', furthest behind first' : ''}${unrecorded ? `; ${unrecorded} with no published model recorded` : ''}`);
  const steps = { needs: 'needs update', progress: 'in progress', done: 'done, ready to publish' };
  for (const model of result.lag) {
    const head = `  ${pad(model.ticker, 10)} `;
    if (!model.published) { lines.push(`${head}no published model recorded`); continue; }
    const published = `${pad(model.published.quarter, 10)} published ${model.published.publishedAt}`;
    if (!model.behind.length) { lines.push(`${head}${published}  up to date`); continue; }
    const quarters = `${model.behind.length} ${model.behind.length === 1 ? 'quarter' : 'quarters'} behind (${model.behind.join(', ')})`;
    const time = model.lagDays === null ? '' : `${model.sinceExact ? '' : 'at least '}${days(model.lagDays)}`;
    const newest = model.newest ? `${model.newest.quarter} ${steps[model.newest.step]}${model.newest.analyst ? ` (${model.newest.analyst})` : ''}` : '';
    lines.push(`${head}${published}  ${[quarters, time, newest].filter(Boolean).join('  ')}`);
  }
  lines.push('');
  if (!result.errors.length && !result.reminders.length) lines.push('Checks: no problems.');
  for (const message of result.errors) lines.push(`ERROR  ${message}`);
  for (const message of result.reminders) lines.push(`CHECK  ${message}`);
  return lines.join('\n');
}

function run(argv) {
  const options = parseArgs(argv);
  const dataset = readJson(path.join(options.root, 'data/events.json'));
  const config = readJson(path.join(options.root, 'data/model-tracker.json'));
  const checks = checkCalendar(dataset, config, options.now);
  const errors = checks.errors.slice();
  const reminders = checks.reminders.slice();

  let state;
  let note = '';
  if (options.backup) {
    const snapshot = refreshSnapshot(options, config.storage);
    state = snapshot.state;
    note = snapshot.note || '';
    if (snapshot.error) errors.push(snapshot.error);
    if (snapshot.reminder) reminders.push(snapshot.reminder);
  } else {
    const snapshot = readSnapshot(options.root);
    state = snapshot.state;
    note = snapshot.snapshotAt ? `as of the snapshot of ${Tracker.todayKey(new Date(snapshot.snapshotAt))}` : '';
  }

  const result = {
    ...pendingList(dataset, config, state, options.now),
    saved: { rev: state.rev, updatedAt: state.updatedAt || null, updatedBy: state.updatedBy || null, quarters: Object.keys(state.records).length, note },
    errors,
    reminders,
  };
  return { result, text: options.json ? JSON.stringify(result, null, 1) : describe(result), code: errors.length ? 1 : 0 };
}

if (require.main === module) {
  try {
    const { text, code } = run(process.argv.slice(2));
    console.log(text);
    process.exitCode = code;
  } catch (error) {
    console.error(`model_tracker: ${error.message}`);
    process.exitCode = 2;
  }
}

module.exports = { checkCalendar, pendingList, refreshSnapshot, run };
