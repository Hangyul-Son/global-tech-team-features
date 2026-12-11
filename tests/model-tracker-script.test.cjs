'use strict';
// The daily script: the pending list it prints, its calendar checks, and the snapshot of
// the team's saved updates. Git work happens in throwaway repositories.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts/model_tracker.cjs');
const NOW = '2026-12-08T04:00:00Z'; // noon in Hong Kong
const BRANCH = 'model-tracker-data';
const FILE = 'model-updates.json';

const company = (id, name, coverage) => ({ id, name, sector: 'Test', coverage });
const earnings = (id, model, fiscalPeriod, date, status = 'confirmed', extra = {}) => ({ id, companies: [model], title: `${model} results`, type: 'Earnings', status, date, fiscalPeriod, sourceUrl: 'https://example.com/ir', ...extra });
function dataset(events) {
  return {
    schemaVersion: 4,
    asOf: '2026-12-08',
    companies: [company('TSM', 'TSMC', true), company('NVDA', 'NVIDIA', true), company('ADBE', 'Adobe', true), company('ARM', 'Arm', false), company('META', 'Meta', false)],
    events: events || [
      earnings('tsm-q3', 'TSM', 'FY2026-Q3', '2026-10-15'),
      earnings('nvda-q3', 'NVDA', 'FY2027-Q3', null, 'confirmed', { startAt: '2026-11-18T22:00:00Z' }),
      earnings('arm-q2', 'ARM', 'FY2027-Q2', '2026-11-05'),
      earnings('adbe-q4', 'ADBE', 'FY2026-Q4', '2026-12-10'),
      earnings('tsm-q4', 'TSM', 'FY2026-Q4', '2027-01-14', 'estimated'),
      earnings('meta-q3', 'META', 'FY2026-Q3', '2026-10-28'),
      { id: 'tsm-event', companies: ['TSM'], title: 'TSMC OIP forum', type: 'Conference', status: 'confirmed', date: '2026-11-01' },
    ],
  };
}
const SETTINGS = {
  schemaVersion: 1,
  analysts: ['Bhavtosh Vajpayee', 'Hangyul Son', 'Others'],
  others: ['ARM'],
  storage: { owner: 'example', repo: 'example', branch: BRANCH, path: FILE },
};
const EMPTY_SNAPSHOT = { snapshotAt: null, source: null, state: { schemaVersion: 1, rev: 0, records: {} } };

function record(model, period, fields) {
  return { model, modelName: model, period, eventId: null, earningsDate: null, analyst: null, assignedAt: null, doneAt: null, publishedAt: null, skippedAt: null, note: '', log: [], ...fields };
}
function savedState(rev, records) {
  return { schemaVersion: 1, rev, updatedAt: '2026-12-07T09:30:00Z', updatedBy: 'Hangyul Son', records };
}

const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' };
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=main', ...args], { cwd, encoding: 'utf8', env: GIT_ENV, stdio: ['ignore', 'pipe', 'pipe'] });

// A checkout with the three data files, and (optionally) a remote to hold the data branch.
function checkout(t, options = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'model-tracker-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, 'site');
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  fs.writeFileSync(path.join(root, 'data/events.json'), JSON.stringify(options.dataset || dataset()));
  fs.writeFileSync(path.join(root, 'data/model-tracker.json'), JSON.stringify(options.settings || SETTINGS));
  fs.writeFileSync(path.join(root, 'data/model-tracker-backup.json'), `${JSON.stringify(options.snapshot || EMPTY_SNAPSHOT, null, 1)}\n`);
  const remote = path.join(base, 'remote.git');
  const author = path.join(base, 'author');
  if (options.git !== false) {
    git(base, 'init', '--quiet', '--bare', remote);
    git(base, 'init', '--quiet', root);
    git(root, 'remote', 'add', 'origin', remote);
    git(base, 'init', '--quiet', author);
    git(author, 'checkout', '--quiet', '--orphan', BRANCH);
  }
  return {
    root,
    snapshotFile: path.join(root, 'data/model-tracker-backup.json'),
    // Puts a new version of the saved updates on the data branch, as a save from the page would.
    save(content) {
      fs.writeFileSync(path.join(author, FILE), typeof content === 'string' ? content : `${JSON.stringify(content, null, 1)}\n`);
      git(author, 'add', FILE);
      git(author, 'commit', '--quiet', '-m', 'save');
      git(author, 'push', '--quiet', '--force', remote, `${BRANCH}:${BRANCH}`);
      return git(author, 'rev-parse', 'HEAD').trim();
    },
    run(...args) {
      const result = spawnSync(process.execPath, [SCRIPT, '--root', root, '--now', NOW, ...args], { encoding: 'utf8', env: GIT_ENV });
      return { code: result.status, out: result.stdout, err: result.stderr };
    },
  };
}

test('the pending list names each reported quarter, longest wait first', t => {
  const site = checkout(t, { git: false });
  const { code, out } = site.run('--json');
  assert.equal(code, 0, out);
  const result = JSON.parse(out);
  assert.equal(result.today, '2026-12-08');
  assert.deepEqual(result.needs.map(item => [item.model, item.quarter, item.earningsDate, item.waitingDays]), [
    ['TSM', 'Q3 FY2026', '2026-10-15', 54],
    ['ARM', 'Q2 FY2027', '2026-11-05', 33],
    ['NVDA', 'Q3 FY2027', '2026-11-19', 19], // an after-close U.S. call is the next day in Hong Kong
  ]);
  assert.deepEqual(result.upcoming.map(item => [item.model, item.quarter, item.earningsDate, item.dateStatus]), [['ADBE', 'Q4 FY2026', '2026-12-10', 'confirmed']]);
  assert.deepEqual([result.progress, result.done, result.errors, result.reminders], [[], [], [], []]);
  assert.ok(!JSON.stringify(result).includes('META'), 'companies that are not tracked are left out');

  const text = site.run().out;
  assert.match(text, /^Model updates · 2026-12-08 \(Hong Kong\)\nSaved updates: none yet\n\nNeeds update: 3 \(one line per model, longest wait first\)\n {2}TSM {8}Q3 FY2026 {2}reported 2026-10-15 {2}54 days\n/);
  assert.match(text, /Reporting in the next 14 days: 1\n {2}ADBE {7}Q4 FY2026 {2}2026-12-10 \(confirmed\) {2}not planned\nPublished models \(what clients can download\): 0 of 0 behind the results; 3 with no published model recorded\n {2}ADBE {7}no published model recorded\n {2}NVDA {7}no published model recorded\n {2}TSM {8}no published model recorded\n\nChecks: no problems\.\n$/);
});

test('for each model: the quarter clients can download and how far it trails the results', t => {
  const state = savedState(9, {
    'TSM:FY2026-Q2': record('TSM', 'FY2026-Q2', { manual: true, earningsDate: '2026-07-16', publishedAt: '2026-08-18' }),
    'NVDA:FY2027-Q2': record('NVDA', 'FY2027-Q2', { manual: true, analyst: 'Others', publishedAt: '2026-09-30' }),
    'ADBE:FY2026-Q3': record('ADBE', 'FY2026-Q3', { manual: true, earningsDate: '2026-09-12', analyst: 'Hangyul Son', doneAt: '2026-09-20', publishedAt: '2026-09-25' }),
  });
  const site = checkout(t, { git: false, snapshot: { snapshotAt: '2026-12-07T18:50:00Z', source: null, state } });
  const result = JSON.parse(site.run('--json').out);
  assert.deepEqual(result.lag.map(model => [model.ticker, model.status, model.published && model.published.quarter, model.behind, model.lagDays]), [
    ['TSM', 'needs', 'Q2 FY2026', ['Q3 FY2026'], 54],
    ['NVDA', 'needs', 'Q2 FY2027', ['Q3 FY2027'], 19],
    ['ADBE', 'current', 'Q3 FY2026', [], null],
  ]);
  assert.ok(!result.lag.some(model => model.model === 'ARM'), 'a model being built that was never published has no lag');
  const text = site.run().out;
  assert.match(text, /Published models \(what clients can download\): 2 of 3 behind the results, furthest behind first\n {2}TSM {8}Q2 FY2026 {2}published 2026-08-18 {2}1 quarter behind \(Q3 FY2026\) {2}54 days {2}Q3 FY2026 needs update\n {2}NVDA {7}Q2 FY2027 {2}published 2026-09-30 {2}1 quarter behind \(Q3 FY2027\) {2}19 days {2}Q3 FY2027 needs update\n {2}ADBE {7}Q3 FY2026 {2}published 2026-09-25 {2}up to date\n/);
});

test('a model done but not published goes back to Needs update once newer results are out', t => {
  const state = savedState(4, {
    'ADBE:FY2026-Q3': record('ADBE', 'FY2026-Q3', { manual: true, earningsDate: '2026-09-12', analyst: 'Shaun Sarker', assignedAt: '2026-12-08', doneAt: '2026-12-09' }),
  });
  const site = checkout(t, { git: false, snapshot: { snapshotAt: '2026-12-09T18:50:00Z', source: null, state } });
  // 11 Dec: Adobe's Q4 came out on 10 Dec.
  const result = JSON.parse(site.run('--json', '--now', '2026-12-11T04:00:00Z').out);
  const adbe = result.needs.find(item => item.model === 'ADBE');
  assert.deepEqual([adbe.quarter, adbe.isNew, adbe.earlier], ['Q4 FY2026', true, { quarter: 'Q3 FY2026', step: 'done', analyst: 'Shaun Sarker', doneAt: '2026-12-09' }]);
  assert.deepEqual(result.done, [], 'Q3 alone is not ready to publish any more');
  assert.equal(result.needs.filter(item => item.model === 'ADBE').length, 1, 'one line per model');
  assert.match(site.run('--now', '2026-12-11T04:00:00Z').out, / {2}ADBE {7}Q4 FY2026 {2}reported 2026-12-10 {2}1 day {2}\(Q3 FY2026 done 2026-12-09 by Shaun Sarker, not published\) {2}NEW\n/);
});

test('a quarter reported since yesterday is marked as new', t => {
  const events = dataset().events.concat(earnings('adbe-q3', 'ADBE', 'FY2026-Q3', '2026-12-07'));
  const site = checkout(t, { git: false, dataset: dataset(events) });
  const result = JSON.parse(site.run('--json').out);
  assert.deepEqual(result.needs.filter(item => item.isNew).map(item => item.key), ['ADBE:FY2026-Q3']);
  assert.match(site.run().out, / {2}ADBE {7}Q3 FY2026 {2}reported 2026-12-07 {2}1 day {2}NEW\n/);
});

test('the saved updates decide what is in progress, done and planned', t => {
  const state = savedState(7, {
    'TSM:FY2026-Q3': record('TSM', 'FY2026-Q3', { analyst: 'Bhavtosh Vajpayee', assignedAt: '2026-10-16' }),
    'ARM:FY2027-Q2': record('ARM', 'FY2027-Q2', { analyst: 'Hangyul Son', assignedAt: '2026-11-06', doneAt: '2026-12-01' }),
    'NVDA:FY2027-Q3': record('NVDA', 'FY2027-Q3', { analyst: 'Others', assignedAt: '2026-11-20', doneAt: '2026-11-24', publishedAt: '2026-11-26' }),
    'ADBE:FY2026-Q4': record('ADBE', 'FY2026-Q4', { analyst: 'Hangyul Son', assignedAt: '2026-12-01' }),
  });
  const site = checkout(t, { git: false, snapshot: { snapshotAt: '2026-12-07T18:50:00Z', source: null, state } });
  const text = site.run().out;
  assert.match(text, /Saved updates: revision 7, last change 2026-12-07 by Hangyul Son · as of the snapshot of 2026-12-08\n/);
  assert.match(text, /Needs update: 0\nIn progress: 1\n {2}TSM {8}Q3 FY2026 {2}reported 2026-10-15 {2}54 days {2}Bhavtosh Vajpayee\nDone, not yet published: 1\n {2}ARM {8}Q2 FY2027 {2}done 2026-12-01 {2}7 days {2}Hangyul Son\n/);
  assert.match(text, / {2}ADBE {7}Q4 FY2026 {2}2026-12-10 \(confirmed\) {2}planned: Hangyul Son\n/);
});

test('calendar mistakes fail the run; dates that passed without confirmation are reminders', t => {
  const events = [
    earnings('tsm-q3', 'TSM', 'FY2026-Q3', '2026-10-15'),
    earnings('tsm-q3-again', 'TSM', 'FY2026-Q3', '2026-10-16'),
    earnings('nvda-q3', 'NVDA', undefined, '2026-11-18'),
    earnings('adbe-q4', 'ADBE', 'FY2026-Q4', '2026-09-10'),
    earnings('adbe-q3', 'ADBE', 'FY2026-Q3', '2026-12-10'),
    earnings('arm-q2', 'ARM', 'FY2027-Q2', '2026-11-05', 'estimated'),
    earnings('arm-q3', 'ARM', '2027Q3', null, 'unannounced'),
  ];
  const settings = { ...SETTINGS, others: ['ARM', 'PANW'] };
  const site = checkout(t, { git: false, dataset: dataset(events), settings });
  const { code, out } = site.run('--json');
  assert.equal(code, 1);
  const result = JSON.parse(out);
  assert.deepEqual(result.errors, [
    'PANW is listed under "others" in data/model-tracker.json but is not a company in data/events.json.',
    'TSM has two earnings events for Q3 FY2026.',
    'NVDA results has no fiscal quarter yet.',
    'ADBE: Q3 FY2026 is dated 2026-12-10, after Q4 FY2026 on 2026-09-10. One of the fiscal quarters is wrong.',
    'arm-q3: fiscalPeriod "2027Q3" is not in the form FY2027-Q3.',
  ]);
  assert.deepEqual(result.reminders, [
    'ARM Q2 FY2027: the estimated date 2026-11-05 has passed but the event is not confirmed, so the quarter is not on the pending list. Check whether the company has reported and update the event.',
    'PANW has no earnings event in the calendar, so nothing appears for it.',
  ]);
  assert.ok(!result.needs.some(item => item.model === 'ARM'), 'an unconfirmed date never counts as reported');
  assert.match(site.run().out, /\nERROR {2}TSM has two earnings events for Q3 FY2026\.\n/);
  assert.match(site.run().out, /\nCHECK {2}ARM Q2 FY2027: /);
});

test('--backup copies the saved updates into the snapshot, and only when they changed', t => {
  const site = checkout(t);
  const state = savedState(3, { 'TSM:FY2026-Q3': record('TSM', 'FY2026-Q3', { analyst: 'Bhavtosh Vajpayee', assignedAt: '2026-10-16' }) });
  const commit = site.save(state);
  const first = site.run('--backup');
  assert.equal(first.code, 0, first.out + first.err);
  assert.match(first.out, /Saved updates: revision 3, last change 2026-12-07 by Hangyul Son · snapshot refreshed in data\/model-tracker-backup\.json\n/);
  assert.match(first.out, /In progress: 1\n {2}TSM /);
  const written = fs.readFileSync(site.snapshotFile, 'utf8');
  assert.deepEqual(JSON.parse(written), { snapshotAt: NOW.replace('Z', '.000Z'), source: { branch: BRANCH, path: FILE, commit }, state });
  assert.ok(written.endsWith('}\n'));

  const again = site.run('--backup', '--now', '2026-12-09T04:00:00Z');
  assert.equal(again.code, 0);
  assert.match(again.out, /· the snapshot is up to date\n/);
  assert.equal(fs.readFileSync(site.snapshotFile, 'utf8'), written, 'an unchanged snapshot is not rewritten');

  state.rev = 4;
  state.records['ARM:FY2027-Q2'] = record('ARM', 'FY2027-Q2', { analyst: 'Hangyul Son', assignedAt: '2026-12-08' });
  site.save(state);
  assert.equal(site.run('--backup').code, 0);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(site.snapshotFile, 'utf8')).state.records), ['TSM:FY2026-Q3', 'ARM:FY2027-Q2']);
});

test('--backup before anything was saved is not a problem', t => {
  const site = checkout(t);
  const before = fs.readFileSync(site.snapshotFile, 'utf8');
  const { code, out } = site.run('--backup');
  assert.equal(code, 0, out);
  assert.match(out, /Saved updates: none yet · nothing has been saved on the page yet \(no model-updates\.json on the model-tracker-data branch\)\n/);
  assert.match(out, /Checks: no problems\./);
  assert.equal(fs.readFileSync(site.snapshotFile, 'utf8'), before);
});

test('--backup never replaces the snapshot with older, shorter or damaged data', t => {
  const site = checkout(t);
  const full = savedState(9, {
    'TSM:FY2026-Q3': record('TSM', 'FY2026-Q3', { analyst: 'Bhavtosh Vajpayee', assignedAt: '2026-10-16' }),
    'ARM:FY2027-Q2': record('ARM', 'FY2027-Q2', { analyst: 'Hangyul Son', assignedAt: '2026-11-06' }),
  });
  site.save(full);
  assert.equal(site.run('--backup').code, 0);
  const kept = fs.readFileSync(site.snapshotFile, 'utf8');

  // The saved file was reset: a new first save, without the earlier work.
  site.save(savedState(1, { 'NVDA:FY2027-Q3': record('NVDA', 'FY2027-Q3', { analyst: 'Others', assignedAt: '2026-12-08' }) }));
  const reset = site.run('--backup');
  assert.equal(reset.code, 1);
  assert.match(reset.out, /\nERROR {2}The saved updates on the model-tracker-data branch \(revision 1, 1 quarter\) are behind the snapshot \(revision 9, 2 quarters\)\. Missing: TSM:FY2026-Q3, ARM:FY2027-Q2\. Updates may have been removed\. The snapshot was kept\. /);
  assert.equal(fs.readFileSync(site.snapshotFile, 'utf8'), kept);
  assert.match(reset.out, /In progress: 2\n/, 'the list is still worked out from the fuller snapshot');

  // A later revision that lost a quarter is refused as well.
  site.save(savedState(12, { 'TSM:FY2026-Q3': full.records['TSM:FY2026-Q3'] }));
  assert.equal(site.run('--backup').code, 1);
  assert.equal(fs.readFileSync(site.snapshotFile, 'utf8'), kept);

  site.save('{ "schemaVersion": 1, "records": ');
  const damaged = site.run('--backup');
  assert.equal(damaged.code, 1);
  assert.match(damaged.out, /\nERROR {2}model-updates\.json on the model-tracker-data branch cannot be read \(/);
  assert.equal(fs.readFileSync(site.snapshotFile, 'utf8'), kept);

  // Deliberately going back to an earlier version has to be said out loud.
  site.save(savedState(1, { 'NVDA:FY2027-Q3': record('NVDA', 'FY2027-Q3', { analyst: 'Others', assignedAt: '2026-12-08' }) }));
  assert.equal(site.run('--backup', '--replace-snapshot').code, 0);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(site.snapshotFile, 'utf8')).state.records), ['NVDA:FY2027-Q3']);
});

test('--backup when the remote cannot be reached keeps the snapshot and says so', t => {
  const site = checkout(t);
  git(site.root, 'remote', 'set-url', 'origin', path.join(site.root, 'no-such-remote.git'));
  const before = fs.readFileSync(site.snapshotFile, 'utf8');
  const { code, out } = site.run('--backup');
  assert.equal(code, 0, out);
  assert.match(out, /\nCHECK {2}The saved updates could not be fetched \(.+\)\. The snapshot was left as it is\.\n/);
  assert.equal(fs.readFileSync(site.snapshotFile, 'utf8'), before);
});

test('unknown options are refused', t => {
  const site = checkout(t, { git: false });
  const { code, err } = site.run('--bakcup');
  assert.equal(code, 2);
  assert.match(err, /Unknown option --bakcup\./);
});

test('the real calendar and settings have nothing wrong for the tracker', () => {
  const result = spawnSync(process.execPath, [SCRIPT, '--json'], { encoding: 'utf8' });
  const parsed = JSON.parse(result.stdout);
  assert.deepEqual(parsed.errors, []);
  assert.equal(result.status, 0);
});
