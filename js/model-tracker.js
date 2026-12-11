'use strict';
/*
 * Model updates tracker: pure logic shared by the page (models.html) and the Node tests.
 *
 * The pending list is derived from the earnings events in data/events.json: every
 * earnings event of a tracked model is one (model, fiscal quarter) item. What people do
 * with an item (who took it, when it was done, when it was published) is a "record" in
 * the saved tracker state. Records are never deleted, and every change is appended to
 * the record's log.
 *
 * The board shows one entry per model: its current quarter (the newest one reported).
 * A model is ready to publish only when that quarter is done; earlier unfinished work is
 * rolled into it (see settleModels).
 */
(function (root, factory) {
  const calendar = root.GlobalTechCalendar || (typeof require === 'function' ? require('./calendar-utils.js') : null);
  const api = factory(calendar);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ModelTracker = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Cal) {
  const ZONE = 'Asia/Hong_Kong';
  const SCHEMA_VERSION = 1;
  const STAGES = ['upcoming', 'needs', 'progress', 'done', 'published', 'skipped', 'covered'];
  const STAGE_LABELS = {
    upcoming: 'Upcoming',
    needs: 'Needs update',
    progress: 'In progress',
    done: 'Done',
    published: 'Published',
    skipped: 'No update needed',
    covered: 'Rolled into a later update',
  };
  // A placeholder for the quarter after the last known one sits about a quarter later.
  const QUARTER_DAYS = 91;
  const PUBLISHED_WINDOW_DAYS = 90;

  // ---- dates (Hong Kong calendar days, as YYYY-MM-DD) ----
  const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
  function isDay(value) {
    if (typeof value !== 'string' || !ISO_DAY.test(value)) return false;
    const parsed = new Date(value + 'T00:00:00Z');
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  }
  function todayKey(now) { return Cal.dateKeyAt(now || new Date(), ZONE); }
  function addDays(day, count) {
    const date = new Date(day + 'T00:00:00Z');
    date.setUTCDate(date.getUTCDate() + count);
    return date.toISOString().slice(0, 10);
  }
  function daysBetween(from, to) {
    return Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / 86400000);
  }

  // ---- fiscal quarters, stored as "FY2027-Q3" ----
  const PERIOD = /^FY(\d{4})-Q([1-4])$/;
  function parsePeriod(value) {
    const match = typeof value === 'string' ? PERIOD.exec(value) : null;
    return match ? { fy: Number(match[1]), q: Number(match[2]) } : null;
  }
  function makePeriod(fy, q) { return `FY${fy}-Q${q}`; }
  function formatPeriod(value) {
    const period = parsePeriod(value);
    return period ? `Q${period.q} FY${period.fy}` : String(value || '');
  }
  function nextPeriod(value) {
    const period = parsePeriod(value);
    if (!period) return null;
    return period.q === 4 ? makePeriod(period.fy + 1, 1) : makePeriod(period.fy, period.q + 1);
  }
  function comparePeriods(a, b) {
    const left = parsePeriod(a), right = parsePeriod(b);
    if (!left || !right) return String(a).localeCompare(String(b));
    return left.fy - right.fy || left.q - right.q;
  }
  function recordKey(model, period) { return `${model}:${period}`; }

  // ---- which earnings count as reported ----
  // Only a company-confirmed date counts. With a published clock time the quarter is
  // reported once that time has passed; a date-only event counts from the Hong Kong day
  // after its date.
  function isReported(event, now) {
    if (!event || event.status !== 'confirmed') return false;
    const moment = now || new Date();
    if (event.startAt) return moment.getTime() >= Date.parse(event.startAt);
    if (event.date) return todayKey(moment) > event.date;
    return false;
  }
  function earningsDay(event) { return Cal.eventDate(event, ZONE) || null; }

  // ---- tracked models ----
  // The ticker and name to show. A company whose id is not itself a ticker carries the
  // ticker in its name, as in "Anthropic (ANT)": the same rule as the calendar's sidebar.
  function listing(company) {
    const match = /^(.*\S)\s*\(([A-Z]{1,5})\)$/.exec(company.name || '');
    return !/^[A-Z]{1,5}$/.test(company.id) && match ? { ticker: match[2], name: match[1] } : { ticker: company.id, name: company.name || company.id };
  }
  function trackedModels(companies, config) {
    const list = Array.isArray(companies) ? companies : [];
    const byId = new Map(list.map(company => [company.id, company]));
    const models = [];
    const seen = new Set();
    for (const company of list) {
      if (!company.coverage || seen.has(company.id)) continue;
      seen.add(company.id);
      models.push({ id: company.id, ...listing(company), sector: company.sector || '', group: 'coverage' });
    }
    for (const id of (config && config.others) || []) {
      if (seen.has(id)) continue;
      seen.add(id);
      const company = byId.get(id);
      models.push({ id, ...listing(company || { id }), sector: company ? company.sector || '' : '', group: 'others', missing: !company });
    }
    return models;
  }

  // ---- saved state ----
  function emptyState() { return { schemaVersion: SCHEMA_VERSION, rev: 0, records: {} }; }
  function normalizeState(raw) {
    if (raw === null || raw === undefined) return emptyState();
    if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Saved tracker data is not in the expected format.');
    const version = raw.schemaVersion === undefined ? SCHEMA_VERSION : raw.schemaVersion;
    if (!Number.isInteger(version) || version < 1) throw new Error('Saved tracker data has an unknown version.');
    if (version > SCHEMA_VERSION) {
      const error = new Error('The saved data was written by a newer version of this page. Reload the page to continue.');
      error.code = 'newer-schema';
      throw error;
    }
    const records = raw.records === undefined ? {} : raw.records;
    if (typeof records !== 'object' || records === null || Array.isArray(records)) throw new Error('Saved tracker data is not in the expected format.');
    for (const [key, record] of Object.entries(records)) {
      if (typeof record !== 'object' || record === null || Array.isArray(record)) throw new Error(`Saved tracker data has a damaged entry (${key}).`);
    }
    return { ...raw, schemaVersion: version, rev: Number.isInteger(raw.rev) && raw.rev >= 0 ? raw.rev : 0, records };
  }

  // ---- items: one per (model, fiscal quarter) ----
  function buildItems(input) {
    const now = input.now || new Date();
    const today = todayKey(now);
    const state = input.state || emptyState();
    const companies = input.companies || [];
    const listed = new Map(companies.map(company => [company.id, listing(company)]));
    const models = trackedModels(companies, input.config);
    const modelById = new Map(models.map(model => [model.id, model]));
    const problems = [];
    const items = [];
    const byKey = new Map();

    const records = state.records || {};
    const recordByEvent = new Map();
    for (const [key, record] of Object.entries(records)) {
      if (record.eventId) recordByEvent.set(record.eventId, key);
    }
    const usedRecords = new Set();

    const earnings = (input.events || []).filter(event => event.type === 'Earnings');
    for (const model of models) {
      const own = earnings.filter(event => (event.companies || []).includes(model.id))
        .sort((a, b) => (earningsDay(a) || '9999').localeCompare(earningsDay(b) || '9999') || a.id.localeCompare(b.id));
      for (const event of own) {
        if (!parsePeriod(event.fiscalPeriod)) {
          // An undated watch item may not name a quarter yet; a dated one must.
          if (earningsDay(event)) problems.push({ model: model.id, eventId: event.id, message: `${event.title} has no fiscal quarter yet.` });
          continue;
        }
        const derivedKey = recordKey(model.id, event.fiscalPeriod);
        if (byKey.has(derivedKey)) {
          problems.push({ model: model.id, eventId: event.id, message: `${model.ticker} has two earnings events for ${formatPeriod(event.fiscalPeriod)}.` });
          continue;
        }
        // A record normally matches by key. If the calendar's quarter label was corrected
        // after work was logged, the record is still found through its event id.
        let key = derivedKey;
        if (!records[key] && recordByEvent.has(event.id) && !byKey.has(recordByEvent.get(event.id))) key = recordByEvent.get(event.id);
        const record = records[key] || null;
        if (record) usedRecords.add(key);
        const item = {
          key,
          model: model.id,
          ticker: model.ticker,
          modelName: model.name,
          group: model.group,
          tracked: true,
          period: event.fiscalPeriod,
          eventId: event.id,
          eventTitle: event.title,
          dateStatus: event.status,
          earningsDate: earningsDay(event),
          startAt: event.startAt || null,
          approxDate: null,
          placeholder: false,
          manual: false,
          reported: isReported(event, now),
          sourceUrl: event.sourceUrl || null,
          record,
        };
        byKey.set(key, item);
        if (key !== derivedKey) byKey.set(derivedKey, item);
        items.push(item);
      }
    }

    // Records without a calendar event: earlier quarters added by hand, a plan for a
    // quarter whose date is not announced yet, or history of a model no longer tracked.
    for (const [key, record] of Object.entries(records)) {
      if (usedRecords.has(key)) continue;
      const model = modelById.get(record.model);
      const known = model || listed.get(record.model) || null;
      const earningsDate = isDay(record.earningsDate) ? record.earningsDate : null;
      const item = {
        key,
        model: record.model,
        ticker: known ? known.ticker : record.model,
        modelName: known ? known.name : record.modelName || record.model,
        group: model ? model.group : 'former',
        tracked: Boolean(model),
        period: record.period,
        eventId: record.eventId || null,
        eventTitle: null,
        dateStatus: record.manual ? 'manual' : 'unannounced',
        earningsDate,
        startAt: null,
        approxDate: null,
        placeholder: false,
        manual: Boolean(record.manual),
        reported: Boolean(record.manual) || Boolean(earningsDate && earningsDate < today),
        sourceUrl: null,
        record,
      };
      byKey.set(key, item);
      items.push(item);
    }

    // Always offer the next quarter of every tracked model for planning, even before the
    // calendar has a date for it. No date is invented: the row says "date not announced".
    for (const model of models) {
      const own = items.filter(item => item.model === model.id && parsePeriod(item.period));
      if (!own.length) continue;
      const latest = own.reduce((best, item) => (comparePeriods(item.period, best.period) > 0 ? item : best));
      if (!latest.reported) continue;
      const period = nextPeriod(latest.period);
      const key = recordKey(model.id, period);
      if (byKey.has(key)) continue;
      const item = {
        key,
        model: model.id,
        ticker: model.ticker,
        modelName: model.name,
        group: model.group,
        tracked: true,
        period,
        eventId: null,
        eventTitle: null,
        dateStatus: 'unannounced',
        earningsDate: null,
        startAt: null,
        approxDate: latest.earningsDate ? addDays(latest.earningsDate, QUARTER_DAYS) : null,
        placeholder: true,
        manual: false,
        reported: false,
        sourceUrl: null,
        record: null,
      };
      byKey.set(key, item);
      items.push(item);
    }
    // A planned record for an unannounced quarter keeps its rough position in the plan.
    for (const item of items) {
      if (item.earningsDate || item.approxDate || item.reported) continue;
      const earlier = items.filter(other => other.model === item.model && other.earningsDate && comparePeriods(other.period, item.period) < 0)
        .sort((a, b) => comparePeriods(b.period, a.period))[0];
      if (earlier) {
        const gap = (parsePeriod(item.period).fy - parsePeriod(earlier.period).fy) * 4 + parsePeriod(item.period).q - parsePeriod(earlier.period).q;
        item.approxDate = addDays(earlier.earningsDate, QUARTER_DAYS * Math.max(1, gap));
      }
    }

    for (const item of items) {
      const record = item.record || {};
      item.periodLabel = formatPeriod(item.period);
      item.analyst = record.analyst || null;
      item.assignedAt = record.assignedAt || null;
      item.doneAt = record.doneAt || null;
      item.publishedAt = record.publishedAt || null;
      item.skippedAt = record.skippedAt || null;
      item.note = record.note || '';
      item.log = Array.isArray(record.log) ? record.log : [];
      item.stage = stageOf(item);
      item.baseStage = item.stage;
      item.coveredBy = null;
      item.coveredByLabel = null;
      item.current = false;
      item.carriedFrom = null;
      item.earlier = null;
      item.sortDate = item.earningsDate || item.approxDate || null;
    }
    settleModels(items);
    for (const item of items) setWaiting(item, today);
    return { models, items, problems, today };
  }

  function setWaiting(item, today) {
    item.waitingDays = null;
    if ((item.stage === 'needs' || item.stage === 'progress') && item.earningsDate) item.waitingDays = Math.max(0, daysBetween(item.earningsDate, today));
    if (item.stage === 'done') item.waitingDays = Math.max(0, daysBetween(item.doneAt, today));
  }

  // One model, one status. A model is only ready to publish when it holds the latest
  // results, so its status is that of its newest reported quarter (a quarter marked "no
  // update needed" is passed over): the model's current quarter. Unfinished work on an
  // earlier quarter is rolled into the current one: an earlier update that was done but
  // never published is not ready to publish any more once newer results are out. History
  // keeps each quarter and says which update it was rolled into.
  function settleModels(items) {
    const byModel = new Map();
    for (const item of items) {
      if (!parsePeriod(item.period)) continue;
      if (!byModel.has(item.model)) byModel.set(item.model, []);
      byModel.get(item.model).push(item);
    }
    const newest = list => list.reduce((best, item) => (!best || comparePeriods(item.period, best.period) > 0 ? item : best), null);
    for (const own of byModel.values()) {
      const current = newest(own.filter(item => item.reported && !item.placeholder && item.stage !== 'skipped'));
      if (!current) continue;
      current.current = true;
      const rolled = [];
      for (const item of own) {
        if (!['needs', 'progress', 'done'].includes(item.stage) || comparePeriods(item.period, current.period) >= 0) continue;
        item.stage = 'covered';
        item.coveredBy = current.key;
        item.coveredByLabel = current.periodLabel;
        rolled.push(item);
      }
      // The latest earlier work, for the card: "Q3 FY2026 done 9 Dec, not published".
      current.earlier = newest(rolled.filter(item => item.baseStage === 'progress' || item.baseStage === 'done'));
      // Someone still working on the model when newer results came out goes on working on
      // it: the current quarter is theirs until anyone changes it. Nothing is saved for
      // this until the next click on the model.
      const working = newest(rolled.filter(item => item.baseStage === 'progress'));
      if (working && !current.record && current.stage === 'needs') {
        current.analyst = working.analyst;
        current.assignedAt = working.assignedAt;
        current.carriedFrom = working.key;
        current.stage = 'progress';
        current.baseStage = 'progress';
      }
    }
  }

  // The one entry per model that the board shows: its current quarter.
  function currentItems(items) { return items.filter(item => item.current); }

  function stageOf(item) {
    if (item.publishedAt) return 'published';
    if (item.skippedAt) return 'skipped';
    if (item.doneAt) return 'done';
    if (!item.reported) return 'upcoming';
    return item.analyst ? 'progress' : 'needs';
  }

  // The quarter that has waited longest comes first wherever work is still open.
  function compareItems(stage) {
    const text = (a, b) => a.modelName.localeCompare(b.modelName) || comparePeriods(a.period, b.period);
    const asc = (a, b) => (a || '9999-99-99').localeCompare(b || '9999-99-99');
    const desc = (a, b) => (b || '').localeCompare(a || '');
    if (stage === 'done') return (a, b) => asc(a.doneAt, b.doneAt) || text(a, b);
    if (stage === 'published') return (a, b) => desc(a.publishedAt, b.publishedAt) || desc(a.sortDate, b.sortDate) || text(a, b);
    if (stage === 'skipped') return (a, b) => desc(a.skippedAt, b.skippedAt) || text(a, b);
    return (a, b) => asc(a.sortDate, b.sortDate) || text(a, b);
  }
  function itemsInStage(items, stage) { return items.filter(item => item.stage === stage).sort(compareItems(stage)); }
  function recentlyPublished(items, today, windowDays) {
    const cutoff = addDays(today, -(windowDays === undefined ? PUBLISHED_WINDOW_DAYS : windowDays));
    return itemsInStage(items, 'published').filter(item => item.publishedAt >= cutoff);
  }

  // ---- actions ----
  // An action is a small, replayable description of one click. Saving always re-applies
  // the pending actions to the latest saved state, so two people saving at the same
  // moment cannot overwrite each other.
  const RECORD_FIELDS = ['analyst', 'assignedAt', 'doneAt', 'publishedAt', 'skippedAt', 'note'];
  function blankRecord(seed) {
    return {
      model: seed.model,
      modelName: seed.modelName || seed.model,
      period: seed.period,
      eventId: seed.eventId || null,
      earningsDate: isDay(seed.earningsDate) ? seed.earningsDate : null,
      // Work carried over from an earlier quarter starts with that quarter's analyst.
      analyst: seed.carriedFrom && typeof seed.analyst === 'string' ? seed.analyst : null,
      assignedAt: seed.carriedFrom && isDay(seed.assignedAt) ? seed.assignedAt : null,
      doneAt: null,
      publishedAt: null,
      skippedAt: null,
      note: '',
      log: [],
    };
  }
  function seedOf(item) {
    const seed = { model: item.model, modelName: item.modelName, period: item.period, eventId: item.eventId || null, earningsDate: item.earningsDate || null };
    if (item.carriedFrom && !item.record) Object.assign(seed, { carriedFrom: item.carriedFrom, analyst: item.analyst || null, assignedAt: item.assignedAt || null });
    return seed;
  }
  function fail(message) {
    const error = new Error(message);
    error.code = 'invalid-action';
    return error;
  }
  function cleanName(value) {
    if (value === null || value === undefined || value === '') return null;
    if (typeof value !== 'string') throw fail('Choose an analyst from the list.');
    const name = value.trim().replace(/\s+/g, ' ');
    if (!name) return null;
    if (name.length > 80) throw fail('That name is too long.');
    return name;
  }
  function cleanDay(value, label) {
    if (value === null || value === undefined || value === '') return null;
    if (!isDay(value)) throw fail(`${label} must be a valid date.`);
    return value;
  }

  function applyAction(state, action) {
    if (!action || !action.key) throw fail('Nothing to change.');
    const records = state.records || {};
    const existing = records[action.key];
    // A change that is already in the log (a save repeated after a lost reply) is not applied twice.
    if (action.id && existing && Array.isArray(existing.log) && existing.log.some(entry => entry.id === action.id)) return state;
    if (!existing && !action.seed) throw fail('This entry no longer exists. Reload the page.');
    if (!existing && (!action.seed.model || !parsePeriod(action.seed.period))) throw fail('This entry has no model or fiscal quarter.');
    const record = existing ? { ...existing, log: Array.isArray(existing.log) ? existing.log.slice() : [] } : blankRecord(action.seed);
    // Keep the calendar link and the earnings date current while the entry is open.
    if (action.seed && !record.manual) {
      if (action.seed.eventId && !record.eventId) record.eventId = action.seed.eventId;
      if (isDay(action.seed.earningsDate) && !record.doneAt && !record.publishedAt) record.earningsDate = action.seed.earningsDate;
    }
    const today = isDay(action.today) ? action.today : todayKey(action.at ? new Date(action.at) : new Date());
    const entry = { at: action.at || new Date().toISOString(), by: action.by || 'Unknown', action: action.type };
    if (action.id) entry.id = action.id;
    if (!existing && record.analyst && action.seed.carriedFrom) entry.carriedFrom = action.seed.carriedFrom;
    const before = existing || blankRecord(action.seed);

    switch (action.type) {
      case 'assign': {
        const analyst = cleanName(action.analyst);
        if (!analyst) {
          if (record.doneAt || record.publishedAt) throw fail('This update is already done. Move it back before removing the analyst.');
          record.analyst = null;
          record.assignedAt = null;
        } else {
          // Correcting who did a finished update keeps its assigned date.
          if (analyst !== record.analyst && !record.doneAt && !record.publishedAt) record.assignedAt = today;
          record.analyst = analyst;
          record.skippedAt = null;
        }
        entry.analyst = analyst;
        break;
      }
      case 'done': {
        if (!record.analyst) throw fail('Assign an analyst before marking the update done.');
        // The first done date stands unless a date is given on purpose.
        record.doneAt = cleanDay(action.date, 'Done date') || record.doneAt || today;
        record.skippedAt = null;
        if (record.publishedAt && record.publishedAt < record.doneAt) throw fail('The done date cannot be after the published date.');
        entry.date = record.doneAt;
        break;
      }
      case 'publish': {
        if (!record.doneAt) throw fail('Mark the update done before marking it published.');
        const date = cleanDay(action.date, 'Published date') || record.publishedAt || today;
        if (date < record.doneAt) throw fail('The published date cannot be before the done date.');
        record.publishedAt = date;
        entry.date = date;
        break;
      }
      case 'reopen': {
        if (action.to === 'done') {
          // A quarter entered by hand as published may have no done date to go back to.
          if (!record.doneAt) throw fail('This update has no done date. Set one first, or move it back further.');
          record.publishedAt = null;
        } else if (action.to === 'progress') {
          if (!record.analyst) throw fail('This update has no analyst. Choose one first, or move it back to Needs update.');
          if (!record.assignedAt) record.assignedAt = today;
          record.publishedAt = null;
          record.doneAt = null;
          record.skippedAt = null;
        } else if (action.to === 'needs') {
          record.publishedAt = null;
          record.doneAt = null;
          record.skippedAt = null;
          record.analyst = null;
          record.assignedAt = null;
        } else {
          throw fail('Unknown step.');
        }
        entry.to = action.to;
        break;
      }
      case 'skip': {
        if (record.doneAt || record.publishedAt) throw fail('This update is already done.');
        record.skippedAt = record.skippedAt || today;
        if (typeof action.note === 'string' && action.note.trim()) record.note = action.note.trim().slice(0, 500);
        break;
      }
      case 'edit': {
        const fields = action.fields || {};
        const changes = {};
        const set = (field, value) => {
          const before = record[field] === undefined || record[field] === '' ? null : record[field];
          const after = value === '' ? null : value;
          if (before !== after) changes[field] = [before, after];
          record[field] = field === 'note' ? (value || '') : value;
        };
        if ('analyst' in fields) set('analyst', cleanName(fields.analyst));
        if ('assignedAt' in fields) set('assignedAt', cleanDay(fields.assignedAt, 'Assigned date'));
        if ('doneAt' in fields) set('doneAt', cleanDay(fields.doneAt, 'Done date'));
        if ('publishedAt' in fields) set('publishedAt', cleanDay(fields.publishedAt, 'Published date'));
        if ('earningsDate' in fields) set('earningsDate', cleanDay(fields.earningsDate, 'Earnings date'));
        if ('note' in fields) set('note', typeof fields.note === 'string' ? fields.note.trim().slice(0, 500) : '');
        // A quarter added by hand is history from before this tracker: who updated it and when
        // it was done may not have been written down, so its published date can stand alone.
        const past = Boolean(record.manual);
        if (record.analyst && !record.assignedAt && !(past && (record.doneAt || record.publishedAt))) record.assignedAt = today;
        if (!record.analyst) record.assignedAt = null;
        if (record.doneAt && !record.analyst && !past) throw fail('Choose the analyst who did this update.');
        if (record.publishedAt && !record.doneAt && !past) throw fail('Set the done date before the published date.');
        if (record.publishedAt && record.doneAt && record.publishedAt < record.doneAt) throw fail('The published date cannot be before the done date.');
        if (record.doneAt || record.publishedAt) record.skippedAt = null;
        if (!Object.keys(changes).length) return state;
        entry.changes = changes;
        break;
      }
      case 'add': {
        if (existing) throw fail('That quarter is already on the tracker.');
        record.manual = true;
        break;
      }
      case 'restore': {
        // Undo: put the fields back as they were. The log keeps both the change and its undo.
        const snapshot = action.snapshot || {};
        for (const field of RECORD_FIELDS) record[field] = snapshot[field] === undefined ? (field === 'note' ? '' : null) : snapshot[field];
        entry.action = 'undo';
        break;
      }
      default:
        throw fail('Unknown change.');
    }
    // A click that changes nothing (two people marking the same update done, say) leaves no trace.
    const blank = value => (value === undefined || value === '' ? null : value);
    if (action.type !== 'add' && action.type !== 'edit' && RECORD_FIELDS.every(field => blank(record[field]) === blank(before[field]))) return state;
    record.log.push(entry);
    return { ...state, records: { ...records, [action.key]: record } };
  }

  function applyActions(state, actions) {
    return actions.reduce((current, action) => applyAction(current, action), state);
  }
  // For saving: apply what can be applied. A change that no longer makes sense because a
  // teammate got there first is set aside instead of blocking the others.
  function applyBatch(state, actions) {
    let current = state;
    const applied = [];
    const dropped = [];
    for (const action of actions) {
      try {
        const next = applyAction(current, action);
        if (next !== current) applied.push(action);
        current = next;
      } catch (error) {
        if (error.code !== 'invalid-action') throw error;
        dropped.push({ action, message: error.message });
      }
    }
    return { state: current, applied, dropped };
  }
  function stampSave(state, meta) {
    return { ...state, schemaVersion: SCHEMA_VERSION, rev: (Number.isInteger(state.rev) ? state.rev : 0) + 1, updatedAt: meta.at, updatedBy: meta.by };
  }

  // One line for the toast and for the saved change log.
  function describeAction(action, item) {
    const subject = item ? `${item.ticker || item.model} ${item.periodLabel || formatPeriod(item.period)}` : action.key.replace(':', ' ');
    switch (action.type) {
      case 'assign': {
        if (!action.analyst) return `${subject}: analyst removed`;
        if (item && (item.doneAt || item.publishedAt)) return `${subject}: analyst changed to ${action.analyst}`;
        return item && !item.reported ? `${subject}: planned for ${action.analyst}` : `${subject} → In progress (${action.analyst})`;
      }
      case 'done': return `${subject} → Done`;
      case 'publish': return `${subject} → Published`;
      case 'reopen': return `${subject} → moved back to ${STAGE_LABELS[action.to] || action.to}`;
      case 'skip': return `${subject}: no update needed`;
      case 'edit': return `${subject}: details edited`;
      case 'add': return `${subject}: added`;
      case 'restore': return `${subject}: change undone`;
      default: return `${subject}: updated`;
    }
  }

  // ---- views ----
  function workload(items, analysts, today) {
    const names = [];
    for (const name of analysts || []) if (!names.includes(name)) names.push(name);
    for (const item of items) if (item.analyst && !names.includes(item.analyst) && ['upcoming', 'progress', 'done'].includes(item.stage)) names.push(item.analyst);
    const cutoff = addDays(today, -PUBLISHED_WINDOW_DAYS);
    return names.map(analyst => {
      const own = items.filter(item => item.analyst === analyst);
      return {
        analyst,
        progress: own.filter(item => item.stage === 'progress').sort(compareItems('progress')),
        planned: own.filter(item => item.stage === 'upcoming').sort(compareItems('upcoming')),
        done: own.filter(item => item.stage === 'done').sort(compareItems('done')),
        published: own.filter(item => item.stage === 'published' && item.publishedAt >= cutoff).sort(compareItems('published')),
      };
    });
  }

  function modelSummaries(models, items) {
    return models.map(model => {
      const own = items.filter(item => item.model === model.id);
      const current = own.find(item => item.current) || null;
      const stage = current ? current.stage : null;
      // The newest quarter anyone finished, even one rolled into a later update since.
      const finished = own.filter(item => item.baseStage === 'published' || item.baseStage === 'done')
        .sort((a, b) => comparePeriods(b.period, a.period))[0] || null;
      return {
        ...model,
        current,
        stage,
        needs: stage === 'needs' ? 1 : 0,
        progress: stage === 'progress' ? 1 : 0,
        done: stage === 'done' ? 1 : 0,
        lastUpdated: finished,
        hasEarnings: own.some(item => !item.placeholder),
      };
    });
  }

  // ---- what clients see: the latest published model, and how far it trails the results ----
  // Clients can only download published models. For each model: its latest published quarter,
  // every quarter reported since then (a quarter marked "no update needed" leaves the published
  // model current), and how long the published model has been missing those results.
  function lagSummaries(models, items, today) {
    const descending = (a, b) => comparePeriods(b.period, a.period);
    return models.map(model => {
      const all = items.filter(item => item.model === model.id && parsePeriod(item.period));
      const known = all.filter(item => !item.placeholder && item.stage !== 'upcoming');
      const latest = known.slice().sort(descending)[0] || null;
      const published = known.filter(item => item.stage === 'published').sort(descending)[0] || null;
      const next = all.filter(item => item.stage === 'upcoming').sort(compareItems('upcoming'))[0] || null;
      const base = { ...model, latest, published, next, behind: [], behindCount: 0, since: null, sinceExact: false, lagDays: null, newest: null };
      if (!published) return { ...base, status: 'unpublished' };
      const behind = [];
      for (let period = nextPeriod(published.period); latest && comparePeriods(period, latest.period) <= 0 && behind.length < 40; period = nextPeriod(period)) {
        // A quarter the tracker has no entry for (between two it knows) was still reported.
        const item = known.find(entry => entry.period === period) || null;
        if (item && item.stage === 'skipped') continue;
        behind.push({ period, periodLabel: formatPeriod(period), item, earningsDate: item ? item.earningsDate : null, stage: item ? item.stage : 'missing' });
      }
      if (!behind.length) return { ...base, status: 'current' };
      const dated = behind.find(entry => entry.earningsDate) || null;
      const since = behind[0].earningsDate || (dated ? dated.earningsDate : null);
      const newest = behind[behind.length - 1];
      return {
        ...base,
        behind,
        behindCount: behind.length,
        since,
        sinceExact: Boolean(behind[0].earningsDate),
        lagDays: since ? Math.max(0, daysBetween(since, today)) : null,
        newest,
        status: ['progress', 'done'].includes(newest.stage) ? newest.stage : 'needs',
      };
    });
  }
  // Furthest behind first; then the models that are current; then those never published.
  function compareLag(a, b) {
    const rank = summary => (summary.status === 'unpublished' ? 2 : summary.status === 'current' ? 1 : 0);
    const lag = summary => (summary.lagDays === null ? -1 : summary.lagDays);
    return rank(a) - rank(b) || lag(b) - lag(a) || b.behindCount - a.behindCount || String(a.ticker).localeCompare(String(b.ticker));
  }

  function csvCell(value) {
    const text = value === null || value === undefined ? '' : String(value);
    // Keep spreadsheet apps from reading a note as a formula.
    const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
    return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  }
  function toCSV(items) {
    const header = ['Ticker', 'Model', 'Group', 'Fiscal quarter', 'Earnings date (HKT)', 'Status', 'Analyst', 'Assigned', 'Done', 'Published', 'Note'];
    const groups = { coverage: 'Coverage', others: 'Others', former: 'No longer tracked' };
    const rows = items.filter(item => !item.placeholder).sort((a, b) => a.modelName.localeCompare(b.modelName) || comparePeriods(b.period, a.period)).map(item => [
      item.ticker || item.model, item.modelName, groups[item.group] || item.group, item.periodLabel, item.earningsDate || '', item.stage === 'covered' ? `Rolled into the ${item.coveredByLabel} update` : STAGE_LABELS[item.stage] || item.stage,
      item.analyst || '', item.assignedAt || '', item.doneAt || '', item.publishedAt || '', item.note || '',
    ]);
    return [header, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
  }

  return {
    ZONE, SCHEMA_VERSION, STAGES, STAGE_LABELS, QUARTER_DAYS, PUBLISHED_WINDOW_DAYS,
    isDay, todayKey, addDays, daysBetween,
    parsePeriod, formatPeriod, nextPeriod, comparePeriods, recordKey,
    isReported, earningsDay, listing, trackedModels,
    emptyState, normalizeState, buildItems, stageOf, compareItems, itemsInStage, recentlyPublished, currentItems,
    seedOf, applyAction, applyActions, applyBatch, stampSave, describeAction,
    workload, modelSummaries, lagSummaries, compareLag, toCSV,
  };
});
