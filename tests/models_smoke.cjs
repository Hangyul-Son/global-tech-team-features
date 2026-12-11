'use strict';
/*
 * Browser check of the Model updates page (models.html).
 *
 *   node tests/models_smoke.cjs
 *
 * Starts its own local server and drives the real page in Chromium. Every call the page
 * makes to GitHub is answered by the in-memory stand-in in fake-github.cjs, so no real
 * repository is touched and no key is needed. Needs the "playwright" package (already
 * present in Claude cloud sessions); it is not part of the deploy checks.
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { FakeGitHub } = require('./fake-github.cjs');

let chromium;
try {
  ({ chromium } = require('playwright'));
} catch {
  console.error('Could not run: the "playwright" package is not installed.');
  process.exit(2);
}

const ROOT = path.resolve(__dirname, '..');
const KEY = 'github_pat_TEAMKEY_for_the_smoke_test';
const READ_ONLY_KEY = 'github_pat_READONLY_for_the_smoke_test';
const BRANCH = 'model-tracker-data';
const FILE = 'model-updates.json';
const NOON_8_DEC = '2026-12-08T04:00:00Z'; // 8 Dec 2026, 12:00 in Hong Kong
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8' };

// A small, fixed calendar so the expected board never depends on the live dataset.
const earnings = (id, company, period, extra) => ({ id, type: 'Earnings', companies: [company], title: `${company} ${period} results`, status: 'confirmed', fiscalPeriod: period, sourceUrl: 'https://example.com/ir', ...extra });
const DATASET = {
  schemaVersion: 4,
  asOf: '2026-12-08',
  companies: [
    { id: 'TSM', name: 'TSMC', coverage: true },
    { id: 'NVDA', name: 'NVIDIA', coverage: true },
    { id: 'MSFT', name: 'Microsoft', coverage: true },
    { id: 'ADBE', name: 'Adobe', coverage: true },
    { id: 'ANTHROPIC', name: 'Anthropic (ANT)', coverage: true }, // newly listed: no results date yet
    { id: 'ARM', name: 'Arm', coverage: false },
    { id: 'QCOM', name: 'Qualcomm <b>Inc</b>', coverage: false },
    { id: 'META', name: 'Meta', coverage: false },
  ],
  events: [
    earnings('TSM-q3', 'TSM', 'FY2026-Q3', { date: '2026-10-15', startAt: '2026-10-15T06:00:00Z' }),
    earnings('TSM-q4', 'TSM', 'FY2026-Q4', { date: '2027-01-21', status: 'estimated' }),
    earnings('MSFT-q1', 'MSFT', 'FY2027-Q1', { date: '2026-10-28', startAt: '2026-10-28T21:30:00Z' }),
    earnings('ARM-q2', 'ARM', 'FY2027-Q2', { date: '2026-11-04', startAt: '2026-11-04T22:00:00Z' }),
    earnings('QCOM-q4', 'QCOM', 'FY2026-Q4', { date: '2026-11-04', startAt: '2026-11-04T21:45:00Z' }),
    earnings('NVDA-q3', 'NVDA', 'FY2027-Q3', { date: '2026-11-17', startAt: '2026-11-17T22:00:00Z' }),
    earnings('ADBE-q4', 'ADBE', 'FY2026-Q4', { date: '2026-12-09', startAt: '2026-12-09T22:00:00Z' }),
    earnings('META-q3', 'META', 'FY2026-Q3', { date: '2026-10-21' }),
    earnings('ANT-first', 'ANTHROPIC', 'FY2026-Q4', { status: 'unannounced', date: null }),
    { id: 'nvda-gtc', type: 'Conference', companies: ['NVDA'], title: 'GTC', status: 'confirmed', date: '2026-11-01' },
  ],
};
const SETTINGS = {
  schemaVersion: 1,
  analysts: ['Bhavtosh Vajpayee', 'Hangyul Son', 'Hitanshu Saini', 'Kartikeye Nigam', 'Shaun Sarker', 'Others'],
  others: ['QCOM', 'ARM'],
  storage: { owner: 'Hangyul-Son', repo: 'global-tech-team-features', branch: BRANCH, path: FILE },
};
const EMPTY_BACKUP = { snapshotAt: null, source: null, state: { schemaVersion: 1, rev: 0, records: {} } };
const NEEDS = ['TSM:FY2026-Q3', 'MSFT:FY2027-Q1', 'ARM:FY2027-Q2', 'QCOM:FY2026-Q4', 'NVDA:FY2027-Q3'];

// What a teammate's browser would have saved: one assignment, written straight into the stand-in.
function teammateState(base, key, analyst, by) {
  const [model, period] = key.split(':');
  const state = base ? JSON.parse(base) : { schemaVersion: 1, rev: 0, records: {} };
  state.records[key] = {
    model, modelName: model, period, eventId: null, earningsDate: null, analyst, assignedAt: '2026-12-08', doneAt: null, publishedAt: null, skippedAt: null, note: '',
    log: [{ at: '2026-12-08T03:59:00Z', by, action: 'assign', id: `mate-${key}`, analyst }],
  };
  state.rev += 1;
  state.updatedAt = '2026-12-08T03:59:00Z';
  state.updatedBy = by;
  return JSON.stringify(state, null, 1) + '\n';
}

function startServer() {
  const server = http.createServer((request, response) => {
    const url = new URL(request.url, 'http://localhost');
    const file = path.join(ROOT, decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname));
    if (!file.startsWith(ROOT + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { response.writeHead(404); response.end('Not found'); return; }
    response.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
    fs.createReadStream(file).pipe(response);
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server)));
}

let browser;
let origin;

// Opens the page in a fresh browser profile. `net` switches simulate network trouble.
async function open(options = {}) {
  const github = options.github || new FakeGitHub().addToken(KEY).addToken(READ_ONLY_KEY, { write: false });
  const net = { offline: Boolean(options.offline), loseNextReply: false };
  const context = await browser.newContext({ viewport: options.viewport || { width: 1440, height: 1000 }, deviceScaleFactor: 1, acceptDownloads: true, hasTouch: Boolean(options.touch), isMobile: Boolean(options.touch) });
  context.setDefaultTimeout(10000);
  const page = await context.newPage();
  const problems = [];
  const sent = [];
  page.on('console', message => {
    if (!['error', 'warning'].includes(message.type())) return;
    const where = message.location().url || '';
    // The page reports a failed GitHub call itself; the browser's own note about it is not a defect.
    if (/^Failed to load resource/.test(message.text()) && /^https:\/\/(api\.github\.com|raw\.githubusercontent\.com)\//.test(where)) return;
    problems.push(`[console ${message.type()}] ${message.text()}`);
  });
  page.on('pageerror', error => problems.push(`[page error] ${error.message}`));
  page.on('request', request => sent.push({ url: request.url(), authorization: request.headers().authorization || null }));
  if (options.now !== null) await page.clock.setFixedTime(new Date(options.now || NOON_8_DEC));

  // GitHub's documented rules for calls from web pages: any origin, these request headers only.
  const cors = { 'access-control-allow-origin': '*', 'access-control-expose-headers': 'ETag, Link, Location, Retry-After, X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset' };
  const githubRoute = async route => {
    const request = route.request();
    if (net.offline) { await route.abort('internetdisconnected'); return; }
    if (request.method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: { ...cors, 'access-control-allow-methods': 'GET, POST, PATCH, PUT, DELETE', 'access-control-allow-headers': 'Authorization, Content-Type, If-Match, If-Modified-Since, If-None-Match, If-Unmodified-Since, Accept-Encoding, X-Requested-With, User-Agent', 'access-control-max-age': '86400' } });
      return;
    }
    const result = github.handle({ method: request.method(), url: request.url(), headers: request.headers(), body: request.postData() });
    const saves = request.method() === 'PUT' || (request.method() === 'POST' && request.url().endsWith('/git/refs'));
    if (saves && net.loseNextReply && result.status < 300) {
      net.loseNextReply = false; // GitHub stored the change, but its answer never arrives
      await route.abort('connectionreset');
      return;
    }
    await route.fulfill({ status: result.status, headers: { ...cors, ...result.headers }, body: result.body });
  };
  await context.route('https://api.github.com/**', githubRoute);
  await context.route('https://raw.githubusercontent.com/**', githubRoute);
  if (options.fixtures !== false) {
    await context.route('**/data/events.json', route => route.fulfill({ json: options.dataset || DATASET }));
    await context.route('**/data/model-tracker.json', route => route.fulfill({ json: SETTINGS }));
    await context.route('**/data/model-tracker-backup.json', route => route.fulfill({ json: options.backup || EMPTY_BACKUP }));
  }
  await page.goto(`${origin}/models.html`);
  await page.waitForFunction(() => { const list = document.querySelector('[data-list="needs"]'); return Boolean(list) && !/Loading/.test(list.textContent); });

  const ui = {
    github, net, context, page, problems, sent,
    keys: list => page.$$eval(`[data-list="${list}"] [data-key]`, nodes => nodes.map(node => node.dataset.key)),
    text: selector => page.locator(selector).first().innerText(),
    state: () => JSON.parse(github.file(BRANCH, FILE)),
    record: key => JSON.parse(github.file(BRANCH, FILE)).records[key],
    focused: () => page.evaluate(() => { const node = document.activeElement; return node ? { text: node.textContent.trim(), assign: node.dataset.assign || null, done: node.dataset.done || null, inMenu: Boolean(node.closest('#assign-menu')) } : null; }),
    async unlock(name = 'Hangyul Son', key = KEY) {
      await page.click('#access-button');
      await page.fill('#access-key', key);
      await page.selectOption('#access-name', name);
      await page.click('#access-submit');
    },
    async unlocked(name = 'Hangyul Son') {
      await ui.unlock(name);
      await page.waitForSelector('#access-button.unlocked');
    },
    async assign(key, name) {
      await page.click(`[data-key="${key}"] [data-assign]`);
      await page.click(name ? `#assign-menu [data-assign-to="${name}"]` : '#assign-menu .menu-remove');
    },
    async saved() {
      await page.waitForFunction(() => /^Saved/.test(document.getElementById('save-status').textContent), null, { timeout: 15000 });
    },
    async wake() { await page.evaluate(() => window.dispatchEvent(new Event('focus'))); },
  };
  return ui;
}

async function until(check, what) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (check()) return;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error(`Timed out waiting for ${what}.`);
}

const scenarios = [];
const scenario = (name, run) => scenarios.push({ name, run });

scenario('view only: the pending list comes from the calendar, longest wait first, and nothing can be changed', async () => {
  const ui = await open();
  const { page } = ui;
  assert.equal(await page.title(), 'Model updates · Global Tech');
  assert.deepEqual(await page.$$eval('.board-column h3', nodes => nodes.map(node => node.textContent.trim())), ['Needs update', 'In progress', 'Done · to publish', 'Published']);
  assert.deepEqual(await ui.keys('needs'), NEEDS);
  assert.deepEqual(await page.$$eval('[data-list="needs"] .wait-pill', nodes => nodes.map(node => node.textContent)), ['54 days', '40 days', '33 days', '33 days', '20 days']);
  assert.deepEqual(await page.$$eval('[data-list="needs"] .card-quarter', nodes => nodes.map(node => node.textContent.trim())), ['Q3 FY2026', 'Q1 FY2027', 'Q2 FY2027', 'Q4 FY2026', 'Q3 FY2027']);
  assert.match(await ui.text('[data-key="NVDA:FY2027-Q3"] .card-meta'), /^Reported 18 Nov\s*20 days$/, 'a U.S. after-close call shows its Hong Kong date');
  assert.match(await ui.text('#results-count'), /^5 models need update · 0 in progress · 0 to publish · longest wait TSM 54 days$/);
  // Names are shown as text, never as markup.
  assert.equal(await ui.text('[data-key="QCOM:FY2026-Q4"] .card-name'), 'Qualcomm <b>Inc</b>');
  assert.equal(await page.locator('.card-name b').count(), 0);
  // Sidebar: coverage and Others, nothing else.
  assert.deepEqual(await page.$$eval('#coverage-list .ticker', nodes => nodes.map(node => node.textContent)), ['TSM', 'NVDA', 'MSFT', 'ADBE', 'ANT'], 'tickers as the calendar shows them');
  assert.deepEqual(await page.$$eval('#others-list .ticker', nodes => nodes.map(node => node.textContent)), ['QCOM', 'ARM']);
  assert.equal(await page.locator('.sidebar', { hasText: 'META' }).count(), 0);
  // View only: no list of names, and the buttons lead to the key dialog.
  assert.equal(await page.locator('[data-assign]').count(), 0);
  assert.equal(await page.locator('[data-list="needs"] [data-unlock]').count(), 5);
  await page.click('[data-key="TSM:FY2026-Q3"] [data-unlock]');
  await page.waitForSelector('#access-dialog[open]');
  await page.keyboard.press('Escape');
  await page.waitForSelector('#access-dialog:not([open])', { state: 'attached' });
  assert.match(await ui.text('#freshness'), /No updates have been logged yet\. View only/);

  await page.click('#view-plan');
  assert.deepEqual(await ui.keys('upcoming'), ['ADBE:FY2026-Q4', 'TSM:FY2026-Q4', 'MSFT:FY2027-Q2', 'ARM:FY2027-Q3', 'QCOM:FY2027-Q1', 'NVDA:FY2027-Q4', 'ANTHROPIC:FY2026-Q4']);
  assert.match(await ui.text('[data-key="ANTHROPIC:FY2026-Q4"] .plan-model'), /^ANT\s+Anthropic/);
  assert.match(await ui.text('[data-key="ANTHROPIC:FY2026-Q4"] .plan-when'), /^Date not announced$/, 'a watch item without a date is listed last, with no guessed month');
  assert.match(await ui.text('[data-key="ADBE:FY2026-Q4"] .plan-when'), /10 Dec 2026\s*in 2 days/);
  assert.match(await ui.text('[data-key="MSFT:FY2027-Q2"] .plan-when'), /Date not announced\s*around Jan 2027/, 'the next quarter is offered for planning without inventing a date');
  assert.match(await ui.text('.unassigned-row'), /Not assigned\s*5/);

  await page.click('#view-history');
  assert.equal(await page.locator('[data-list="history"] [data-key]').count(), 5);
  assert.equal(await page.locator('#download-csv').isVisible(), true);

  assert.ok(ui.sent.every(request => !request.authorization), 'a viewer sends no key');
  assert.ok(ui.github.requests.length > 0 && ui.github.requests.every(request => request.path.startsWith('/Hangyul-Son/global-tech-team-features/model-tracker-data/')), 'a viewer reads the public copy only');
  assert.deepEqual(ui.problems, []);
  await ui.context.close();
});

scenario('unlocking: a wrong or read-only key is refused with a reason; the right key stays in this browser only', async () => {
  const ui = await open();
  const { page } = ui;
  await page.click('#access-button');
  await page.click('#access-submit');
  await page.fill('#access-key', 'github_pat_wrong');
  await page.click('#access-submit');
  assert.equal(await page.locator('#access-dialog').evaluate(node => node.open), true, 'a form without key or name does not unlock');
  assert.equal(ui.sent.filter(request => request.authorization).length, 0, 'and sends nothing');
  await page.selectOption('#access-name', 'Hangyul Son');
  await page.click('#access-submit');
  await page.waitForFunction(() => /no longer works/.test(document.getElementById('access-status').textContent));
  await page.fill('#access-key', READ_ONLY_KEY);
  await page.click('#access-submit');
  await page.waitForFunction(() => /not allowed to save/.test(document.getElementById('access-status').textContent));
  assert.equal(await page.evaluate(() => localStorage.getItem('globalTech.models.key')), null);
  assert.equal(await page.locator('[data-assign]').count(), 0);

  await page.fill('#access-key', `  ${KEY}  `);
  await page.click('#access-submit');
  await page.waitForSelector('#access-button.unlocked');
  assert.equal(await ui.text('#access-button'), 'Editing as Hangyul Son');
  assert.equal(await page.locator('[data-list="needs"] [data-assign]').count(), 5);
  assert.equal(await page.evaluate(() => localStorage.getItem('globalTech.models.key')), KEY);
  assert.equal(await page.inputValue('#access-key'), '', 'the key does not stay in the form');
  // The key only ever travels to api.github.com, in the Authorization header.
  assert.ok(ui.sent.every(request => !request.url.includes(KEY) && !request.url.includes(READ_ONLY_KEY)));
  assert.ok(ui.sent.filter(request => request.authorization).every(request => request.url.startsWith('https://api.github.com/')));
  assert.equal(ui.github.branches.has(BRANCH), false, 'checking a key writes nothing');

  // Locking removes the key again.
  await page.click('#access-button');
  await page.click('#access-lock');
  await page.waitForSelector('#access-button:not(.unlocked)');
  assert.equal(await page.evaluate(() => localStorage.getItem('globalTech.models.key')), null);
  assert.equal(await page.locator('[data-assign]').count(), 0);
  assert.deepEqual(ui.problems, []);
  await ui.context.close();
});

scenario('assign, done, published: one click each, every date kept, every step saved under the analyst who clicked', async () => {
  const ui = await open();
  const { page, github } = ui;
  await ui.unlocked('Hangyul Son');

  // Assign: the list offers the six names; choosing one moves the card to In progress.
  await page.click('[data-key="TSM:FY2026-Q3"] [data-assign]');
  assert.deepEqual(await page.$$eval('#assign-menu [data-assign-to] .menu-name', nodes => nodes.map(node => node.textContent)), SETTINGS.analysts);
  assert.equal(await page.locator('#assign-menu .menu-remove').count(), 0);
  await page.click('#assign-menu [data-assign-to="Bhavtosh Vajpayee"]');
  assert.deepEqual(await ui.keys('needs'), NEEDS.slice(1));
  assert.deepEqual(await ui.keys('progress'), ['TSM:FY2026-Q3']);
  assert.equal(await ui.text('#toast span'), 'TSM Q3 FY2026 → In progress (Bhavtosh Vajpayee)');
  await ui.saved();
  // The first save starts the data branch, holding only the tracker file.
  assert.deepEqual([...github.branches.get(BRANCH).keys()], [FILE]);
  assert.deepEqual([github.commits.length, github.commits[0].root, github.commits[0].message, github.commits[0].author.name], [1, true, 'TSM Q3 FY2026 → In progress (Bhavtosh Vajpayee) · by Hangyul Son', 'Hangyul Son']);
  let record = ui.record('TSM:FY2026-Q3');
  assert.deepEqual([record.analyst, record.assignedAt, record.doneAt, record.eventId, record.earningsDate, record.modelName], ['Bhavtosh Vajpayee', '2026-12-08', null, 'TSM-q3', '2026-10-15', 'TSMC']);
  assert.deepEqual(record.log.map(entry => [entry.by, entry.action, entry.analyst]), [['Hangyul Son', 'assign', 'Bhavtosh Vajpayee']]);
  assert.match(record.log[0].id, /^[0-9a-f]{12}$/);
  assert.match(await ui.text('#freshness'), /Last change 8 Dec 2026, 12:00 HKT by Hangyul Son \(revision 1\)/);

  // Done, then published.
  await page.click('[data-key="TSM:FY2026-Q3"] [data-done]');
  assert.deepEqual(await ui.keys('done'), ['TSM:FY2026-Q3']);
  assert.match(await ui.text('[data-key="TSM:FY2026-Q3"] .card-meta'), /^done 8 Dec/);
  assert.equal(await ui.text('[data-key="TSM:FY2026-Q3"] [data-assign] .assign-text'), 'Bhavtosh Vajpayee', 'the name stays a control once done');
  await page.click('[data-key="TSM:FY2026-Q3"] [data-publish]');
  assert.deepEqual(await ui.keys('published'), ['TSM:FY2026-Q3']);
  await ui.saved();
  record = ui.record('TSM:FY2026-Q3');
  assert.deepEqual([record.assignedAt, record.doneAt, record.publishedAt], ['2026-12-08', '2026-12-08', '2026-12-08']);
  assert.deepEqual(record.log.map(entry => entry.action), ['assign', 'done', 'publish']);
  assert.equal(ui.state().rev, github.commits.length, 'one revision for each save');

  // Undo from the confirmation: the card goes back and both steps stay in the log.
  await ui.assign('MSFT:FY2027-Q1', 'Hitanshu Saini');
  await page.click('[data-key="MSFT:FY2027-Q1"] [data-done]');
  assert.deepEqual(await ui.keys('done'), ['MSFT:FY2027-Q1']);
  await page.click('#toast .toast-undo');
  assert.deepEqual(await ui.keys('progress'), ['MSFT:FY2027-Q1']);
  await ui.saved();
  record = ui.record('MSFT:FY2027-Q1');
  assert.deepEqual([record.analyst, record.doneAt, record.log.map(entry => entry.action)], ['Hitanshu Saini', null, ['assign', 'done', 'undo']]);

  // Change the analyst, then remove them: the card returns to Needs update.
  await page.click('[data-key="MSFT:FY2027-Q1"] [data-assign]');
  assert.equal(await page.getAttribute('#assign-menu [data-assign-to="Hitanshu Saini"]', 'aria-checked'), 'true');
  assert.match(await ui.text('#assign-menu [data-assign-to="Hitanshu Saini"] .menu-load'), /1 in progress/);
  await page.click('#assign-menu [data-assign-to="Shaun Sarker"]');
  assert.match(await ui.text('[data-key="MSFT:FY2027-Q1"] [data-assign]'), /Shaun Sarker/);
  await ui.assign('MSFT:FY2027-Q1', null);
  assert.deepEqual(await ui.keys('needs'), NEEDS.slice(1));
  await ui.saved();
  assert.deepEqual([ui.record('MSFT:FY2027-Q1').analyst, ui.record('MSFT:FY2027-Q1').assignedAt], [null, null]);

  // Details: correct a date, add a note; dates must stay in order.
  await page.click('[data-key="TSM:FY2026-Q3"] [data-open-item]');
  await page.waitForSelector('#item-dialog[open]');
  assert.equal(await ui.text('#item-title'), 'TSMC · Q3 FY2026');
  await page.fill('#item-form [name="publishedAt"]', '2026-12-01');
  await page.click('#item-form [type="submit"]');
  assert.equal(await ui.text('#item-status'), 'The published date cannot be before the done date.');
  assert.equal(await page.locator('#item-dialog').evaluate(node => node.open), true);
  await page.fill('#item-form [name="doneAt"]', '2026-11-30');
  await page.fill('#item-form [name="note"]', '<i>Capex</i> guide moved to FY27');
  await page.click('#item-form [type="submit"]');
  await page.waitForSelector('#item-dialog:not([open])', { state: 'attached' });
  await ui.saved();
  record = ui.record('TSM:FY2026-Q3');
  assert.deepEqual([record.doneAt, record.publishedAt, record.note], ['2026-11-30', '2026-12-01', '<i>Capex</i> guide moved to FY27']);
  assert.deepEqual(record.log[record.log.length - 1].changes, { doneAt: ['2026-12-08', '2026-11-30'], publishedAt: ['2026-12-08', '2026-12-01'], note: [null, '<i>Capex</i> guide moved to FY27'] });

  // History keeps who did which quarter and when; the note is text, not markup.
  await page.click('#view-history');
  const row = await page.$$eval('[data-list="history"] [data-key="TSM:FY2026-Q3"] td', cells => cells.map(cell => cell.textContent.trim()));
  assert.deepEqual(row, ['Q3 FY2026', 'Published', 'Bhavtosh Vajpayee', '15 Oct 2026', '8 Dec 2026', '30 Nov 2026', '1 Dec 2026', '<i>Capex</i> guide moved to FY27']);
  assert.equal(await page.locator('.note-cell i').count(), 0);
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#download-csv')]);
  assert.equal(download.suggestedFilename(), 'model-updates-2026-12-08.csv');
  const csv = fs.readFileSync(await download.path(), 'utf8');
  assert.ok(csv.startsWith('﻿Ticker,Model,Group,Fiscal quarter,Earnings date (HKT),Status,Analyst,Assigned,Done,Published,Note\r\n'));
  assert.ok(csv.includes('TSM,TSMC,Coverage,Q3 FY2026,2026-10-15,Published,Bhavtosh Vajpayee,2026-12-08,2026-11-30,2026-12-01,<i>Capex</i> guide moved to FY27\r\n'));

  // The change log of the quarter, newest first, and moving it back a step.
  await page.click('[data-list="history"] [data-key="TSM:FY2026-Q3"] [data-open-item]');
  await page.waitForSelector('#item-dialog[open]');
  const log = await page.$$eval('.change-log li span', nodes => nodes.map(node => node.textContent));
  assert.equal(log.length, 4);
  assert.match(log[0], /^Hangyul Son edited done date: 8 Dec 2026 → 30 Nov 2026; published date: 8 Dec 2026 → 1 Dec 2026; note: empty → <i>Capex<\/i> guide moved to FY27$/);
  assert.equal(log[3], 'Hangyul Son assigned to Bhavtosh Vajpayee');
  await page.click('#item-dialog [data-reopen="done"]');
  await page.waitForSelector('#item-dialog:not([open])', { state: 'attached' });
  await page.click('#view-board');
  assert.deepEqual(await ui.keys('done'), ['TSM:FY2026-Q3']);
  await ui.saved();
  assert.deepEqual([ui.record('TSM:FY2026-Q3').publishedAt, ui.record('TSM:FY2026-Q3').doneAt], [null, '2026-11-30']);

  // Every save is its own entry in the saved history, with the wording shown on the page.
  assert.ok(github.commits.every(commit => commit.author.name === 'Hangyul Son' && commit.branch === BRANCH));
  assert.ok(github.commits.some(commit => commit.message.includes('TSM Q3 FY2026 → moved back to Done')));
  assert.deepEqual(ui.problems, []);
  await ui.context.close();
});

scenario('a wrong click can be taken back: one step back on each card, and the analyst corrected after done', async () => {
  const github = new FakeGitHub().addToken(KEY);
  github.seed(BRANCH, FILE, teammateState(null, 'MSFT:FY2027-Q1', 'Kartikeye Nigam', 'Kartikeye Nigam'));
  const ui = await open({ github });
  const { page } = ui;
  const card = key => `[data-key="${key}"]`;
  assert.deepEqual(await ui.keys('progress'), ['MSFT:FY2027-Q1']);
  assert.equal(await page.locator('.step-back').count(), 0, 'view only: nothing to take back');
  await ui.unlocked('Hangyul Son');

  // Forward through every step with the small › at the top right of the card.
  const key = 'TSM:FY2026-Q3';
  assert.equal(await page.locator(`${card(key)} .step-back`).isDisabled(), true, 'nothing before Needs update');
  assert.equal(await page.getAttribute(`${card(key)} .step-forward`, 'aria-label'), 'TSM Q3 FY2026: Start: choose the analyst');
  // › on a Needs card opens the list of names right under the arrow. A double click leaves it
  // open; a second single click closes it again.
  await page.dblclick(`${card(key)} .step-forward`);
  await page.waitForSelector('#assign-menu:not([hidden])');
  assert.equal(await page.getAttribute(`${card(key)} .step-forward`, 'aria-expanded'), 'true');
  const anchor = await page.evaluate(selector => { const arrow = document.querySelector(selector).getBoundingClientRect(); const menu = document.querySelector('#assign-menu').getBoundingClientRect(); return { gap: Math.round(menu.top - arrow.bottom), left: Math.round(menu.left - arrow.left) }; }, `${card(key)} .step-forward`);
  assert.ok(anchor.gap >= 3 && anchor.gap <= 6 && Math.abs(anchor.left) <= 2, `the list opens under the ›, not under the name button: ${JSON.stringify(anchor)}`);
  await page.click(`${card(key)} .step-forward`);
  await page.waitForSelector('#assign-menu[hidden]', { state: 'attached' });
  assert.equal(await page.getAttribute(`${card(key)} .step-forward`, 'aria-expanded'), 'false');
  assert.deepEqual(await ui.keys('progress'), ['MSFT:FY2027-Q1'], 'opening and closing the list moves nothing');
  await page.click(`${card(key)} .step-forward`);
  await page.waitForSelector('#assign-menu:not([hidden])');
  await page.click('#assign-menu [data-assign-to="Bhavtosh Vajpayee"]');
  assert.deepEqual(await ui.keys('progress'), [key, 'MSFT:FY2027-Q1']);
  assert.equal(await page.evaluate(() => `${document.activeElement.closest('[data-list]').dataset.list} ${document.activeElement.dataset.stepForward}`), `progress ${key}`, 'the focus goes with the card to In progress');
  await page.click(`${card(key)} .step-forward`);
  assert.deepEqual(await ui.keys('done'), [key]);
  assert.equal(await ui.text('#toast span'), 'TSM Q3 FY2026 → Done');
  // The focus goes with the card, so a key press moves the same card on.
  assert.equal(await page.evaluate(() => `${document.activeElement.closest('[data-list]').dataset.list} ${document.activeElement.dataset.stepForward}`), `done ${key}`);
  await page.keyboard.press('Enter');
  assert.deepEqual(await ui.keys('published'), [key]);
  assert.equal(await page.locator(`${card(key)} .step-forward`).isDisabled(), true, 'nothing after Published');
  assert.equal(await page.getAttribute(`${card(key)} .step-back`, 'aria-label'), 'TSM Q3 FY2026: Not published yet: back to Done');
  await page.click(`${card(key)} .step-back`);
  assert.deepEqual(await ui.keys('done'), [key]);
  assert.equal(await ui.text('#toast span'), 'TSM Q3 FY2026 → moved back to Done');

  // Done by someone else: correct the name in place; the dates stay as they were.
  await page.click(`${card(key)} [data-assign]`);
  assert.equal(await page.textContent('#assign-menu .menu-title'), 'Who updated TSM Q3 FY2026');
  assert.equal(await page.locator('#assign-menu .menu-remove').count(), 0, 'a finished update keeps an analyst');
  await page.click('#assign-menu [data-assign-to="Shaun Sarker"]');
  assert.equal(await ui.text('#toast span'), 'TSM Q3 FY2026: analyst changed to Shaun Sarker');
  assert.deepEqual(await ui.keys('done'), [key]);
  await ui.saved();
  let record = ui.record(key);
  assert.deepEqual([record.analyst, record.assignedAt, record.doneAt, record.publishedAt], ['Shaun Sarker', '2026-12-08', '2026-12-08', null]);

  // Not done after all. A double click acts once: the second click would land on the card
  // that moved up under the pointer.
  await page.click(`${card('MSFT:FY2027-Q1')} [data-done]`);
  assert.deepEqual(await ui.keys('done'), ['MSFT:FY2027-Q1', key]);
  await page.dblclick(`${card('MSFT:FY2027-Q1')} .step-back`);
  assert.deepEqual(await ui.keys('done'), [key], 'only the card that was clicked moved back, not the one that moved up under the pointer');
  assert.deepEqual(await ui.keys('progress'), ['MSFT:FY2027-Q1']);
  assert.equal(await page.getAttribute(`${card(key)} .step-back`, 'title'), 'Not done yet: back to In progress');
  await page.click(`${card(key)} .step-back`);
  assert.deepEqual(await ui.keys('progress'), [key, 'MSFT:FY2027-Q1'], 'longest waiting first: TSM reported before MSFT');
  assert.equal(await ui.text(`${card(key)} [data-assign] .assign-text`), 'Shaun Sarker', 'the analyst stays');
  // By keyboard: the focus goes with the card, so a second Enter opens it instead of moving another.
  await page.focus(`${card(key)} .step-back`);
  await page.keyboard.press('Enter');
  assert.equal((await ui.keys('needs'))[0], key, 'back at the top of Needs update');
  assert.equal(await page.evaluate(() => document.activeElement.closest('[data-list]').dataset.list + ' ' + document.activeElement.dataset.openItem), `needs ${key}`);
  await page.keyboard.press('Enter');
  await page.waitForSelector('#item-dialog[open]');
  await page.keyboard.press('Escape');
  assert.deepEqual(await ui.keys('progress'), ['MSFT:FY2027-Q1'], 'the second Enter moved nothing');
  // A step back can itself be undone.
  await page.click('#toast .toast-undo');
  assert.deepEqual(await ui.keys('progress'), [key, 'MSFT:FY2027-Q1']);
  await ui.saved();
  record = ui.record(key);
  assert.deepEqual([record.analyst, record.doneAt, record.publishedAt], ['Shaun Sarker', null, null]);
  assert.deepEqual(record.log.map(entry => [entry.action, entry.to || entry.analyst || '']), [['assign', 'Bhavtosh Vajpayee'], ['done', ''], ['publish', ''], ['reopen', 'done'], ['assign', 'Shaun Sarker'], ['reopen', 'progress'], ['reopen', 'needs'], ['undo', '']], 'every click and every correction stays in the log');

  // Keyboard: the step back is a real button with a name.
  await page.focus(`${card(key)} .card-title`);
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'TSM Q3 FY2026: Back to Needs update (removes the analyst)');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'TSM Q3 FY2026: Mark done');
  // The arrows are small and sit in the card's top line, clear of its name.
  const top = await page.$eval(`${card(key)} .card-top`, node => { const steps = node.querySelector('.card-steps').getBoundingClientRect(); const box = node.getBoundingClientRect(); const title = node.querySelector('.card-title').getBoundingClientRect(); return { right: Math.round(box.right - steps.right), height: Math.round(steps.height), clear: title.right <= steps.left }; });
  assert.deepEqual(top, { right: 0, height: 22, clear: true });

  // With a filter on, a card that leaves the view hands the focus to Undo, never to the card
  // that took its place, so a second Enter cannot move another model.
  await page.selectOption('#filter-analyst', 'Kartikeye Nigam');
  assert.deepEqual(await ui.keys('progress'), ['MSFT:FY2027-Q1']);
  await page.focus(`${card('MSFT:FY2027-Q1')} .step-back`);
  await page.keyboard.press('Enter');
  assert.deepEqual(await ui.keys('progress'), []);
  assert.equal(await page.evaluate(() => document.activeElement.matches('#toast .toast-undo')), true, 'the focus is on Undo');
  await page.keyboard.press('Enter');
  assert.deepEqual(await ui.keys('progress'), ['MSFT:FY2027-Q1'], 'Undo brings it back');
  await page.selectOption('#filter-analyst', 'all');
  assert.deepEqual(await ui.keys('progress'), [key, 'MSFT:FY2027-Q1']);
  await ui.saved();
  assert.deepEqual(ui.record('MSFT:FY2027-Q1').analyst, 'Kartikeye Nigam');

  // On narrower screens the cards shrink: the arrows and the OTHERS tag never cover the ticker.
  for (const width of [1024, 1100, 1180, 1280]) {
    await page.setViewportSize({ width, height: 1000 });
    const crowded = await page.$$eval('.model-card', cards => cards.map(node => { const title = node.querySelector('.card-title').getBoundingClientRect(); const ticker = node.querySelector('.card-ticker').getBoundingClientRect(); const marks = node.querySelector('.card-marks').getBoundingClientRect(); return { key: node.dataset.key, over: title.right - marks.left, clipped: ticker.right - title.right }; }).filter(card => card.over > 0.5 || card.clipped > 0.5));
    assert.deepEqual(crowded, [], `at ${width}px`);
  }
  assert.deepEqual(ui.problems, []);
  await ui.context.close();
});

scenario('planning: upcoming earnings can be given to an analyst and move to In progress by themselves once reported', async () => {
  const ui = await open();
  const { page } = ui;
  await ui.unlocked('Kartikeye Nigam');
  await page.click('#view-plan');
  await ui.assign('ADBE:FY2026-Q4', 'Kartikeye Nigam');
  assert.equal(await ui.text('#toast span'), 'ADBE Q4 FY2026: planned for Kartikeye Nigam');
  await ui.assign('NVDA:FY2027-Q4', 'Shaun Sarker'); // a quarter the calendar has no date for yet
  assert.deepEqual(await ui.keys('upcoming'), ['ADBE:FY2026-Q4', 'TSM:FY2026-Q4', 'MSFT:FY2027-Q2', 'ARM:FY2027-Q3', 'QCOM:FY2027-Q1', 'NVDA:FY2027-Q4', 'ANTHROPIC:FY2026-Q4'], 'planning does not reorder the list');
  assert.match(await ui.text('[data-key="ADBE:FY2026-Q4"] [data-assign]'), /Kartikeye Nigam/);
  const workload = await page.$$eval('.workload-table tbody tr', rows => rows.map(row => [...row.cells].map(cell => cell.textContent.replace(/\s+/g, ' ').trim())));
  assert.deepEqual(workload.find(row => row[0] === 'Kartikeye Nigam'), ['Kartikeye Nigam', '0', '1ADBE Q4 FY2026', '0', '0']);
  assert.deepEqual(workload.find(row => row[0] === 'Shaun Sarker').slice(0, 3), ['Shaun Sarker', '0', '1NVDA Q4 FY2027']);
  assert.match(workload.find(row => row[0] === 'Not assigned')[1], /^5/);
  assert.match(await ui.text('#results-count'), /7 upcoming quarters · 2 planned · 5 open/);
  await ui.saved();
  assert.deepEqual([ui.record('ADBE:FY2026-Q4').analyst, ui.record('ADBE:FY2026-Q4').assignedAt, ui.record('NVDA:FY2027-Q4').eventId], ['Kartikeye Nigam', '2026-12-08', null]);
  await page.click('#view-board');
  assert.equal((await ui.keys('progress')).length, 0, 'a planned quarter is not in progress before the earnings');

  // Two days later Adobe has reported: the planned quarter is in progress without anyone touching it.
  await page.clock.setFixedTime(new Date('2026-12-10T04:00:00Z'));
  await ui.wake();
  await page.waitForSelector('[data-list="progress"] [data-key="ADBE:FY2026-Q4"]');
  assert.match(await ui.text('[data-key="ADBE:FY2026-Q4"] .card-meta'), /Reported 10 Dec\s*today/);
  assert.match(await ui.text('[data-key="ADBE:FY2026-Q4"] [data-assign]'), /Kartikeye Nigam/);
  assert.deepEqual(ui.problems, []);
  await ui.context.close();
});

scenario('keyboard: the list of names works with Enter, arrows, letters and Escape, and focus stays on the next card to do', async () => {
  const ui = await open();
  const { page } = ui;
  await ui.unlocked();
  await page.focus('[data-key="TSM:FY2026-Q3"] [data-assign]');
  await page.keyboard.press('Enter');
  await page.waitForSelector('#assign-menu:not([hidden])');
  assert.equal(await page.getAttribute('[data-key="TSM:FY2026-Q3"] [data-assign]', 'aria-expanded'), 'true');
  assert.match((await ui.focused()).text, /^Bhavtosh Vajpayee/);
  await page.keyboard.press('ArrowDown');
  assert.match((await ui.focused()).text, /^Hangyul Son/);
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  assert.match((await ui.focused()).text, /^Others/, 'the arrows wrap around');
  await page.keyboard.press('k');
  assert.match((await ui.focused()).text, /^Kartikeye Nigam/);
  await page.keyboard.press('Escape');
  await page.waitForSelector('#assign-menu[hidden]', { state: 'attached' });
  assert.deepEqual([(await ui.focused()).assign, await page.getAttribute('[data-key="TSM:FY2026-Q3"] [data-assign]', 'aria-expanded')], ['TSM:FY2026-Q3', 'false']);
  assert.deepEqual(await ui.keys('needs'), NEEDS, 'Escape changes nothing');

  await page.keyboard.press('Enter');
  await page.keyboard.press('s');
  await page.keyboard.press('Enter');
  assert.deepEqual(await ui.keys('progress'), ['TSM:FY2026-Q3']);
  assert.equal((await ui.focused()).assign, 'MSFT:FY2027-Q1', 'focus is on the card that took its place');
  // Arrow keys on a card never change anything by themselves.
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  assert.deepEqual(await ui.keys('needs'), NEEDS.slice(1));

  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await page.waitForSelector('#assign-menu[hidden]', { state: 'attached' });
  assert.equal((await ui.focused()).assign, 'MSFT:FY2027-Q1', 'Tab closes the list and returns to its button');

  // A click elsewhere closes the list without choosing.
  await page.click('[data-key="MSFT:FY2027-Q1"] [data-assign]');
  await page.waitForSelector('#assign-menu:not([hidden])');
  await page.click('#view-title');
  await page.waitForSelector('#assign-menu[hidden]', { state: 'attached' });
  assert.deepEqual(await ui.keys('needs'), NEEDS.slice(1));

  await page.focus('[data-key="TSM:FY2026-Q3"] [data-done]');
  await page.keyboard.press('Enter');
  assert.deepEqual(await ui.keys('done'), ['TSM:FY2026-Q3']);
  await ui.saved();
  assert.deepEqual(ui.problems, []);
  await ui.context.close();
});

scenario('two people at once: both changes are kept, and a teammate\'s change shows up without reloading', async () => {
  const ui = await open();
  const { page, github } = ui;
  await ui.unlocked('Hangyul Son');
  // A teammate starts the data branch in the instant between our read and our save.
  github.beforeWrite = fake => fake.seed(BRANCH, FILE, teammateState(null, 'NVDA:FY2027-Q3', 'Shaun Sarker', 'Shaun Sarker'));
  await ui.assign('TSM:FY2026-Q3', 'Hangyul Son');
  await ui.saved();
  assert.deepEqual([ui.record('TSM:FY2026-Q3').analyst, ui.record('NVDA:FY2027-Q3').analyst, ui.state().rev], ['Hangyul Son', 'Shaun Sarker', 2]);
  assert.deepEqual(await ui.keys('progress'), ['TSM:FY2026-Q3', 'NVDA:FY2027-Q3'], 'the teammate\'s card moved here too');

  // The same collision on an existing file.
  github.beforeWrite = fake => fake.seed(BRANCH, FILE, teammateState(fake.file(BRANCH, FILE), 'ARM:FY2027-Q2', 'Others', 'Bhavtosh Vajpayee'));
  await ui.assign('MSFT:FY2027-Q1', 'Hitanshu Saini');
  await ui.saved();
  assert.deepEqual([ui.record('MSFT:FY2027-Q1').analyst, ui.record('ARM:FY2027-Q2').analyst, ui.record('TSM:FY2026-Q3').analyst, ui.state().rev], ['Hitanshu Saini', 'Others', 'Hangyul Son', 4]);

  // A change saved by someone else while this page is just open: it appears on the next check.
  github.seed(BRANCH, FILE, teammateState(github.file(BRANCH, FILE), 'QCOM:FY2026-Q4', 'Kartikeye Nigam', 'Kartikeye Nigam'));
  await ui.wake();
  await page.waitForSelector('[data-list="progress"] [data-key="QCOM:FY2026-Q4"]');
  assert.deepEqual(await ui.keys('needs'), []);
  assert.match(await ui.text('#freshness'), /by Kartikeye Nigam \(revision 5\)/);
  // Nothing changed since: the next check asks GitHub only whether the file moved.
  const before = github.requests.length;
  await ui.wake();
  await until(() => github.requests.length > before, 'the next check');
  await page.waitForTimeout(200);
  const checks = github.requests.slice(before);
  assert.ok(checks.length >= 1 && checks.every(request => request.method === 'GET' && request.headers['if-none-match']), 'unchanged data is checked with a conditional request');
  assert.deepEqual(ui.problems, []);
  await ui.context.close();
});

scenario('a save whose reply is lost is tried again without doing the change twice', async () => {
  const ui = await open();
  const { page, github } = ui;
  await ui.unlocked();
  await ui.assign('TSM:FY2026-Q3', 'Hangyul Son');
  await ui.saved();
  ui.net.loseNextReply = true;
  await page.click('[data-key="TSM:FY2026-Q3"] [data-done]');
  await page.waitForFunction(() => document.getElementById('save-status').textContent === 'Not saved');
  assert.match(await ui.text('#notice'), /1 change is not saved yet\. Could not reach GitHub/);
  assert.deepEqual(await ui.keys('done'), ['TSM:FY2026-Q3'], 'the card stays where the analyst put it');
  assert.equal(ui.record('TSM:FY2026-Q3').doneAt, '2026-12-08', 'GitHub did store it');
  await page.click('#notice [data-retry-save]');
  await ui.saved();
  await page.waitForSelector('#notice', { state: 'hidden' });
  assert.deepEqual(ui.record('TSM:FY2026-Q3').log.map(entry => entry.action), ['assign', 'done'], 'no second "done" entry');
  assert.deepEqual([ui.state().rev, github.commits.length], [2, 2]);

  // The connection drops entirely: the change waits, the page says so, and it is saved when GitHub is back.
  ui.net.offline = true;
  await page.click('[data-key="TSM:FY2026-Q3"] [data-publish]');
  await page.waitForFunction(() => document.getElementById('save-status').textContent === 'Not saved');
  assert.equal(ui.record('TSM:FY2026-Q3').publishedAt, null);
  ui.net.offline = false;
  await page.click('#notice [data-retry-save]');
  await ui.saved();
  assert.equal(ui.record('TSM:FY2026-Q3').publishedAt, '2026-12-08');

  // Unsaved changes can also be dropped on purpose.
  ui.net.offline = true;
  await ui.assign('MSFT:FY2027-Q1', 'Others');
  await page.waitForFunction(() => document.getElementById('save-status').textContent === 'Not saved');
  // Locking the browser now would strand the change, so the page asks to deal with it first.
  await page.click('#access-button');
  await page.click('#access-lock');
  assert.match(await ui.text('#toast'), /not saved yet/);
  assert.equal(await page.evaluate(() => localStorage.getItem('globalTech.models.key')), KEY);
  ui.net.offline = false;
  await page.click('#notice [data-discard]');
  await page.waitForSelector('[data-list="needs"] [data-key="MSFT:FY2027-Q1"]');
  await page.waitForSelector('#notice', { state: 'hidden' });
  assert.equal(ui.record('MSFT:FY2027-Q1'), undefined);
  assert.deepEqual(ui.problems, []);
  await ui.context.close();
});

scenario('a key that stops working is reported, and the waiting change is saved after unlocking again', async () => {
  const ui = await open();
  const { page, github } = ui;
  await ui.unlocked();
  github.tokens.delete(KEY); // the key expires or is revoked
  await ui.assign('ARM:FY2027-Q2', 'Shaun Sarker');
  await page.waitForFunction(() => document.getElementById('save-status').textContent === 'Not saved');
  assert.match(await ui.text('#notice'), /1 change is not saved yet\. This team key no longer works/);
  assert.match(await ui.text('#notice'), /Unlock editing again with the current key/);
  assert.equal(await page.evaluate(() => localStorage.getItem('globalTech.models.key')), null, 'the dead key is forgotten');
  assert.equal(github.branches.has(BRANCH), false);
  github.addToken('github_pat_NEW');
  await page.click('#notice [data-unlock]');
  await page.fill('#access-key', 'github_pat_NEW');
  await page.click('#access-submit');
  await ui.saved();
  assert.equal(ui.record('ARM:FY2027-Q2').analyst, 'Shaun Sarker');
  await page.waitForSelector('#notice', { state: 'hidden' });
  assert.deepEqual(ui.problems, []);
  await ui.context.close();
});

scenario('if the saved file on GitHub goes back to an earlier version, the page will not save over it', async () => {
  const ui = await open();
  const { page, github } = ui;
  await ui.unlocked();
  await ui.assign('TSM:FY2026-Q3', 'Hangyul Son');
  await page.click('[data-key="TSM:FY2026-Q3"] [data-done]');
  await ui.saved();
  assert.equal(ui.state().rev, 2);
  const earlier = teammateState(null, 'ARM:FY2027-Q2', 'Shaun Sarker', 'Shaun Sarker'); // revision 1, without the TSM work
  github.seed(BRANCH, FILE, earlier);
  await page.click('[data-key="TSM:FY2026-Q3"] [data-publish]');
  await page.waitForFunction(() => document.getElementById('save-status').textContent === 'Not saved');
  assert.match(await ui.text('#notice'), /1 change is not saved yet\. GitHub now has an earlier version of the saved updates \(revision 1; this page loaded revision 2\), so nothing was saved over it\./);
  assert.equal(github.file(BRANCH, FILE), earlier, 'the file on GitHub is left exactly as it was found');
  assert.deepEqual(ui.problems, []);
  await ui.context.close();
});

scenario('saved work survives a reload and is visible to a teammate who only looks', async () => {
  const ui = await open();
  const { page, github } = ui;
  await ui.unlocked('Shaun Sarker');
  await ui.assign('NVDA:FY2027-Q3', 'Shaun Sarker');
  await page.click('[data-key="NVDA:FY2027-Q3"] [data-done]');
  await ui.saved();
  await page.reload();
  await page.waitForSelector('[data-list="done"] [data-key="NVDA:FY2027-Q3"]');
  assert.equal(await ui.text('#access-button'), 'Editing as Shaun Sarker', 'the key and the name are remembered in this browser');
  assert.match(await ui.text('[data-key="NVDA:FY2027-Q3"] .card-meta'), /^done 8 Dec/);
  assert.equal(await ui.text('[data-key="NVDA:FY2027-Q3"] [data-assign] .assign-text'), 'Shaun Sarker');
  await ui.context.close();

  const viewer = await open({ github });
  assert.deepEqual(await viewer.keys('done'), ['NVDA:FY2027-Q3']);
  assert.equal(await viewer.page.locator('[data-assign]').count(), 0);
  assert.equal(await viewer.text('[data-key="NVDA:FY2027-Q3"] .assigned-name'), 'Shaun Sarker', 'a viewer sees who did it');
  // The model's own history: which analyst did which quarter.
  await viewer.page.click('#coverage-list [data-open-model="NVDA"]');
  await viewer.page.waitForSelector('#model-dialog[open]');
  assert.match(await viewer.text('#model-detail'), /Last updated: Q3 FY2027 by Shaun Sarker, done 8 Dec 2026, not yet published\./);
  assert.deepEqual(await viewer.page.$$eval('[data-list="model"] tr', rows => rows.map(row => [...row.cells].slice(0, 3).map(cell => cell.textContent.trim()))), [['Q4 FY2027', 'Upcoming', '—'], ['Q3 FY2027', 'Done', 'Shaun Sarker']]);
  assert.equal(await viewer.page.locator('.add-quarter').count(), 0, 'a viewer cannot add quarters');
  assert.ok(viewer.sent.every(request => !request.authorization));
  assert.deepEqual([...ui.problems, ...viewer.problems], []);
  await viewer.context.close();
});

scenario('history from before the tracker can be added by hand, and a quarter can be marked as needing no update', async () => {
  const ui = await open();
  const { page } = ui;
  await ui.unlocked('Bhavtosh Vajpayee');
  await page.click('#coverage-list [data-open-model="TSM"]');
  await page.waitForSelector('#model-dialog[open]');
  await page.click('.add-quarter summary');
  await page.fill('#add-form [name="fy"]', '2027');
  await page.selectOption('#add-form [name="q"]', '1');
  await page.click('#add-form [type="submit"]');
  assert.equal(await ui.text('#add-status'), 'Later quarters come from the earnings calendar by themselves.');
  await page.fill('#add-form [name="fy"]', '2026');
  await page.selectOption('#add-form [name="q"]', '3');
  await page.click('#add-form [type="submit"]');
  assert.equal(await ui.text('#add-status'), 'Q3 FY2026 is already listed.');
  await page.selectOption('#add-form [name="q"]', '2');
  await page.fill('#add-form [name="earningsDate"]', '2026-07-16');
  await page.click('#add-form [type="submit"]');
  await page.waitForSelector('#item-dialog[open]');
  assert.equal(await ui.text('#item-title'), 'TSMC · Q2 FY2026');
  await page.selectOption('#item-form [name="analyst"]', 'Others');
  await page.fill('#item-form [name="doneAt"]', '2026-07-20');
  await page.fill('#item-form [name="publishedAt"]', '2026-07-22');
  await page.click('#item-form [type="submit"]');
  await page.waitForSelector('#item-dialog:not([open])', { state: 'attached' });
  await ui.saved();
  const record = ui.record('TSM:FY2026-Q2');
  assert.deepEqual([record.manual, record.analyst, record.earningsDate, record.doneAt, record.publishedAt, record.log.map(entry => entry.action)], [true, 'Others', '2026-07-16', '2026-07-20', '2026-07-22', ['add', 'edit']]);
  await page.click('#view-history');
  assert.deepEqual(await page.$$eval('[data-list="history"] [data-key^="TSM:"] td:first-child', cells => cells.map(cell => cell.textContent.trim())), ['Q3 FY2026', 'Q2 FY2026']);

  await page.click('#view-board');
  await page.click('[data-key="QCOM:FY2026-Q4"] [data-open-item]');
  await page.click('#item-dialog [data-skip]');
  await page.waitForSelector('#item-dialog:not([open])', { state: 'attached' });
  assert.ok(!(await ui.keys('needs')).includes('QCOM:FY2026-Q4'));
  await ui.saved();
  assert.equal(ui.record('QCOM:FY2026-Q4').skippedAt, '2026-12-08');
  await page.click('#view-history');
  assert.equal(await ui.text('[data-list="history"] [data-key="QCOM:FY2026-Q4"] .stage-tag'), 'No update needed');
  assert.deepEqual(ui.problems, []);
  await ui.context.close();
});

// Published models from before the tracker, and work since: what clients can download.
function lagState() {
  const entry = (model, period, fields) => ({ model, modelName: model, period, eventId: null, earningsDate: null, analyst: null, assignedAt: null, doneAt: null, publishedAt: null, skippedAt: null, note: '', log: [], ...fields });
  const records = {
    'TSM:FY2026-Q2': entry('TSM', 'FY2026-Q2', { manual: true, earningsDate: '2026-07-16', publishedAt: '2026-08-18', note: 'Entered from the team\'s records.' }),
    'MSFT:FY2026-Q4': entry('MSFT', 'FY2026-Q4', { manual: true, earningsDate: '2026-07-30', publishedAt: '2026-08-11' }),
    'MSFT:FY2027-Q1': entry('MSFT', 'FY2027-Q1', { eventId: 'MSFT-q1', earningsDate: '2026-10-29', analyst: 'Shaun Sarker', assignedAt: '2026-11-02', doneAt: '2026-12-05' }),
    'NVDA:FY2027-Q1': entry('NVDA', 'FY2027-Q1', { manual: true, earningsDate: '2026-05-29', analyst: 'Others', publishedAt: '2026-06-10' }),
    'NVDA:FY2027-Q2': entry('NVDA', 'FY2027-Q2', { manual: true, earningsDate: '2026-08-27' }),
    'NVDA:FY2027-Q3': entry('NVDA', 'FY2027-Q3', { eventId: 'NVDA-q3', earningsDate: '2026-11-18', analyst: 'Hitanshu Saini', assignedAt: '2026-11-20', doneAt: '2026-12-01' }),
    'ADBE:FY2026-Q3': entry('ADBE', 'FY2026-Q3', { manual: true, earningsDate: '2026-09-12', analyst: 'Hangyul Son', doneAt: '2026-09-25', publishedAt: '2026-09-30' }),
  };
  return JSON.stringify({ schemaVersion: 1, rev: 4, updatedAt: '2026-12-07T09:00:00Z', updatedBy: 'Hangyul Son', records }, null, 1) + '\n';
}

scenario('lag: each model shows the quarter clients can download and how long it has trailed the results', async () => {
  const github = new FakeGitHub().addToken(KEY);
  github.seed(BRANCH, FILE, lagState());
  const ui = await open({ github });
  const { page } = ui;
  // The board: a quarter whose results are in a later update is not waiting for work.
  assert.ok(!(await ui.keys('needs')).includes('NVDA:FY2027-Q2'));
  assert.deepEqual(await ui.keys('done'), ['NVDA:FY2027-Q3', 'MSFT:FY2027-Q1']);
  assert.match(await ui.text('[data-key="TSM:FY2026-Q2"] .card-meta').catch(() => 'not on the board'), /not on the board/, 'published before the 90-day window');

  await page.click('#view-lag');
  assert.match(page.url(), /\/models\.html#lag$/);
  assert.equal(await page.locator('#filter-analyst').isVisible(), false, 'the lag is per model, so the analyst filter is put away');
  assert.deepEqual(await ui.keys('lag'), ['NVDA', 'TSM', 'MSFT', 'ADBE', 'ANTHROPIC'], 'furthest behind first, then current, then never published');
  assert.equal(await ui.text('#results-count'), '3 of 5 models behind · 2 ready to publish · longest NVDA 103 days');
  const cells = key => page.$$eval(`[data-list="lag"] [data-key="${key}"] > *`, nodes => nodes.map(node => node.innerText.replace(/\s+/g, ' ').trim()));
  assert.deepEqual(await cells('NVDA'), ['NVDA NVIDIA', 'Q1 FY2027 published 10 Jun', '', '2 quarters 103 days', 'Done · to publish Q3 FY2027 · Hitanshu Saini Next results around Feb 2027 · Q4 FY2027']);
  assert.deepEqual(await cells('TSM'), ['TSM TSMC', 'Q2 FY2026 published 18 Aug', '', '1 quarter 54 days', 'Needs update Q3 FY2026 Next results 21 Jan 2027 · Q4 FY2026']);
  assert.deepEqual(await cells('ADBE'), ['ADBE Adobe', 'Q3 FY2026 published 30 Sept', '✓ Up to date', 'None', 'Next results 10 Dec · Q4 FY2026']);
  assert.match((await cells('ANTHROPIC'))[2], /^No published model recorded$/);
  assert.deepEqual(await ui.keys('building'), ['QCOM', 'ARM'], 'models being built have no published model and no lag');

  // One bar per model: a segment per quarter reported since, laid out on the shared time axis.
  const bars = await page.$$eval('[data-key="NVDA"] .lag-seg', nodes => nodes.map(node => ({ left: node.getBoundingClientRect().left, width: node.style.width, rect: node.getBoundingClientRect().width })));
  assert.equal(bars.length, 2);
  assert.ok(bars[0].left < bars[1].left && bars[0].rect > bars[1].rect, 'Q2 (since 27 Aug) is longer than Q3 (since 18 Nov)');
  assert.match(bars[0].width, /^calc\(.*- 2px\)$/, 'a 2px gap between quarters');
  const ends = await page.$$eval('[data-list="lag"] .lag-track', tracks => tracks.map(track => { const last = track.lastElementChild.getBoundingClientRect(); return Math.round(track.getBoundingClientRect().right - last.right); }));
  assert.deepEqual([...new Set(ends)], [0], 'every bar ends at today');

  // The tooltip on hover and on keyboard focus; a click opens the quarter.
  await page.hover('[data-key="NVDA"] .lag-seg >> nth=0');
  await page.waitForSelector('#chart-tip:not([hidden])');
  assert.equal(await ui.text('#chart-tip'), 'NVDA Q2 FY2027\nReported 27 Aug 2026 · 103 days ago\nIts results are in the Q3 FY2027 update');
  await page.mouse.move(5, 5);
  await page.waitForSelector('#chart-tip', { state: 'hidden' });
  await page.focus('[data-key="MSFT"] .lag-sees .row-link');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.dataset.openItem), 'MSFT:FY2027-Q1');
  assert.match(await ui.text('#chart-tip'), /^MSFT Q1 FY2027\nReported 29 Oct 2026 · 40 days ago\nDone by Shaun Sarker · 5 Dec, not published yet$/);
  await page.keyboard.press('Escape');
  await page.waitForSelector('#chart-tip', { state: 'hidden' });
  await page.evaluate(() => window.dispatchEvent(new Event('scroll')));
  assert.equal(await page.locator('#chart-tip').isHidden(), true, 'closed with Escape, it stays closed when the page scrolls');
  await page.keyboard.press('Enter');
  await page.waitForSelector('#item-dialog[open]');
  assert.equal(await ui.text('#item-title'), 'Microsoft · Q1 FY2027');
  await page.keyboard.press('Escape');
  await page.click('[data-key="NVDA"] .lag-seg >> nth=0');
  await page.waitForSelector('#item-dialog[open]');
  assert.match(await ui.text('#item-detail'), /Rolled into\s*The Q3 FY2027 update, which includes these results/);
  await page.click('#item-dialog .close-dialog'); // by mouse: the focus handed back to the bar shows no tooltip
  await page.mouse.move(5, 5);
  await page.waitForSelector('#chart-tip', { state: 'hidden' });

  // The model's history says what clients see; History names the update that covers a quarter.
  await page.click('[data-list="lag"] [data-open-model="TSM"]');
  assert.match(await ui.text('#model-detail'), /Last updated: Q2 FY2026, published 18 Aug 2026\.\s*Clients see: Q2 FY2026, published 18 Aug 2026, 1 quarter behind the results for 54 days\./);
  await page.keyboard.press('Escape');
  await page.click('[data-list="lag"] [data-open-model="ANTHROPIC"]');
  assert.match(await ui.text('#model-detail'), /Clients see: no published model is recorded yet\.\n/);
  assert.doesNotMatch(await ui.text('#model-detail'), /Add the latest/, 'view only: nothing to add');
  await page.keyboard.press('Escape');

  // A teammate's save repaints the chart; the keyboard focus stays on the same quarter.
  await page.focus('[data-key="NVDA"] .lag-seg >> nth=0');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.dataset.openItem), 'NVDA:FY2027-Q3');
  github.seed(BRANCH, FILE, teammateState(github.file(BRANCH, FILE), 'TSM:FY2026-Q3', 'Bhavtosh Vajpayee', 'Bhavtosh Vajpayee'));
  await ui.wake();
  await page.waitForFunction(() => /In progress/.test(document.querySelector('[data-list="lag"] [data-key="TSM"] .lag-next').textContent));
  assert.equal(await page.evaluate(() => document.activeElement.dataset.openItem), 'NVDA:FY2027-Q3');

  await page.click('#view-history');
  assert.equal(await ui.text('[data-list="history"] [data-key="NVDA:FY2027-Q2"] .stage-tag'), 'Rolled into Q3 FY2027');
  assert.equal(await ui.text('[data-list="history"] [data-key="TSM:FY2026-Q2"] td:nth-child(3)'), '—', 'an analyst that was not recorded stays blank');

  // Filters apply: Others only leaves the models being built.
  await page.click('#view-lag');
  await page.selectOption('#filter-group', 'others');
  assert.deepEqual(await ui.keys('lag'), []);
  assert.deepEqual(await ui.keys('building'), ['QCOM', 'ARM']);
  assert.deepEqual(ui.problems, [], 'no console errors, so no style was blocked by the page\'s security policy');
  await ui.context.close();
});

scenario('lag: a quarter reported today stays inside the chart, month labels never overlap, and moves match the dates', async () => {
  const state = JSON.parse(lagState());
  const manual = (model, period, fields) => ({ model, modelName: model, period, manual: true, eventId: null, earningsDate: null, analyst: null, assignedAt: null, doneAt: null, publishedAt: null, skippedAt: null, note: '', log: [], ...fields });
  state.records['MSFT:FY2026-Q4'].publishedAt = null;
  state.records['MSFT:FY2026-Q2'] = manual('MSFT', 'FY2026-Q2', { earningsDate: '2026-01-29', publishedAt: '2026-02-10' });
  state.records['MSFT:FY2026-Q3'] = manual('MSFT', 'FY2026-Q3', { earningsDate: '2026-04-30' });
  const github = new FakeGitHub().addToken(KEY);
  github.seed(BRANCH, FILE, JSON.stringify(state, null, 1) + '\n');
  // 10 Dec, noon in Hong Kong: Adobe reported this morning.
  const ui = await open({ github, now: '2026-12-10T04:00:00Z', viewport: { width: 1100, height: 900 } });
  const { page } = ui;
  await page.click('#view-lag');
  assert.deepEqual(await ui.keys('lag'), ['MSFT', 'NVDA', 'TSM', 'ADBE', 'ANTHROPIC']);
  const cells = key => page.$$eval(`[data-list="lag"] [data-key="${key}"] > *`, nodes => nodes.map(node => node.innerText.replace(/\s+/g, ' ').trim()));
  assert.deepEqual((await cells('MSFT')).slice(1, 4), ['Q2 FY2026 published 10 Feb', '', '3 quarters 224 days']);
  assert.deepEqual((await cells('ADBE')).slice(1, 4), ['Q3 FY2026 published 30 Sept', '', '1 quarter since today']);

  // The day's quarter is a short mark that ends at Today, not past it.
  const mark = await page.$eval('[data-key="ADBE"] .lag-seg', node => { const box = node.getBoundingClientRect(); const track = node.parentElement.getBoundingClientRect(); return { point: node.classList.contains('lag-point'), left: box.left - track.left, right: track.right - box.right, width: box.width }; });
  assert.ok(mark.point && mark.width >= 4 && Math.abs(mark.right) < 0.5 && mark.left > 0, JSON.stringify(mark));
  await page.hover('[data-key="ADBE"] .lag-seg');
  assert.match(await ui.text('#chart-tip'), /^ADBE Q4 FY2026\nReported 10 Dec 2026 · today\nNeeds update, nobody assigned$/);

  // Month labels: every one shown is clear of the next and of "Today".
  const labels = () => page.$$eval('.lag-axis .lag-tick:not([hidden]), .lag-axis .lag-today', nodes => nodes.map(node => { const box = node.getBoundingClientRect(); return { text: node.textContent, left: box.left, right: box.right }; }).sort((a, b) => a.left - b.left));
  const clear = list => list.every((box, index) => index === 0 || box.left >= list[index - 1].right);
  const narrow = await labels();
  assert.ok(clear(narrow) && narrow.length >= 4, JSON.stringify(narrow));
  assert.equal(await page.$$eval('[data-key="MSFT"] .lag-plot .lag-grid', nodes => nodes.length), 9, 'a gridline for every month, April to December');
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.waitForFunction(count => document.querySelectorAll('.lag-axis .lag-tick:not([hidden])').length > count, narrow.length - 1);
  const wide = await labels();
  assert.ok(clear(wide) && wide.length > narrow.length, JSON.stringify(wide));

  // An editor is offered only the moves the dates allow.
  await ui.unlocked();
  await page.click('[data-list="lag"] [data-key="MSFT"] .lag-sees .row-link');
  await page.waitForSelector('#item-dialog[open]');
  assert.equal(await ui.text('#item-title'), 'Microsoft · Q2 FY2026');
  assert.deepEqual(await page.$$eval('#item-detail [data-reopen]', nodes => nodes.map(node => node.textContent)), ['Move back to Needs update'], 'no done date and no analyst: nothing else to go back to');
  await page.keyboard.press('Escape');
  await page.click('[data-list="lag"] [data-key="NVDA"] .lag-sees .row-link');
  assert.deepEqual(await page.$$eval('#item-detail [data-reopen]', nodes => nodes.map(node => node.textContent)), ['Move back to In progress', 'Move back to Needs update'], 'an analyst was recorded, so In progress is possible');
  await page.keyboard.press('Escape');
  await page.click('[data-list="lag"] [data-key="ADBE"] .lag-sees .row-link');
  assert.deepEqual(await page.$$eval('#item-detail [data-reopen]', nodes => nodes.map(node => node.textContent)), ['Move back to Done', 'Move back to In progress', 'Move back to Needs update']);
  await page.keyboard.press('Escape');
  assert.deepEqual(ui.problems, []);
  await ui.context.close();
});

scenario('when GitHub cannot be reached, the daily snapshot is shown and says so', async () => {
  const snapshot = teammateState(null, 'TSM:FY2026-Q3', 'Bhavtosh Vajpayee', 'Bhavtosh Vajpayee');
  const backup = { snapshotAt: '2026-12-07T18:50:00Z', source: { branch: BRANCH, path: FILE }, state: JSON.parse(snapshot) };
  const github = new FakeGitHub().addToken(KEY);
  github.seed(BRANCH, FILE, teammateState(snapshot, 'MSFT:FY2027-Q1', 'Hitanshu Saini', 'Hitanshu Saini'));
  const ui = await open({ github, backup, offline: true });
  const { page } = ui;
  assert.deepEqual(await ui.keys('progress'), ['TSM:FY2026-Q3'], 'the snapshot, not the newer live data');
  assert.match(await ui.text('#notice'), /Live updates could not be loaded\..*daily snapshot of 8 Dec 2026, 02:50 HKT.*Editing is paused\./s);
  assert.match(await ui.text('#freshness'), /Showing the daily snapshot of 8 Dec 2026, 02:50 HKT/);
  assert.equal(await page.locator('[data-assign]').count(), 0);
  ui.net.offline = false;
  await page.click('#notice [data-reload-saved]');
  await page.waitForSelector('[data-list="progress"] [data-key="MSFT:FY2027-Q1"]');
  await page.waitForSelector('#notice', { state: 'hidden' });
  assert.deepEqual(ui.problems, []);
  await ui.context.close();
});

scenario('on a phone: one column, names in a sheet, the plan without sideways scrolling, models in the drawer', async () => {
  const ui = await open({ viewport: { width: 390, height: 844 }, touch: true });
  const { page } = ui;
  const columns = await page.$$eval('.board-column', nodes => nodes.map(node => Math.round(node.getBoundingClientRect().left)));
  assert.equal(new Set(columns).size, 1, 'the four columns are stacked');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'no sideways scrolling');
  await ui.unlocked('Kartikeye Nigam');
  assert.equal(await page.locator('#access-button').evaluate(node => node.getBoundingClientRect().right <= window.innerWidth), true);
  await page.tap('[data-key="TSM:FY2026-Q3"] [data-assign]');
  await page.waitForSelector('#assign-menu.sheet:not([hidden])');
  const sheet = await page.locator('#assign-menu').evaluate(node => { const box = node.getBoundingClientRect(); return [Math.round(box.left), Math.round(window.innerWidth - box.right), Math.round(window.innerHeight - box.bottom)]; });
  assert.deepEqual(sheet, [8, 8, 8]);
  await page.tap('#assign-menu [data-assign-to="Kartikeye Nigam"]');
  assert.deepEqual(await ui.keys('progress'), ['TSM:FY2026-Q3']);
  await ui.saved();

  await page.tap('#view-plan');
  const button = await page.locator('[data-key="ADBE:FY2026-Q4"] [data-assign]').evaluate(node => { const box = node.getBoundingClientRect(); return { left: box.left, right: box.right, width: box.width }; });
  assert.ok(button.left >= 0 && button.right <= 390 && button.width > 250, 'the plan button is fully on screen');
  assert.equal(await page.locator('.plan-table').evaluate(node => node.scrollWidth <= node.parentElement.clientWidth + 1), true);

  await page.tap('#view-lag');
  await page.waitForSelector('[data-list="lag"]');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'the lag view needs no sideways scrolling');
  assert.equal(await page.locator('.lag-table').evaluate(node => node.scrollWidth <= node.parentElement.clientWidth + 1), true);

  await page.tap('#open-universe');
  await page.waitForSelector('#sidebar.open');
  await page.tap('#others-list [data-open-model="ARM"]');
  await page.waitForSelector('#model-dialog[open]');
  assert.equal(await page.locator('#sidebar.open').count(), 0, 'opening a model closes the drawer');
  assert.match(await ui.text('#model-title'), /^Arm\s*ARM$/);
  assert.deepEqual(ui.problems, []);
  await ui.context.close();
});

scenario('the real calendar and settings load cleanly, and the calendar links to this page', async () => {
  const ui = await open({ fixtures: false, now: null });
  const { page } = ui;
  const settings = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/model-tracker.json'), 'utf8'));
  const calendar = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/events.json'), 'utf8'));
  // Tickers as the calendar's own sidebar shows them ("Anthropic (ANT)" is listed as ANT).
  const shown = company => { const match = /^(.*\S)\s*\(([A-Z]{1,5})\)$/.exec(company.name); return !/^[A-Z]{1,5}$/.test(company.id) && match ? match[2] : company.id; };
  const coverage = calendar.companies.filter(company => company.coverage).map(shown);
  assert.deepEqual(await page.$$eval('#coverage-list .ticker', nodes => nodes.map(node => node.textContent)), coverage);
  assert.deepEqual(await page.$$eval('#others-list .ticker', nodes => nodes.map(node => node.textContent)), settings.others);
  await page.click('.side-nav a[href="index.html"]');
  await page.waitForSelector('#coverage-list .ticker');
  assert.deepEqual(await page.$$eval('#coverage-list .ticker', nodes => nodes.map(node => node.textContent)), coverage, 'the same coverage list, in the same order, as the calendar');
  await page.goBack();
  await page.waitForSelector('.board-column');
  assert.equal(await page.locator('.board-column').count(), 4);
  assert.equal(await page.locator('#notice').isHidden(), true, 'no calendar problems are reported');
  await page.click('#view-plan');
  await page.waitForSelector('.workload-table');
  assert.deepEqual(await page.$$eval('.workload-table tbody th', nodes => nodes.map(node => node.textContent)), [...settings.analysts, 'Not assigned']);
  // The address carries the view: a reload stays on it, a plain link opens the board.
  assert.match(page.url(), /\/models\.html#plan$/);
  await page.reload();
  await page.waitForSelector('.workload-table');
  assert.equal(await page.getAttribute('#view-plan', 'aria-pressed'), 'true');
  await page.click('#view-history');
  assert.match(page.url(), /\/models\.html#history$/);
  await page.click('#help-button');
  await page.waitForSelector('#help-dialog[open]');
  await page.keyboard.press('Escape');
  await page.focus('.skip-link'); // off screen until it has the keyboard focus
  await page.keyboard.press('Enter');
  assert.match(page.url(), /#main$/);
  assert.equal(await page.getAttribute('#view-history', 'aria-pressed'), 'true', 'the skip link does not change the view');
  await page.click('#view-board');
  assert.match(page.url(), /\/models\.html$/);
  await page.click('#view-history');
  await page.click('.side-nav a[href="index.html"]');
  await page.waitForSelector('.side-nav a[href="models.html"]');
  assert.equal(await page.getAttribute('.side-nav a[aria-current="page"]', 'href'), 'index.html');
  await page.click('.side-nav a[href="models.html"]');
  await page.waitForSelector('.board-column');
  assert.equal(await page.getAttribute('#view-board', 'aria-pressed'), 'true');
  assert.deepEqual(ui.problems, []);
  await ui.context.close();
});

scenario('one card per model: a model done but not published goes back to Needs update when newer results come out', async () => {
  const manual = (model, period, fields) => ({ model, modelName: model, period, manual: true, eventId: null, earningsDate: null, analyst: null, assignedAt: null, doneAt: null, publishedAt: null, skippedAt: null, note: '', log: [], ...fields });
  const state = { schemaVersion: 1, rev: 3, updatedAt: '2026-12-08T03:00:00Z', updatedBy: 'Shaun Sarker', records: {
    'ADBE:FY2026-Q3': manual('ADBE', 'FY2026-Q3', { earningsDate: '2026-09-11', analyst: 'Shaun Sarker', assignedAt: '2026-12-08', doneAt: '2026-12-08' }),
    'MSFT:FY2026-Q4': manual('MSFT', 'FY2026-Q4', { earningsDate: '2026-07-29', analyst: 'Hitanshu Saini', assignedAt: '2026-10-20' }),
  } };
  const cards = page => page.$$eval('.board [data-key]', nodes => nodes.map(node => node.dataset.key));
  const github = new FakeGitHub().addToken(KEY);
  github.seed(BRANCH, FILE, JSON.stringify(state, null, 1) + '\n');

  // 8 Dec: Adobe's Q3 update is done and ready to publish.
  let ui = await open({ github });
  assert.deepEqual(await ui.keys('done'), ['ADBE:FY2026-Q3']);
  await ui.context.close();

  // 10 Dec: Adobe reported Q4 overnight. The model no longer has the latest results.
  ui = await open({ github, now: '2026-12-10T04:00:00Z' });
  const { page } = ui;
  const all = await cards(page);
  assert.deepEqual(all.map(key => key.split(':')[0]).sort(), ['ADBE', 'ARM', 'MSFT', 'NVDA', 'QCOM', 'TSM'], 'one card per model with reported results');
  assert.deepEqual(await ui.keys('done'), []);
  assert.ok((await ui.keys('needs')).includes('ADBE:FY2026-Q4'));
  assert.equal(await ui.text('[data-key="ADBE:FY2026-Q4"] .card-earlier'), 'Q3 FY2026 done 8 Dec · Shaun Sarker, not published');
  // Work still in progress stays in progress, with the same analyst, now for the latest quarter.
  assert.deepEqual(await ui.keys('progress'), ['MSFT:FY2027-Q1']);
  assert.equal(await ui.text('[data-key="MSFT:FY2027-Q1"] .assigned-name'), 'Hitanshu Saini');
  assert.equal(await ui.text('[data-key="MSFT:FY2027-Q1"] .card-earlier'), 'Carried over from Q4 FY2026');
  assert.match(await ui.text('#results-count'), /^5 models need update · 1 in progress · 0 to publish/);

  // The earlier quarter opens from the card and says where its results go.
  await page.click('[data-key="ADBE:FY2026-Q4"] .card-earlier');
  assert.match(await ui.text('#item-detail'), /Rolled into\s*The Q4 FY2026 update, which will include these results\. This update was not published before the newer results came out/);
  await page.click('#item-dialog .close-dialog');

  // The first click on the carried-over model saves the analyst with it; Undo puts the card back.
  await ui.unlocked('Hitanshu Saini');
  await page.click('[data-key="MSFT:FY2027-Q1"] [data-done]');
  await ui.saved();
  const record = ui.record('MSFT:FY2027-Q1');
  assert.deepEqual([record.analyst, record.assignedAt, record.doneAt, record.log.map(entry => [entry.action, entry.carriedFrom])], ['Hitanshu Saini', '2026-10-20', '2026-12-10', [['done', 'MSFT:FY2026-Q4']]]);
  assert.deepEqual(await ui.keys('done'), ['MSFT:FY2027-Q1']);
  await page.click('.toast-undo');
  await ui.saved();
  assert.deepEqual(await ui.keys('progress'), ['MSFT:FY2027-Q1']);
  assert.deepEqual([ui.record('MSFT:FY2027-Q1').analyst, ui.record('MSFT:FY2027-Q1').doneAt], ['Hitanshu Saini', null]);
  assert.deepEqual(ui.problems, []);
  await ui.context.close();
});

(async () => {
  const server = await startServer();
  origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch();
  const only = process.argv[2] ? process.argv[2].toLowerCase() : null;
  let failed = 0;
  let ran = 0;
  for (const { name, run } of scenarios) {
    if (only && !name.toLowerCase().includes(only)) continue;
    ran += 1;
    const started = Date.now();
    try {
      await run();
      console.log(`ok   ${name} (${((Date.now() - started) / 1000).toFixed(1)}s)`);
    } catch (error) {
      failed += 1;
      console.log(`FAIL ${name}\n${String(error && error.stack || error).split('\n').slice(0, 14).map(line => `       ${line}`).join('\n')}`);
    }
  }
  await browser.close();
  server.close();
  console.log(`\n${ran - failed} of ${ran} browser checks passed.`);
  process.exit(failed ? 1 : 0);
})().catch(error => { console.error(error); process.exit(1); });
