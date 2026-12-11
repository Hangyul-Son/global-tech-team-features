'use strict';
/* Model updates page: board, plan and history on top of ModelTracker and GitHubStore. */
(() => {
  const Tracker = ModelTracker;
  const Store = GitHubStore;
  const $ = id => document.getElementById(id);
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const KEYS = { token: 'globalTech.models.key', me: 'globalTech.models.me' };
  const VIEWS = ['board', 'lag', 'plan', 'history'];
  const POLL_MS = 60000;
  const REQUEST_TIMEOUT_MS = 15000;
  const SAVE_GAP_MS = 1000; // GitHub asks for about a second between one save and the next
  const LONG_WAIT_DAYS = 14;
  const UNASSIGNED = '__none__';
  const GROUP_LABELS = { coverage: 'Coverage', others: 'Others', former: 'No longer tracked' };
  const DATE_STATUS = { confirmed: 'Confirmed', estimated: 'Estimated date', reported: 'Reported date', unannounced: 'Date not announced', manual: 'Added by hand' };

  const remember = {
    get(key) { try { return localStorage.getItem(key); } catch { return null; } },
    set(key, value) { try { localStorage.setItem(key, value); } catch { /* private mode: works for this visit only */ } },
    remove(key) { try { localStorage.removeItem(key); } catch { /* nothing stored */ } },
  };

  // ---- page state ----
  let config = null;
  let dataset = null;
  let store = null;
  let saved = Tracker.emptyState(); // the tracker file as last read or written
  let savedTag = null;
  let savedFrom = 'none'; // 'api' (live, with key) | 'public' (live, view only) | 'backup' (daily snapshot)
  let backupAt = null;
  let loaded = false;
  let loadError = null;
  let queue = []; // changes made here that are not saved yet
  let saving = false;
  let saveError = null;
  let retryTimer = null;
  let retryCount = 0;
  let cooling = false; // the short pause after one save before the next may start
  let lastSavedAt = null;
  let token = remember.get(KEYS.token) || null;
  let me = remember.get(KEYS.me) || null;
  let view = VIEWS.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'board';
  let derived = null; // Tracker.buildItems(...) for what is on screen
  let stateCache = null;
  let toastTimer = null;
  let openItemKey = null;
  let openModelId = null;
  let keyNotice = '';
  let menuState = null; // the open "Assign to…" list: { key, memo }

  // ---- small helpers ----
  const canEdit = () => Boolean(token && me && loaded && savedFrom === 'api');
  const date = iso => new Date(`${iso}T12:00:00Z`);
  const dayFull = iso => date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  const dayShort = iso => (derived && iso.slice(0, 4) === derived.today.slice(0, 4)
    ? date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })
    : dayFull(iso));
  const monthYear = iso => date(iso).toLocaleDateString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' });
  const instant = iso => {
    const parsed = new Date(iso);
    if (!Number.isFinite(parsed.getTime())) return '';
    return parsed.toLocaleString('en-GB', { timeZone: Tracker.ZONE, day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  };
  const clock = when => when.toLocaleTimeString('en-GB', { timeZone: Tracker.ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const days = count => (count === 0 ? 'today' : count === 1 ? '1 day' : `${count} days`);
  const lagFor = summary => (summary.lagDays === null ? '' : summary.lagDays === 0 ? 'since today' : `for ${summary.sinceExact ? '' : 'at least '}${days(summary.lagDays)}`);
  const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;
  const safeUrl = url => { try { const parsed = new URL(url); return parsed.protocol === 'https:' ? parsed.href : null; } catch { return null; } };
  const roster = extra => { const names = (config.analysts || []).slice(); if (extra && !names.includes(extra)) names.push(extra); return names; };
  const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), byte => byte.toString(16).padStart(2, '0')).join('');
  const star = '<span class="coverage-tag" role="img" aria-label="Coverage" title="Coverage">★</span>';
  const groupMark = item => (item.group === 'coverage' ? star : `<span class="group-tag">${escape(GROUP_LABELS[item.group] || '')}</span>`);
  const kindTag = group => (group === 'coverage' ? '<span class="group-tag coverage">★ Coverage</span>' : `<span class="group-tag">${escape(GROUP_LABELS[group] || '')}</span>`);
  const stageName = item => (item.stage === 'upcoming' && item.analyst ? 'Planned' : item.stage === 'covered' ? `Rolled into ${item.coveredByLabel}` : Tracker.STAGE_LABELS[item.stage]);
  const stageTag = item => `<span class="stage-tag stage-${item.stage}"${item.stage === 'covered' ? ` title="${escape(`Its results go out with the ${item.coveredByLabel} update`)}"` : ''}>${escape(stageName(item))}</span>`;
  const joined = (...parts) => parts.filter(Boolean).join(' · ');

  function timedFetch(url, init) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    return fetch(url, { ...init, signal: controller.signal }).finally(() => clearTimeout(timer));
  }

  // ---- drawing: touch the page only where something changed, and keep the keyboard focus ----
  const painted = new WeakMap();
  const CONTROLS = ['data-assign', 'data-done', 'data-publish', 'data-step-back', 'data-step-forward', 'data-open-item', 'data-open-model', 'data-unlock'];
  const setText = (element, text) => { if (element.textContent !== text) element.textContent = text; };

  // Where the focus is, described so it can be found again after the list is redrawn.
  function focusMemo(active) {
    if (!active || !active.closest) return null;
    const attribute = CONTROLS.find(name => active.hasAttribute(name)) || null;
    const holder = active.closest('[data-key]');
    const list = holder ? holder.closest('[data-list]') : null;
    return {
      attribute,
      value: attribute ? active.getAttribute(attribute) : null,
      list: list ? list.dataset.list : null,
      key: holder ? holder.dataset.key : null,
      index: list ? [...list.querySelectorAll('[data-key]')].indexOf(holder) : -1,
    };
  }
  // Same entry if it is still in that list, otherwise whatever took its place: after
  // assigning the first card of a column, the focus is on the next card to deal with.
  function restoreFocus(memo, root = document) {
    if (!memo) return false;
    let target = null;
    if (memo.list) {
      const list = root.querySelector(`[data-list="${memo.list}"]`);
      const holders = list ? [...list.querySelectorAll('[data-key]')] : [];
      const holder = holders.find(element => element.dataset.key === memo.key) || holders[Math.min(memo.index, holders.length - 1)];
      if (holder) target = (memo.attribute && (holder.querySelector(`[${memo.attribute}="${CSS.escape(memo.value || '')}"]`) || holder.querySelector(`[${memo.attribute}]`))) || holder.querySelector('button');
    } else if (memo.attribute) {
      target = root.querySelector(`[${memo.attribute}="${CSS.escape(memo.value)}"]`);
    }
    if (!target) return false;
    target.focus({ preventScroll: true });
    return true;
  }
  function paint(element, html, force) {
    if (!force && painted.get(element) === html) return false;
    let memo = element.contains(document.activeElement) ? focusMemo(document.activeElement) : null;
    if (menuState && element.querySelector('[data-assign]')) memo = closeAssignMenu().memo; // its button is being replaced
    painted.set(element, html);
    element.innerHTML = html;
    if (memo && !restoreFocus(memo, element)) {
      const dialog = element.closest('dialog');
      if (dialog) dialog.querySelector('.close-dialog').focus({ preventScroll: true });
    }
    return true;
  }

  // What is on screen: the saved file plus the changes still on their way.
  function currentState() {
    if (stateCache) return stateCache;
    let state = saved;
    const kept = [];
    for (const action of queue) {
      try {
        state = Tracker.applyAction(state, action);
        kept.push(action);
      } catch {
        showToast('One change no longer applies because someone else changed that update first.', { error: true });
      }
    }
    queue = kept;
    stateCache = state;
    return state;
  }
  function invalidate() { stateCache = null; }
  const itemByKey = key => (derived ? derived.items.find(item => item.key === key) : null);

  // ---- loading the saved tracker file ----
  function parseState(text) {
    if (text === null || text === undefined) return Tracker.emptyState();
    let raw;
    try { raw = JSON.parse(text); } catch { throw new Store.StoreError('damaged', 'Saved tracker file is not valid JSON.'); }
    return Tracker.normalizeState(raw);
  }

  async function loadSaved(options = {}) {
    if (!store || saving || queue.length) return;
    try {
      let text = null;
      let from = 'public';
      let tag = null;
      if (token) {
        let result;
        try {
          result = await store.read(options.background && savedFrom === 'api' && savedTag ? { etag: savedTag } : undefined);
        } catch (error) {
          if (error.code !== 'auth') throw error;
          rejectKey();
          await loadSaved(options);
          return;
        }
        if (result.notModified) { loadError = null; return; }
        text = result.text;
        tag = result.etag;
        from = 'api';
      } else {
        text = (await store.readPublic()).text;
      }
      const next = parseState(text);
      if (saving || queue.length) return; // a save started meanwhile and will reconcile
      if (loaded && savedFrom !== 'backup' && from === savedFrom && next.rev < saved.rev) return; // an older cached copy
      saved = next;
      savedTag = tag;
      savedFrom = from;
      loaded = true;
      loadError = null;
      invalidate();
    } catch (error) {
      loadError = error;
      if (!loaded || (token && savedFrom !== 'api')) await loadBackup();
    }
  }

  // Last resort for viewing: the snapshot the daily routine stores with the site.
  async function loadBackup() {
    if (loaded && savedFrom !== 'backup' && savedFrom !== 'none') return;
    try {
      const response = await timedFetch('data/model-tracker-backup.json', { cache: 'no-cache' });
      if (!response.ok) return;
      const backup = await response.json();
      saved = Tracker.normalizeState(backup.state);
      backupAt = backup.snapshotAt || null;
      savedFrom = 'backup';
      savedTag = null;
      loaded = true;
      invalidate();
    } catch { /* nothing more to fall back to */ }
  }

  function rejectKey() {
    token = null;
    remember.remove(KEYS.token);
    store.setToken(null);
    savedTag = null;
    keyNotice = 'The team key saved in this browser no longer works. Unlock editing again with the current key.';
  }

  // ---- changing things ----
  function requestEdit() {
    if (token && me) {
      showToast('Editing is paused until the saved updates can be loaded. Trying again…', { error: true });
      loadSaved().then(() => refresh());
    } else {
      openAccess();
    }
  }

  function dispatch(partial, options = {}) {
    if (!canEdit()) { requestEdit(); return false; }
    const item = itemByKey(partial.key);
    // The id lets a save that is repeated after a lost reply recognise what is already in.
    const action = { ...partial, id: newId(), by: me, at: new Date().toISOString(), today: Tracker.todayKey() };
    if (item && !action.seed) action.seed = Tracker.seedOf(item);
    const before = currentState();
    // Undo puts back what was on screen; for work carried over from an earlier quarter,
    // that is the analyst it came with.
    const carried = action.seed && action.seed.carriedFrom ? { analyst: action.seed.analyst || null, assignedAt: action.seed.assignedAt || null } : null;
    const snapshot = before.records[action.key] ? { ...before.records[action.key] } : carried;
    let after;
    try {
      after = Tracker.applyAction(before, action);
    } catch (error) {
      if (options.onError) options.onError(error); else showToast(error.message, { error: true });
      return false;
    }
    if (after === before) return true;
    action.summary = Tracker.describeAction(action, item);
    queue.push(action);
    invalidate();
    refresh();
    showToast(action.summary, options.undo === false ? {} : { undo: { type: 'restore', key: action.key, snapshot } });
    flush();
    return true;
  }

  function saveMessage(applied) {
    if (applied.length === 1) return `${applied[0].summary} · by ${me}`;
    return `${applied.length} model updates · by ${me}\n\n${applied.map(action => action.summary).join('\n')}`;
  }

  async function flush() {
    if (saving || cooling || !queue.length || !store || !token) return;
    clearTimeout(retryTimer);
    saving = true;
    saveError = null;
    renderStatus();
    const batch = queue.slice();
    let outcome = null;
    try {
      // Always starts from the latest saved file, so a teammate's save in the meantime is kept.
      const result = await store.update(text => {
        const base = parseState(text);
        // The saved file only ever moves forward. If GitHub now holds an earlier version
        // (the file was reset or removed), saving on top would bury what went missing.
        if (base.rev < saved.rev) throw new Store.StoreError('rolled-back', `GitHub now has an earlier version of the saved updates (revision ${base.rev}; this page loaded revision ${saved.rev}), so nothing was saved over it. Reload the page. If updates are then missing, they can be restored from the saved history.`);
        const step = Tracker.applyBatch(base, batch);
        const changed = step.applied.length > 0;
        outcome = { state: changed ? Tracker.stampSave(step.state, { at: new Date().toISOString(), by: me }) : base, dropped: step.dropped };
        return changed ? { text: JSON.stringify(outcome.state, null, 1) + '\n', message: saveMessage(step.applied) } : null;
      }, { author: { name: me } });
      saved = outcome.state;
      savedTag = result.sha ? `"${result.sha}"` : null;
      savedFrom = 'api';
      queue = queue.slice(batch.length);
      lastSavedAt = new Date();
      retryCount = 0;
      invalidate();
      if (outcome.dropped.length) showToast(`Not saved: ${outcome.dropped[0].message}`, { error: true });
    } catch (error) {
      saveError = error;
      if (error.code === 'auth') rejectKey();
      if (['network', 'server', 'rate-limit', 'conflict', 'rolled-back'].includes(error.code) && retryCount < 6) {
        retryCount += 1;
        const backoff = Math.min(60000, 4000 * 2 ** (retryCount - 1));
        retryTimer = setTimeout(flush, Math.max(backoff, Math.min(300000, (error.retryAfter || 0) * 1000)));
      }
    }
    saving = false;
    cooling = true;
    setTimeout(() => { cooling = false; if (!saveError) flush(); }, SAVE_GAP_MS);
    refresh();
  }

  // Starts over after a failed save. If the pause after the last attempt is still running,
  // the save starts when it ends.
  function retrySave() {
    clearTimeout(retryTimer);
    retryCount = 0;
    saveError = null;
    flush();
  }

  function discardUnsaved() {
    clearTimeout(retryTimer);
    queue = [];
    saveError = null;
    retryCount = 0;
    invalidate();
    refresh();
    loadSaved().then(() => refresh());
  }

  // ---- filters ----
  function filters() {
    return { group: $('filter-group').value, analyst: $('filter-analyst').value, query: $('search').value.trim().toLowerCase() };
  }
  function matches(item, filter, options = {}) {
    if (filter.group !== 'all' && item.group !== filter.group) return false;
    if (!options.ignoreAnalyst && filter.analyst !== 'all') {
      if (filter.analyst === UNASSIGNED ? Boolean(item.analyst) : item.analyst !== filter.analyst) return false;
    }
    if (filter.query) {
      const haystack = [item.ticker, item.model, item.modelName, item.periodLabel, item.analyst, Tracker.STAGE_LABELS[item.stage], item.note].join(' ').toLowerCase();
      if (!haystack.includes(filter.query)) return false;
    }
    return true;
  }
  function fillAnalystFilter() {
    const select = $('filter-analyst');
    const previous = select.value || 'all';
    const names = roster();
    for (const item of derived.items) if (item.analyst && !names.includes(item.analyst)) names.push(item.analyst);
    const changed = paint(select, `<option value="all">All analysts</option>${names.map(name => `<option value="${escape(name)}">${escape(name)}</option>`).join('')}<option value="${UNASSIGNED}">Not assigned</option>`);
    if (changed) select.value = [...select.options].some(option => option.value === previous) ? previous : 'all';
  }

  // ---- rendering ----
  function refresh() {
    if (!config || !dataset) return;
    derived = Tracker.buildItems({ events: dataset.events, companies: dataset.companies, config, state: currentState(), now: new Date() });
    fillAnalystFilter();
    renderChrome();
    renderSidebar();
    const filter = filters();
    if (view === 'board') renderBoard(filter);
    if (view === 'lag') renderLag(filter);
    if (view === 'plan') renderPlan(filter);
    if (view === 'history') renderHistory(filter);
    if (openItemKey && $('item-dialog').open && !$('item-dialog').querySelector('form.dirty')) renderItemDialog(openItemKey);
    if (openModelId && $('model-dialog').open && !$('model-dialog').querySelector('form.dirty')) renderModelDialog(openModelId);
  }

  function renderChrome() {
    for (const name of VIEWS) {
      $(`view-${name}`).setAttribute('aria-pressed', String(view === name));
      $(`${name}-panel`).hidden = view !== name;
    }
    setText($('view-title'), { board: 'Board', lag: 'Lag', plan: 'Plan', history: 'History' }[view]);
    $('download-csv').hidden = view !== 'history';
    $('filter-analyst').closest('label').hidden = view === 'lag'; // the lag is per model, not per analyst
    setText($('view-note'), {
      board: 'One card per model, for its latest reported quarter. A model is ready to publish only once it has the latest results: when a company reports again, a model that was done but not published goes back to Needs update. Choose an analyst to start; each step records its date. Published means the updated model is published and converted to the final model. Dates are Hong Kong dates.',
      lag: 'Clients can only download published models. Each bar starts when results came out that the published model does not have yet and runs to today; a break in the bar is the next quarter reported. Publishing the newest quarter clears the bar. Dates are Hong Kong dates.',
      plan: 'Assign upcoming earnings ahead of time to see the workload. A planned quarter moves to In progress by itself once the company reports. Dotted rows have dates that are not company-confirmed.',
      history: 'Every quarter of every model stays here. Open a quarter to correct dates, change the analyst, add a note or see its change log.',
    }[view]);
    setText($('today-label'), `${dayFull(derived.today)} · Hong Kong`);
    const access = $('access-button');
    paint(access, canEdit() ? `<span class="access-prefix">Editing as </span>${escape(me)}` : 'Unlock editing');
    access.classList.toggle('unlocked', canEdit());
    access.title = canEdit() ? 'Change your name or lock this browser' : 'Enter the team key to assign and update';
    renderStatus();
    renderNotice();
    const parts = [`Calendar reviewed ${dayFull(dataset.asOf)}.`];
    if (savedFrom === 'backup') parts.push(backupAt ? `Showing the daily snapshot of ${instant(backupAt)} HKT.` : 'Live updates could not be loaded.');
    else if (saved.updatedAt) parts.push(`Last change ${instant(saved.updatedAt)} HKT${saved.updatedBy ? ` by ${saved.updatedBy}` : ''} (revision ${saved.rev}).`);
    else parts.push('No updates have been logged yet.');
    if (savedFrom === 'public') parts.push('View only: a recent change can take a few minutes to appear.');
    setText($('freshness'), parts.join(' '));
    $('history-link').href = store.historyUrl;
  }

  function renderStatus() {
    const status = $('save-status');
    let text = '';
    let tone = '';
    if (saveError && !saving) { text = 'Not saved'; tone = 'failed'; }
    else if (saving || queue.length) { text = 'Saving…'; tone = 'busy'; }
    else if (lastSavedAt) { text = `Saved ${clock(lastSavedAt)}`; tone = 'ok'; }
    status.className = `save-status ${tone}`.trim();
    setText(status, text);
  }

  function renderNotice() {
    const notes = [];
    const retry = '<div class="notice-actions"><button type="button" class="secondary-action" data-reload-saved>Try again</button></div>';
    if (saveError && !saving) {
      const count = plural(queue.length, 'change is', 'changes are');
      notes.push(`<p><strong>${escape(count)} not saved yet.</strong> ${escape(saveError.message)}</p><div class="notice-actions"><button type="button" class="secondary-action" data-retry-save>Try again</button><button type="button" class="text-button" data-discard>Discard unsaved changes</button></div>`);
    }
    if (keyNotice && !token) notes.push(`<p>${escape(keyNotice)}</p><div class="notice-actions"><button type="button" class="secondary-action" data-unlock>Unlock editing</button></div>`);
    if (loadError && savedFrom === 'backup') notes.push(`<p><strong>Live updates could not be loaded.</strong> ${escape(loadError.message || '')} ${backupAt ? `This is the daily snapshot of ${escape(instant(backupAt))} HKT, so recent changes may be missing.` : ''} Editing is paused.</p>${retry}`);
    else if (loadError && !loaded) notes.push(`<p><strong>Saved updates could not be loaded.</strong> ${escape(loadError.message || '')} The board below only shows the earnings calendar.</p>${retry}`);
    else if (loadError && token && savedFrom !== 'api') notes.push(`<p><strong>Editing is paused.</strong> ${escape(loadError.message || '')}</p>${retry}`);
    if (derived.problems.length) notes.push(`<p><strong>${escape(plural(derived.problems.length, 'earnings event needs', 'earnings events need'))} a look in the calendar:</strong> ${escape(derived.problems.map(problem => problem.message).join(' '))} The daily calendar update fixes this.</p>`);
    $('notice').hidden = notes.length === 0;
    paint($('notice'), notes.join(''));
  }

  function renderSidebar() {
    const summaries = Tracker.modelSummaries(derived.models, derived.items);
    const flag = model => {
      // One status per model: a dot in the colour of its step.
      const title = { needs: 'Needs update', progress: 'Update in progress', done: 'Done, ready to publish' }[model.stage];
      if (title) return `<span class="model-flag stage-${model.stage}" role="img" title="${escape(`${title} · ${model.current.periodLabel}`)}" aria-label="${escape(title)}"></span>`;
      return '';
    };
    const row = model => `<button type="button" class="${model.group === 'coverage' ? 'coverage-company' : 'universe-company'} model-row" data-open-model="${escape(model.id)}"><span class="ticker">${escape(model.ticker)}</span><span class="company-name">${escape(model.name)}</span>${flag(model)}${model.group === 'coverage' ? '<span class="coverage-star" aria-label="Coverage">★</span>' : ''}</button>`;
    const coverage = summaries.filter(model => model.group === 'coverage');
    const others = summaries.filter(model => model.group === 'others');
    setText($('coverage-count'), String(coverage.length));
    setText($('others-count'), String(others.length));
    setText($('model-count'), String(summaries.length));
    paint($('coverage-list'), coverage.map(row).join(''));
    paint($('others-list'), others.map(row).join(''));
  }

  // The analyst button of a card or plan row. It opens the one shared list of names.
  function assignControl(item, options = {}) {
    const verb = options.plan ? 'Plan' : 'Assign';
    const prompt = options.plan ? 'Plan analyst…' : item.doneAt || item.publishedAt ? 'Who updated…' : 'Assign to…';
    const subject = `${item.ticker} ${item.periodLabel}`;
    if (!canEdit()) {
      return item.analyst
        ? `<span class="assigned-name">${escape(item.analyst)}</span>`
        : `<button type="button" class="assign-button locked" data-unlock aria-label="${escape(`${verb} ${subject} (unlock editing first)`)}"><span class="assign-text">${prompt}</span></button>`;
    }
    const finished = Boolean(item.doneAt || item.publishedAt);
    const label = item.analyst ? `${subject}: ${item.analyst}. Change analyst` : finished ? `Who updated ${subject}` : `${verb} ${subject}`;
    const since = item.analyst && item.assignedAt ? ` title="Assigned ${escape(dayFull(item.assignedAt))}"` : '';
    return `<button type="button" class="assign-button ${item.analyst ? 'assigned' : ''}" data-assign="${escape(item.key)}" aria-haspopup="menu" aria-expanded="false" aria-label="${escape(label)}"${since}><span class="assign-text">${escape(item.analyst || prompt)}</span><span class="caret" aria-hidden="true">▾</span></button>`;
  }

  // After ‹ or ›, the focus goes to the same arrow on the moved card. If a filter hides the
  // card now, it goes to Undo, never to another card's buttons: pressing again must not move
  // a card that was not chosen.
  function focusMoved(key, list, attribute) {
    const column = document.querySelector(`[data-list="${list}"]`);
    const holder = column ? [...column.querySelectorAll('[data-key]')].find(element => element.dataset.key === key) : null;
    const target = holder ? holder.querySelector(`[${attribute}]`) || holder.querySelector('.card-title') : document.querySelector('#toast:not([hidden]) .toast-undo');
    if (target) target.focus({ preventScroll: true });
    else if (document.activeElement && document.activeElement.closest && document.activeElement.closest('[data-key]')) document.activeElement.blur();
  }

  // ‹ and › at the top right of a card: one step back or forward without opening it.
  // Back puts right a click made by mistake; each move can be undone from its message too.
  function stepButtons(item) {
    if (!canEdit()) return '';
    let back = null;
    if (item.stage === 'progress') back = 'needs';
    else if (item.stage === 'done') back = item.analyst ? 'progress' : 'needs';
    else if (item.stage === 'published' && item.doneAt) back = 'done';
    const forward = { needs: 'progress', progress: 'done', done: 'published' }[item.stage] || null;
    const backLabel = back && { needs: item.stage === 'done' ? 'Not done yet: back to Needs update' : 'Back to Needs update (removes the analyst)', progress: 'Not done yet: back to In progress', done: 'Not published yet: back to Done' }[back];
    const forwardLabel = forward && { progress: 'Start: choose the analyst', done: 'Mark done', published: 'Mark published' }[forward];
    const subject = `${item.ticker} ${item.periodLabel}`;
    const button = (direction, to, label, glyph) => (to
      ? `<button type="button" class="step-arrow step-${direction}" data-step-${direction}="${escape(item.key)}" data-to="${to}"${to === 'progress' ? ' aria-haspopup="menu" aria-expanded="false"' : ''} title="${escape(label)}" aria-label="${escape(`${subject}: ${label}`)}"><span aria-hidden="true">${glyph}</span></button>`
      : `<button type="button" class="step-arrow step-${direction}" disabled aria-hidden="true" tabindex="-1"><span>${glyph}</span></button>`);
    return `<span class="card-steps">${button('back', back, backLabel, '‹')}${button('forward', forward, forwardLabel, '›')}</span>`;
  }

  function card(item) {
    const wait = item.waitingDays === null ? '' : `<span class="wait-pill ${item.stage !== 'done' && item.waitingDays >= LONG_WAIT_DAYS ? 'long' : ''}" title="${item.stage === 'done' ? 'Days since it was marked done' : 'Days since the company reported'}">${escape(days(item.waitingDays))}</span>`;
    const reported = item.earningsDate ? `Reported ${dayShort(item.earningsDate)}` : 'Earnings date not recorded';
    let meta = '';
    let actions = '';
    if (item.stage === 'needs') {
      meta = `<span>${escape(reported)}</span>${wait}`;
      actions = assignControl(item);
    } else if (item.stage === 'progress') {
      meta = `<span>${escape(reported)}</span>${wait}`;
      actions = `${assignControl(item)}<button type="button" class="primary-action" data-done="${escape(item.key)}">Mark done</button>`;
    } else {
      // Finished: the analyst's name is a control, so a wrong name can be corrected in place.
      const who = item.analyst || canEdit() ? assignControl(item) : '';
      if (item.stage === 'done') {
        meta = `<span>${escape(`done ${dayShort(item.doneAt)}`)}</span>${wait}`;
        actions = `${who}<button type="button" class="primary-action" data-publish="${escape(item.key)}">Mark published</button>`;
      } else {
        meta = `<span>${escape(`published ${dayShort(item.publishedAt)}`)}</span>`;
        actions = who;
      }
    }
    return `<article class="model-card stage-${item.stage}" data-key="${escape(item.key)}">
      <div class="card-top"><button type="button" class="card-title" data-open-item="${escape(item.key)}" title="Open details and change log"><span class="card-ticker">${escape(item.ticker)}</span><span class="card-name">${escape(item.modelName)}</span></button><span class="card-marks">${groupMark(item)}${stepButtons(item)}</span></div>
      <div class="card-quarter">${escape(item.periodLabel)}${item.note ? `<span class="note-mark" title="${escape(item.note)}">note</span>` : ''}</div>
      <div class="card-meta">${meta}</div>
      ${earlierLine(item)}
      ${actions ? `<div class="card-actions">${actions}</div>` : ''}
    </article>`;
  }

  // The model's earlier unfinished work, rolled into this quarter's update.
  function earlierText(item) {
    const earlier = item.earlier;
    if (!earlier) return '';
    if (item.carriedFrom === earlier.key) return `Carried over from ${earlier.periodLabel}`;
    if (earlier.baseStage === 'done') return `${earlier.periodLabel} ${joined(`done ${dayShort(earlier.doneAt)}`, earlier.analyst)}, not published`;
    return `${earlier.periodLabel} was in progress${earlier.analyst ? ` with ${earlier.analyst}` : ''}`;
  }
  function earlierLine(item) {
    const text = earlierText(item);
    if (!text) return '';
    const title = item.carriedFrom ? 'Newer results came out while this update was in progress: it now includes them' : `Newer results came out before it was published: the ${item.periodLabel} update includes them`;
    return `<button type="button" class="card-earlier" data-open-item="${escape(item.earlier.key)}" title="${escape(title)}">${escape(text)}</button>`;
  }

  function renderBoard(filter) {
    // One card per model: its latest reported quarter.
    const items = Tracker.currentItems(derived.items).filter(item => item.tracked && matches(item, filter));
    const columns = [
      { stage: 'needs', title: 'Needs update', hint: 'Latest results not in the model yet · longest wait first', empty: 'No model is waiting for an update.', items: Tracker.itemsInStage(items, 'needs') },
      { stage: 'progress', title: 'In progress', hint: 'Being updated with the latest results', empty: 'No update is in progress.', items: Tracker.itemsInStage(items, 'progress') },
      { stage: 'done', title: 'Done · to publish', hint: 'Has the latest results, ready to publish', empty: 'No model is waiting to be published.', items: Tracker.itemsInStage(items, 'done') },
      { stage: 'published', title: 'Published', hint: 'Clients have the latest results', empty: 'No model is published with the latest results.', items: Tracker.itemsInStage(items, 'published') },
    ];
    const waiting = !loaded && !loadError;
    paint($('board-panel'), columns.map(column => `<section class="board-column stage-${column.stage}" aria-labelledby="column-${column.stage}">
      <header class="column-head"><h3 id="column-${column.stage}"><i class="legend-dot" aria-hidden="true"></i>${escape(column.title)}</h3><span class="count-pill">${waiting ? '' : column.items.length}</span></header>
      <p class="column-hint">${escape(column.hint)}</p>
      <div class="card-list" data-list="${column.stage}">${waiting ? '<p class="column-empty">Loading…</p>' : column.items.length ? column.items.map(card).join('') : `<p class="column-empty">${escape(column.empty)}</p>`}</div>
    </section>`).join(''));
    const [needs, progress, done] = columns.map(column => column.items.length);
    const oldest = columns[0].items[0];
    setText($('results-count'), waiting ? '' : `${plural(needs, 'model needs', 'models need')} update · ${progress} in progress · ${done} to publish${oldest && oldest.waitingDays !== null ? ` · longest wait ${oldest.ticker} ${days(oldest.waitingDays)}` : ''}`);
  }

  // ---- lag: the quarter clients can download, and how long it has trailed the results ----
  const LAG_STATUS = { needs: 'Needs update', progress: 'In progress', done: 'Done · to publish' };
  const monthStart = day => `${day.slice(0, 7)}-01`;
  const nextMonth = day => { const next = date(day); next.setUTCMonth(next.getUTCMonth() + 1, 1); return next.toISOString().slice(0, 10); };
  const monthTick = day => date(day).toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' }) + (day.slice(5, 7) === '01' ? ` ${day.slice(0, 4)}` : '');

  // What became of one quarter reported after the published one.
  function lagNote(entry) {
    const item = entry.item;
    if (!item) return 'Not on the tracker';
    if (item.stage === 'covered') {
      const rolled = `rolled into the ${item.coveredByLabel} update`;
      if (item.baseStage === 'done') return `${joined(item.analyst ? `Done by ${item.analyst}` : 'Done', dayShort(item.doneAt))}, not published; ${rolled}`;
      if (item.baseStage === 'progress') return `Was in progress${item.analyst ? ` with ${item.analyst}` : ''}; ${rolled}`;
      const by = itemByKey(item.coveredBy);
      return `Its results ${by && (by.stage === 'done' || by.stage === 'published') ? 'are in' : 'go into'} the ${item.coveredByLabel} update`;
    }
    if (item.stage === 'done') return `${joined(item.analyst ? `Done by ${item.analyst}` : 'Done', dayShort(item.doneAt))}, not published yet`;
    if (item.stage === 'progress') return `In progress with ${item.analyst}`;
    return 'Needs update, nobody assigned';
  }
  const nextResults = summary => {
    const next = summary.next;
    if (!next) return '';
    const when = next.earningsDate ? dayShort(next.earningsDate) : next.approxDate ? `around ${monthYear(next.approxDate)}` : 'date not announced';
    return `<small>Next results ${escape(when)} · ${escape(next.periodLabel)}</small>`;
  };

  function lagBar(summary, at, grid) {
    const text = html => `<div class="lag-plot lag-text">${html}</div>`;
    if (summary.status === 'current') return text('<span class="lag-ok"><span aria-hidden="true">✓</span> Up to date</span>');
    if (summary.status === 'unpublished') return text(`<span class="lag-none">No published model recorded${canEdit() ? ` · <button type="button" class="row-link" data-open-model="${escape(summary.id)}">add it</button>` : ''}</span>`);
    const dated = summary.behind.filter(entry => entry.earningsDate);
    if (!dated.length) return text('<span class="lag-none">Behind; the report dates are not recorded</span>');
    const today = derived.today;
    const undated = summary.behind.filter(entry => !entry.earningsDate).map(entry => entry.periodLabel);
    let floor = dated[0].earningsDate;
    const segments = dated.map((entry, index) => {
      const from = entry.earningsDate > floor ? entry.earningsDate : floor;
      floor = from;
      const following = index + 1 < dated.length ? dated[index + 1].earningsDate : today;
      const to = following > from ? following : from;
      const away = Tracker.daysBetween(from, today);
      const title = `${summary.ticker} ${entry.periodLabel}`;
      const body = [`Reported ${dayFull(entry.earningsDate)} · ${away === 0 ? 'today' : `${days(away)} ago`}`, lagNote(entry)];
      if (index === 0 && undated.length) body.push(`Also missing: ${undated.join(', ')} (report date not recorded)`);
      const open = entry.item ? `data-open-item="${escape(entry.item.key)}"` : `data-open-model="${escape(summary.id)}"`;
      const point = to === from ? ' lag-point' : '';
      return `<button type="button" class="lag-seg${point}" ${open} data-x="${at(from).toFixed(2)}" data-w="${Math.max(0, at(to) - at(from)).toFixed(2)}" data-tip-title="${escape(title)}" data-tip-body="${escape(body.join('\n'))}" aria-label="${escape(`${title}: ${body.join('. ')}`)}"></button>`;
    });
    return `<div class="lag-plot">${grid}<div class="lag-track status-${summary.status}">${segments.join('')}</div></div>`;
  }

  function renderLag(filter) {
    const keep = model => (filter.group === 'all' || model.group === filter.group)
      && (!filter.query || `${model.ticker} ${model.id} ${model.name}`.toLowerCase().includes(filter.query));
    const all = Tracker.lagSummaries(derived.models, derived.items, derived.today).filter(keep);
    // Models being built have never been published: no lag to show, only their progress.
    const rows = all.filter(summary => summary.group === 'coverage' || summary.status !== 'unpublished').sort(Tracker.compareLag);
    const building = all.filter(summary => summary.group !== 'coverage' && summary.status === 'unpublished');
    const today = derived.today;
    const starts = rows.filter(summary => summary.since).map(summary => summary.since);
    const start = monthStart([Tracker.addDays(today, -75), ...starts].sort()[0]);
    const span = Math.max(1, Tracker.daysBetween(start, today));
    const at = day => Math.min(100, Math.max(0, (Tracker.daysBetween(start, day) / span) * 100));
    const ticks = [];
    for (let month = start; month <= today; month = nextMonth(month)) ticks.push(month);
    const grid = ticks.map(month => `<i class="lag-grid" aria-hidden="true" data-x="${at(month).toFixed(2)}"></i>`).join('');
    const waiting = !loaded && !loadError;

    const row = summary => {
      const published = summary.published;
      const sees = published
        ? `<button type="button" class="row-link" data-open-item="${escape(published.key)}">${escape(published.periodLabel)}</button><small>published ${escape(dayShort(published.publishedAt))}</small>`
        : '<span class="blank">—</span>';
      let behind = '<span class="blank">—</span>';
      if (summary.status === 'current') behind = '<span class="blank">None</span>';
      else if (summary.behindCount) behind = `<b>${escape(plural(summary.behindCount, 'quarter', 'quarters'))}</b>${summary.lagDays === null ? '' : `<small>${escape(summary.lagDays === 0 ? 'since today' : `${summary.sinceExact ? '' : 'at least '}${days(summary.lagDays)}`)}</small>`}`;
      let step = '';
      if (summary.newest) {
        const newest = summary.newest;
        const who = newest.item && newest.item.analyst ? ` · ${newest.item.analyst}` : '';
        step = `<span class="stage-tag stage-${summary.status}">${escape(LAG_STATUS[summary.status])}</span> <span class="lag-step">${escape(`${newest.periodLabel}${who}`)}</span>`;
      }
      return `<tr data-key="${escape(summary.id)}" class="lag-row lag-${summary.status}">
        <th scope="row"><button type="button" class="row-title" data-open-model="${escape(summary.id)}"><b>${escape(summary.ticker)}</b> ${escape(summary.name)}</button></th>
        <td class="lag-sees">${sees}</td>
        <td class="lag-bar">${lagBar(summary, at, grid)}</td>
        <td class="lag-behind">${behind}</td>
        <td class="lag-next">${step}${nextResults(summary)}</td></tr>`;
    };
    const legend = `<div class="lag-legend" aria-hidden="true"><span><i class="swatch status-needs"></i>Needs update</span><span><i class="swatch status-progress"></i>In progress</span><span><i class="swatch status-done"></i>Done · to publish</span><span class="legend-note">Colour: the newest quarter's step. A break: the next quarter reported.</span></div>`;
    const chart = rows.length ? `${legend}<div class="table-scroll"><table class="data-table lag-table"><caption class="sr-only">For each model: the latest published quarter, and how many quarters and days the published model trails the results</caption>
      <thead><tr><th scope="col">Model</th><th scope="col">Clients see</th><th scope="col" class="lag-axis-head"><span class="sr-only">Time since newer results</span><div class="lag-axis" aria-hidden="true">${ticks.map(month => `<span class="lag-tick" data-x="${at(month).toFixed(2)}">${escape(monthTick(month))}</span>`).join('')}<span class="lag-today">Today</span></div></th><th scope="col">Behind</th><th scope="col">Next step</th></tr></thead>
      <tbody data-list="lag">${waiting ? '<tr><td colspan="5" class="column-empty">Loading…</td></tr>' : rows.map(row).join('')}</tbody></table></div>` : '<p class="empty">No models match these filters.</p>';

    const latestWork = summary => {
      const own = derived.items.filter(item => item.model === summary.id && (item.stage === 'done' || item.stage === 'published')).sort((a, b) => Tracker.comparePeriods(b.period, a.period));
      const last = own[0];
      return last ? `${escape(last.periodLabel)}<small>${escape(joined(last.analyst, `done ${dayShort(last.doneAt)}`))}</small>` : '<span class="blank">None yet</span>';
    };
    const openWork = summary => {
      const open = derived.items.filter(item => item.model === summary.id && ['needs', 'progress', 'done'].includes(item.stage)).sort((a, b) => Tracker.comparePeriods(a.period, b.period));
      return open.length ? `<span class="chip-row">${open.map(itemChip).join('')}</span>` : '<span class="blank">Nothing open</span>';
    };
    const others = building.length && !waiting ? `<section class="lag-building"><div class="section-heading"><h3>Others · being built</h3><span class="count-pill">${building.length}</span></div>
      <p class="table-note">Not published to clients yet, so there is no lag to show. Once a quarter is marked published, the model moves into the chart above.</p>
      <div class="table-scroll"><table class="data-table building-table"><caption class="sr-only">Models being built: latest update and open work</caption>
      <thead><tr><th scope="col">Model</th><th scope="col">Latest update</th><th scope="col">Open work</th><th scope="col">Next results</th></tr></thead>
      <tbody data-list="building">${building.map(summary => `<tr data-key="${escape(summary.id)}"><th scope="row"><button type="button" class="row-title" data-open-model="${escape(summary.id)}"><b>${escape(summary.ticker)}</b> ${escape(summary.name)}</button></th><td>${latestWork(summary)}</td><td>${openWork(summary)}</td><td class="lag-next">${nextResults(summary) || '<span class="blank">—</span>'}</td></tr>`).join('')}</tbody></table></div></section>` : '';

    paint($('lag-panel'), `<div class="lag-chart">${chart}</div>${others}`);
    placeMarks($('lag-panel'));
    fitTicks($('lag-panel'));
    const behind = rows.filter(summary => summary.behindCount);
    const ready = behind.filter(summary => summary.status === 'done').length;
    const worst = behind.find(summary => summary.lagDays !== null);
    setText($('results-count'), waiting ? '' : `${behind.length} of ${plural(rows.length, 'model', 'models')} behind · ${ready} ready to publish${worst ? ` · longest ${worst.ticker} ${worst.lagDays === 0 ? 'since today' : days(worst.lagDays)}` : ''}`);
  }

  // Bar and tick positions come from data attributes: the page allows no inline styles.
  function placeMarks(root) {
    for (const mark of root.querySelectorAll('[data-x]')) {
      mark.style.left = `${mark.dataset.x}%`;
      if (mark.dataset.w === undefined) continue;
      mark.style.left = `min(${mark.dataset.x}%, calc(100% - 4px))`; // a segment is at least 4px wide
      // A 2px gap separates one quarter from the next; the last runs to today.
      mark.style.width = mark.nextElementSibling ? `calc(${mark.dataset.w}% - 2px)` : `${mark.dataset.w}%`;
    }
  }

  // Month labels that would run into the previous one or into "Today" are left out.
  function fitTicks(root) {
    const axis = root.querySelector('.lag-axis');
    if (!axis || !axis.getClientRects().length) return;
    const end = axis.querySelector('.lag-today').getBoundingClientRect().left - 6;
    let last = -Infinity;
    for (const tick of axis.querySelectorAll('.lag-tick')) {
      tick.hidden = false;
      const box = tick.getBoundingClientRect();
      tick.hidden = box.left < last + 6 || box.right > end;
      if (!tick.hidden) last = box.right;
    }
  }

  // One tooltip for every bar segment, on hover and on keyboard focus.
  function showTip(target) {
    const tip = $('chart-tip');
    const title = document.createElement('strong');
    title.textContent = target.dataset.tipTitle;
    const body = document.createElement('span');
    body.textContent = target.dataset.tipBody;
    tip.replaceChildren(title, body);
    tip.hidden = false;
    const box = target.getBoundingClientRect();
    const left = Math.max(8, Math.min(box.left + box.width / 2 - tip.offsetWidth / 2, window.innerWidth - tip.offsetWidth - 8));
    const above = box.top - tip.offsetHeight - 8;
    tip.style.left = `${Math.round(left)}px`;
    tip.style.top = `${Math.round(above >= 8 ? above : box.bottom + 8)}px`;
  }
  function hideTip() { $('chart-tip').hidden = true; }

  const itemChip = item => `<button type="button" class="item-chip stage-${item.stage}" data-open-item="${escape(item.key)}" title="${escape(`${item.modelName} ${item.periodLabel}`)}">${escape(item.ticker)} <span>${escape(item.periodLabel)}</span></button>`;
  const chipCell = list => `<td><span class="cell-count ${list.length ? '' : 'zero'}">${list.length}</span>${list.length ? `<span class="chip-row">${list.map(itemChip).join('')}</span>` : ''}</td>`;

  function renderPlan(filter) {
    const all = derived.items.filter(item => item.tracked && matches(item, filter, { ignoreAnalyst: true }));
    let rows = Tracker.workload(all, config.analysts, derived.today);
    if (filter.analyst !== 'all' && filter.analyst !== UNASSIGNED) rows = rows.filter(row => row.analyst === filter.analyst);
    if (filter.analyst === UNASSIGNED) rows = [];
    const open = Tracker.itemsInStage(all, 'needs');
    const unplanned = Tracker.itemsInStage(all, 'upcoming').filter(item => !item.analyst);
    const workload = `<section class="plan-section"><div class="section-heading"><h3>Workload</h3><span class="count-pill">now and next</span></div>
      <div class="table-scroll"><table class="data-table workload-table"><caption class="sr-only">Open and planned model updates for each analyst</caption>
      <thead><tr><th scope="col">Analyst</th><th scope="col">In progress</th><th scope="col">Planned · upcoming</th><th scope="col">Done · to publish</th><th scope="col">Published · last ${Tracker.PUBLISHED_WINDOW_DAYS} days</th></tr></thead>
      <tbody>${rows.map(row => `<tr><th scope="row">${escape(row.analyst)}</th>${chipCell(row.progress)}${chipCell(row.planned)}${chipCell(row.done)}${chipCell(row.published)}</tr>`).join('')}
      ${filter.analyst === 'all' || filter.analyst === UNASSIGNED ? `<tr class="unassigned-row"><th scope="row">Not assigned</th>${chipCell(open)}${chipCell(unplanned)}<td></td><td></td></tr>` : ''}</tbody></table></div>
      <p class="table-note">The “Not assigned” row counts reported quarters still waiting for an analyst and upcoming quarters nobody has planned yet.</p></section>`;

    const upcoming = Tracker.itemsInStage(derived.items.filter(item => item.tracked && matches(item, filter)), 'upcoming');
    const when = item => {
      if (item.earningsDate) {
        const away = Tracker.daysBetween(derived.today, item.earningsDate);
        return `${escape(dayFull(item.earningsDate))}<small>${escape(away <= 0 ? 'Results due' : `in ${days(away)}`)}</small>`;
      }
      return `Date not announced${item.approxDate ? `<small title="A rough guide from the previous quarter's date. The calendar replaces it when a date is published.">around ${escape(monthYear(item.approxDate))}</small>` : ''}`;
    };
    const upcomingTable = `<section class="plan-section"><div class="section-heading"><h3>Upcoming earnings</h3><span class="count-pill">${upcoming.length}</span></div>
      ${upcoming.length ? `<div class="table-scroll"><table class="data-table plan-table"><caption class="sr-only">Upcoming earnings of tracked models, soonest first</caption>
      <thead><tr><th scope="col">Earnings date (HKT)</th><th scope="col">Model</th><th scope="col">Quarter</th><th scope="col">Date status</th><th scope="col">Planned analyst</th></tr></thead>
      <tbody data-list="upcoming">${upcoming.map(item => `<tr class="${item.dateStatus === 'confirmed' ? 'confirmed-row' : 'unconfirmed-row'}" data-key="${escape(item.key)}">
        <td class="plan-when">${when(item)}</td>
        <td class="plan-model"><button type="button" class="row-title" data-open-model="${escape(item.model)}"><b>${escape(item.ticker)}</b> ${escape(item.modelName)}</button> ${groupMark(item)}</td>
        <td class="plan-quarter"><button type="button" class="row-link" data-open-item="${escape(item.key)}">${escape(item.periodLabel)}</button></td>
        <td class="plan-status"><span class="badge ${escape(item.dateStatus)}">${escape(DATE_STATUS[item.dateStatus] || item.dateStatus)}</span></td>
        <td class="plan-assign">${assignControl(item, { plan: true })}</td></tr>`).join('')}</tbody></table></div>` : '<p class="empty">No upcoming earnings match these filters.</p>'}</section>`;
    paint($('plan-panel'), workload + upcomingTable);
    const planned = upcoming.filter(item => item.analyst).length;
    setText($('results-count'), `${plural(upcoming.length, 'upcoming quarter', 'upcoming quarters')} · ${planned} planned · ${upcoming.length - planned} open`);
  }

  const cellDay = value => (value ? escape(dayFull(value)) : '<span class="blank">—</span>');

  function renderHistory(filter) {
    const items = derived.items.filter(item => item.stage !== 'upcoming' && matches(item, filter));
    const order = new Map(derived.models.map((model, index) => [model.id, index]));
    const groups = new Map();
    for (const item of items) {
      if (!groups.has(item.model)) groups.set(item.model, []);
      groups.get(item.model).push(item);
    }
    const sorted = [...groups.entries()].sort((a, b) => (order.has(a[0]) ? order.get(a[0]) : 999) - (order.has(b[0]) ? order.get(b[0]) : 999) || a[0].localeCompare(b[0]));
    const body = sorted.map(([id, list]) => {
      const first = list[0];
      list.sort((a, b) => Tracker.comparePeriods(b.period, a.period));
      return `<tr class="model-group"><th colspan="8" scope="colgroup"><button type="button" class="row-title" data-open-model="${escape(id)}"><b>${escape(first.ticker)}</b> ${escape(first.modelName)}</button> ${groupMark(first)}</th></tr>${list.map(item => `<tr data-key="${escape(item.key)}">
        <td><button type="button" class="row-link" data-open-item="${escape(item.key)}">${escape(item.periodLabel)}</button></td>
        <td>${stageTag(item)}</td>
        <td>${item.analyst ? escape(item.analyst) : '<span class="blank">—</span>'}</td>
        <td>${cellDay(item.earningsDate)}</td><td>${cellDay(item.assignedAt)}</td><td>${cellDay(item.doneAt)}</td><td>${cellDay(item.publishedAt)}</td>
        <td class="note-cell">${escape(item.note)}</td></tr>`).join('')}`;
    }).join('');
    paint($('history-panel'), items.length ? `<div class="table-scroll"><table class="data-table history-table"><caption class="sr-only">Every reported quarter of every model: who updated it and when</caption>
      <thead><tr><th scope="col">Quarter</th><th scope="col">Status</th><th scope="col">Analyst</th><th scope="col">Reported</th><th scope="col">Assigned</th><th scope="col">Done</th><th scope="col">Published</th><th scope="col">Note</th></tr></thead>
      <tbody data-list="history">${body}</tbody></table></div>` : '<p class="empty">No quarters match these filters.</p>');
    const published = items.filter(item => item.stage === 'published').length;
    setText($('results-count'), `${plural(items.length, 'quarter', 'quarters')} · ${sorted.length} ${sorted.length === 1 ? 'model' : 'models'} · ${published} published`);
  }

  // ---- the list of names behind every "Assign to…" button ----
  function analystLoad() {
    const load = new Map();
    for (const item of derived.items) {
      if (!item.tracked || !item.analyst) continue;
      const own = load.get(item.analyst) || { progress: 0, planned: 0 };
      if (item.stage === 'progress') own.progress += 1;
      if (item.stage === 'upcoming') own.planned += 1;
      load.set(item.analyst, own);
    }
    return load;
  }
  function placeMenu(trigger) {
    const menu = $('assign-menu');
    const sheet = window.matchMedia('(max-width: 560px)').matches; // phones: a sheet along the bottom edge
    menu.classList.toggle('sheet', sheet);
    menu.style.left = '';
    menu.style.top = '';
    if (sheet) return;
    const box = trigger.getBoundingClientRect();
    const left = Math.max(8, Math.min(box.left, window.innerWidth - menu.offsetWidth - 8));
    const below = box.bottom + 4;
    const top = below + menu.offsetHeight <= window.innerHeight - 8 ? below : Math.max(8, box.top - menu.offsetHeight - 4);
    menu.style.left = `${Math.round(left)}px`;
    menu.style.top = `${Math.round(top)}px`;
  }
  function openAssignMenu(trigger) {
    const item = itemByKey(trigger.dataset.assign || trigger.dataset.stepForward);
    if (!item) return;
    const menu = $('assign-menu');
    const load = analystLoad();
    const hint = name => {
      const own = load.get(name);
      return own ? [own.progress ? `${own.progress} in progress` : '', own.planned ? `${own.planned} planned` : ''].filter(Boolean).join(' · ') : '';
    };
    const finished = Boolean(item.doneAt || item.publishedAt);
    const title = `${item.stage === 'upcoming' ? 'Plan' : finished ? 'Who updated' : 'Assign'} ${item.ticker} ${item.periodLabel}`;
    menu.setAttribute('aria-label', title);
    menu.innerHTML = `<p class="menu-title" aria-hidden="true">${escape(title)}</p>
      ${roster(item.analyst).map(name => `<button type="button" role="menuitemradio" aria-checked="${name === item.analyst}" data-assign-to="${escape(name)}"><span class="menu-name">${escape(name)}</span><span class="menu-load">${escape(hint(name))}</span></button>`).join('')}
      ${item.analyst && !finished ? '<button type="button" role="menuitem" class="menu-remove" data-assign-to="">Remove analyst</button>' : ''}`;
    menuState = { key: item.key, memo: focusMemo(trigger), anchor: trigger, fromArrow: 'stepForward' in trigger.dataset };
    menu.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    placeMenu(trigger);
    (menu.querySelector('[aria-checked="true"]') || menu.querySelector('button')).focus({ preventScroll: true });
  }
  function closeAssignMenu(returnFocus) {
    const state = menuState;
    if (!state) return null;
    menuState = null;
    $('assign-menu').hidden = true;
    for (const trigger of document.querySelectorAll('[data-assign][aria-expanded="true"], [data-step-forward][aria-expanded="true"]')) trigger.setAttribute('aria-expanded', 'false');
    if (returnFocus) restoreFocus(state.memo);
    return state;
  }
  function chooseAnalyst(choice) {
    const state = closeAssignMenu(false);
    if (!state) return;
    const analyst = choice.dataset.assignTo || null;
    const item = itemByKey(state.key);
    const moved = item && (item.analyst || null) !== analyst && dispatch({ type: 'assign', key: state.key, analyst });
    // Started with ›: the focus goes with the card, as for every other arrow move.
    if (moved && state.fromArrow) focusMoved(state.key, 'progress', 'data-step-forward');
    else restoreFocus(state.memo);
  }
  function menuKey(event) {
    const buttons = [...$('assign-menu').querySelectorAll('button')];
    const index = buttons.indexOf(document.activeElement);
    const go = to => { event.preventDefault(); buttons[(to + buttons.length) % buttons.length].focus({ preventScroll: true }); };
    if (event.key === 'ArrowDown') go(index + 1);
    else if (event.key === 'ArrowUp') go(index - 1);
    else if (event.key === 'Home') go(0);
    else if (event.key === 'End') go(buttons.length - 1);
    else if (event.key === 'Escape' || event.key === 'Tab') { event.preventDefault(); event.stopPropagation(); closeAssignMenu(true); }
    else if (event.key.length === 1 && /\S/.test(event.key) && !event.ctrlKey && !event.metaKey && !event.altKey) {
      // Typing a letter jumps to the next name that starts with it.
      const letter = event.key.toLowerCase();
      const next = [...buttons.slice(index + 1), ...buttons.slice(0, index + 1)].find(button => button.textContent.trim().toLowerCase().startsWith(letter));
      if (next) { event.preventDefault(); next.focus({ preventScroll: true }); }
    }
  }

  // ---- dialogs ----
  function logLine(entry) {
    const who = escape(entry.by || 'Unknown');
    const names = { analyst: 'analyst', assignedAt: 'assigned date', doneAt: 'done date', publishedAt: 'published date', earningsDate: 'earnings date', note: 'note' };
    const show = value => (value === null || value === '' ? 'empty' : /^\d{4}-\d{2}-\d{2}$/.test(String(value)) ? dayFull(value) : String(value));
    let what;
    switch (entry.action) {
      case 'assign': what = entry.analyst ? `assigned to ${escape(entry.analyst)}` : 'removed the analyst'; break;
      case 'done': what = `marked done${entry.date ? ` (${escape(dayFull(entry.date))})` : ''}`; break;
      case 'publish': what = `marked published${entry.date ? ` (${escape(dayFull(entry.date))})` : ''}`; break;
      case 'reopen': what = `moved back to ${escape(Tracker.STAGE_LABELS[entry.to] || entry.to || 'an earlier step')}`; break;
      case 'skip': what = 'marked as no update needed'; break;
      case 'add': what = 'added this quarter by hand'; break;
      case 'undo': what = 'undid the previous change'; break;
      case 'edit': what = `edited ${Object.entries(entry.changes || {}).map(([field, pair]) => `${escape(names[field] || field)}: ${escape(show(pair[0]))} → ${escape(show(pair[1]))}`).join('; ') || 'details'}`; break;
      default: what = escape(entry.action || 'changed');
    }
    if (entry.carriedFrom) what += ` <span class="blank">(work carried over from ${escape(Tracker.formatPeriod(String(entry.carriedFrom).split(':').pop()))})</span>`;
    return `<li><time datetime="${escape(entry.at || '')}">${escape(instant(entry.at))}</time><span><b>${who}</b> ${what}</span></li>`;
  }

  function renderItemDialog(key, force) {
    const item = itemByKey(key);
    if (!item) { $('item-dialog').close(); return; }
    const editable = canEdit();
    const disabled = editable ? '' : 'disabled';
    const source = safeUrl(item.sourceUrl);
    const names = roster(item.analyst);
    const facts = [];
    if (item.earningsDate) facts.push(`<dt>${item.reported ? 'Reported' : 'Earnings date'}</dt><dd>${escape(dayFull(item.earningsDate))} (HKT)${item.reported || item.manual ? '' : ` · ${escape(DATE_STATUS[item.dateStatus] || '')}`}</dd>`);
    else facts.push(`<dt>Earnings date</dt><dd>Not announced${item.approxDate ? ` · around ${escape(monthYear(item.approxDate))}` : ''}</dd>`);
    if (item.eventTitle) facts.push(`<dt>Calendar event</dt><dd>${escape(item.eventTitle)}${source ? ` · <a href="${escape(source)}" target="_blank" rel="noopener noreferrer">source ↗</a>` : ''}</dd>`);
    if (item.manual) facts.push('<dt>Origin</dt><dd>Added by hand (not from the earnings calendar)</dd>');
    if (item.stage === 'covered') {
      const by = itemByKey(item.coveredBy);
      const finished = by && (by.stage === 'done' || by.stage === 'published');
      facts.push(`<dt>Rolled into</dt><dd>The ${escape(item.coveredByLabel)} update, which ${finished ? 'includes' : 'will include'} these results${item.baseStage === 'done' ? '. This update was not published before the newer results came out' : ''} · <button type="button" class="row-link" data-open-item="${escape(item.coveredBy)}">open it</button></dd>`);
    }
    if (item.earlier) facts.push(`<dt>Earlier work</dt><dd>${escape(earlierText(item))}${item.carriedFrom ? ' (the analyst stays on the model)' : ''} · <button type="button" class="row-link" data-open-item="${escape(item.earlier.key)}">open it</button></dd>`);
    const moves = [];
    const stage = item.baseStage || item.stage; // a covered quarter keeps the steps it was at
    if (editable) {
      if (stage === 'published' && item.doneAt) moves.push(['done', 'Move back to Done']);
      if ((stage === 'published' || stage === 'done' || stage === 'skipped') && item.analyst) moves.push(['progress', 'Move back to In progress']);
      if (['progress', 'done', 'published', 'skipped'].includes(stage)) moves.push(['needs', 'Move back to Needs update']);
    }
    const moveButtons = moves.map(([to, label]) => `<button type="button" class="secondary-action" data-reopen="${escape(to)}">${escape(label)}</button>`).join('');
    const skip = editable && (stage === 'needs' || stage === 'progress') ? '<button type="button" class="secondary-action" data-skip>No update needed</button>' : '';
    paint($('item-detail'), `<p class="dialog-tags">${stageTag(item)}${kindTag(item.group)}</p>
      <h2 id="item-title">${escape(item.modelName)} · ${escape(item.periodLabel)}</h2>
      <dl>${facts.join('')}</dl>
      <form id="item-form" class="stack-form" data-form-key="${escape(item.key)}" novalidate>
        <label>Analyst<select name="analyst" ${disabled}><option value="">Not assigned</option>${names.map(name => `<option value="${escape(name)}" ${name === item.analyst ? 'selected' : ''}>${escape(name)}</option>`).join('')}</select></label>
        <div class="date-row">
          <label>Assigned on<input type="date" name="assignedAt" value="${escape(item.assignedAt || '')}" ${disabled}></label>
          <label>Done on<input type="date" name="doneAt" value="${escape(item.doneAt || '')}" ${disabled}></label>
          <label>Published on<input type="date" name="publishedAt" value="${escape(item.publishedAt || '')}" ${disabled}></label>
        </div>
        ${item.manual ? `<label>Earnings date<input type="date" name="earningsDate" value="${escape(item.earningsDate || '')}" ${disabled}></label>` : ''}
        <label>Note<input type="text" name="note" maxlength="500" value="${escape(item.note)}" placeholder="Optional: what changed, issues found…" ${disabled}></label>
        <div class="form-actions">${editable ? '<button type="submit" class="primary-action">Save changes</button>' : '<button type="button" class="primary-action" data-unlock>Unlock editing</button>'}<span class="form-status" id="item-status" role="status" aria-live="polite"></span></div>
      </form>
      ${moveButtons || skip ? `<div class="move-actions">${moveButtons}${skip}</div>` : ''}
      <h3>Change log</h3>
      ${item.log.length ? `<ol class="change-log">${item.log.slice().reverse().map(logLine).join('')}</ol>` : '<p class="log-empty">No changes yet.</p>'}
      <p><button type="button" class="row-link" data-open-model="${escape(item.model)}">All ${escape(item.ticker)} quarters</button></p>`, force);
  }
  function openItem(key) {
    if (!itemByKey(key)) return;
    openItemKey = key;
    renderItemDialog(key, true);
    if ($('model-dialog').open) $('model-dialog').close();
    if (!$('item-dialog').open) $('item-dialog').showModal();
  }

  function renderModelDialog(id, force) {
    const items = derived.items.filter(item => item.model === id).sort((a, b) => Tracker.comparePeriods(b.period, a.period));
    const model = derived.models.find(entry => entry.id === id);
    const name = model ? model.name : items[0] ? items[0].modelName : id;
    const ticker = model ? model.ticker : items[0] ? items[0].ticker : id;
    const summary = model ? Tracker.modelSummaries([model], derived.items)[0] : null;
    const last = summary && summary.lastUpdated;
    const lag = model ? Tracker.lagSummaries([model], derived.items, derived.today)[0] : null;
    let sees = '';
    if (lag && lag.published) {
      const behind = lag.behindCount ? `${plural(lag.behindCount, 'quarter', 'quarters')} behind the results${lagFor(lag) ? ` ${lagFor(lag)}` : ''}` : 'up to date with the results';
      sees = `<p>Clients see: ${escape(lag.published.periodLabel)}, published ${escape(dayFull(lag.published.publishedAt))}, ${escape(behind)}.</p>`;
    } else if (lag && model.group === 'coverage') {
      sees = `<p>Clients see: no published model is recorded yet.${canEdit() ? ' Add the latest published quarter below.' : ''}</p>`;
    }
    const fiscalYear = Number(derived.today.slice(0, 4));
    const reported = item => (item.reported ? cellDay(item.earningsDate) : item.earningsDate ? `<span class="blank">due ${escape(dayFull(item.earningsDate))}</span>` : '<span class="blank">not announced</span>');
    paint($('model-detail'), `<p class="dialog-tags">${kindTag(model ? model.group : 'former')}</p>
      <h2 id="model-title">${escape(name)} <span class="model-id">${escape(ticker)}</span></h2>
      <p>${last ? `Last updated: ${escape(last.periodLabel)}${last.analyst ? ` by ${escape(last.analyst)}` : ''}, ${last.publishedAt ? `published ${escape(dayFull(last.publishedAt))}` : `done ${escape(dayFull(last.doneAt))}, not yet published`}.` : 'No update has been logged for this model yet.'}</p>
${sees}
      ${summary && summary.current ? `<p>Now: ${stageTag(summary.current)} for ${escape(summary.current.periodLabel)}${summary.current.analyst && summary.current.stage !== 'needs' ? ` · ${escape(summary.current.analyst)}` : ''}</p>` : ''}
      <div class="table-scroll"><table class="data-table model-table"><caption class="sr-only">All quarters of ${escape(name)}</caption>
      <thead><tr><th scope="col">Quarter</th><th scope="col">Status</th><th scope="col">Analyst</th><th scope="col">Reported</th><th scope="col">Done</th><th scope="col">Published</th></tr></thead>
      <tbody data-list="model">${items.map(item => `<tr data-key="${escape(item.key)}"><td><button type="button" class="row-link" data-open-item="${escape(item.key)}">${escape(item.periodLabel)}</button></td><td>${stageTag(item)}</td><td>${item.analyst ? escape(item.analyst) : '<span class="blank">—</span>'}</td><td>${reported(item)}</td><td>${cellDay(item.doneAt)}</td><td>${cellDay(item.publishedAt)}</td></tr>`).join('')}</tbody></table></div>
      ${canEdit() && model ? `<details class="add-quarter"><summary>Add an earlier quarter</summary>
        <p>For history from before this tracker started. Quarters from now on come from the earnings calendar by themselves.</p>
        <form id="add-form" class="stack-form" data-model="${escape(id)}" novalidate><div class="date-row">
          <label>Fiscal year<input type="number" name="fy" min="2000" max="2100" step="1" value="${fiscalYear}" required></label>
          <label>Quarter<select name="q"><option>1</option><option>2</option><option>3</option><option>4</option></select></label>
          <label>Earnings date<input type="date" name="earningsDate"></label></div>
          <div class="form-actions"><button type="submit" class="secondary-action">Add quarter</button><span class="form-status" id="add-status" role="status" aria-live="polite"></span></div></form></details>` : ''}`, force);
  }
  function openModel(id) {
    openModelId = id;
    renderModelDialog(id, true);
    if ($('item-dialog').open) $('item-dialog').close();
    if (!$('model-dialog').open) $('model-dialog').showModal();
  }

  function renderAccess() {
    $('access-locked').hidden = Boolean(token && me);
    $('access-open').hidden = !(token && me);
    const options = `${me ? '' : '<option value="">Choose your name…</option>'}${roster().map(name => `<option value="${escape(name)}" ${name === me ? 'selected' : ''}>${escape(name)}</option>`).join('')}`;
    $('access-name').innerHTML = options;
    $('access-me').innerHTML = options;
    $('access-status').textContent = '';
    $('access-status').classList.remove('failed');
  }
  function openAccess() {
    if (!config) return;
    renderAccess();
    for (const id of ['item-dialog', 'model-dialog', 'help-dialog']) if ($(id).open) $(id).close();
    if (!$('access-dialog').open) $('access-dialog').showModal();
    if (!(token && me)) $('access-key').focus();
  }
  async function unlock(event) {
    event.preventDefault();
    const key = $('access-key').value.trim();
    const name = $('access-name').value;
    const status = $('access-status');
    const fail = message => { status.textContent = message; status.classList.add('failed'); };
    status.classList.remove('failed');
    if (!key) return fail('Paste the team key.');
    if (!name) return fail('Choose your name.');
    status.textContent = 'Checking the key…';
    $('access-submit').disabled = true;
    store.setToken(key);
    try {
      await store.checkKey();
    } catch (error) {
      store.setToken(token);
      $('access-submit').disabled = false;
      return fail(error.message);
    }
    $('access-submit').disabled = false;
    token = key;
    me = name;
    keyNotice = '';
    remember.set(KEYS.token, key);
    remember.set(KEYS.me, name);
    $('access-key').value = '';
    $('access-dialog').close();
    savedTag = null;
    if (queue.length) retrySave();
    else await loadSaved();
    refresh();
    showToast(canEdit() ? `Editing as ${name}` : 'Key accepted, but the saved updates could not be loaded yet.', { error: !canEdit() });
    return undefined;
  }
  function lock() {
    if (saving || queue.length) {
      $('access-dialog').close();
      showToast(saveError ? 'Some changes are not saved yet. Try again or discard them before locking.' : 'Changes are still being saved. Lock this browser in a moment.', { error: true });
      return;
    }
    token = null;
    remember.remove(KEYS.token);
    store.setToken(null);
    savedTag = null;
    $('access-dialog').close();
    refresh();
    showToast('This browser is locked. The page is view-only.');
  }

  // ---- toast with undo ----
  function showToast(message, options = {}) {
    const toast = $('toast');
    clearTimeout(toastTimer);
    toast.className = `toast${options.error ? ' error' : ''}`;
    toast.innerHTML = `<span>${escape(message)}</span>${options.undo ? '<button type="button" class="toast-undo">Undo</button>' : ''}`;
    toast.hidden = false;
    const undo = toast.querySelector('.toast-undo');
    if (undo) undo.addEventListener('click', () => { toast.hidden = true; dispatch(options.undo, { undo: false }); });
    toastTimer = setTimeout(() => { toast.hidden = true; }, options.undo ? 9000 : 5000);
  }

  // ---- events ----
  function setView(next) {
    view = next;
    // The address carries the view: a reload stays on it, and a link to the plan can be shared.
    try { history.replaceState(null, '', next === 'board' ? location.pathname + location.search : `#${next}`); } catch { /* the view still changes */ }
    refresh();
  }

  function submitItem(form) {
    const key = form.dataset.formKey;
    const item = itemByKey(key);
    if (!item) return;
    const values = Object.fromEntries(new FormData(form).entries());
    const fields = {};
    const original = { analyst: item.analyst || '', assignedAt: item.assignedAt || '', doneAt: item.doneAt || '', publishedAt: item.publishedAt || '', note: item.note || '', earningsDate: item.earningsDate || '' };
    // Send only what was changed here, so a teammate's simultaneous edit to another field survives.
    for (const field of Object.keys(original)) {
      if (field in values && String(values[field]).trim() !== original[field]) fields[field] = String(values[field]).trim();
    }
    const status = $('item-status');
    status.classList.remove('failed');
    if (!Object.keys(fields).length) { status.textContent = 'Nothing changed.'; return; }
    const ok = dispatch({ type: 'edit', key, fields }, { onError: error => { status.textContent = error.message; status.classList.add('failed'); } });
    if (ok) $('item-dialog').close();
  }

  function submitAdd(form) {
    const id = form.dataset.model;
    const model = derived.models.find(entry => entry.id === id);
    const values = Object.fromEntries(new FormData(form).entries());
    const status = $('add-status');
    const fail = message => { status.textContent = message; status.classList.add('failed'); };
    status.classList.remove('failed');
    const fiscalYear = Number(values.fy);
    if (!Number.isInteger(fiscalYear) || fiscalYear < 2000 || fiscalYear > 2100) return fail('Enter the fiscal year, for example 2026.');
    const period = `FY${fiscalYear}-Q${values.q}`;
    if (!Tracker.parsePeriod(period)) return fail('Choose the quarter.');
    if (values.earningsDate && !Tracker.isDay(values.earningsDate)) return fail('Enter a valid earnings date.');
    const own = derived.items.filter(item => item.model === id);
    if (own.some(item => item.period === period && !item.placeholder)) return fail(`${Tracker.formatPeriod(period)} is already listed.`);
    const latest = own.filter(item => item.reported).sort((a, b) => Tracker.comparePeriods(b.period, a.period))[0];
    if (latest && Tracker.comparePeriods(period, latest.period) > 0) return fail('Later quarters come from the earnings calendar by themselves.');
    const key = Tracker.recordKey(id, period);
    const ok = dispatch({ type: 'add', key, seed: { model: id, modelName: model.name, period, eventId: null, earningsDate: values.earningsDate || null } }, { onError: error => fail(error.message), undo: false });
    if (ok) openItem(key);
    return undefined;
  }

  function downloadHistory() {
    if (!derived) return;
    const items = derived.items.filter(item => item.stage !== 'upcoming' && matches(item, filters()));
    const url = URL.createObjectURL(new Blob(['﻿' + Tracker.toCSV(items)], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `model-updates-${derived.today}.csv`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function wire() {
    for (const name of VIEWS) $(`view-${name}`).addEventListener('click', () => setView(name));
    window.addEventListener('hashchange', () => {
      const name = location.hash.slice(1);
      if (VIEWS.includes(name) && name !== view) { view = name; refresh(); }
    });
    for (const id of ['filter-group', 'filter-analyst']) $(id).addEventListener('change', refresh);
    $('search').addEventListener('input', refresh);
    $('clear-filters').addEventListener('click', () => { $('search').value = ''; $('filter-group').value = 'all'; $('filter-analyst').value = 'all'; refresh(); });
    $('access-button').addEventListener('click', openAccess);
    for (const id of ['help-button', 'footer-help']) $(id).addEventListener('click', () => $('help-dialog').showModal());
    $('access-form').addEventListener('submit', unlock);
    $('access-lock').addEventListener('click', lock);
    $('access-me').addEventListener('change', () => { me = $('access-me').value || me; remember.set(KEYS.me, me); refresh(); });
    $('download-csv').addEventListener('click', downloadHistory);

    document.addEventListener('click', event => {
      const target = event.target;
      if (target.closest('.close-dialog')) { target.closest('dialog').close(); return; }
      const choice = target.closest('[data-assign-to]');
      if (choice) { chooseAnalyst(choice); return; }
      const assign = target.closest('[data-assign]');
      if (assign) {
        if (menuState && menuState.key === assign.dataset.assign) closeAssignMenu(true);
        else if (canEdit()) openAssignMenu(assign);
        else requestEdit();
        return;
      }
      if (target.closest('[data-unlock]')) { openAccess(); return; }
      // A step button acts once per click: the second click of a double click lands on
      // whatever card moved up under the pointer, so it is ignored.
      const step = target.closest('[data-done], [data-publish], [data-step-back], [data-step-forward]');
      if (step && event.detail > 1) return;
      const done = target.closest('[data-done]');
      if (done) { dispatch({ type: 'done', key: done.dataset.done }); return; }
      const publish = target.closest('[data-publish]');
      if (publish) { dispatch({ type: 'publish', key: publish.dataset.publish }); return; }
      // ‹ and ›: the focus goes with the card to its new column, so pressing again moves the
      // same card on, never the next one.
      const back = target.closest('[data-step-back]');
      if (back) {
        if (!canEdit()) { requestEdit(); return; }
        const key = back.dataset.stepBack;
        if (dispatch({ type: 'reopen', key, to: back.dataset.to })) focusMoved(key, back.dataset.to, 'data-step-back');
        return;
      }
      const forward = target.closest('[data-step-forward]');
      if (forward) {
        if (!canEdit()) { requestEdit(); return; }
        const key = forward.dataset.stepForward;
        const to = forward.dataset.to;
        if (to === 'progress') { // In progress needs an analyst: › opens the list of names
          if (menuState && menuState.key === key) closeAssignMenu(true);
          else openAssignMenu(forward);
          return;
        }
        if (dispatch({ type: to === 'done' ? 'done' : 'publish', key })) focusMoved(key, to, 'data-step-forward');
        return;
      }
      const reopen = target.closest('[data-reopen]');
      if (reopen && openItemKey) { if (dispatch({ type: 'reopen', key: openItemKey, to: reopen.dataset.reopen })) $('item-dialog').close(); return; }
      if (target.closest('[data-skip]') && openItemKey) { if (dispatch({ type: 'skip', key: openItemKey })) $('item-dialog').close(); return; }
      if (target.closest('[data-retry-save]')) { retrySave(); renderStatus(); renderNotice(); return; }
      if (target.closest('[data-discard]')) { discardUnsaved(); return; }
      if (target.closest('[data-reload-saved]')) { loadSaved().then(() => refresh()); return; }
      const item = target.closest('[data-open-item]');
      if (item) { openItem(item.dataset.openItem); return; }
      const model = target.closest('[data-open-model]');
      if (model) openModel(model.dataset.openModel);
    });
    document.addEventListener('submit', event => {
      if (event.target.id === 'item-form') { event.preventDefault(); submitItem(event.target); }
      if (event.target.id === 'add-form') { event.preventDefault(); submitAdd(event.target); }
    });
    document.addEventListener('input', event => {
      const form = event.target.closest('#item-form, #add-form');
      if (form) form.classList.add('dirty');
    });
    $('item-dialog').addEventListener('close', () => { openItemKey = null; });
    $('model-dialog').addEventListener('close', () => { openModelId = null; });
    // A click on the dimmed backdrop closes a dialog, like the × button.
    for (const dialog of document.querySelectorAll('dialog')) {
      dialog.addEventListener('click', event => {
        if (event.target !== dialog) return;
        const box = dialog.getBoundingClientRect();
        const inside = event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom;
        if (!inside) dialog.close();
      });
    }

    // The list of names closes on a click elsewhere or on Escape, and stays with its button
    // while the page scrolls.
    $('assign-menu').addEventListener('keydown', menuKey);
    document.addEventListener('pointerdown', event => {
      if (!menuState || event.target.closest('#assign-menu')) return;
      const trigger = event.target.closest('[data-assign]');
      if (trigger && trigger.dataset.assign === menuState.key) return; // its click closes the list
      const arrow = event.target.closest('[data-step-forward]');
      if (arrow && arrow.dataset.stepForward === menuState.key) return; // the same: a second click keeps it open
      closeAssignMenu(false);
    }, true);
    const followTrigger = () => {
      if (!menuState) return;
      const trigger = menuState.anchor && menuState.anchor.isConnected ? menuState.anchor : document.querySelector(`[data-assign="${CSS.escape(menuState.key)}"]`);
      const box = trigger ? trigger.getBoundingClientRect() : null;
      if (!box || box.bottom < 0 || box.top > window.innerHeight) closeAssignMenu(false);
      else placeMenu(trigger);
    };
    window.addEventListener('scroll', followTrigger, true);
    window.addEventListener('resize', followTrigger);

    // The lag chart's tooltip follows the pointer and the keyboard focus.
    const tipTarget = event => (event.target.closest ? event.target.closest('[data-tip-title]') : null);
    document.addEventListener('pointerover', event => { const target = tipTarget(event); if (target) showTip(target); });
    const keyboardOn = target => document.activeElement === target && target.matches(':focus-visible');
    document.addEventListener('pointerout', event => { const target = tipTarget(event); if (target && !target.contains(event.relatedTarget) && !keyboardOn(target)) hideTip(); });
    document.addEventListener('focusin', event => { const target = tipTarget(event); if (target && target.matches(':focus-visible')) showTip(target); else hideTip(); });
    document.addEventListener('keydown', event => { if (event.key === 'Escape') hideTip(); });
    window.addEventListener('resize', () => { hideTip(); if (view === 'lag') fitTicks($('lag-panel')); });
    document.addEventListener('focusout', event => { if (tipTarget(event)) hideTip(); });
    // Scrolling moves the bars: a keyboard-focused bar keeps its tooltip, in the new place.
    window.addEventListener('scroll', () => { const active = document.activeElement; if (!$('chart-tip').hidden && active && active.matches && active.matches('[data-tip-title]:focus-visible')) showTip(active); else hideTip(); }, true);

    window.addEventListener('beforeunload', event => { if (queue.length) { event.preventDefault(); event.returnValue = ''; } });

    // Model list drawer on small screens, as on the calendar.
    const mobile = window.matchMedia('(max-width: 800px)');
    const setDrawer = (open, returnFocus = false) => {
      $('sidebar').classList.toggle('open', open);
      $('sidebar').inert = mobile.matches && !open;
      $('open-universe').setAttribute('aria-expanded', String(open));
      if (open) $('close-universe').focus();
      else if (returnFocus) $('open-universe').focus();
    };
    $('open-universe').addEventListener('click', () => setDrawer(true));
    $('close-universe').addEventListener('click', () => setDrawer(false, true));
    document.addEventListener('keydown', event => { if (event.key === 'Escape' && $('sidebar').classList.contains('open')) setDrawer(false, true); });
    document.addEventListener('click', event => { if (mobile.matches && $('sidebar').classList.contains('open') && (!event.target.closest('#sidebar, #open-universe') || event.target.closest('[data-open-model]'))) setDrawer(false); });
    mobile.addEventListener('change', () => setDrawer(false));
    setDrawer(false);
  }

  async function tick() {
    if (document.hidden) return;
    await loadSaved({ background: true });
    refresh();
  }

  async function init() {
    wire();
    try {
      const [settings, events] = await Promise.all([timedFetch('data/model-tracker.json', { cache: 'no-cache' }), timedFetch('data/events.json', { cache: 'no-cache' })]);
      if (!settings.ok || !events.ok) throw new Error('Settings or calendar could not be loaded.');
      config = await settings.json();
      dataset = await events.json();
      store = Store.createStore({ storage: config.storage, token, fetch: timedFetch });
    } catch (error) {
      $('board-panel').innerHTML = '<p class="loading-error">Unable to load the model tracker. Please reload the page.</p>';
      $('freshness').textContent = 'Model tracker unavailable.';
      console.error(error);
      return;
    }
    if (me && !config.analysts.includes(me)) { me = null; remember.remove(KEYS.me); }
    refresh();
    await loadSaved();
    refresh();
    setInterval(tick, POLL_MS);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
    window.addEventListener('focus', tick);
  }
  init();
})();
