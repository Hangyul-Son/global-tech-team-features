'use strict';
/*
 * Browser check of the Broker picks page (broker-picks.html).
 *
 *   node tests/broker_picks_smoke.cjs                 the page with a small fixed dataset
 *   node tests/broker_picks_smoke.cjs --shots DIR     also save screenshots of the page with the real dataset
 *
 * Starts its own local server and drives the real page in Chromium, on a desktop and a phone screen.
 * Needs the "playwright" package (already present in Claude cloud sessions); it is not part of the deploy checks.
 */
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');

let chromium;
try {
  ({ chromium } = require('playwright'));
} catch {
  console.error('Could not run: the "playwright" package is not installed.');
  process.exit(2);
}

const ROOT = path.resolve(__dirname, '..');
const SHOTS = process.argv.includes('--shots') ? path.resolve(process.argv[process.argv.indexOf('--shots') + 1]) : null;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8' };

const source = (label, url, type = 'press', date = '2026-12-17') => ({ label, title: `${label} report`, url, date, type });
const cnbc = [source('CNBC', 'https://www.cnbc.com/2026/12/17/a.html')];
const pick = (ticker, company, rank, target, extra = {}) => ({ rank: rank ?? null, ticker, company, rating: 'Buy', target: target ?? null, currency: target ? 'USD' : null, previousTarget: null, targetDate: target ? '2026-12-17' : null, analyst: null, reason: `Why ${company} stands out.`, sources: [], ...extra });
const list = (id, broker, title, sector, order, picks, extra = {}) => ({ id, broker, title, sector, region: 'US', kind: 'sector', order, orderNote: null, analysts: [], date: '2026-12-17', dateBasis: 'article', view: null, partial: false, size: null, strength: 'strong', conflict: null, sources: cnbc, picks, leftOut: [], ...extra });
const DATASET = {
  schemaVersion: 1, year: 2027, checkedAt: '2026-12-29', coverage: ['TSM', 'NVDA', 'AVGO', 'MSFT', 'ANT'],
  brokers: [
    { id: 'AAA', name: 'Alpha Securities', short: 'Alpha', aliases: [], checkedAt: '2026-12-29' },
    { id: 'BBB', name: 'Beta Bank', short: 'Beta', aliases: [], checkedAt: '2026-12-28' },
    { id: 'CCC', name: 'Gamma Research', short: 'Gamma', aliases: [], checkedAt: '2026-12-29' },
  ],
  lists: [
    list('aaa-chips', 'AAA', 'US chips', 'chips', 'stated', [
      pick('AVGO', 'Broadcom', 1, 470, { previousTarget: 505, reason: 'Custom chips for <b>AI</b> & networking keep growing.' }),
      pick('NVDA', 'Nvidia', 2, 280, { previousTarget: 260 }),
      pick('AMD', 'AMD', 3, null, { firstIn: 'processors', since: '2026-11-30' }),
    ], { analysts: ['Ann Lee'], view: 'Prefers suppliers with long contracts.', orderNote: 'Order given in the note.', leftOut: [{ ticker: 'MU', company: 'Micron', note: 'Dropped from the list.' }], conflict: 'One report gives a target of $505.' }),
    list('aaa-house', 'AAA', 'Best ideas', 'all', 'none', [pick('UBER', 'Uber', null, 120), pick('MSFT', 'Microsoft', null, 600)], { partial: true, size: 25, kind: 'house' }),
    list('aaa-small', 'AAA', 'European software', 'software', 'none', [pick('SAP.DE', 'SAP', null, 250, { currency: 'EUR' })], { minor: true }),
    list('bbb-asia', 'BBB', 'Asia memory', 'memory', 'first', [pick('005930.KS', 'Samsung Electronics', 1, 230000, { currency: 'KRW' }), pick('2330.TW', 'TSMC', null, 3300, { currency: 'TWD' })], { date: '2026-11-02' }),
    list('ccc-chips', 'CCC', 'Chips', 'chips', 'none', [pick('NVDA', 'Nvidia', null, 300)], { strength: 'weak', sources: [source('A blog', 'https://blog.example.com/x', 'social')] }),
  ],
  targets: [{ ticker: 'ANT', company: 'Anthropic', broker: 'CCC', analyst: 'Cal Roe', rating: 'Buy', target: 140, currency: 'USD', previousTarget: null, date: '2026-12-15', sources: cnbc }],
  changes: [
    { date: '2026-12-28', broker: 'AAA', list: 'aaa-house', type: 'pick-removed', ticker: 'COF', company: 'Capital One', from: null, to: null, detail: 'Alpha Securities took Capital One off its best ideas.', sources: cnbc },
    { date: '2026-12-22', broker: 'AAA', list: 'aaa-chips', type: 'target-cut', ticker: 'AVGO', company: 'Broadcom', from: '$505', to: '$470', detail: 'Alpha Securities cut its Broadcom target to $470 from $505.', sources: cnbc },
    { date: '2026-12-17', broker: 'AAA', list: 'aaa-chips', type: 'new-first', ticker: 'AVGO', company: 'Broadcom', from: 'Nvidia', to: 'Broadcom', detail: 'Alpha Securities made Broadcom its first choice, in place of Nvidia.', sources: cnbc },
    { date: '2026-11-02', broker: 'BBB', list: 'bbb-asia', type: 'list-new', ticker: null, company: null, from: null, to: null, detail: 'Beta Bank published a new list, Asia memory.', sources: cnbc },
  ],
};

let dataset = JSON.stringify(DATASET);
let failData = false;
const server = http.createServer((request, response) => {
  const name = decodeURIComponent(new URL(request.url, 'http://localhost').pathname).replace(/^\/+/, '') || 'index.html';
  if (name === 'data/broker-picks.json') {
    response.writeHead(failData ? 500 : 200, { 'content-type': TYPES['.json'] });
    response.end(failData ? '{}' : dataset);
    return;
  }
  const file = path.resolve(ROOT, name);
  if (!file.startsWith(ROOT + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { response.writeHead(404).end(); return; }
  response.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(response);
});

const done = [];
async function check(name, work) {
  try { await work(); done.push(name); console.log(`ok   ${name}`); } catch (error) { console.error(`FAIL ${name}\n${error.stack}`); process.exitCode = 1; }
}
const texts = (page, selector) => page.locator(selector).evaluateAll(nodes => nodes.map(n => n.textContent.trim().replace(/\s+/g, ' ')));
const noSidewaysScroll = page => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}/broker-picks.html`;
  const browser = await chromium.launch();
  const errors = [];
  async function open(options = {}, url = base) {
    const context = await browser.newContext({ viewport: { width: 1360, height: 900 }, locale: 'en-GB', timezoneId: 'Asia/Hong_Kong', ...options });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(String(error)));
    page.on('console', message => { if (message.type() === 'error' && !failData) errors.push(message.text()); });
    page.setDefaultTimeout(5000);
    await page.goto(url);
    await page.waitForFunction(() => document.getElementById('freshness').textContent !== 'Loading…');
    return page;
  }

  const page = await open();
  await check('brokers, lists and the order each broker gave', async () => {
    assert.deepEqual(await texts(page, '.broker h3'), ['Alpha Securities', 'Beta Bank', 'Gamma Research']);
    assert.deepEqual(await texts(page, '#list-aaa-chips .pick'), ['1AVGO★$470', '2NVDA★$280', '3AMDfirst in processors']);
    assert.deepEqual(await texts(page, '#list-bbb-asia .pick'), ['1Samsung Electronics₩230,000', 'TSMC★NT$3,300']);
    assert.equal(await page.locator('#list-aaa-house .list-meta').textContent(), '17 Dec · no order given · 2 of 25 names known');
    assert.equal(await page.locator('#list-aaa-small').isVisible(), false); // smaller lists fold away…
    assert.match(await page.locator('#broker-AAA .more-lists > summary').textContent(), /^1 smaller list: European software$/);
    await page.locator('#search').fill('sap');
    assert.equal(await page.locator('#list-aaa-small').isVisible(), true); // …and open when a search leads there
    await page.locator('#search').fill('');
    assert.equal(await page.locator('#list-ccc-chips .rank').count(), 0);
    assert.match(await page.locator('#list-ccc-chips .list-head').textContent(), /Blogs or social posts only/);
    assert.match(await page.locator('#list-aaa-chips .lead').textContent(), /^Why AVGO first: Custom chips for <b>AI<\/b> & networking/);
    assert.equal(await page.locator('#results-count').textContent(), '3 brokers · 5 lists');
    assert.equal(await page.locator('#checked-label').textContent(), 'Checked 29 Dec');
    assert.match(await page.locator('#broker-BBB .broker-head').textContent(), /Last change 2 Nov · last checked 28 Dec/);
  });
  await check('latest changes lead to the change log', async () => {
    assert.deepEqual(await texts(page, '#latest time'), ['22 Dec', '17 Dec']); // technology only, from the last two weeks
    assert.equal(await page.locator('#latest h3').textContent(), 'Latest changes in tech');
    await page.locator('#latest button').click();
    assert.equal(new URL(page.url()).hash, '#changes');
    assert.deepEqual(await texts(page, '.changes-table .cell-date'), ['28 Dec', '22 Dec', '17 Dec', '2 Nov']);
    assert.equal(await page.locator('#latest').isVisible(), false);
    await page.locator('#view-brokers').click();
    await page.locator('#filter-broker').selectOption('BBB'); // one broker chosen: its own changes, however old
    assert.deepEqual(await texts(page, '#latest time'), ['2 Nov']);
    assert.equal(await page.locator('#latest h3').textContent(), 'Latest changes');
    await page.locator('#clear-filters').click();
    assert.equal(await page.locator('#latest h3').textContent(), 'Latest changes in tech');
  });
  await check('reasons open one by one or all together, and the choice is remembered', async () => {
    assert.equal(await page.locator('#list-aaa-chips .reasons-table').isVisible(), false);
    await page.getByRole('button', { name: 'Reasons and source: Alpha Securities, US chips' }).click();
    assert.equal(await page.locator('#list-aaa-chips .lead').isVisible(), false); // the open table says it already
    assert.match(await page.locator('#list-aaa-chips .reasons-table').textContent(), /from \$505/);
    assert.match(await page.locator('#list-aaa-chips .reasons-table').textContent(), /First choice in processorsNamed 30 Nov/);
    assert.match(await page.locator('#list-aaa-chips .list-notes').textContent(), /Sector view: Prefers suppliers.*Order: Order given in the note\.Left out or dropped:MU: Dropped from the list\.Evidence: Two or more reports agree.*Note: One report/);
    await page.locator('#toggle-reasons').click();
    assert.equal(await page.locator('.why-panel:not([hidden])').count(), 5);
    await page.reload();
    await page.waitForSelector('.why[aria-expanded=true]');
    assert.equal(await page.locator('.why-panel:not([hidden])').count(), 5);
    await page.locator('#toggle-reasons').click();
    assert.equal(await page.locator('.why-panel:not([hidden])').count(), 0);
    assert.equal(await page.locator('.why[aria-expanded=true]').count(), 0);
  });
  await check('text from the dataset is never run as code', async () => {
    await page.locator('#toggle-reasons').click();
    assert.equal(await page.locator('.cell-reason b').count(), 0);
    await page.locator('#toggle-reasons').click();
  });
  await check('one stock across all brokers', async () => {
    await page.locator('#list-aaa-chips .pick', { hasText: 'NVDA' }).click();
    const dialog = page.locator('#stock-dialog');
    assert.match(await dialog.textContent(), /Preferred by 2 brokers\. Targets: \$280 to \$300, average \$290\./);
    assert.deepEqual(await texts(page, '.stock-table tbody th'), ['Alpha Securities', 'Gamma Research']);
    assert.match((await texts(page, '.stock-table tbody td'))[0], /by Ann Lee/); // a list's author goes with the list, not with the target
    await page.keyboard.press('Escape');
    assert.equal(await dialog.isVisible(), false);
  });
  await check('by stock: sorted by brokers, with ranges and covered names nobody prefers', async () => {
    await page.locator('#view-stocks').click();
    const rows = await texts(page, '.stocks-table tbody tr');
    assert.match(rows[0], /^Nvidia ★NVDA.*2.*\$280 – \$300average \$290, 2 brokers$/);
    assert.ok(rows.some(r => /^Anthropic ★ANT0 No tracked broker lists it\$1401 broker$/.test(r)), rows.join('\n'));
    assert.ok(rows.some(r => /^TSMC ★/.test(r)));
    await page.locator('.stocks-table .row-title', { hasText: 'Anthropic' }).click();
    assert.deepEqual(await texts(page, '.stock-table tbody th'), ['Gamma ResearchCal Roe']);
    assert.deepEqual((await texts(page, '.stock-table tbody td')).slice(0, 3), ['Not on a list', '$140Buy · 15 Dec', '']); // a target alone needs no reason
    await page.keyboard.press('Escape');
    await page.locator('#filter-stocks').selectOption('coverage');
    assert.ok((await texts(page, '.stocks-table tbody th')).every(t => t.includes('★')));
  });
  await check('filters, search and reset', async () => {
    await page.locator('#clear-filters').click();
    await page.locator('#view-brokers').click();
    await page.locator('#filter-sector').selectOption('technology');
    assert.equal(await page.locator('#list-aaa-house').count(), 0);
    await page.locator('#filter-sector').selectOption('any');
    await page.locator('#search').fill('broadcom');
    assert.deepEqual(await texts(page, '.pick:not(.dim)'), ['1AVGO★$470']);
    assert.equal(await page.locator('.pick').count(), 3); // the whole list stays, so the order keeps its meaning
    await page.locator('#search').fill('no such stock');
    assert.match(await page.locator('#brokers-panel').textContent(), /No lists match/);
    await page.locator('#clear-filters').click();
    await page.locator('#broker-list button', { hasText: 'Beta Bank' }).click();
    assert.deepEqual(await texts(page, '.broker h3'), ['Beta Bank']);
    await page.locator('#broker-list button', { hasText: 'Beta Bank' }).click();
    assert.equal(await page.locator('.broker').count(), 3);
  });
  await check('source links are safe and open in a new tab', async () => {
    const links = await page.locator('.cell-source a').evaluateAll(nodes => nodes.map(a => [a.protocol, a.target, a.rel]));
    assert.ok(links.length > 5);
    assert.ok(links.every(([protocol, target, rel]) => protocol === 'https:' && target === '_blank' && rel.includes('noopener')));
  });
  await check('an address opens its view directly', async () => {
    const other = await open({}, `${base}#stocks`);
    assert.equal(await other.locator('.stocks-table').isVisible(), true);
    await other.context().close();
  });
  await check('a long list starts with ten names; a search opens it', async () => {
    const many = Array.from({ length: 25 }, (_, i) => pick(`T${String.fromCharCode(65 + i)}`, `Stock ${i + 1}`, null, 100 + i));
    dataset = JSON.stringify({ ...DATASET, lists: [list('aaa-house', 'AAA', 'Best ideas', 'all', 'none', many)] });
    const long = await open();
    const shown = long.locator('.pick:not(.more-picks)');
    assert.equal(await shown.evaluateAll(nodes => nodes.filter(n => n.offsetParent).length), 10);
    await long.locator('.more-picks', { hasText: '+15 more' }).click();
    assert.equal(await shown.evaluateAll(nodes => nodes.filter(n => n.offsetParent).length), 25);
    assert.equal(await long.evaluate(() => document.activeElement.dataset.stock), 'TK');
    await long.locator('#search').fill('stock 24');
    assert.equal(await long.locator('.more-picks').count(), 0);
    assert.equal(await long.locator('.pick:not(.dim)').isVisible(), true);
    await long.context().close();
    dataset = JSON.stringify(DATASET);
  });
  await check('several brokers moving one target on one day share a row that opens to each move', async () => {
    const entry = DATASET.changes[1];
    const moves = [['AAA', 'Alpha Securities', 470], ['BBB', 'Beta Bank', 510], ['CCC', 'Gamma Research', 450]]
      .map(([broker, name, to]) => ({ ...entry, broker, to: `$${to}`, detail: `${name} cut its Broadcom target to $${to} from $520.` }));
    dataset = JSON.stringify({ ...DATASET, changes: [...moves, DATASET.changes[2]] });
    const folded = await open({}, `${base}#changes`);
    const row = folded.locator('.changes-table tbody tr').first();
    assert.equal(await folded.locator('.changes-table tbody tr').count(), 2);
    assert.equal(await folded.locator('#results-count').textContent(), '4 changes'); // every move still counts
    assert.equal(await row.locator('th').textContent(), '3 brokers');
    assert.match(await row.locator('summary').textContent(), /^Targets cut 3 brokers cut their Broadcom targets\. The new ones run from \$450 to \$510\.$/);
    assert.equal(await row.locator('.moves li').first().isVisible(), false);
    await row.locator('summary').click();
    assert.deepEqual((await texts(folded, '.moves li')).map(t => t.split('.')[0]), ['Beta Bank cut its Broadcom target to $510 from $520', 'Alpha Securities cut its Broadcom target to $470 from $520', 'Gamma Research cut its Broadcom target to $450 from $520']);
    assert.equal(await row.locator('.moves li a').count(), 3); // each with its own source
    await folded.locator('#view-brokers').click();
    assert.match((await texts(folded, '#latest li'))[0], /3 brokers cut their Broadcom targets/);
    await folded.context().close();
    dataset = JSON.stringify(DATASET);
  });
  await check('a long change log starts with its newest 60 rows and opens in full', async () => {
    const entry = DATASET.changes[1];
    dataset = JSON.stringify({ ...DATASET, changes: Array.from({ length: 75 }, (_, i) => ({ ...entry, detail: `Entry ${i + 1}.` })) });
    const long = await open({}, `${base}#changes`);
    const rows = long.locator('.changes-table tbody tr');
    assert.equal(await rows.count(), 60);
    assert.equal(await long.locator('#results-count').textContent(), '75 changes'); // the count is never cut short
    await long.locator('.show-all', { hasText: 'Show all 75' }).click();
    assert.equal(await rows.count(), 75);
    assert.equal(await long.locator('.show-all').count(), 0);
    assert.match(await rows.last().textContent(), /Entry 75\./);
    assert.equal(await long.evaluate(() => document.activeElement.closest('tr')?.rowIndex), 61); // the keyboard goes on from the first new row
    await long.locator('#view-stocks').click();
    assert.equal(await long.locator('.show-all').count(), 0); // short tables have no button
    await long.context().close();
    dataset = JSON.stringify(DATASET);
  });
  await check('phone: stacked rows, a broker drawer and no sideways scrolling', async () => {
    const phone = await open({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    await phone.locator('#toggle-reasons').click();
    for (const view of ['stocks', 'changes', 'brokers']) {
      await phone.locator(`#view-${view}`).click();
      assert.equal(await noSidewaysScroll(phone), true, view);
    }
    await phone.locator('#open-universe').click();
    assert.equal(await phone.locator('#sidebar').getAttribute('class'), 'sidebar open');
    await phone.locator('#broker-list button', { hasText: 'Gamma' }).click();
    assert.deepEqual(await texts(phone, '.broker h3'), ['Gamma Research']);
    await phone.locator('.pick').first().click();
    assert.equal(await phone.locator('#stock-dialog').isVisible(), true);
    assert.equal(await noSidewaysScroll(phone), true);
    await phone.context().close();
  });
  await check('the private copy loads its dataset and nothing else', async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'broker-picks-'));
    execFileSync('python3', [path.join(ROOT, 'scripts/broker_picks.py'), 'private-copy', '--out', folder]);
    const requests = [];
    const host = http.createServer((request, response) => {
      requests.push(request.url);
      const file = path.join(folder, request.url === '/' ? 'index.html' : request.url);
      if (!fs.existsSync(file)) { response.writeHead(404).end(); return; }
      response.writeHead(200, { 'content-type': TYPES[path.extname(file)] });
      fs.createReadStream(file).pipe(response);
    });
    await new Promise(resolve => host.listen(0, '127.0.0.1', resolve));
    const copy = await open({}, `http://127.0.0.1:${host.address().port}/`);
    assert.ok(await copy.locator('.broker').count() > 0);
    await copy.locator('#view-stocks').click();
    assert.ok(await copy.locator('.stocks-table tbody tr').count() > 0);
    assert.deepEqual(requests.filter(url => url !== '/favicon.ico'), ['/', '/data/broker-picks.json']);
    await copy.context().close();
    host.close();
    fs.rmSync(folder, { recursive: true });
  });
  assert.deepEqual(errors, [], 'the page logged errors');
  await check('a failed download says so', async () => {
    failData = true;
    const broken = await open();
    assert.match(await broken.locator('#brokers-panel').textContent(), /could not be loaded/);
    await broken.context().close();
    failData = false;
  });

  if (SHOTS) {
    fs.mkdirSync(SHOTS, { recursive: true });
    if (!process.argv.includes('--sample')) dataset = fs.readFileSync(path.join(ROOT, 'data/broker-picks.json'), 'utf8');
    for (const [device, options] of [['desktop', {}], ['phone', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 }]]) {
      const shot = await open(options);
      for (const view of ['brokers', 'stocks', 'changes']) {
        await shot.locator(`#view-${view}`).click();
        await shot.screenshot({ path: path.join(SHOTS, `${device}-${view}.png`), fullPage: true, timeout: 60000 });
      }
      await shot.locator('#view-brokers').click();
      await shot.locator('#toggle-reasons').click();
      await shot.screenshot({ path: path.join(SHOTS, `${device}-reasons.png`), fullPage: true, timeout: 60000 });
      await shot.locator('[data-stock="NVDA"]').first().click();
      await shot.screenshot({ path: path.join(SHOTS, `${device}-stock.png`) });
      await shot.context().close();
    }
    console.log(`Screenshots in ${SHOTS}`);
  }
  await browser.close();
  server.close();
  console.log(process.exitCode ? 'Some checks failed.' : `${done.length} checks passed.`);
})().catch(error => { console.error(error); process.exit(1); });
