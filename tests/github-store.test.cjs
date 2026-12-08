'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Store = require('../js/github-store.js');
const Tracker = require('../js/model-tracker.js');
const { FakeGitHub, blobSha } = require('./fake-github.cjs');

const storage = { owner: 'Hangyul-Son', repo: 'global-tech-team-features', branch: 'model-tracker-data', path: 'model-updates.json' };
const KEY = 'github_pat_team_key';
const setup = (options = {}) => {
  const github = new FakeGitHub().addToken(KEY).addToken('read-only-key', { write: false });
  const store = Store.createStore({ storage, fetch: github.fetch(), token: options.token === undefined ? KEY : options.token, sleep: async () => {} });
  return { github, store };
};
const text = state => JSON.stringify(state, null, 1) + '\n';
const append = line => current => (current || '') + line + '\n';

test('base64 survives any Unicode text and large files', () => {
  const sample = 'Q3 FY2027 → Done · 한글 · ★ · “quotes” · 😀\n'.repeat(4000);
  assert.equal(Store.decodeBase64(Store.encodeBase64(sample)), sample);
  assert.equal(Store.decodeBase64(' aGVs\nbG8= '), 'hello');
  assert.throws(() => Store.decodeBase64('/w=='), 'invalid UTF-8 is not accepted silently');
});

test('reading tells a missing branch from a missing file', async () => {
  const { github, store } = setup();
  assert.deepEqual(await store.read(), { text: null, sha: null, etag: null, missing: 'branch' });
  github.seed(storage.branch, 'other.json', '{}');
  assert.equal((await store.read()).missing, 'file');
  const sha = github.seed(storage.branch, storage.path, '{"rev":1}');
  const loaded = await store.read();
  assert.deepEqual([loaded.text, loaded.sha, loaded.missing], ['{"rev":1}', sha, null]);
  assert.equal(loaded.etag, `"${sha}"`);
  // An unchanged file costs nothing to poll.
  assert.deepEqual(await store.read({ etag: loaded.etag }), { notModified: true });
  github.seed(storage.branch, storage.path, '{"rev":2}');
  assert.equal((await store.read({ etag: loaded.etag })).text, '{"rev":2}');
});

test('requests carry the key only as a bearer token and never use the browser cache', async () => {
  const { github, store } = setup();
  await store.read();
  const request = github.requests[0];
  assert.equal(request.headers.authorization, `Bearer ${KEY}`);
  assert.equal(request.headers.accept, 'application/vnd.github+json');
  // Nothing beyond the headers GitHub accepts from web pages, or browsers would block the call.
  assert.deepEqual(Object.keys(request.headers).sort(), ['accept', 'authorization']);
  assert.equal(request.search, '?ref=model-tracker-data');
  let seen = null;
  const spy = Store.createStore({ storage, token: KEY, fetch: async (url, init) => { seen = { url, init }; return { status: 404, headers: { get: () => null }, json: async () => ({ message: 'Not Found' }) }; } });
  await spy.read();
  assert.equal(seen.init.cache, 'no-store');
  assert.ok(!seen.url.includes(KEY));
});

test('the first save starts the data branch as its own history with only the tracker file', async () => {
  const { github, store } = setup();
  const saved = await store.update(append('first'), { message: 'NVDA Q3 FY2027 → In progress (Ana)', author: { name: 'Ana' } });
  assert.equal(github.file(storage.branch, storage.path), 'first\n');
  assert.equal(saved.sha, blobSha('first\n'));
  assert.deepEqual([...github.branches.get(storage.branch).keys()], [storage.path]);
  const commit = github.commits[github.commits.length - 1];
  assert.equal(commit.root, true);
  assert.equal(commit.message, 'NVDA Q3 FY2027 → In progress (Ana)');
  assert.equal(commit.author.name, 'Ana');
  assert.equal(commit.author.email, 'model-tracker@noreply.invalid');
  // Later saves are ordinary commits on that branch.
  await store.update(append('second'), { message: 'second', author: { name: 'Ben' } });
  assert.equal(github.file(storage.branch, storage.path), 'first\nsecond\n');
  assert.equal(github.commits[github.commits.length - 1].author.name, 'Ben');
});

test('a save on a branch without the file creates it; later saves need the current version', async () => {
  const { github, store } = setup();
  github.seed(storage.branch, 'README.md', 'data');
  await store.update(append('one'), { message: 'one' });
  assert.equal(github.file(storage.branch, storage.path), 'one\n');
  await assert.rejects(store.write('blind overwrite', { message: 'x' }), error => error.code === 'conflict');
  await assert.rejects(store.write('stale overwrite', { message: 'x', sha: blobSha('older') }), error => error.code === 'conflict');
  assert.equal(github.file(storage.branch, storage.path), 'one\n');
});

test('a save with nothing to change leaves the file and its history alone', async () => {
  const { github, store } = setup();
  github.seed(storage.branch, storage.path, 'start\n');
  const commits = github.commits.length;
  const same = await store.update(current => current, { message: 'x' });
  assert.deepEqual([same.unchanged, same.text, same.sha, same.commit], [true, 'start\n', blobSha('start\n'), null]);
  assert.equal((await store.update(() => null, { message: 'x' })).unchanged, true);
  assert.equal(github.commits.length, commits);
  // Nothing to change and no branch yet: the branch is not started either.
  const fresh = setup();
  assert.equal((await fresh.store.update(() => null, { message: 'x' })).unchanged, true);
  assert.equal(fresh.github.branches.has(storage.branch), false);
  await assert.rejects(store.update(() => 42, { message: 'x' }), /must be text/);
});

test('the save itself can word its history entry', async () => {
  const { github, store } = setup();
  await store.update(current => ({ text: (current || '') + 'one\n', message: 'worded by the save' }), { message: 'default wording', author: { name: 'Ana' } });
  assert.equal(github.commits[github.commits.length - 1].message, 'worded by the save');
  await store.update(current => ({ text: current + 'two\n' }), { message: 'default wording' });
  assert.equal(github.commits[github.commits.length - 1].message, 'default wording');
  assert.equal(github.file(storage.branch, storage.path), 'one\ntwo\n');
});

test('two people saving at the same moment both keep their change', async () => {
  const { github, store } = setup();
  github.seed(storage.branch, storage.path, 'start\n');
  github.beforeWrite = fake => fake.seed(storage.branch, storage.path, fake.file(storage.branch, storage.path) + 'teammate\n');
  const saved = await store.update(append('mine'), { message: 'mine' });
  assert.equal(saved.attempts, 2);
  assert.equal(github.file(storage.branch, storage.path), 'start\nteammate\nmine\n');
});

test('two people starting the data branch at the same moment both keep their change', async () => {
  const { github, store } = setup();
  github.beforeWrite = fake => fake.seed(storage.branch, storage.path, 'teammate\n');
  const saved = await store.update(append('mine'), { message: 'mine' });
  assert.equal(saved.attempts, 2);
  assert.equal(github.file(storage.branch, storage.path), 'teammate\nmine\n');
});

test('a save that keeps colliding gives up with a clear error and changes nothing', async () => {
  const { github, store } = setup();
  github.seed(storage.branch, storage.path, 'start\n');
  let round = 0;
  const collide = fake => { round += 1; fake.seed(storage.branch, storage.path, `other ${round}\n`); fake.beforeWrite = collide; };
  github.beforeWrite = collide;
  await assert.rejects(store.update(append('mine'), { message: 'mine', attempts: 3 }), error => error.code === 'conflict' && error.exhausted === true);
  assert.equal(round, 3);
  assert.ok(!github.file(storage.branch, storage.path).includes('mine'));
});

test('tracker actions are re-applied on top of a teammate\'s save', async () => {
  const { github, store } = setup();
  const seed = (model, period) => ({ model, modelName: model, period, eventId: `${model}-event`, earningsDate: '2026-11-18' });
  const mine = { type: 'assign', key: 'NVDA:FY2027-Q3', seed: seed('NVDA', 'FY2027-Q3'), analyst: 'Ana', by: 'Ana', at: '2026-12-08T04:00:00Z', today: '2026-12-08' };
  const theirs = { type: 'assign', key: 'TSM:FY2026-Q3', seed: seed('TSM', 'FY2026-Q3'), analyst: 'Ben', by: 'Ben', at: '2026-12-08T04:00:01Z', today: '2026-12-08' };
  const transform = action => current => text(Tracker.stampSave(Tracker.applyActions(Tracker.normalizeState(current ? JSON.parse(current) : null), [action]), { at: action.at, by: action.by }));
  github.seed(storage.branch, storage.path, text(Tracker.emptyState()));
  github.beforeWrite = fake => fake.seed(storage.branch, storage.path, transform(theirs)(fake.file(storage.branch, storage.path)));
  await store.update(transform(mine), { message: 'mine' });
  const final = JSON.parse(github.file(storage.branch, storage.path));
  assert.equal(final.rev, 2);
  assert.equal(final.records['NVDA:FY2027-Q3'].analyst, 'Ana');
  assert.equal(final.records['TSM:FY2026-Q3'].analyst, 'Ben');
});

test('a damaged file is never overwritten', async () => {
  const { github, store } = setup();
  github.seed(storage.branch, storage.path, '{ not json');
  const transform = current => text(Tracker.normalizeState(JSON.parse(current)));
  await assert.rejects(store.update(transform, { message: 'x' }), SyntaxError);
  assert.equal(github.file(storage.branch, storage.path), '{ not json');
});

test('key problems are told apart: wrong key, read-only key, rate limit, GitHub down, offline', async () => {
  const wrong = setup({ token: 'not-the-key' });
  await assert.rejects(wrong.store.checkKey(), error => error.code === 'auth');
  await assert.rejects(wrong.store.read(), error => error.code === 'auth');

  const readOnly = setup({ token: 'read-only-key' });
  readOnly.github.seed(storage.branch, storage.path, '{}');
  assert.equal((await readOnly.store.read()).text, '{}');
  await assert.rejects(readOnly.store.checkKey(), error => error.code === 'forbidden');
  await assert.rejects(readOnly.store.update(append('x'), { message: 'x' }), error => error.code === 'forbidden');
  assert.equal(readOnly.github.file(storage.branch, storage.path), '{}');

  const { github, store } = setup();
  assert.deepEqual(await store.checkKey(), { ok: true });
  github.failNext = { status: 403, message: 'API rate limit exceeded', headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1796700000' } };
  await assert.rejects(store.read(), error => error.code === 'rate-limit' && error.resetAt === 1796700000);
  github.failNext = { status: 403, message: 'You have exceeded a secondary rate limit.', headers: { 'retry-after': '30' } };
  await assert.rejects(store.read(), error => error.code === 'rate-limit' && error.retryAfter === 30);
  github.failNext = { status: 503, message: 'Service unavailable' };
  await assert.rejects(store.read(), error => error.code === 'server');
  github.offline = true;
  await assert.rejects(store.read(), error => error.code === 'network' && /Could not reach GitHub/.test(error.message));
  await assert.rejects(store.readPublic(), error => error.code === 'network');

  const none = setup({ token: null });
  await assert.rejects(none.store.checkKey(), error => error.code === 'auth');
  assert.equal(none.store.hasToken(), false);
});

test('people without a key read the public copy', async () => {
  const { github, store } = setup({ token: null });
  assert.deepEqual(await store.readPublic(), { text: null, missing: 'file' });
  github.seed(storage.branch, storage.path, '{"rev":7}');
  assert.deepEqual(await store.readPublic(), { text: '{"rev":7}', missing: null });
  const request = github.requests[github.requests.length - 1];
  assert.equal(request.path, '/Hangyul-Son/global-tech-team-features/model-tracker-data/model-updates.json');
  assert.equal(request.headers.authorization, undefined);
});

test('a file above 1 MB is still read through the blob endpoint', async () => {
  const { github, store } = setup();
  const big = JSON.stringify({ rev: 1, note: 'x'.repeat(5000) });
  const sha = github.seed(storage.branch, storage.path, big);
  github.hideLargeContent = true;
  const loaded = await store.read();
  assert.equal(loaded.text, big);
  assert.equal(loaded.sha, sha);
});

test('storage settings must be complete and the history link points at the data branch', () => {
  assert.throws(() => Store.createStore({ storage: { owner: 'a', repo: 'b', branch: 'c' } }), /"path" is missing/);
  const { store } = setup();
  assert.equal(store.historyUrl, 'https://github.com/Hangyul-Son/global-tech-team-features/commits/model-tracker-data/model-updates.json');
});
