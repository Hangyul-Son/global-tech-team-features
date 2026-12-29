'use strict';
/*
 * Broker picks: pure logic shared by the page (broker-picks.html), its private copy and the Node tests.
 *
 * The dataset (data/broker-picks.json) holds what each broker itself published: lists of preferred stocks,
 * the order it stated (if any), its own target prices and its reasons. Nothing here ranks or scores a stock.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.BrokerPicks = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const SECTORS = [
    { id: 'chips', label: 'Chips' },
    { id: 'memory', label: 'Memory' },
    { id: 'equipment', label: 'Chip equipment' },
    { id: 'hardware', label: 'Hardware & networking' },
    { id: 'software', label: 'Software' },
    { id: 'internet', label: 'Internet' },
    { id: 'tech', label: 'Technology (mixed)' },
    { id: 'all', label: 'All sectors' },
  ];
  const SECTOR_LABEL = Object.fromEntries(SECTORS.map(s => [s.id, s.label]));
  const SECTOR_ORDER = Object.fromEntries(SECTORS.map((s, i) => [s.id, i]));
  const isTech = sector => sector !== 'all';
  const REGIONS = ['US', 'Global', 'Asia', 'Taiwan', 'Korea', 'Japan', 'Greater China', 'Europe'];
  const regionPlace = region => (REGIONS.includes(region) ? REGIONS.indexOf(region) : REGIONS.length);

  const ORDER_NOTE = {
    stated: 'The broker put these stocks in this order',
    first: 'The broker named its first choice and gave no order for the rest',
    none: 'The broker did not rank these stocks, so their place on screen means nothing',
  };
  // A broker can name joint first choices: each carries a 1, and none is ahead of the other.
  const firsts = list => list.picks.filter(p => p.rank === 1);
  const orderNote = list => (list.order === 'first' && firsts(list).length > 1 ? 'The broker named these first choices together and gave no order for the rest' : ORDER_NOTE[list.order]);
  const STRENGTH_LABEL = {
    strong: 'Two or more reports agree, or a major outlet or the broker itself',
    single: 'One credible report',
    weak: 'Only blogs or social posts so far',
  };
  const CHANGE_LABEL = {
    'pick-added': 'Added',
    'pick-removed': 'Removed',
    'new-first': 'New first choice',
    'rank': 'Order changed',
    'target-raised': 'Target raised',
    'target-cut': 'Target cut',
    'upgrade': 'Upgrade',
    'downgrade': 'Downgrade',
    'started': 'Coverage started',
    'list-new': 'New list',
  };

  // One company, several listings: count it once.
  const SAME_COMPANY = {
    '2330.TW': 'TSM', 'GOOG': 'GOOGL', '9988.HK': 'BABA', '9888.HK': 'BIDU', '9961.HK': 'TCOM',
    'TCEHY': '0700.HK', 'NTES': '9999.HK', 'ASML.AS': 'ASML', 'SAP.DE': 'SAP', '3308.HK': '300308.SZ', '3750.HK': '300750.SZ',
    'FOX': 'FOXA',
  };
  const companyKey = ticker => SAME_COMPANY[ticker] || ticker;

  const SYMBOL = { USD: '$', TWD: 'NT$', KRW: '₩', HKD: 'HK$', JPY: '¥', EUR: '€', CNY: 'RMB ', GBP: '£', INR: '₹' };
  function money(value, currency) {
    if (value === null || value === undefined || !Number.isFinite(Number(value))) return '';
    const n = Number(value);
    const text = n.toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 });
    return `${SYMBOL[currency] ?? `${currency || ''} `}${text}`;
  }

  const utcNoon = iso => new Date(`${iso}T12:00:00Z`);
  // `about` marks a day worked out from the reports because none of them printed it.
  function day(iso, referenceIso, about) {
    if (!iso) return 'Date not given';
    if (about) return `about ${day(iso, referenceIso)}`;
    const options = { day: 'numeric', month: 'short', timeZone: 'UTC' };
    if (!referenceIso || iso.slice(0, 4) !== referenceIso.slice(0, 4)) options.year = 'numeric';
    return utcNoon(iso).toLocaleDateString('en-GB', options);
  }
  function daysBetween(fromIso, toIso) {
    return Math.round((utcNoon(toIso) - utcNoon(fromIso)) / 86400000);
  }

  const normal = text => String(text ?? '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '');

  function indexes(data) {
    return {
      brokers: new Map(data.brokers.map(b => [b.id, b])),
      covered: new Set((data.coverage || []).map(companyKey)),
    };
  }
  const isCovered = (data, ticker) => (data.coverage || []).map(companyKey).includes(companyKey(ticker));

  function pickMatches(pick, list, broker, filters, covered) {
    if (filters.coverage && !covered.has(companyKey(pick.ticker))) return false;
    const query = normal(filters.query).trim();
    if (!query) return true;
    return normal([pick.ticker, companyKey(pick.ticker), pick.company, pick.analyst].join(' ')).includes(query)
      || normal([broker.name, broker.short, ...(broker.aliases || [])].join(' ')).includes(query)
      || normal([list.title, ...(list.analysts || [])].join(' ')).includes(query);
  }
  function sectorMatches(list, sector) {
    if (!sector || sector === 'any') return true;
    if (sector === 'technology') return isTech(list.sector);
    return list.sector === sector;
  }

  // Technology companies: our coverage, and anything a broker put on a technology list.
  function techStocks(data) {
    const found = new Set((data.coverage || []).map(companyKey));
    for (const list of data.lists) if (isTech(list.sector)) for (const pick of list.picks) found.add(companyKey(pick.ticker));
    return found;
  }

  // First choice of the whole list, or of one part of it (`firstIn`: "compute", "analog"…).
  const isFirst = pick => pick.rank === 1 || Boolean(pick.firstIn);

  /* Ranked picks first in the broker's order, then the rest in the order published. A house list spans every
     sector and its names carry no order, so there our coverage and other technology names come before the rest. */
  function orderedPicks(list, data) {
    const tech = data && !isTech(list.sector) ? techStocks(data) : null;
    const place = pick => (!tech ? 0 : isCovered(data, pick.ticker) ? 0 : tech.has(companyKey(pick.ticker)) ? 1 : 2);
    return list.picks.map((pick, i) => ({ pick, i, place: place(pick) }))
      .sort((a, b) => (a.pick.rank ?? Infinity) - (b.pick.rank ?? Infinity) || a.place - b.place || a.i - b.i)
      .map(entry => entry.pick);
  }

  /* Brokers with their lists. A list stays whole when a filter is on, because the order only means
     something with every name in it; `hits` marks the stocks that matched. */
  function byBroker(data, filters = {}) {
    const { brokers, covered } = indexes(data);
    const narrowed = Boolean(filters.coverage || normal(filters.query).trim());
    const groups = new Map(data.brokers.map(b => [b.id, { broker: b, lists: [] }]));
    for (const list of data.lists) {
      const broker = brokers.get(list.broker);
      if (!broker || (filters.broker && filters.broker !== 'all' && filters.broker !== broker.id)) continue;
      if (!sectorMatches(list, filters.sector)) continue;
      const picks = orderedPicks(list, data);
      const hits = new Set(picks.filter(p => pickMatches(p, list, broker, filters, covered)).map(p => p.ticker));
      if (narrowed && !hits.size) continue;
      groups.get(broker.id).lists.push({ list, picks, hits: narrowed ? hits : null });
    }
    for (const group of groups.values()) {
      group.lists.sort((a, b) => Number(Boolean(a.list.minor)) - Number(Boolean(b.list.minor)) || SECTOR_ORDER[a.list.sector] - SECTOR_ORDER[b.list.sector] || regionPlace(a.list.region) - regionPlace(b.list.region) || b.list.date.localeCompare(a.list.date));
    }
    return [...groups.values()].filter(g => g.lists.length);
  }

  function lastChange(data, brokerId) {
    return data.changes.filter(c => c.broker === brokerId).reduce((latest, c) => (c.date > latest ? c.date : latest), '') || null;
  }

  /* One row per company: which brokers prefer it, and each broker's newest target. */
  function byStock(data, filters = {}) {
    const { brokers, covered } = indexes(data);
    const rows = new Map();
    const row = (ticker, company) => {
      const key = companyKey(ticker);
      if (!rows.has(key)) rows.set(key, { key, company, tickers: new Set(), covered: covered.has(key), picks: [], targets: [], sectors: new Set() });
      const found = rows.get(key);
      found.tickers.add(ticker);
      return found;
    };
    const noteTarget = (found, entry) => {
      if (entry.target === null || entry.target === undefined) return;
      const same = found.targets.findIndex(t => t.broker.id === entry.broker.id && t.currency === entry.currency);
      if (same === -1) found.targets.push(entry);
      else if ((entry.date || '') > (found.targets[same].date || '')) found.targets[same] = entry;
    };
    for (const list of data.lists) {
      const broker = brokers.get(list.broker);
      if (!broker) continue;
      for (const pick of list.picks) {
        const found = row(pick.ticker, pick.company);
        found.sectors.add(list.sector);
        found.picks.push({ broker, list, pick });
        noteTarget(found, { broker, target: pick.target, currency: pick.currency, previous: pick.previousTarget ?? null, date: pick.targetDate || list.date, about: Boolean(pick.targetAbout), rating: pick.rating, analyst: pick.analyst || null, sources: pick.sources?.length ? pick.sources : list.sources });
      }
    }
    for (const t of data.targets || []) {
      const broker = brokers.get(t.broker);
      if (!broker) continue;
      const found = row(t.ticker, t.company);
      noteTarget(found, { broker, target: t.target, currency: t.currency, previous: t.previousTarget ?? null, date: t.date, about: Boolean(t.about), rating: t.rating, analyst: t.analyst, sources: t.sources });
    }
    const query = normal(filters.query).trim();
    const tech = techStocks(data);
    const everything = !filters.sector || filters.sector === 'any';
    const result = [];
    for (const found of rows.values()) {
      if (filters.coverage && !found.covered) continue;
      if (filters.broker && filters.broker !== 'all' && !found.picks.some(p => p.broker.id === filters.broker) && !found.targets.some(t => t.broker.id === filters.broker)) continue;
      // A technology stock keeps its place on house lists too; a single sector shows that sector's lists only.
      const isTechStock = filters.sector === 'technology' && tech.has(found.key);
      const shown = everything || isTechStock ? found.picks : found.picks.filter(p => sectorMatches(p.list, filters.sector));
      if (!everything && !isTechStock && !shown.length) continue;
      if (query && !normal([...found.tickers, found.key, found.company, ...found.picks.map(p => `${p.broker.name} ${p.broker.short}`)].join(' ')).includes(query)) continue;
      const ids = new Set(shown.map(p => p.broker.id));
      const first = new Set(shown.filter(p => isFirst(p.pick)).map(p => p.broker.id));
      result.push({ ...found, picks: shown, brokerCount: ids.size, firstCount: first.size, targets: [...found.targets].sort((a, b) => (a.currency || '').localeCompare(b.currency || '') || b.target - a.target) });
    }
    return result.sort((a, b) => b.brokerCount - a.brokerCount || b.firstCount - a.firstCount || Number(b.covered) - Number(a.covered) || a.company.localeCompare(b.company));
  }

  // Low, average and high of the brokers' newest targets, one line per currency.
  function targetRange(targets) {
    const groups = new Map();
    for (const t of targets) {
      if (!groups.has(t.currency)) groups.set(t.currency, []);
      groups.get(t.currency).push(t.target);
    }
    return [...groups].map(([currency, values]) => ({
      currency, count: values.length, low: Math.min(...values), high: Math.max(...values),
      average: Math.round(values.reduce((sum, v) => sum + v, 0) / values.length),
    })).sort((a, b) => b.count - a.count);
  }

  function changeLog(data, filters = {}) {
    const { brokers, covered } = indexes(data);
    const query = normal(filters.query).trim();
    const sectors = new Map(data.lists.map(l => [l.id, l.sector]));
    const tech = techStocks(data);
    return data.changes.filter(c => {
      const broker = brokers.get(c.broker);
      if (!broker) return false;
      if (filters.broker && filters.broker !== 'all' && c.broker !== filters.broker) return false;
      if (filters.coverage && !(c.ticker && covered.has(companyKey(c.ticker)))) return false;
      if (filters.sector && filters.sector !== 'any') {
        const sector = c.sector || sectors.get(c.list);
        const techStock = filters.sector === 'technology' && c.ticker && tech.has(companyKey(c.ticker));
        if (sector && !techStock && !sectorMatches({ sector }, filters.sector)) return false;
      }
      return !query || normal([c.ticker, c.company, c.detail, broker.name, broker.short].join(' ')).includes(query);
    }).sort((a, b) => b.date.localeCompare(a.date) || a.broker.localeCompare(b.broker));
  }

  // After results, many brokers move one stock's target on the same day. Three or more such moves become one row that holds them.
  const PLAIN_MOVE = /^[^.]+ (?:cut|raised) its [^.]+ target to .+ from .+\.$/;
  const FOLD_FROM = 3;
  const digits = text => Number(String(text).replace(/[^\d.]/g, ''));
  function foldMoves(rows) {
    const keyOf = c => (c.type.startsWith('target-') && c.ticker && c.from && c.to && PLAIN_MOVE.test(c.detail)
      ? [c.date, companyKey(c.ticker), String(c.to).replace(/[\d.,\s]/g, '')].join(' ') : null);
    const groups = new Map();
    for (const c of rows) {
      const key = keyOf(c);
      if (key) groups.set(key, [...(groups.get(key) || []), c]);
    }
    const done = new Set();
    return rows.flatMap(c => {
      const key = keyOf(c);
      const moves = groups.get(key);
      if (!moves || moves.length < FOLD_FROM) return [c];
      if (done.has(key)) return [];
      done.add(key);
      const sorted = [...moves].sort((a, b) => digits(b.to) - digits(a.to));
      const raised = moves.filter(m => m.type === 'target-raised').length;
      const cut = moves.length - raised;
      const [high, low] = [sorted[0].to, sorted[sorted.length - 1].to];
      const what = raised && cut ? `moved their ${c.company} targets, ${raised} up and ${cut} down` : `${cut ? 'cut' : 'raised'} their ${c.company} targets`;
      return [{ date: c.date, ticker: c.ticker, company: c.company, type: raised && cut ? 'target-moved' : c.type, moves: sorted,
        detail: `${moves.length} brokers ${what}. The new ones ${high === low ? `are all ${high}` : `run from ${low} to ${high}`}.` }];
    });
  }

  return {
    SECTORS, SECTOR_LABEL, ORDER_NOTE, firsts, orderNote, STRENGTH_LABEL, CHANGE_LABEL, SAME_COMPANY,
    companyKey, money, day, daysBetween, isCovered, isTech, isFirst, orderedPicks, byBroker, byStock, targetRange, changeLog, foldMoves, lastChange,
  };
});
