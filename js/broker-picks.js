'use strict';
/* Broker picks page: by broker, by stock and the change log, on top of BrokerPicks (broker-picks-core.js). */
(() => {
  const Core = BrokerPicks;
  const $ = id => document.getElementById(id);
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const VIEWS = ['brokers', 'stocks', 'changes'];
  const TITLES = { brokers: 'By broker', stocks: 'By stock', changes: 'Changes' };
  const NOTES = {
    brokers: 'Numbers show the order the broker itself gave. Click a stock to see every broker’s view of it, or Reasons for the broker’s argument and the source.',
    stocks: 'Sorted by how many brokers prefer the stock. Targets are each broker’s newest, and include brokers that rate the stock without preferring it.',
    changes: 'Every change since tracking began, newest first. The oldest entries were collected when the page was set up.',
  };
  const RECENT_DAYS = 14;
  const LONG_LIST = 12; // a list with more names than this shows the first ten and a button for the rest
  const FIRST_ROWS = 60; // long tables start with this many rows and a button for the rest
  const remember = {
    get(key) { try { return localStorage.getItem(key); } catch { return null; } },
    set(key, value) { try { localStorage.setItem(key, value); } catch { /* private mode: works for this visit only */ } },
  };

  let data = null;
  let view = VIEWS.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'brokers';
  let openReasons = remember.get('globalTech.picks.reasons') === 'open';
  const fullTables = new Set(); // views whose long table has been opened in full

  // ---- small pieces ----
  const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  const day = (iso, about) => Core.day(iso, data.checkedAt, about);
  const isUsTicker = ticker => /^[A-Z]{1,5}(\.[AB])?$/.test(ticker);
  const shortName = pick => (isUsTicker(pick.ticker) ? pick.ticker : pick.company);
  const star = '<b class="event-star" title="Our coverage" aria-label="Our coverage">★</b>';
  const sourceUrl = url => { try { const u = new URL(url); return u.protocol === 'https:' ? u.href : null; } catch { return null; } };
  function sourceLinks(sources) {
    const seen = new Set();
    return (sources || []).map(s => {
      const href = sourceUrl(s.url);
      if (!href || seen.has(href)) return '';
      seen.add(href);
      return `<a href="${escape(href)}" target="_blank" rel="noopener noreferrer" title="${escape(s.title || s.label)}">${escape(s.label)}${s.date ? `, ${escape(day(s.date))}` : ''} ↗</a>`;
    }).join('');
  }
  function targetText(target, currency, previous) {
    if (target === null || target === undefined) return '<span class="blank">Not reported</span>';
    const moved = previous !== null && previous !== undefined && previous !== target;
    return `<b class="target">${escape(Core.money(target, currency))}</b>${moved ? `<small class="${target > previous ? 'up' : 'down'}">from ${escape(Core.money(previous, currency))}</small>` : ''}`;
  }
  const rankMark = pick => (pick.rank ? `<span class="rank" title="Number ${pick.rank} in the broker's order">${pick.rank}</span>` : '');
  const firstRows = (rows, name) => (fullTables.has(name) ? rows : rows.slice(0, FIRST_ROWS));
  const showAllButton = (rows, name, total = rows.length) => (firstRows(rows, name).length < rows.length ? `<button type="button" class="show-all" data-show-all="${name}">Show all ${total}</button>` : '');
  const filters = () => ({ sector: $('filter-sector').value, broker: $('filter-broker').value, coverage: $('filter-stocks').value === 'coverage', query: $('search').value });

  // ---- by broker ----
  function chip(pick, list, hits) {
    const covered = Core.isCovered(data, pick.ticker);
    const target = Core.money(pick.target, pick.currency);
    const dim = hits && !hits.has(pick.ticker);
    const label = `${pick.rank ? `Number ${pick.rank}: ` : ''}${pick.company}${pick.firstIn ? `, first choice in ${pick.firstIn}` : ''}${covered ? ', our coverage' : ''}${target ? `, target ${target}` : ''}. See every broker's view.`;
    return `<li><button type="button" class="pick${Core.isFirst(pick) ? ' first' : ''}${covered ? ' covered' : ''}${dim ? ' dim' : ''}" data-stock="${escape(Core.companyKey(pick.ticker))}" title="${escape(pick.company)}" aria-label="${escape(label)}">${rankMark(pick)}<span class="pick-name">${escape(shortName(pick))}</span>${covered ? '<span class="event-star" aria-hidden="true">★</span>' : ''}${target ? `<span class="pick-target">${escape(target)}</span>` : ''}${pick.firstIn ? `<span class="pick-role">first in ${escape(pick.firstIn)}</span>` : ''}</button></li>`;
  }
  // A long list starts with its first names; a search or filter shows all of them, so no match stays hidden.
  function chips(picks, list, hits) {
    const all = picks.map(p => chip(p, list, hits));
    if (hits || all.length <= LONG_LIST) return all.join('');
    const rest = all.slice(LONG_LIST - 2).map(html => html.replace('<li>', '<li class="rest" hidden>'));
    return `${all.slice(0, LONG_LIST - 2).join('')}${rest.join('')}<li><button type="button" class="pick more-picks">+${rest.length} more</button></li>`;
  }
  function reasonsTable(list, picks) {
    const rows = picks.map(pick => {
      const covered = Core.isCovered(data, pick.ticker);
      const when = pick.targetDate && pick.target !== null ? `<small>${escape(day(pick.targetDate, pick.targetAbout))}</small>` : '';
      return `<tr><td class="cell-rank">${rankMark(pick) || '<span class="blank" aria-label="No order given">·</span>'}</td><th scope="row"><button type="button" class="row-title" data-stock="${escape(Core.companyKey(pick.ticker))}"><b>${escape(shortName(pick))}</b>${covered ? `&nbsp;${star}` : ''}</button><small>${escape(isUsTicker(pick.ticker) ? pick.company : pick.ticker)}${pick.analyst ? ` · ${escape(pick.analyst)}` : ''}</small>${pick.firstIn ? `<small class="role">First choice in ${escape(pick.firstIn)}</small>` : ''}${pick.since ? `<small>Named ${escape(day(pick.since))}</small>` : ''}</th><td class="cell-target">${targetText(pick.target, pick.currency, pick.previousTarget)}${when}</td><td class="cell-rating">${pick.rating ? escape(pick.rating) : '<span class="blank">Not reported</span>'}</td><td class="cell-reason">${pick.reason ? escape(pick.reason) : '<span class="blank">No reason reported</span>'}</td><td class="cell-source">${sourceLinks(pick.sources?.length ? pick.sources : list.sources)}</td></tr>`;
    }).join('');
    return `<div class="table-scroll"><table class="data-table reasons-table"><thead><tr><th scope="col">Order</th><th scope="col">Stock</th><th scope="col">Target</th><th scope="col">Rating</th><th scope="col">Why</th><th scope="col">Source</th></tr></thead><tbody>${rows}</tbody></table></div>`;
  }
  function listRow({ list, picks, hits }, brokerName) {
    const [first, joint] = Core.firsts(list);
    const recent = Core.daysBetween(list.date, data.checkedAt) <= RECENT_DAYS;
    const meta = [
      ...(list.analysts || []),
      day(list.date, list.about),
      list.order === 'none' && picks.length > 1 ? 'no order given' : null,
      list.partial ? (list.size ? `${picks.length} of ${list.size} names known` : 'part of a longer list') : null,
    ].filter(Boolean).map(escape).join(' · ');
    const why = first?.reason && !joint ? `<b>Why ${escape(shortName(first))} first:</b> ${escape(first.reason)}` : escape(list.view);
    const left = (list.leftOut || []).map(l => `<li><b>${escape(isUsTicker(l.ticker) ? l.ticker : l.company)}:</b> ${escape(l.note)}</li>`).join('');
    const notes = [
      list.view ? `<p><b>Sector view:</b> ${escape(list.view)}</p>` : '',
      picks.length > 1 || list.orderNote ? `<p><b>Order:</b> ${escape(list.orderNote || `${Core.orderNote(list)}.`)}</p>` : '',
      left ? `<div><b>Left out or dropped:</b><ul>${left}</ul></div>` : '',
      `<p><b>Evidence:</b> ${escape(Core.STRENGTH_LABEL[list.strength])}.</p>`,
      list.conflict ? `<p class="conflict-note"><b>Note:</b> ${escape(list.conflict)}</p>` : '',
    ].join('');
    const id = escape(list.id);
    return `<article class="pick-list ${escape(list.strength)}" id="list-${id}">
      <div class="list-head"><h4>${escape(list.title)}${recent ? ' <span class="tag new">New</span>' : ''}</h4><p class="list-meta">${meta}</p>${list.strength === 'weak' ? '<span class="tag weak">Blogs or social posts only</span>' : ''}</div>
      <ol class="picks">${chips(picks, list, hits)}</ol>
      ${why ? `<p class="lead">${why}</p>` : ''}
      <button type="button" class="why" aria-expanded="${openReasons}" aria-controls="why-${id}" aria-label="${escape(`${picks.length === 1 ? 'Reason' : 'Reasons'} and source: ${brokerName}, ${list.title}`)}">${picks.length === 1 ? 'Reason' : 'Reasons'}</button>
      <div class="why-panel" id="why-${id}"${openReasons ? '' : ' hidden'}>${reasonsTable(list, picks)}<div class="list-notes">${notes}</div></div>
    </article>`;
  }
  function brokerLists(lists, broker) {
    const row = entry => listRow(entry, broker.name);
    const main = lists.filter(l => !l.list.minor);
    const minor = lists.filter(l => l.list.minor);
    if (!main.length || !minor.length) return lists.map(row).join('');
    const open = minor.some(l => l.hits) ? ' open' : '';
    const names = minor.map(l => l.list.title).join(', ');
    return `${main.map(row).join('')}<details class="more-lists"${open}><summary>${plural(minor.length, 'smaller list')}<span>: ${escape(names)}</span></summary>${minor.map(row).join('')}</details>`;
  }
  function renderBrokers() {
    const groups = Core.byBroker(data, filters());
    const listCount = groups.reduce((n, g) => n + g.lists.length, 0);
    $('results-count').textContent = `${plural(groups.length, 'broker')} · ${plural(listCount, 'list')}`;
    $('brokers-panel').innerHTML = groups.length ? groups.map(({ broker, lists }) => {
      const changed = Core.lastChange(data, broker.id);
      return `<section class="broker" id="broker-${escape(broker.id)}" aria-label="${escape(broker.name)}"><header class="broker-head"><h3>${escape(broker.name)}</h3><p>${changed ? `Last change ${escape(day(changed))}` : 'No change since tracking began'}${broker.checkedAt && broker.checkedAt !== data.checkedAt ? ` · last checked ${escape(day(broker.checkedAt))}` : ''}</p></header><div class="broker-lists">${brokerLists(lists, broker)}</div></section>`;
    }).join('') : '<p class="empty">No lists match these filters. Try another search or reset the filters.</p>';
  }
  function renderLatest() {
    const chosen = filters();
    let rows = [];
    let title = 'Latest changes';
    if (chosen.broker !== 'all' || chosen.sector !== 'any' || chosen.coverage || chosen.query.trim()) rows = Core.changeLog(data, chosen);
    else {
      // House lists span every sector, so technology goes first here; "All changes" has the rest.
      // Target moves count here only for our coverage.
      const matters = c => !c.type.startsWith('target-') || (c.ticker && Core.isCovered(data, c.ticker));
      const recent = sector => Core.changeLog(data, { sector }).filter(c => matters(c) && Core.daysBetween(c.date, data.checkedAt) <= RECENT_DAYS);
      rows = recent('technology');
      if (rows.length) title += ' in tech'; else rows = recent('any');
    }
    $('latest').hidden = view !== 'brokers' || !rows.length;
    $('latest').innerHTML = rows.length ? `<h3>${title}</h3><ul>${Core.foldMoves(rows).slice(0, 3).map(c => `<li><time datetime="${escape(c.date)}">${escape(day(c.date))}</time><span>${escape(c.detail)}</span></li>`).join('')}</ul><button type="button" class="text-button" data-view="changes">All changes</button>` : '';
  }

  // ---- by stock ----
  const rangeText = range => (range.count === 1
    ? `<b class="target">${escape(Core.money(range.low, range.currency))}</b><small>1 broker</small>`
    : `<b class="target">${escape(Core.money(range.low, range.currency))} – ${escape(Core.money(range.high, range.currency))}</b><small>average ${escape(Core.money(range.average, range.currency))}, ${range.count} brokers</small>`);
  // One line per broker: the list where the stock stands highest.
  const place = p => p.pick.rank ?? (p.pick.firstIn ? 1.5 : Infinity);
  function preferredBy(row) {
    const best = new Map();
    for (const p of row.picks) {
      const seen = best.get(p.broker.id);
      if (!seen || place(p) < place(seen)) best.set(p.broker.id, p);
    }
    return [...best.values()].sort((a, b) => place(a) - place(b) || a.broker.name.localeCompare(b.broker.name));
  }
  function renderStocks() {
    const rows = Core.byStock(data, filters());
    $('results-count').textContent = `${plural(rows.length, 'stock')}`;
    $('stocks-panel').innerHTML = rows.length ? `<div class="table-scroll"><table class="data-table stocks-table"><thead><tr><th scope="col">Stock</th><th scope="col">Brokers that prefer it</th><th scope="col">Target prices</th></tr></thead><tbody>${firstRows(rows, 'stocks').map(row => {
      const chips = preferredBy(row).map(p => `<span class="broker-chip${Core.isFirst(p.pick) ? ' first' : ''}" title="${escape(`${p.broker.name}: ${p.list.title}${p.pick.rank ? `, number ${p.pick.rank}` : p.pick.firstIn ? `, first choice in ${p.pick.firstIn}` : ', no order given'}`)}">${rankMark(p.pick)}${escape(p.broker.short)}</span>`).join('');
      const local = [...row.tickers].find(isUsTicker) || row.key;
      return `<tr><th scope="row"><button type="button" class="row-title" data-stock="${escape(row.key)}"><b>${escape(row.company)}</b>${row.covered ? `&nbsp;${star}` : ''}</button><small>${escape(local)}</small></th><td><span class="cell-count${row.brokerCount ? '' : ' zero'}">${row.brokerCount}</span> <span class="chip-row">${chips || '<span class="blank">No tracked broker lists it</span>'}</span></td><td class="cell-range">${Core.targetRange(row.targets).map(rangeText).join('') || '<span class="blank">None found</span>'}</td></tr>`;
    }).join('')}</tbody></table></div>${showAllButton(rows, 'stocks')}` : '<p class="empty">No stocks match these filters. Try another search or reset the filters.</p>';
  }
  // Whoever wrote a list goes with the list. Beside the broker's name stands only the analyst a report ties to the stock.
  function listAuthor(list, pick) {
    const names = list.analysts || [];
    return pick.analyst || !names.length || names.length > 2 ? '' : `<small>by ${escape(names.join(' and '))}</small>`;
  }
  function showStock(key) {
    const row = Core.byStock(data, {}).find(r => r.key === key);
    if (!row) return;
    const lines = new Map();
    for (const p of preferredBy(row)) lines.set(p.broker.id, { broker: p.broker, pick: p.pick, list: p.list });
    for (const t of row.targets) {
      const line = lines.get(t.broker.id) || { broker: t.broker };
      line.targets = [...(line.targets || []), t];
      lines.set(t.broker.id, line);
    }
    const table = [...lines.values()].map(({ broker, pick, list, targets }) => {
      const newest = targets?.[0];
      const sources = [...(pick ? (pick.sources?.length ? pick.sources : list.sources) : []), ...(targets || []).flatMap(t => t.sources || [])];
      return `<tr><th scope="row">${escape(broker.name)}<small>${escape(newest?.analyst || pick?.analyst || '')}</small></th><td>${pick ? `${pick.rank ? `${rankMark(pick)} ` : ''}<span class="where">${escape(list.title)}</span>${listAuthor(list, pick)}${pick.firstIn ? `<small class="role">First choice in ${escape(pick.firstIn)}</small>` : ''}${pick.since ? `<small>Named ${escape(day(pick.since))}</small>` : ''}` : '<span class="blank">Not on a list</span>'}</td><td class="cell-target">${(targets || []).map(t => `<div>${targetText(t.target, t.currency, t.previous)}<small>${escape([t.rating, t.date ? day(t.date, t.about) : null].filter(Boolean).join(' · '))}</small></div>`).join('') || (pick?.rating ? `<small>${escape(pick.rating)}</small>` : '<span class="blank">Not reported</span>')}</td><td class="cell-reason">${pick?.reason ? escape(pick.reason) : pick ? '<span class="blank">No reason reported</span>' : ''}</td><td class="cell-source">${sourceLinks(sources)}</td></tr>`;
    }).join('');
    const changes = Core.changeLog(data, {}).filter(c => c.ticker && Core.companyKey(c.ticker) === key);
    const ranges = Core.targetRange(row.targets).map(r => (r.count === 1 ? Core.money(r.low, r.currency) : `${Core.money(r.low, r.currency)} to ${Core.money(r.high, r.currency)}, average ${Core.money(r.average, r.currency)}`)).join('; ');
    $('stock-detail').innerHTML = `<h2 id="stock-title">${escape(row.company)} <span class="model-id">${escape([...row.tickers].join(' · '))}</span>${row.covered ? ` ${star}` : ''}</h2>
      <p>${row.brokerCount ? `Preferred by ${plural(row.brokerCount, 'broker')}${row.firstCount ? `, first choice at ${row.firstCount}` : ''}.` : 'No tracked broker has it on a list.'}${ranges ? ` Targets: ${escape(ranges)}.` : ''}</p>
      <div class="table-scroll"><table class="data-table stock-table"><thead><tr><th scope="col">Broker</th><th scope="col">List</th><th scope="col">Target</th><th scope="col">Why</th><th scope="col">Source</th></tr></thead><tbody>${table}</tbody></table></div>
      ${changes.length ? `<h3>Changes</h3><ul class="change-log">${Core.foldMoves(changes).map(c => `<li><time datetime="${escape(c.date)}">${escape(day(c.date))}</time><span>${changeText(c)}</span></li>`).join('')}</ul>` : ''}`;
    if (!$('stock-dialog').open) $('stock-dialog').showModal();
    $('stock-dialog').scrollTop = 0;
  }

  // ---- changes ----
  // Several brokers' moves on one day open to a line each, with its source.
  function changeText(c, tag = '') {
    if (!c.moves) return `${tag}${escape(c.detail)}`;
    return `<details class="moves"><summary>${tag}${escape(c.detail)}</summary><ul>${c.moves.map(m => `<li>${escape(m.detail)} ${sourceLinks(m.sources)}</li>`).join('')}</ul></details>`;
  }
  function changeTag(c) {
    const label = Core.CHANGE_LABEL[c.type] || 'Target moved';
    return `<span class="tag change-${escape(c.type)}">${escape(c.moves ? label.replace('Target', 'Targets') : label)}</span> `;
  }
  function renderChanges() {
    const all = Core.changeLog(data, filters());
    const rows = Core.foldMoves(all);
    const brokers = new Map(data.brokers.map(b => [b.id, b]));
    $('results-count').textContent = plural(all.length, 'change');
    $('changes-panel').innerHTML = rows.length ? `<div class="table-scroll"><table class="data-table changes-table"><thead><tr><th scope="col">Date</th><th scope="col">Broker</th><th scope="col">Stock</th><th scope="col">What changed</th><th scope="col">Source</th></tr></thead><tbody>${firstRows(rows, 'changes').map(c => {
      const covered = c.ticker && Core.isCovered(data, c.ticker);
      return `<tr><td class="cell-date"><time datetime="${escape(c.date)}">${escape(day(c.date))}</time></td><th scope="row">${escape(c.moves ? `${c.moves.length} brokers` : brokers.get(c.broker).name)}</th><td class="cell-stock">${c.ticker ? `<button type="button" class="row-title" data-stock="${escape(Core.companyKey(c.ticker))}"><b>${escape(isUsTicker(c.ticker) ? c.ticker : c.company)}</b>${covered ? `&nbsp;${star}` : ''}</button>` : '<span class="blank">List</span>'}</td><td class="cell-change">${changeText(c, changeTag(c))}</td><td class="cell-source">${c.moves ? '<span class="blank">With each move</span>' : sourceLinks(c.sources)}</td></tr>`;
    }).join('')}</tbody></table></div>${showAllButton(rows, 'changes', all.length)}` : '<p class="empty">No changes match these filters.</p>';
  }

  // ---- page ----
  function render() {
    if (!data) return;
    for (const name of VIEWS) {
      $(`view-${name}`).setAttribute('aria-pressed', String(name === view));
      $(`${name}-panel`).hidden = name !== view;
    }
    $('view-title').textContent = TITLES[view];
    $('view-note').textContent = NOTES[view];
    $('toggle-reasons').hidden = view !== 'brokers';
    $('toggle-reasons').textContent = openReasons ? 'Hide reasons' : 'Show all reasons';
    $('toggle-reasons').setAttribute('aria-pressed', String(openReasons));
    renderLatest();
    ({ brokers: renderBrokers, stocks: renderStocks, changes: renderChanges })[view]();
    const chosen = $('filter-broker').value;
    document.querySelectorAll('#broker-list [data-broker]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.broker === chosen)));
  }
  function setView(next, { push = true } = {}) {
    view = VIEWS.includes(next) ? next : 'brokers';
    if (push && location.hash.slice(1) !== view) history.replaceState(null, '', `#${view}`);
    render();
  }
  const mobile = window.matchMedia('(max-width: 800px)');
  function setDrawer(open, returnFocus = false) {
    $('sidebar').classList.toggle('open', open);
    $('sidebar').inert = mobile.matches && !open;
    $('open-universe').setAttribute('aria-expanded', String(open));
    if (open) $('close-universe').focus();
    else if (returnFocus) $('open-universe').focus();
  }

  document.addEventListener('click', event => {
    const stock = event.target.closest('[data-stock]');
    if (stock) { showStock(stock.dataset.stock); return; }
    const go = event.target.closest('[data-view]');
    if (go) { setView(go.dataset.view); return; }
    const more = event.target.closest('.more-picks');
    if (more) {
      const rest = [...more.closest('.picks').querySelectorAll('.rest')];
      rest.forEach(item => { item.hidden = false; });
      more.closest('li').remove();
      rest[0].firstElementChild.focus({ preventScroll: true });
      return;
    }
    const why = event.target.closest('.why');
    if (why) {
      const open = why.getAttribute('aria-expanded') !== 'true';
      why.setAttribute('aria-expanded', String(open));
      $(why.getAttribute('aria-controls')).hidden = !open;
      return;
    }
    const showAll = event.target.closest('[data-show-all]');
    if (showAll) {
      fullTables.add(showAll.dataset.showAll);
      render();
      // The button is gone, so the keyboard carries on from the first row it opened.
      document.querySelector(`#${view}-panel tbody tr:nth-child(${FIRST_ROWS + 1}) :is(button, a)`)?.focus({ preventScroll: true });
      return;
    }
    const broker = event.target.closest('#broker-list [data-broker]');
    if (broker) {
      $('filter-broker').value = $('filter-broker').value === broker.dataset.broker ? 'all' : broker.dataset.broker;
      if (view === 'changes') render(); else setView('brokers');
      if (mobile.matches) setDrawer(false, true);
      return;
    }
    if (event.target.closest('.close-dialog') || event.target.matches('dialog')) { event.target.closest('dialog').close(); return; }
    if (mobile.matches && !event.target.closest('#sidebar, #open-universe') && $('sidebar').classList.contains('open')) setDrawer(false);
  });
  for (const name of VIEWS) $(`view-${name}`).addEventListener('click', () => setView(name));
  for (const id of ['filter-sector', 'filter-broker', 'filter-stocks']) $(id).addEventListener('change', render);
  $('search').addEventListener('input', render);
  $('clear-filters').addEventListener('click', () => {
    $('search').value = '';
    $('filter-sector').value = 'any';
    $('filter-broker').value = 'all';
    $('filter-stocks').value = 'all';
    render();
  });
  $('toggle-reasons').addEventListener('click', () => {
    openReasons = !openReasons;
    remember.set('globalTech.picks.reasons', openReasons ? 'open' : 'closed');
    render();
  });
  for (const id of ['help-button', 'footer-help']) $(id).addEventListener('click', () => $('help-dialog').showModal());
  $('open-universe').addEventListener('click', () => setDrawer(true));
  $('close-universe').addEventListener('click', () => setDrawer(false, true));
  document.addEventListener('keydown', event => { if (event.key === 'Escape' && $('sidebar').classList.contains('open')) setDrawer(false, true); });
  mobile.addEventListener('change', () => setDrawer(false));
  window.addEventListener('hashchange', () => { const name = location.hash.slice(1); if (VIEWS.includes(name) && name !== view) setView(name, { push: false }); });
  setDrawer(false);

  function fillControls() {
    const used = new Set(data.lists.map(l => l.sector));
    $('filter-sector').innerHTML = `<option value="any">All lists</option><option value="technology">Technology only</option>${Core.SECTORS.filter(s => used.has(s.id)).map(s => `<option value="${s.id}">${escape(s.id === 'all' ? 'House lists' : s.label)}</option>`).join('')}`;
    const counts = new Map(data.brokers.map(b => [b.id, new Set()]));
    for (const list of data.lists) for (const pick of list.picks) counts.get(list.broker)?.add(Core.companyKey(pick.ticker));
    const listed = data.brokers.filter(b => counts.get(b.id).size);
    $('filter-broker').innerHTML = `<option value="all">All brokers</option>${listed.map(b => `<option value="${escape(b.id)}">${escape(b.name)}</option>`).join('')}`;
    $('broker-count').textContent = listed.length;
    $('broker-list').innerHTML = listed.map(b => `<button type="button" class="broker-row" data-broker="${escape(b.id)}" aria-pressed="false"><span>${escape(b.name)}</span><span class="broker-total">${counts.get(b.id).size}</span></button>`).join('');
    $('year-label').textContent = data.year;
    $('checked-label').textContent = `Checked ${day(data.checkedAt)}`;
    $('checked-label').title = 'Last full check of every broker, Hong Kong date';
    const changed = data.changes.reduce((latest, c) => (c.date > latest ? c.date : latest), '');
    $('freshness').textContent = `Last full check ${Core.day(data.checkedAt)} (Hong Kong).${changed ? ` Last change by a broker ${Core.day(changed)}.` : ''} Lists stay as they are until a broker changes them.`;
  }
  async function init() {
    try {
      const response = await fetch('data/broker-picks.json', { cache: 'no-cache' });
      if (!response.ok) throw new Error('Dataset could not be loaded.');
      data = await response.json();
      fillControls();
      render();
    } catch (error) {
      $('brokers-panel').innerHTML = '<p class="loading-error">The broker picks could not be loaded. Reload the page, or open the public dataset below.</p>';
      $('freshness').textContent = 'Data unavailable.';
      console.error(error);
    }
  }
  init();
})();
