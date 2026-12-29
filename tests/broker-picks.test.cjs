'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Core = require('../js/broker-picks-core.js');

const src = [{ label: 'CNBC', url: 'https://www.cnbc.com/a', date: '2026-12-17', type: 'press' }];
const pick = (ticker, company, rank, target, extra = {}) => ({ ticker, company, rank: rank ?? null, target: target ?? null, currency: target ? 'USD' : null, targetDate: target ? '2026-12-17' : null, previousTarget: null, reason: null, sources: [], ...extra });
const list = (id, broker, sector, date, picks, extra = {}) => ({ id, broker, title: id, sector, order: picks.some(p => p.rank) ? 'stated' : 'none', analysts: [], date, picks, sources: src, strength: 'strong', leftOut: [], ...extra });
const DATA = {
  checkedAt: '2026-12-29', year: 2027, coverage: ['TSM', 'NVDA', 'AVGO', 'ANT'],
  brokers: [{ id: 'AAA', name: 'Alpha Securities', short: 'Alpha', aliases: ['Alphacorp'] }, { id: 'BBB', name: 'Beta Bank', short: 'Beta' }, { id: 'CCC', name: 'Gamma', short: 'Gamma' }],
  lists: [
    list('a-soft', 'AAA', 'software', '2026-12-01', [pick('MSFT', 'Microsoft', null, 600)], { analysts: ['Zoë Müller'] }),
    list('a-chips', 'AAA', 'chips', '2026-12-17', [pick('AMD', 'AMD'), pick('NVDA', 'Nvidia', 2, 280), pick('AVGO', 'Broadcom', 1, 500)]),
    list('a-house', 'AAA', 'all', '2026-12-20', [pick('UBER', 'Uber'), pick('NVDA', 'Nvidia', null, 260, { targetDate: '2026-12-20' })]),
    list('b-chips', 'BBB', 'chips', '2026-12-10', [pick('2330.TW', 'TSMC', 1, 3300, { currency: 'TWD' }), pick('NVDA', 'Nvidia', null, 300)]),
  ],
  targets: [{ ticker: 'TSM', company: 'TSMC', broker: 'BBB', target: 520, currency: 'USD', date: '2026-12-10', sources: src }, { ticker: 'NVDA', company: 'Nvidia', broker: 'CCC', target: 250, currency: 'USD', date: '2026-12-02', sources: src }],
  changes: [
    { date: '2026-12-17', broker: 'AAA', list: 'a-chips', type: 'new-first', ticker: 'AVGO', company: 'Broadcom', detail: 'Alpha made Broadcom its first choice.', sources: src },
    { date: '2026-12-20', broker: 'AAA', list: 'a-house', type: 'pick-added', ticker: 'UBER', company: 'Uber', detail: 'Alpha added Uber.', sources: src },
    { date: '2026-12-10', broker: 'BBB', list: null, sector: 'chips', type: 'target-cut', ticker: '2330.TW', company: 'TSMC', detail: 'Beta cut TSMC.', sources: src },
  ],
};
const lists = groups => groups.flatMap(g => g.lists.map(l => l.list.id));

test('stocks follow the order the broker gave, then the order published', () => {
  assert.deepEqual(Core.orderedPicks(DATA.lists[1]).map(p => p.ticker), ['AVGO', 'NVDA', 'AMD']);
  assert.deepEqual(Core.orderedPicks(DATA.lists[0]).map(p => p.ticker), ['MSFT']);
});

test('brokers keep their display order and list chips before software before house lists', () => {
  const groups = Core.byBroker(DATA, { sector: 'any' });
  assert.deepEqual(groups.map(g => g.broker.id), ['AAA', 'BBB']); // Gamma has no list
  assert.deepEqual(lists(groups), ['a-chips', 'a-soft', 'a-house', 'b-chips']);
});

test('the technology view hides house lists, and a sector shows only its own lists', () => {
  assert.deepEqual(lists(Core.byBroker(DATA, { sector: 'technology' })), ['a-chips', 'a-soft', 'b-chips']);
  assert.deepEqual(lists(Core.byBroker(DATA, { sector: 'software' })), ['a-soft']);
  assert.deepEqual(lists(Core.byBroker(DATA, { sector: 'technology', broker: 'BBB' })), ['b-chips']);
});

test('a filtered list stays whole, because an order with holes would mislead', () => {
  const [group] = Core.byBroker(DATA, { sector: 'chips', broker: 'AAA', coverage: true });
  assert.deepEqual(group.lists[0].picks.map(p => p.ticker), ['AVGO', 'NVDA', 'AMD']);
  assert.deepEqual([...group.lists[0].hits].sort(), ['AVGO', 'NVDA']);
  assert.equal(Core.byBroker(DATA, { sector: 'chips' })[0].lists[0].hits, null);
});

test('a target names an analyst only when a report ties that person to the stock', () => {
  const own = structuredClone(DATA);
  own.lists = [list('a-soft', 'AAA', 'software', '2026-12-20', [pick('MSFT', 'Microsoft', null, 600), pick('NOW', 'ServiceNow', null, 150, { analyst: 'Bo Chen' })], { analysts: ['Ann Lee'] })];
  own.targets = [];
  const rows = new Map(Core.byStock(own, {}).map(r => [r.key, r]));
  assert.equal(rows.get('MSFT').targets[0].analyst, null);
  assert.equal(rows.get('NOW').targets[0].analyst, 'Bo Chen');
});

test('search finds stocks, brokers, aliases and analysts, whatever the accents', () => {
  assert.deepEqual(lists(Core.byBroker(DATA, { sector: 'any', query: 'tsm' })), ['b-chips']);
  assert.deepEqual(lists(Core.byBroker(DATA, { sector: 'any', query: 'zoe muller' })), ['a-soft']);
  assert.deepEqual(lists(Core.byBroker(DATA, { sector: 'any', query: 'alphacorp' })), ['a-chips', 'a-soft', 'a-house']);
  assert.deepEqual(lists(Core.byBroker(DATA, { sector: 'any', query: 'nothing like this' })), []);
});

test('one company with two listings is one row, starred when either is covered', () => {
  const row = Core.byStock(DATA, { sector: 'any' }).find(r => r.key === 'TSM');
  assert.equal(row.covered, true);
  assert.equal(row.brokerCount, 1);
  assert.equal(row.firstCount, 1);
  assert.deepEqual(row.targets.map(t => [t.currency, t.target]), [['TWD', 3300], ['USD', 520]]);
  assert.equal(Core.isCovered(DATA, '2330.TW'), true);
  assert.equal(Core.isCovered(DATA, 'AMD'), false);
});

test('stocks are sorted by how many brokers prefer them, counting each broker once', () => {
  const rows = Core.byStock(DATA, { sector: 'any' });
  assert.deepEqual(rows.slice(0, 3).map(r => [r.key, r.brokerCount]), [['NVDA', 2], ['AVGO', 1], ['TSM', 1]]);
  assert.equal(rows[0].picks.length, 3); // Alpha lists Nvidia twice
});

test('a first choice in one part of a list counts as a first choice, and smaller lists come last', () => {
  const data = { ...DATA, lists: [...DATA.lists, list('b-small', 'BBB', 'chips', '2026-12-28', [pick('ADI', 'Analog Devices', null, 250, { firstIn: 'analog' })], { minor: true }), list('b-soft', 'BBB', 'software', '2026-12-01', [pick('CRM', 'Salesforce')])] };
  assert.equal(Core.byStock(data, { sector: 'any' }).find(r => r.key === 'ADI').firstCount, 1);
  assert.deepEqual(lists(Core.byBroker(data, { broker: 'BBB' })), ['b-chips', 'b-soft', 'b-small']);
});

test('one first choice, joint first choices and a full order are told apart', () => {
  const entry = (order, ranks) => list('x', 'AAA', 'chips', '2026-12-28', ranks.map((rank, i) => pick(`T${i}`, `Stock ${i}`, rank)), { order });
  assert.match(Core.orderNote(entry('first', [1, null])), /named its first choice/);
  assert.match(Core.orderNote(entry('first', [1, 1, null])), /these first choices together/);
  assert.match(Core.orderNote(entry('stated', [1, 2])), /in this order/);
  assert.match(Core.orderNote(entry('none', [null])), /did not rank/);
});

test('a house list without an order starts with our coverage, then other technology names', () => {
  const house = list('b-house', 'BBB', 'all', '2026-12-28', [pick('XOM', 'Exxon'), pick('CRM', 'Salesforce'), pick('TSM', 'TSMC'), pick('JNJ', 'Johnson & Johnson'), pick('KO', 'Coca-Cola', 1)]);
  const data = { ...DATA, coverage: ['TSM'], lists: [...DATA.lists, house, list('b-soft', 'BBB', 'software', '2026-12-01', [pick('CRM', 'Salesforce')])] };
  assert.deepEqual(Core.orderedPicks(house, data).map(p => p.ticker), ['KO', 'TSM', 'CRM', 'XOM', 'JNJ']); // the broker's own number always leads
});

test('the range uses each broker once, with its newest target', () => {
  const nvidia = Core.byStock(DATA, { sector: 'any' }).find(r => r.key === 'NVDA');
  assert.deepEqual(nvidia.targets.map(t => [t.broker.id, t.target]), [['BBB', 300], ['AAA', 260], ['CCC', 250]]);
  assert.deepEqual(Core.targetRange(nvidia.targets), [{ currency: 'USD', count: 3, low: 250, high: 300, average: 270 }]);
  assert.deepEqual(Core.targetRange([]), []);
});

test('a technology stock on a house list counts in the technology view, and other house names stay out', () => {
  const data = { ...DATA, coverage: [...DATA.coverage, 'CRM'], lists: [...DATA.lists, list('b-house', 'BBB', 'all', '2026-12-21', [pick('CRM', 'Salesforce', 1, 300), pick('AVGO', 'Broadcom')])] };
  const rows = Core.byStock(data, { sector: 'technology' });
  assert.equal(rows.find(r => r.key === 'CRM').brokerCount, 1); // only on a house list
  assert.equal(rows.find(r => r.key === 'AVGO').brokerCount, 2);
  assert.equal(rows.some(r => r.key === 'UBER'), false);
  assert.equal(Core.byStock(data, { sector: 'chips' }).find(r => r.key === 'AVGO').brokerCount, 1);
});

test('a covered stock no broker prefers still shows its targets in the technology view', () => {
  const data = { ...DATA, targets: [...DATA.targets, { ticker: 'ANT', company: 'Anthropic', broker: 'CCC', target: 120, currency: 'USD', date: '2026-12-15', sources: src }] };
  const row = Core.byStock(data, { sector: 'technology', coverage: true }).find(r => r.key === 'ANT');
  assert.equal(row.brokerCount, 0);
  assert.equal(row.targets.length, 1);
  assert.equal(Core.byStock(data, { sector: 'software' }).some(r => r.key === 'ANT'), false);
});

test('the change log runs newest first and follows the filters', () => {
  assert.deepEqual(Core.changeLog(DATA, { sector: 'any' }).map(c => c.date), ['2026-12-20', '2026-12-17', '2026-12-10']);
  assert.deepEqual(Core.changeLog(DATA, { sector: 'technology' }).map(c => c.ticker), ['AVGO', '2330.TW']);
  assert.deepEqual(Core.changeLog(DATA, { coverage: true }).map(c => c.ticker), ['AVGO', '2330.TW']);
  assert.deepEqual(Core.changeLog(DATA, { broker: 'BBB' }).map(c => c.ticker), ['2330.TW']);
  assert.equal(Core.lastChange(DATA, 'AAA'), '2026-12-20');
  assert.equal(Core.lastChange(DATA, 'CCC'), null);
});

test('three or more brokers moving one target on one day share a row, and nothing is lost in it', () => {
  const usd = n => `$${n.toLocaleString('en-US')}`;
  const move = (broker, to, from, extra = {}) => ({ date: '2026-12-10', broker, type: to > from ? 'target-raised' : 'target-cut', ticker: 'ADBE', company: 'Adobe', from: usd(from), to: usd(to),
    detail: `${broker} ${to > from ? 'raised' : 'cut'} its Adobe target to ${usd(to)} from ${usd(from)}.`, sources: src, ...extra });
  const other = { date: '2026-12-10', broker: 'DDD', type: 'downgrade', ticker: 'ADBE', company: 'Adobe', from: 'Buy', to: 'Hold', detail: 'Delta cut Adobe to Hold.', sources: src };
  const [row, kept, ...rest] = Core.foldMoves([move('AAA', 180, 200), other, move('BBB', 250, 270), move('CCC', 1100, 1200)]);
  assert.deepEqual(rest, []);
  assert.equal(row.detail, '3 brokers cut their Adobe targets. The new ones run from $180 to $1,100.');
  assert.equal(row.type, 'target-cut');
  assert.deepEqual(row.moves.map(m => m.broker), ['CCC', 'BBB', 'AAA']); // highest new target first
  assert.equal(kept, other);
  assert.equal(Core.foldMoves([move('AAA', 180, 200), move('BBB', 210, 200), move('CCC', 180, 200)])[0].detail, '3 brokers moved their Adobe targets, 1 up and 2 down. The new ones run from $180 to $210.');
  assert.equal(Core.foldMoves([move('AAA', 180, 200), move('BBB', 180, 210), move('CCC', 180, 220)])[0].detail, '3 brokers cut their Adobe targets. The new ones are all $180.');
  assert.equal(Core.foldMoves([move('AAA', 180, 200), move('BBB', 180, 210)]).length, 2); // two stay as they are
  assert.equal(Core.foldMoves([move('AAA', 180, 200), move('BBB', 180, 210), move('CCC', 180, 220, { date: '2026-12-11' })]).length, 3); // another day
  assert.equal(Core.foldMoves([move('AAA', 180, 200), move('BBB', 180, 210), move('CCC', 1800, 2200, { to: 'NT$1,800', from: 'NT$2,200' })]).length, 3); // another currency
  assert.equal(Core.foldMoves([move('AAA', 180, 200), move('BBB', 180, 210), move('CCC', 180, 220, { detail: 'Gamma called Adobe a top pick and raised its target to $180 from $170.' })]).length, 3); // it says more than the move
});

test('prices and days read the way a person writes them', () => {
  assert.equal(Core.money(470, 'USD'), '$470');
  assert.equal(Core.money(1100, 'USD'), '$1,100');
  assert.equal(Core.money(52.5, 'USD'), '$52.50');
  assert.equal(Core.money(3300, 'TWD'), 'NT$3,300');
  assert.equal(Core.money(1950000, 'KRW'), '₩1,950,000');
  assert.equal(Core.money(null, 'USD'), '');
  assert.equal(Core.day('2026-12-17', '2026-12-29'), '17 Dec');
  assert.equal(Core.day('2026-12-17', '2027-01-05'), '17 Dec 2026');
  assert.equal(Core.day(null), 'Date not given');
  assert.equal(Core.day('2026-10-20', '2026-12-29', true), 'about 20 Oct');
  assert.equal(Core.daysBetween('2026-12-28', '2027-01-04'), 7);
});

test('every label the dataset uses exists on the page', () => {
  const data = JSON.parse(fs.readFileSync(path.join(__dirname, '../data/broker-picks.json'), 'utf8'));
  for (const entry of data.lists) {
    assert.ok(Core.SECTOR_LABEL[entry.sector], entry.id);
    assert.ok(Core.ORDER_NOTE[entry.order], entry.id);
    assert.ok(Core.STRENGTH_LABEL[entry.strength], entry.id);
  }
  for (const change of data.changes) assert.ok(Core.CHANGE_LABEL[change.type], change.type);
  for (const row of Core.byStock(data, { sector: 'any' })) assert.ok(row.company && row.key);
  assert.equal(Core.byStock(data, { sector: 'any', coverage: true }).length <= data.coverage.length, true);
});
