'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Tracker = require('../js/model-tracker.js');

const ROOT = path.resolve(__dirname, '..');
const dataset = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/events.json'), 'utf8'));
const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/model-tracker.json'), 'utf8'));

const companies = [
  { id: 'NVDA', name: 'NVIDIA', coverage: true },
  { id: 'TSM', name: 'TSMC', coverage: true },
  { id: 'ARM', name: 'Arm', coverage: false },
  { id: 'META', name: 'Meta', coverage: false },
];
const smallConfig = { analysts: ['Ana', 'Ben', 'Others'], others: ['ARM'] };
const earnings = (id, company, period, extra) => ({ id, type: 'Earnings', companies: [company], title: `${company} ${period}`, status: 'confirmed', fiscalPeriod: period, sourceUrl: 'https://example.com/ir', ...extra });
const events = [
  earnings('TSM-q3', 'TSM', 'FY2026-Q3', { date: '2026-10-15', startAt: '2026-10-15T06:00:00Z' }),
  earnings('TSM-q4', 'TSM', 'FY2026-Q4', { date: '2027-01-21', status: 'estimated' }),
  earnings('NVDA-q3', 'NVDA', 'FY2027-Q3', { date: '2026-11-17', startAt: '2026-11-17T22:00:00Z' }),
  earnings('ARM-q2', 'ARM', 'FY2027-Q2', { date: '2026-11-04', startAt: '2026-11-04T22:00:00Z' }),
  earnings('META-q3', 'META', 'FY2026-Q3', { date: '2026-10-21' }),
  { id: 'nvda-gtc', type: 'Conference', companies: ['NVDA'], title: 'GTC', status: 'confirmed', date: '2026-11-01' },
];
const NOW = new Date('2026-12-08T04:00:00Z'); // 8 Dec 2026, noon in Hong Kong
const build = (state, now = NOW, extraEvents = []) => Tracker.buildItems({ events: [...events, ...extraEvents], companies, config: smallConfig, state, now });
const find = (result, key) => result.items.find(item => item.key === key);
const act = (state, action) => Tracker.applyAction(state, { by: 'Ana', at: '2026-12-08T04:00:00Z', today: '2026-12-08', ...action });
const seedFor = (result, key) => Tracker.seedOf(find(result, key));

test('fiscal quarters parse, print and roll over the fiscal year', () => {
  assert.deepEqual(Tracker.parsePeriod('FY2027-Q3'), { fy: 2027, q: 3 });
  assert.equal(Tracker.parsePeriod('Q3 2027'), null);
  assert.equal(Tracker.parsePeriod('FY2027-Q5'), null);
  assert.equal(Tracker.formatPeriod('FY2027-Q3'), 'Q3 FY2027');
  assert.equal(Tracker.nextPeriod('FY2027-Q3'), 'FY2027-Q4');
  assert.equal(Tracker.nextPeriod('FY2027-Q4'), 'FY2028-Q1');
  assert.ok(Tracker.comparePeriods('FY2026-Q4', 'FY2027-Q1') < 0);
  assert.ok(Tracker.comparePeriods('FY2027-Q2', 'FY2027-Q1') > 0);
});

test('only company-confirmed, past earnings count as reported', () => {
  const timed = { status: 'confirmed', date: '2026-12-09', startAt: '2026-12-09T22:00:00Z' };
  assert.equal(Tracker.isReported(timed, new Date('2026-12-09T21:59:00Z')), false);
  assert.equal(Tracker.isReported(timed, new Date('2026-12-09T22:00:00Z')), true);
  // Date only: counts from the next Hong Kong day, never on the source day itself.
  const dated = { status: 'confirmed', date: '2026-10-14' };
  assert.equal(Tracker.isReported(dated, new Date('2026-10-14T15:59:00Z')), false); // still 14 Oct in Hong Kong
  assert.equal(Tracker.isReported(dated, new Date('2026-10-14T16:00:00Z')), true); // 15 Oct 00:00 in Hong Kong
  assert.equal(Tracker.isReported({ status: 'estimated', date: '2026-01-01' }, NOW), false);
  assert.equal(Tracker.isReported({ status: 'reported', date: '2026-01-01' }, NOW), false);
  assert.equal(Tracker.isReported({ status: 'unannounced', date: null }, NOW), false);
});

test('tracked models are the coverage list plus the Others list, nothing else', () => {
  const models = Tracker.trackedModels(companies, smallConfig);
  assert.deepEqual(models.map(model => [model.id, model.group]), [['NVDA', 'coverage'], ['TSM', 'coverage'], ['ARM', 'others']]);
  // A coverage company listed again under Others stays in coverage, once.
  assert.equal(Tracker.trackedModels(companies, { others: ['NVDA', 'ARM'] }).length, 3);
  assert.equal(Tracker.trackedModels(companies, { others: ['ZZZ'] }).find(model => model.id === 'ZZZ').missing, true);
});

test('a company whose id is not a ticker is shown with the ticker from its name, as on the calendar', () => {
  assert.deepEqual(Tracker.listing({ id: 'ANTHROPIC', name: 'Anthropic (ANT)' }), { ticker: 'ANT', name: 'Anthropic' });
  assert.deepEqual(Tracker.listing({ id: 'TSM', name: 'TSMC' }), { ticker: 'TSM', name: 'TSMC' });
  assert.deepEqual(Tracker.listing({ id: 'ARM', name: 'Arm (ARMH)' }), { ticker: 'ARM', name: 'Arm (ARMH)' }, 'an id that is a ticker wins');
  assert.deepEqual(Tracker.listing({ id: 'OPENAI', name: 'OpenAI' }), { ticker: 'OPENAI', name: 'OpenAI' });
  assert.deepEqual(Tracker.listing({ id: '005930.KS', name: 'Samsung' }), { ticker: '005930.KS', name: 'Samsung' });

  const listed = [...companies, { id: 'ANTHROPIC', name: 'Anthropic (ANT)', coverage: true }];
  const watch = earnings('ant-first', 'ANTHROPIC', 'FY2026-Q4', { status: 'unannounced', date: null });
  const result = Tracker.buildItems({ events: [...events, watch], companies: listed, config: smallConfig, state: Tracker.emptyState(), now: NOW });
  assert.deepEqual(result.models.map(model => [model.id, model.ticker, model.name]).pop(), ['ARM', 'ARM', 'Arm']);
  assert.deepEqual(result.models.filter(model => model.id === 'ANTHROPIC').map(model => [model.ticker, model.name, model.group]), [['ANT', 'Anthropic', 'coverage']]);
  const item = find(result, 'ANTHROPIC:FY2026-Q4');
  assert.deepEqual([item.model, item.ticker, item.modelName, item.stage, item.earningsDate], ['ANTHROPIC', 'ANT', 'Anthropic', 'upcoming', null]);
  assert.equal(Tracker.describeAction({ type: 'assign', key: item.key, analyst: 'Ana' }, item), 'ANT Q4 FY2026: planned for Ana');
  assert.match(Tracker.toCSV([item]), /\r\nANT,Anthropic,Coverage,Q4 FY2026,,Upcoming,/);
  // The saved record keeps the stable id; its history stays readable if the company leaves the list.
  const planned = act(Tracker.emptyState(), { type: 'assign', key: item.key, analyst: 'Ana', seed: Tracker.seedOf(item) });
  assert.deepEqual([planned.records[item.key].model, planned.records[item.key].modelName], ['ANTHROPIC', 'Anthropic']);
  const later = Tracker.buildItems({ events, companies, config: smallConfig, state: planned, now: NOW });
  assert.deepEqual([find(later, item.key).ticker, find(later, item.key).modelName, find(later, item.key).tracked], ['ANTHROPIC', 'Anthropic', false]);
});

test('the pending list comes from the calendar: reported quarters need an update, oldest first', () => {
  const result = build(Tracker.emptyState());
  assert.deepEqual(result.problems, []);
  assert.equal(result.today, '2026-12-08');
  const needs = Tracker.itemsInStage(result.items, 'needs');
  assert.deepEqual(needs.map(item => item.key), ['TSM:FY2026-Q3', 'ARM:FY2027-Q2', 'NVDA:FY2027-Q3']);
  assert.deepEqual(needs.map(item => item.waitingDays), [54, 33, 20]);
  assert.equal(needs[0].earningsDate, '2026-10-15');
  assert.equal(needs[2].earningsDate, '2026-11-18', 'a U.S. after-close call is shown on its Hong Kong date');
  assert.equal(needs[0].periodLabel, 'Q3 FY2026');
  assert.ok(!result.items.some(item => item.model === 'META'), 'companies outside the tracker never appear');
});

test('upcoming quarters can be planned, and every model always offers its next quarter', () => {
  const result = build(Tracker.emptyState());
  const upcoming = Tracker.itemsInStage(result.items, 'upcoming');
  assert.deepEqual(upcoming.map(item => item.key), ['TSM:FY2026-Q4', 'ARM:FY2027-Q3', 'NVDA:FY2027-Q4']);
  const tsm = find(result, 'TSM:FY2026-Q4');
  assert.equal(tsm.placeholder, false);
  assert.equal(tsm.dateStatus, 'estimated');
  assert.equal(tsm.earningsDate, '2027-01-21');
  const nvda = find(result, 'NVDA:FY2027-Q4');
  assert.equal(nvda.placeholder, true);
  assert.equal(nvda.earningsDate, null, 'no date is invented for an unannounced quarter');
  assert.equal(nvda.approxDate, '2027-02-17');
  // Once the calendar gets the real event the placeholder gives way to it.
  const later = build(Tracker.emptyState(), NOW, [earnings('NVDA-q4', 'NVDA', 'FY2027-Q4', { date: '2027-02-24', status: 'estimated' })]);
  assert.equal(find(later, 'NVDA:FY2027-Q4').placeholder, false);
  assert.equal(later.items.filter(item => item.model === 'NVDA').length, 2);
});

test('assigning moves a reported quarter to In progress; done and published keep their dates', () => {
  let state = Tracker.emptyState();
  let result = build(state);
  state = act(state, { type: 'assign', key: 'NVDA:FY2027-Q3', seed: seedFor(result, 'NVDA:FY2027-Q3'), analyst: 'Ben' });
  result = build(state);
  let item = find(result, 'NVDA:FY2027-Q3');
  assert.equal(item.stage, 'progress');
  assert.equal(item.analyst, 'Ben');
  assert.equal(item.assignedAt, '2026-12-08');
  assert.equal(state.records['NVDA:FY2027-Q3'].eventId, 'NVDA-q3');
  assert.equal(state.records['NVDA:FY2027-Q3'].earningsDate, '2026-11-18');

  state = act(state, { type: 'done', key: 'NVDA:FY2027-Q3', today: '2026-12-10' });
  item = find(build(state), 'NVDA:FY2027-Q3');
  assert.equal(item.stage, 'done');
  assert.equal(item.doneAt, '2026-12-10');

  state = act(state, { type: 'publish', key: 'NVDA:FY2027-Q3', today: '2026-12-12' });
  item = find(build(state), 'NVDA:FY2027-Q3');
  assert.equal(item.stage, 'published');
  assert.deepEqual([item.assignedAt, item.doneAt, item.publishedAt], ['2026-12-08', '2026-12-10', '2026-12-12']);
  assert.deepEqual(item.log.map(entry => entry.action), ['assign', 'done', 'publish']);
  assert.ok(item.log.every(entry => entry.by === 'Ana' && entry.at));
});

test('steps cannot be skipped and dates must stay in order', () => {
  const result = build(Tracker.emptyState());
  const seed = seedFor(result, 'TSM:FY2026-Q3');
  assert.throws(() => act(Tracker.emptyState(), { type: 'done', key: 'TSM:FY2026-Q3', seed }), /Assign an analyst/);
  let state = act(Tracker.emptyState(), { type: 'assign', key: 'TSM:FY2026-Q3', seed, analyst: 'Ana' });
  assert.throws(() => act(state, { type: 'publish', key: 'TSM:FY2026-Q3' }), /Mark the update done/);
  state = act(state, { type: 'done', key: 'TSM:FY2026-Q3', date: '2026-12-05' });
  assert.throws(() => act(state, { type: 'publish', key: 'TSM:FY2026-Q3', date: '2026-12-01' }), /cannot be before/);
  assert.throws(() => act(state, { type: 'assign', key: 'TSM:FY2026-Q3', analyst: null }), /already done/);
  assert.throws(() => act(state, { type: 'done', key: 'TSM:FY2026-Q3', date: '2026-02-30' }), /valid date/);
  assert.throws(() => act(state, { type: 'nonsense', key: 'TSM:FY2026-Q3' }), /Unknown change/);
  assert.throws(() => act(Tracker.emptyState(), { type: 'done', key: 'TSM:FY2026-Q3' }), /no longer exists/);
});

test('planning an upcoming quarter keeps it upcoming until the earnings are out', () => {
  let state = Tracker.emptyState();
  const before = build(state);
  state = act(state, { type: 'assign', key: 'TSM:FY2026-Q4', seed: seedFor(before, 'TSM:FY2026-Q4'), analyst: 'Ana' });
  let item = find(build(state), 'TSM:FY2026-Q4');
  assert.equal(item.stage, 'upcoming');
  assert.equal(item.analyst, 'Ana');
  // The date is confirmed and passes: the planned quarter is in progress without another click.
  const confirmed = events.map(event => (event.id === 'TSM-q4' ? { ...event, status: 'confirmed', date: '2027-01-14', startAt: '2027-01-14T06:00:00Z' } : event));
  const after = Tracker.buildItems({ events: confirmed, companies, config: smallConfig, state, now: new Date('2027-01-14T08:00:00Z') });
  item = find(after, 'TSM:FY2026-Q4');
  assert.equal(item.stage, 'progress');
  assert.equal(item.earningsDate, '2027-01-14');
  assert.equal(item.analyst, 'Ana');
});

test('a plan for an unannounced quarter attaches to the calendar event when it appears', () => {
  let state = Tracker.emptyState();
  const before = build(state);
  state = act(state, { type: 'assign', key: 'NVDA:FY2027-Q4', seed: seedFor(before, 'NVDA:FY2027-Q4'), analyst: 'Ben' });
  let result = build(state);
  let item = find(result, 'NVDA:FY2027-Q4');
  assert.equal(item.stage, 'upcoming');
  assert.equal(item.analyst, 'Ben');
  assert.equal(item.approxDate, '2027-02-17');
  assert.equal(result.items.filter(entry => entry.key === 'NVDA:FY2027-Q4').length, 1);
  result = build(state, new Date('2027-02-25T00:00:00Z'), [earnings('NVDA-q4', 'NVDA', 'FY2027-Q4', { date: '2027-02-24', startAt: '2027-02-24T22:00:00Z' })]);
  item = find(result, 'NVDA:FY2027-Q4');
  assert.equal(item.stage, 'progress');
  assert.equal(item.eventId, 'NVDA-q4');
  assert.equal(item.analyst, 'Ben');
});

test('moving back, skipping and editing are logged and reversible', () => {
  const result = build(Tracker.emptyState());
  const key = 'ARM:FY2027-Q2';
  let state = act(Tracker.emptyState(), { type: 'assign', key, seed: seedFor(result, key), analyst: 'Ana' });
  state = act(state, { type: 'done', key });
  state = act(state, { type: 'publish', key });
  state = act(state, { type: 'reopen', key, to: 'done' });
  assert.equal(find(build(state), key).stage, 'done');
  state = act(state, { type: 'reopen', key, to: 'progress' });
  assert.equal(find(build(state), key).stage, 'progress');
  state = act(state, { type: 'reopen', key, to: 'needs' });
  let item = find(build(state), key);
  assert.equal(item.stage, 'needs');
  assert.equal(item.analyst, null);

  state = act(state, { type: 'skip', key, note: 'No model change this quarter' });
  item = find(build(state), key);
  assert.equal(item.stage, 'skipped');
  assert.equal(item.note, 'No model change this quarter');
  // Assigning someone brings a skipped quarter back.
  state = act(state, { type: 'assign', key, analyst: 'Ben' });
  assert.equal(find(build(state), key).stage, 'progress');

  state = act(state, { type: 'edit', key, fields: { analyst: 'Ana', assignedAt: '2026-11-05', doneAt: '2026-11-07', publishedAt: '2026-11-10', note: 'Backfilled' } });
  item = find(build(state), key);
  assert.equal(item.stage, 'published');
  assert.deepEqual([item.analyst, item.assignedAt, item.doneAt, item.publishedAt, item.note], ['Ana', '2026-11-05', '2026-11-07', '2026-11-10', 'Backfilled']);
  const edit = item.log[item.log.length - 1];
  assert.equal(edit.action, 'edit');
  assert.deepEqual(edit.changes.analyst, ['Ben', 'Ana']);
  assert.deepEqual(edit.changes.doneAt, [null, '2026-11-07']);
  assert.throws(() => act(state, { type: 'edit', key, fields: { doneAt: '' } }), /done date before the published date/);
  assert.throws(() => act(state, { type: 'edit', key, fields: { analyst: '' } }), /Choose the analyst/);
  assert.equal(act(state, { type: 'edit', key, fields: { note: 'Backfilled' } }), state, 'an edit that changes nothing is not saved');
  assert.equal(item.log.length, 9, 'every change is kept in the log');
});

test('undo restores the previous values and keeps both steps in the log', () => {
  const result = build(Tracker.emptyState());
  const key = 'NVDA:FY2027-Q3';
  let state = act(Tracker.emptyState(), { type: 'assign', key, seed: seedFor(result, key), analyst: 'Ana' });
  const snapshot = { ...state.records[key] };
  state = act(state, { type: 'done', key });
  state = act(state, { type: 'restore', key, snapshot });
  let item = find(build(state), key);
  assert.equal(item.stage, 'progress');
  assert.equal(item.doneAt, null);
  assert.deepEqual(item.log.map(entry => entry.action), ['assign', 'done', 'undo']);
  // Undoing the very first action leaves an empty, still logged entry.
  let fresh = act(Tracker.emptyState(), { type: 'assign', key, seed: seedFor(result, key), analyst: 'Ana' });
  fresh = act(fresh, { type: 'restore', key, snapshot: null });
  item = find(build(fresh), key);
  assert.equal(item.stage, 'needs');
  assert.equal(item.log.length, 2);
});

test('actions never modify the state they start from and keep fields they do not know', () => {
  const result = build(Tracker.emptyState());
  const key = 'NVDA:FY2027-Q3';
  const original = { schemaVersion: 1, rev: 4, futureField: { keep: true }, records: { [key]: { model: 'NVDA', period: 'FY2027-Q3', analyst: 'Ana', assignedAt: '2026-12-01', log: [], extra: 'kept' } } };
  const frozen = JSON.stringify(original);
  const next = act(original, { type: 'done', key, seed: seedFor(result, key) });
  assert.equal(JSON.stringify(original), frozen);
  assert.equal(next.futureField.keep, true);
  assert.equal(next.records[key].extra, 'kept');
  const stamped = Tracker.stampSave(next, { at: '2026-12-08T04:00:00Z', by: 'Ana' });
  assert.equal(stamped.rev, 5);
  assert.equal(stamped.updatedBy, 'Ana');
  assert.equal(next.rev, 4);
});

test('saved data in an unknown shape is refused instead of being overwritten', () => {
  assert.deepEqual(Tracker.normalizeState(null), Tracker.emptyState());
  assert.equal(Tracker.normalizeState({ records: {} }).schemaVersion, 1);
  assert.throws(() => Tracker.normalizeState([]), /expected format/);
  assert.throws(() => Tracker.normalizeState({ records: [] }), /expected format/);
  assert.throws(() => Tracker.normalizeState({ records: { a: 'text' } }), /damaged entry/);
  assert.throws(() => Tracker.normalizeState({ schemaVersion: 99, records: {} }), error => error.code === 'newer-schema');
});

test('earlier quarters added by hand and history of dropped models are kept', () => {
  let state = Tracker.emptyState();
  state = act(state, { type: 'add', key: 'NVDA:FY2027-Q2', seed: { model: 'NVDA', modelName: 'NVIDIA', period: 'FY2027-Q2', earningsDate: '2026-08-27' } });
  assert.throws(() => act(state, { type: 'add', key: 'NVDA:FY2027-Q2', seed: { model: 'NVDA', period: 'FY2027-Q2' } }), /already on the tracker/);
  state = act(state, { type: 'edit', key: 'NVDA:FY2027-Q2', fields: { analyst: 'Ben', doneAt: '2026-08-29', publishedAt: '2026-09-01' } });
  state = { ...state, records: { ...state.records, 'META:FY2026-Q3': { model: 'META', modelName: 'Meta', period: 'FY2026-Q3', analyst: 'Ana', doneAt: '2026-10-25', publishedAt: '2026-10-27', log: [] } } };
  const result = build(state);
  const manual = find(result, 'NVDA:FY2027-Q2');
  assert.equal(manual.stage, 'published');
  assert.equal(manual.manual, true);
  assert.equal(manual.tracked, true);
  const former = find(result, 'META:FY2026-Q3');
  assert.equal(former.tracked, false);
  assert.equal(former.group, 'former');
  assert.equal(former.modelName, 'Meta');
  // A hand-added quarter does not suppress the planning row for the real next quarter.
  assert.ok(find(result, 'NVDA:FY2027-Q4').placeholder);
});

test('a corrected quarter label in the calendar keeps the logged work attached', () => {
  let state = Tracker.emptyState();
  const before = build(state);
  state = act(state, { type: 'assign', key: 'ARM:FY2027-Q2', seed: seedFor(before, 'ARM:FY2027-Q2'), analyst: 'Ana' });
  const relabelled = events.map(event => (event.id === 'ARM-q2' ? { ...event, fiscalPeriod: 'FY2027-Q1' } : event));
  const result = Tracker.buildItems({ events: relabelled, companies, config: smallConfig, state, now: NOW });
  const arm = result.items.filter(item => item.model === 'ARM' && !item.placeholder);
  assert.equal(arm.length, 1);
  assert.equal(arm[0].key, 'ARM:FY2027-Q2');
  assert.equal(arm[0].period, 'FY2027-Q1');
  assert.equal(arm[0].analyst, 'Ana');
});

test('calendar problems are reported instead of silently dropping a quarter', () => {
  const result = build(Tracker.emptyState(), NOW, [
    { id: 'NVDA-unlabelled', type: 'Earnings', companies: ['NVDA'], title: 'NVIDIA results', status: 'confirmed', date: '2026-08-26' },
    earnings('TSM-q3-dup', 'TSM', 'FY2026-Q3', { date: '2026-10-16' }),
    { id: 'ARM-watch', type: 'Earnings', companies: ['ARM'], title: 'Arm next earnings', status: 'unannounced', date: null },
  ]);
  assert.deepEqual(result.problems.map(problem => problem.eventId).sort(), ['NVDA-unlabelled', 'TSM-q3-dup']);
});

test('workload groups open and planned work by analyst', () => {
  const start = build(Tracker.emptyState());
  let state = act(Tracker.emptyState(), { type: 'assign', key: 'NVDA:FY2027-Q3', seed: seedFor(start, 'NVDA:FY2027-Q3'), analyst: 'Ana' });
  state = act(state, { type: 'assign', key: 'TSM:FY2026-Q4', seed: seedFor(start, 'TSM:FY2026-Q4'), analyst: 'Ana' });
  state = act(state, { type: 'assign', key: 'ARM:FY2027-Q2', seed: seedFor(start, 'ARM:FY2027-Q2'), analyst: 'Zed' });
  state = act(state, { type: 'done', key: 'ARM:FY2027-Q2' });
  const result = build(state);
  const rows = Tracker.workload(result.items, smallConfig.analysts, result.today);
  assert.deepEqual(rows.map(row => row.analyst), ['Ana', 'Ben', 'Others', 'Zed'], 'a name outside the list still shows while it has open work');
  const ana = rows[0];
  assert.deepEqual([ana.progress.length, ana.planned.length, ana.done.length, ana.published.length], [1, 1, 0, 0]);
  assert.equal(rows[3].done.length, 1);
  const summaries = Tracker.modelSummaries(result.models, result.items);
  const tsm = summaries.find(model => model.id === 'TSM');
  assert.deepEqual([tsm.needs, tsm.progress, tsm.done], [1, 0, 0]);
  assert.equal(summaries.find(model => model.id === 'ARM').lastUpdated.key, 'ARM:FY2027-Q2');
});

test('published items drop off the board after the window but stay in the history', () => {
  const start = build(Tracker.emptyState());
  let state = act(Tracker.emptyState(), { type: 'assign', key: 'TSM:FY2026-Q3', seed: seedFor(start, 'TSM:FY2026-Q3'), analyst: 'Ana' });
  state = act(state, { type: 'done', key: 'TSM:FY2026-Q3', date: '2026-10-20' });
  state = act(state, { type: 'publish', key: 'TSM:FY2026-Q3', date: '2026-10-22' });
  const soon = build(state);
  assert.equal(Tracker.recentlyPublished(soon.items, soon.today).length, 1);
  const later = build(state, new Date('2027-03-01T04:00:00Z'));
  assert.equal(Tracker.recentlyPublished(later.items, later.today).length, 0);
  assert.equal(Tracker.itemsInStage(later.items, 'published').length, 1);
});

test('the CSV export quotes text safely', () => {
  const start = build(Tracker.emptyState());
  let state = act(Tracker.emptyState(), { type: 'assign', key: 'NVDA:FY2027-Q3', seed: seedFor(start, 'NVDA:FY2027-Q3'), analyst: 'Ana' });
  state = act(state, { type: 'edit', key: 'NVDA:FY2027-Q3', fields: { note: '=SUM(A1), "capex" fixed' } });
  const csv = Tracker.toCSV(build(state).items);
  const lines = csv.trim().split('\r\n');
  assert.equal(lines[0], 'Ticker,Model,Group,Fiscal quarter,Earnings date (HKT),Status,Analyst,Assigned,Done,Published,Note');
  const nvda = lines.find(line => line.startsWith('NVDA,'));
  assert.equal(nvda, 'NVDA,NVIDIA,Coverage,Q3 FY2027,2026-11-18,In progress,Ana,2026-12-08,,,"\'=SUM(A1), ""capex"" fixed"');
  assert.ok(!csv.includes('Q4 FY2027'), 'planning placeholders are not exported');
});

test('action descriptions read well in the change log', () => {
  const result = build(Tracker.emptyState());
  const reported = find(result, 'NVDA:FY2027-Q3');
  const upcoming = find(result, 'TSM:FY2026-Q4');
  assert.equal(Tracker.describeAction({ type: 'assign', key: reported.key, analyst: 'Ana' }, reported), 'NVDA Q3 FY2027 → In progress (Ana)');
  assert.equal(Tracker.describeAction({ type: 'assign', key: upcoming.key, analyst: 'Ana' }, upcoming), 'TSM Q4 FY2026: planned for Ana');
  assert.equal(Tracker.describeAction({ type: 'publish', key: reported.key }, reported), 'NVDA Q3 FY2027 → Published');
  assert.equal(Tracker.describeAction({ type: 'reopen', key: reported.key, to: 'needs' }, reported), 'NVDA Q3 FY2027 → moved back to Needs update');
});

test('a save that is repeated after a lost reply never applies a click twice', () => {
  const result = build(Tracker.emptyState());
  const key = 'NVDA:FY2027-Q3';
  let state = act(Tracker.emptyState(), { id: 'a1', type: 'assign', key, seed: seedFor(result, key), analyst: 'Ana' });
  const done = { id: 'a2', type: 'done', key, today: '2026-12-09' };
  state = act(state, done);
  assert.equal(act(state, done), state, 'the same click again changes nothing');
  // A teammate moves it back; the repeated save of the earlier click must not undo that.
  const reopened = act(state, { id: 'b1', type: 'reopen', key, to: 'progress', by: 'Ben' });
  assert.equal(act(reopened, done), reopened);
  assert.equal(reopened.records[key].doneAt, null);
  assert.deepEqual(reopened.records[key].log.map(entry => entry.id), ['a1', 'a2', 'b1']);
  // A new click (new id) is a new change.
  assert.equal(act(reopened, { ...done, id: 'a3' }).records[key].doneAt, '2026-12-09');
});

test('saving a batch keeps what still applies and sets aside what a teammate overtook', () => {
  const result = build(Tracker.emptyState());
  const stamp = { by: 'Ana', at: '2026-12-08T04:00:00Z', today: '2026-12-08' };
  const tsm = 'TSM:FY2026-Q3';
  const nvda = 'NVDA:FY2027-Q3';
  // Ben already marked TSM done; Ana's queued "remove analyst" no longer makes sense, her NVDA assignment does.
  let theirs = act(Tracker.emptyState(), { type: 'assign', key: tsm, seed: seedFor(result, tsm), analyst: 'Ben', by: 'Ben' });
  theirs = act(theirs, { type: 'done', key: tsm, by: 'Ben' });
  const batch = [
    { ...stamp, id: 'm1', type: 'assign', key: tsm, seed: seedFor(result, tsm), analyst: null },
    { ...stamp, id: 'm2', type: 'assign', key: nvda, seed: seedFor(result, nvda), analyst: 'Ana' },
  ];
  const step = Tracker.applyBatch(theirs, batch);
  assert.deepEqual(step.applied.map(action => action.id), ['m2']);
  assert.deepEqual(step.dropped.map(entry => [entry.action.id, entry.message]), [['m1', 'This update is already done. Move it back before removing the analyst.']]);
  assert.equal(step.state.records[tsm].doneAt, '2026-12-08');
  assert.equal(step.state.records[nvda].analyst, 'Ana');
  // The same batch again (its first save went through but the reply was lost): nothing left to do.
  const again = Tracker.applyBatch(step.state, batch);
  assert.deepEqual([again.applied.length, again.dropped.length], [0, 1]);
  assert.equal(again.state, step.state);
  // Anything other than an overtaken change is a real error and stops the save.
  assert.throws(() => Tracker.applyBatch(null, batch), TypeError);
});

test('a click that changes nothing leaves no trace', () => {
  const result = build(Tracker.emptyState());
  const key = 'TSM:FY2026-Q3';
  const seed = seedFor(result, key);
  // Nothing to remove or move back on an untouched quarter: no empty entry is created.
  const empty = Tracker.emptyState();
  assert.equal(act(empty, { type: 'assign', key, seed, analyst: null }), empty);
  assert.equal(act(empty, { type: 'reopen', key, seed, to: 'needs' }), empty);
  let state = act(Tracker.emptyState(), { type: 'assign', key, seed, analyst: 'Ana' });
  assert.equal(act(state, { type: 'assign', key, analyst: 'Ana' }), state, 'assigning the same analyst again');
  state = act(state, { type: 'done', key, today: '2026-12-08' });
  // Two people mark the same update done, the second a day later: the first date stands.
  assert.equal(act(state, { type: 'done', key, by: 'Ben', today: '2026-12-09' }), state);
  state = act(state, { type: 'publish', key, today: '2026-12-10' });
  assert.equal(act(state, { type: 'publish', key, by: 'Ben', today: '2026-12-11' }), state);
  assert.equal(state.records[key].log.length, 3);
  // A date given on purpose still moves it.
  assert.equal(act(state, { type: 'publish', key, date: '2026-12-12' }).records[key].publishedAt, '2026-12-12');
  // Editing only the earnings date of a hand-added quarter is a real change.
  const manualKey = 'TSM:FY2026-Q1';
  let manual = act(Tracker.emptyState(), { type: 'add', key: manualKey, seed: { model: 'TSM', modelName: 'TSMC', period: 'FY2026-Q1', eventId: null, earningsDate: null } });
  manual = act(manual, { type: 'edit', key: manualKey, fields: { earningsDate: '2026-04-16' } });
  assert.equal(manual.records[manualKey].earningsDate, '2026-04-16');
});

test('the real calendar and settings produce a clean pending list', () => {
  const result = Tracker.buildItems({ events: dataset.events, companies: dataset.companies, config, state: Tracker.emptyState(), now: NOW });
  assert.deepEqual(result.problems, []);
  // Coverage is whatever the calendar stars, in the calendar's order: nothing to keep in step by hand.
  assert.deepEqual(result.models.filter(model => model.group === 'coverage').map(model => model.id), dataset.companies.filter(company => company.coverage).map(company => company.id));
  assert.ok(result.models.filter(model => model.group === 'coverage').length >= 12);
  assert.deepEqual(result.models.filter(model => model.group === 'others').map(model => model.id), ['QCOM', 'ARM', 'NET', 'CRWD', 'PANW']);
  assert.ok(result.models.every(model => !model.missing));
  assert.deepEqual(config.analysts, ['Bhavtosh Vajpayee', 'Hangyul Son', 'Hitanshu Saini', 'Kartikeye Nigam', 'Shaun Sarker', 'Others']);
  for (const model of result.models) {
    const own = result.items.filter(item => item.model === model.id);
    assert.ok(own.some(item => !item.placeholder), `${model.id} has earnings in the calendar`);
    assert.ok(own.some(item => item.stage === 'upcoming'), `${model.id} always has a next quarter to plan`);
    const keys = own.map(item => item.key);
    assert.equal(new Set(keys).size, keys.length);
  }
  const needs = Tracker.itemsInStage(result.items, 'needs');
  assert.ok(needs.length > 0);
  for (let index = 1; index < needs.length; index += 1) assert.ok(needs[index - 1].earningsDate <= needs[index].earningsDate, 'longest waiting first');
});

test('one entry per model: its latest reported quarter, with earlier unfinished work rolled into it', () => {
  const addQ2 = (state, fields) => {
    const added = act(state, { type: 'add', key: 'TSM:FY2026-Q2', seed: { model: 'TSM', modelName: 'TSMC', period: 'FY2026-Q2', earningsDate: '2026-07-16' } });
    return fields ? act(added, { type: 'edit', key: 'TSM:FY2026-Q2', fields }) : added;
  };
  const q2 = 'TSM:FY2026-Q2';
  const q3 = 'TSM:FY2026-Q3';
  const onBoard = result => Tracker.currentItems(result.items).map(item => `${item.key} ${item.stage}`).sort();

  // Nobody took Q2 and Q3 is out: one TSM entry, for Q3.
  let result = build(addQ2(Tracker.emptyState()));
  assert.deepEqual(onBoard(result), ['ARM:FY2027-Q2 needs', 'NVDA:FY2027-Q3 needs', 'TSM:FY2026-Q3 needs']);
  let earlier = find(result, q2);
  assert.deepEqual([earlier.stage, earlier.baseStage, earlier.coveredBy, earlier.coveredByLabel, earlier.waitingDays, earlier.current], ['covered', 'needs', q3, 'Q3 FY2026', null, false]);
  assert.equal(find(result, 'TSM:FY2026-Q4').stage, 'upcoming', 'a quarter not yet reported is never the current one');
  assert.match(Tracker.toCSV(result.items), /TSM,TSMC,Coverage,Q2 FY2026,2026-07-16,Rolled into the Q3 FY2026 update,/);

  // Q2 was done but never published, and Q3 is out: the model is not ready to publish.
  let state = addQ2(Tracker.emptyState(), { analyst: 'Ana', doneAt: '2026-08-01' });
  result = build(state);
  earlier = find(result, q2);
  let current = find(result, q3);
  assert.deepEqual([earlier.stage, earlier.baseStage], ['covered', 'done']);
  assert.deepEqual([current.stage, current.current, current.analyst, current.earlier.key, current.carriedFrom], ['needs', true, null, q2, null]);
  assert.deepEqual(Tracker.itemsInStage(result.items, 'done'), [], 'nothing is waiting to be published');
  assert.deepEqual(Tracker.workload(result.items, ['Ana', 'Ben'], result.today).map(row => row.done.length), [0, 0]);
  const tsm = Tracker.modelSummaries(result.models, result.items).find(model => model.id === 'TSM');
  assert.deepEqual([tsm.stage, tsm.needs, tsm.done, tsm.lastUpdated.key], ['needs', 1, 0, q2]);

  // The Q3 update goes through the steps as usual; Q2 stays rolled into it.
  state = act(state, { type: 'assign', key: q3, analyst: 'Ben', seed: seedFor(result, q3) });
  state = act(state, { type: 'done', key: q3 });
  assert.deepEqual(onBoard(build(state)).filter(line => line.startsWith('TSM')), ['TSM:FY2026-Q3 done']);
  state = act(state, { type: 'publish', key: q3 });
  result = build(state);
  assert.deepEqual(onBoard(result).filter(line => line.startsWith('TSM')), ['TSM:FY2026-Q3 published']);
  assert.equal(find(result, q2).stage, 'covered');
  // Moving Q3 back does not bring Q2 back: Q2 alone was never going to be published.
  state = act(state, { type: 'reopen', key: q3, to: 'needs' });
  assert.deepEqual([find(build(state), q2).stage, find(build(state), q3).stage], ['covered', 'needs']);

  // A quarter that was published stays published; the next one decides the model's status.
  result = build(addQ2(Tracker.emptyState(), { analyst: 'Ana', doneAt: '2026-08-01', publishedAt: '2026-08-05' }));
  assert.deepEqual([find(result, q2).stage, find(result, q3).stage, find(result, q3).earlier], ['published', 'needs', null]);

  // A quarter marked "no update needed" is passed over: the model is ready to publish with Q2.
  state = addQ2(Tracker.emptyState(), { analyst: 'Ana', doneAt: '2026-08-01' });
  state = act(state, { type: 'skip', key: q3, seed: seedFor(build(state), q3) });
  result = build(state);
  assert.deepEqual([find(result, q2).stage, find(result, q2).current, find(result, q3).stage], ['done', true, 'skipped']);
});

test('an update still in progress when newer results come out stays in progress with the same analyst', () => {
  const q2 = 'TSM:FY2026-Q2';
  const q3 = 'TSM:FY2026-Q3';
  let state = act(Tracker.emptyState(), { type: 'add', key: q2, seed: { model: 'TSM', modelName: 'TSMC', period: 'FY2026-Q2', earningsDate: '2026-07-16' } });
  state = act(state, { type: 'edit', key: q2, fields: { analyst: 'Ana', assignedAt: '2026-07-20' }, today: '2026-07-20' });
  let result = build(state);
  let current = find(result, q3);
  assert.deepEqual([current.stage, current.analyst, current.assignedAt, current.carriedFrom, current.record], ['progress', 'Ana', '2026-07-20', q2, null]);
  assert.deepEqual([find(result, q2).stage, find(result, q2).baseStage], ['covered', 'progress']);
  assert.equal(state.records[q3], undefined, 'nothing is saved until someone acts on the model');
  assert.equal(Tracker.workload(result.items, ['Ana'], result.today)[0].progress.map(item => item.key).join(), q3);

  // The first click on the model saves the carried-over analyst with it, and says where it came from.
  const done = act(state, { type: 'done', key: q3, seed: seedFor(result, q3) });
  assert.deepEqual([done.records[q3].analyst, done.records[q3].assignedAt, done.records[q3].doneAt], ['Ana', '2026-07-20', '2026-12-08']);
  assert.deepEqual(done.records[q3].log.map(entry => [entry.action, entry.carriedFrom]), [['done', q2]]);
  assert.equal(find(build(done), q3).stage, 'done');
  // Taking the analyst off is kept: the work is not carried over again.
  const removed = act(state, { type: 'reopen', key: q3, to: 'needs', seed: seedFor(result, q3) });
  assert.deepEqual([removed.records[q3].analyst, find(build(removed), q3).stage], [null, 'needs']);
  // Choosing the same analyst again changes nothing and saves nothing.
  assert.equal(act(state, { type: 'assign', key: q3, analyst: 'Ana', seed: seedFor(result, q3) }), state);

  // Someone already planned for Q3 keeps it; Q2's analyst is only noted.
  state = act(state, { type: 'assign', key: q3, analyst: 'Ben', seed: seedFor(result, q3) });
  result = build(state);
  current = find(result, q3);
  assert.deepEqual([current.stage, current.analyst, current.carriedFrom, current.earlier.key], ['progress', 'Ben', null, q2]);
});

test('the real calendar and saved snapshot give every tracked model exactly one entry', () => {
  const backup = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/model-tracker-backup.json'), 'utf8'));
  const result = Tracker.buildItems({ events: dataset.events, companies: dataset.companies, config, state: Tracker.normalizeState(backup.state), now: new Date(`${dataset.asOf}T04:00:00Z`) });
  const current = Tracker.currentItems(result.items).filter(item => item.tracked);
  assert.deepEqual(current.map(item => item.model).sort(), result.models.map(model => model.id).sort());
  for (const item of current) assert.ok(['needs', 'progress', 'done', 'published'].includes(item.stage), `${item.key} is ${item.stage}`);
  // Every unfinished earlier quarter is rolled into its model's current one.
  for (const item of result.items.filter(entry => entry.tracked && ['needs', 'progress', 'done'].includes(entry.stage))) assert.ok(item.current, `${item.key} is open but not current`);
});

test('a past quarter added by hand can be published without an analyst or done date; calendar quarters cannot', () => {
  let state = act(Tracker.emptyState(), { type: 'add', key: 'NVDA:FY2027-Q2', seed: { model: 'NVDA', modelName: 'NVIDIA', period: 'FY2027-Q2', earningsDate: '2026-08-27' } });
  state = act(state, { type: 'edit', key: 'NVDA:FY2027-Q2', fields: { publishedAt: '2026-11-16', note: 'Analyst not recorded.' } });
  let record = state.records['NVDA:FY2027-Q2'];
  assert.deepEqual([record.analyst, record.assignedAt, record.doneAt, record.publishedAt], [null, null, null, '2026-11-16']);
  assert.equal(find(build(state), 'NVDA:FY2027-Q2').stage, 'published');
  // Naming the analyst later does not invent an assignment date after the fact.
  state = act(state, { type: 'edit', key: 'NVDA:FY2027-Q2', fields: { analyst: 'Ben' } });
  record = state.records['NVDA:FY2027-Q2'];
  assert.deepEqual([record.analyst, record.assignedAt], ['Ben', null]);
  assert.throws(() => act(state, { type: 'edit', key: 'NVDA:FY2027-Q2', fields: { doneAt: '2026-11-20' } }), /cannot be before the done date/);
  // The analyst of a finished update can be corrected; it keeps its assigned date.
  const named = act(state, { type: 'assign', key: 'NVDA:FY2027-Q2', analyst: 'Ana' });
  assert.deepEqual([named.records['NVDA:FY2027-Q2'].analyst, named.records['NVDA:FY2027-Q2'].assignedAt], ['Ana', null]);
  assert.equal(Tracker.describeAction({ type: 'assign', key: 'NVDA:FY2027-Q2', analyst: 'Ana' }, find(build(state), 'NVDA:FY2027-Q2')), 'NVDA Q2 FY2027: analyst changed to Ana');
  assert.throws(() => act(state, { type: 'assign', key: 'NVDA:FY2027-Q2', analyst: '' }), /already done/);
  // With no done date there is no Done to go back to; In progress needs an analyst.
  assert.throws(() => act(state, { type: 'reopen', key: 'NVDA:FY2027-Q2', to: 'done' }), /no done date/);
  const unnamed = act(Tracker.emptyState(), { type: 'add', key: 'AMD:FY2026-Q2', seed: { model: 'AMD', modelName: 'AMD', period: 'FY2026-Q2', earningsDate: '2026-08-05' } });
  const published = act(unnamed, { type: 'edit', key: 'AMD:FY2026-Q2', fields: { publishedAt: '2026-09-08' } });
  assert.throws(() => act(published, { type: 'reopen', key: 'AMD:FY2026-Q2', to: 'progress' }), /no analyst/);
  const moved = act(state, { type: 'reopen', key: 'NVDA:FY2027-Q2', to: 'progress' });
  // Q3 is already out, so the reopened Q2 is rolled into it and its analyst carries over.
  assert.deepEqual([find(build(moved), 'NVDA:FY2027-Q2').baseStage, find(build(moved), 'NVDA:FY2027-Q2').stage], ['progress', 'covered']);
  assert.deepEqual([find(build(moved), 'NVDA:FY2027-Q3').stage, find(build(moved), 'NVDA:FY2027-Q3').analyst], ['progress', 'Ben']);
  assert.equal(moved.records['NVDA:FY2027-Q2'].assignedAt, '2026-12-08', 'back in progress from today');
  assert.equal(find(build(act(published, { type: 'reopen', key: 'AMD:FY2026-Q2', to: 'needs' })), 'AMD:FY2026-Q2').stage, 'needs');

  // A done-but-not-published past quarter may also leave the analyst out.
  state = act(state, { type: 'add', key: 'TSM:FY2026-Q2', seed: { model: 'TSM', modelName: 'TSMC', period: 'FY2026-Q2', earningsDate: '2026-07-16' } });
  state = act(state, { type: 'edit', key: 'TSM:FY2026-Q2', fields: { doneAt: '2026-08-01' } });
  assert.equal(find(build(state), 'TSM:FY2026-Q2').baseStage, 'done'); // rolled into Q3, which is already out

  // A quarter from the calendar still needs the analyst and the done date.
  const result = build(Tracker.emptyState());
  const q3 = { key: 'TSM:FY2026-Q3', seed: seedFor(result, 'TSM:FY2026-Q3') };
  assert.throws(() => act(Tracker.emptyState(), { type: 'edit', ...q3, fields: { publishedAt: '2026-11-01' } }), /done date before the published date/);
  assert.throws(() => act(Tracker.emptyState(), { type: 'edit', ...q3, fields: { doneAt: '2026-11-01' } }), /Choose the analyst/);
  const tracked = act(Tracker.emptyState(), { type: 'edit', ...q3, fields: { analyst: 'Ana' } });
  assert.equal(tracked.records['TSM:FY2026-Q3'].assignedAt, '2026-12-08');
});

test('lag: the quarter clients can download and how long it has trailed the results', () => {
  const add = (state, key, earningsDate, fields) => {
    const [model, period] = key.split(':');
    const next = act(state, { type: 'add', key, seed: { model, modelName: model, period, earningsDate } });
    return fields ? act(next, { type: 'edit', key, fields }) : next;
  };
  let state = add(Tracker.emptyState(), 'TSM:FY2026-Q2', '2026-07-16', { publishedAt: '2026-08-18' });
  // NVDA's published model has Q1; Q2 is not on the tracker at all and Q3 is on the calendar.
  state = add(state, 'NVDA:FY2027-Q1', '2026-05-28', { analyst: 'Ana', doneAt: '2026-06-05', publishedAt: '2026-06-10' });
  let result = build(state);
  const lag = () => Object.fromEntries(Tracker.lagSummaries(result.models, result.items, result.today).map(summary => [summary.id, summary]));
  let summary = lag();

  const tsm = summary.TSM;
  assert.deepEqual([tsm.status, tsm.published.key, tsm.behindCount, tsm.since, tsm.sinceExact, tsm.lagDays], ['needs', 'TSM:FY2026-Q2', 1, '2026-10-15', true, 54]);
  assert.deepEqual(tsm.behind.map(entry => [entry.period, entry.stage, entry.earningsDate]), [['FY2026-Q3', 'needs', '2026-10-15']]);
  assert.equal(tsm.next.key, 'TSM:FY2026-Q4');
  assert.equal(tsm.latest.key, 'TSM:FY2026-Q3');

  const nvda = summary.NVDA;
  assert.deepEqual(nvda.behind.map(entry => [entry.period, entry.stage, entry.item ? entry.item.key : null]), [['FY2027-Q2', 'missing', null], ['FY2027-Q3', 'needs', 'NVDA:FY2027-Q3']]);
  assert.deepEqual([nvda.behindCount, nvda.since, nvda.sinceExact, nvda.lagDays], [2, '2026-11-18', false, 20], 'with no date for Q2 the lag counts from Q3, marked as at least');
  assert.equal(summary.ARM.status, 'unpublished');
  assert.equal(summary.ARM.published, null);

  // The newest quarter sets the status: done means ready to publish.
  state = act(state, { type: 'assign', key: 'TSM:FY2026-Q3', analyst: 'Ben', seed: seedFor(result, 'TSM:FY2026-Q3') });
  result = build(state);
  assert.equal(lag().TSM.status, 'progress');
  state = act(state, { type: 'done', key: 'TSM:FY2026-Q3' });
  result = build(state);
  assert.deepEqual([lag().TSM.status, lag().TSM.newest.period], ['done', 'FY2026-Q3']);
  state = act(state, { type: 'publish', key: 'TSM:FY2026-Q3' });
  result = build(state);
  summary = lag();
  assert.deepEqual([summary.TSM.status, summary.TSM.behindCount, summary.TSM.lagDays, summary.TSM.published.key], ['current', 0, null, 'TSM:FY2026-Q3']);

  // Furthest behind first, then the models that are current, then those never published.
  assert.deepEqual(Object.values(summary).sort(Tracker.compareLag).map(entry => entry.id), ['NVDA', 'TSM', 'ARM']);

  // "No update needed" leaves the published model current.
  let skipped = add(Tracker.emptyState(), 'TSM:FY2026-Q2', '2026-07-16', { publishedAt: '2026-08-18' });
  skipped = act(skipped, { type: 'skip', key: 'TSM:FY2026-Q3', seed: seedFor(build(skipped), 'TSM:FY2026-Q3') });
  result = build(skipped);
  assert.equal(lag().TSM.status, 'current');
});
