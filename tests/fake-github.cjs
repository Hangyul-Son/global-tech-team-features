'use strict';
/*
 * A small in-memory stand-in for the parts of the GitHub REST API the tracker uses.
 * It follows GitHub's observed behaviour: a save needs the current file sha and is
 * refused with 409 when the file changed in between; a missing branch and a missing
 * file answer 404 with different messages. Used by the Node tests and by the browser
 * smoke test (through request interception), so no real repository is ever touched.
 */
const crypto = require('node:crypto');

const blobSha = text => crypto.createHash('sha1').update(`blob ${Buffer.byteLength(text)}\0`).update(text).digest('hex');
const randomSha = () => crypto.randomBytes(20).toString('hex');
const wrap = encoded => encoded.replace(/(.{60})/g, '$1\n') + '\n';

class FakeGitHub {
  constructor(options = {}) {
    this.owner = options.owner || 'Hangyul-Son';
    this.repo = options.repo || 'global-tech-team-features';
    this.branches = new Map(); // branch -> Map(path -> text)
    this.commits = []; // { branch, message, author, path, text }
    this.tokens = new Map(); // token -> { write }
    this.trees = new Map();
    this.pendingCommits = new Map();
    this.blobs = new Map();
    this.requests = [];
    this.beforeWrite = null; // (fake, request) => void, runs once before the next save
    this.failNext = null; // { status, message, headers } for the next API call
    this.hideLargeContent = false;
    this.offline = false;
  }

  addToken(token, { write = true } = {}) { this.tokens.set(token, { write }); return this; }
  file(branch, path) { return this.branches.has(branch) ? this.branches.get(branch).get(path) : undefined; }
  seed(branch, path, text) {
    if (!this.branches.has(branch)) this.branches.set(branch, new Map());
    this.branches.get(branch).set(path, text);
    this.blobs.set(blobSha(text), text);
    this.commits.push({ branch, message: 'seed', author: null, path, text });
    return blobSha(text);
  }

  // request: { method, url, headers, body } -> { status, headers, body }
  handle(request) {
    const method = request.method.toUpperCase();
    const url = new URL(request.url);
    const headers = Object.fromEntries(Object.entries(request.headers || {}).map(([key, value]) => [key.toLowerCase(), value]));
    const entry = { method, path: url.pathname, search: url.search, headers, body: request.body || null };
    this.requests.push(entry);
    const json = (status, payload, extra) => ({ status, headers: { 'content-type': 'application/json; charset=utf-8', ...(extra || {}) }, body: JSON.stringify(payload) });
    const error = (status, message, extra) => json(status, { message, documentation_url: 'https://docs.github.com/rest', status: String(status) }, extra);

    if (url.hostname === 'raw.githubusercontent.com') {
      const [, owner, repo, branch, ...rest] = url.pathname.split('/').map(decodeURIComponent);
      const text = owner === this.owner && repo === this.repo ? this.file(branch, rest.join('/')) : undefined;
      return text === undefined
        ? { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' }, body: '404: Not Found' }
        : { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' }, body: text };
    }

    if (this.failNext) {
      const fail = this.failNext;
      this.failNext = null;
      return error(fail.status, fail.message || 'Simulated failure', fail.headers);
    }

    const auth = headers.authorization || '';
    const token = auth.replace(/^Bearer\s+/i, '');
    if (auth && !this.tokens.has(token)) return error(401, 'Bad credentials');
    const canWrite = Boolean(auth) && this.tokens.get(token).write;

    const prefix = `/repos/${this.owner}/${this.repo}`;
    if (!url.pathname.toLowerCase().startsWith(prefix.toLowerCase() + '/')) return error(404, 'Not Found');
    const rest = url.pathname.slice(prefix.length + 1);
    const body = request.body ? JSON.parse(request.body) : {};

    if (rest.startsWith('contents/')) {
      const path = rest.slice('contents/'.length).split('/').map(decodeURIComponent).join('/');
      if (method === 'GET') {
        const branch = url.searchParams.get('ref');
        if (!this.branches.has(branch)) return error(404, `No commit found for the ref ${branch}`);
        const text = this.file(branch, path);
        if (text === undefined) return error(404, 'Not Found');
        const sha = blobSha(text);
        const etag = `"${sha}"`;
        if (headers['if-none-match'] === etag) return { status: 304, headers: { etag }, body: '' };
        const size = Buffer.byteLength(text);
        const payload = this.hideLargeContent
          ? { type: 'file', encoding: 'none', size, name: path, path, sha, content: '' }
          : { type: 'file', encoding: 'base64', size, name: path, path, sha, content: wrap(Buffer.from(text).toString('base64')) };
        return json(200, payload, { etag });
      }
      if (method === 'PUT') {
        if (!auth) return error(404, 'Not Found');
        if (!canWrite) return error(403, 'Resource not accessible by personal access token');
        if (this.beforeWrite) {
          const hook = this.beforeWrite;
          this.beforeWrite = null;
          hook(this, entry);
        }
        if (!this.branches.has(body.branch)) return error(404, `Branch ${body.branch} not found`);
        const existing = this.file(body.branch, path);
        if (existing !== undefined && !body.sha) return error(422, 'Invalid request.\n\n"sha" wasn\'t supplied.');
        if (existing !== undefined && body.sha !== blobSha(existing)) return error(409, `${path} does not match ${body.sha}`);
        if (existing === undefined && body.sha) return error(409, `${path} does not match ${body.sha}`);
        const text = Buffer.from(body.content, 'base64').toString('utf8');
        this.branches.get(body.branch).set(path, text);
        this.blobs.set(blobSha(text), text);
        const commit = { branch: body.branch, message: body.message, author: body.author || null, path, text, sha: randomSha() };
        this.commits.push(commit);
        return json(existing === undefined ? 201 : 200, { content: { name: path, path, sha: blobSha(text) }, commit: { sha: commit.sha, message: body.message } });
      }
      return error(405, 'Method not allowed');
    }

    if (rest === 'git/blobs' && method === 'POST') {
      if (!auth) return error(404, 'Not Found');
      if (!canWrite) return error(403, 'Resource not accessible by personal access token');
      const text = body.encoding === 'base64' ? Buffer.from(body.content, 'base64').toString('utf8') : body.content;
      this.blobs.set(blobSha(text), text);
      return json(201, { sha: blobSha(text) });
    }
    if (rest.startsWith('git/blobs/') && method === 'GET') {
      const text = this.blobs.get(rest.slice('git/blobs/'.length));
      return text === undefined ? error(404, 'Not Found') : json(200, { sha: blobSha(text), encoding: 'base64', size: Buffer.byteLength(text), content: wrap(Buffer.from(text).toString('base64')) });
    }
    if (rest === 'git/trees' && method === 'POST') {
      if (!canWrite) return error(auth ? 403 : 404, auth ? 'Resource not accessible by personal access token' : 'Not Found');
      const sha = randomSha();
      const tree = body.tree.map(node => ({ path: node.path, mode: node.mode, type: node.type, sha: blobSha(node.content), content: node.content }));
      this.trees.set(sha, tree);
      return json(201, { sha, tree: tree.map(({ content, ...node }) => node) });
    }
    if (rest === 'git/commits' && method === 'POST') {
      if (!canWrite) return error(auth ? 403 : 404, auth ? 'Resource not accessible by personal access token' : 'Not Found');
      if (!this.trees.has(body.tree)) return error(422, 'Tree SHA does not exist');
      const sha = randomSha();
      this.pendingCommits.set(sha, { tree: body.tree, message: body.message, author: body.author || null, parents: body.parents });
      return json(201, { sha });
    }
    if (rest === 'git/refs' && method === 'POST') {
      if (!canWrite) return error(auth ? 403 : 404, auth ? 'Resource not accessible by personal access token' : 'Not Found');
      if (this.beforeWrite) {
        const hook = this.beforeWrite;
        this.beforeWrite = null;
        hook(this, entry);
      }
      const branch = body.ref.replace(/^refs\/heads\//, '');
      if (this.branches.has(branch)) return error(422, 'Reference already exists');
      const commit = this.pendingCommits.get(body.sha);
      if (!commit) return error(422, 'Object does not exist');
      const files = new Map();
      for (const node of this.trees.get(commit.tree)) {
        files.set(node.path, node.content);
        this.blobs.set(node.sha, node.content);
        this.commits.push({ branch, message: commit.message, author: commit.author, path: node.path, text: node.content, sha: body.sha, root: commit.parents.length === 0 });
      }
      this.branches.set(branch, files);
      return json(201, { ref: body.ref, object: { sha: body.sha } });
    }
    return error(404, 'Not Found');
  }

  // A fetch() lookalike for the Node tests.
  fetch() {
    return async (url, init = {}) => {
      if (this.offline) throw new TypeError('fetch failed');
      const result = this.handle({ method: init.method || 'GET', url: String(url), headers: init.headers || {}, body: init.body || null });
      const headers = new Map(Object.entries(result.headers || {}));
      return {
        status: result.status,
        ok: result.status >= 200 && result.status < 300,
        headers: { get: name => (headers.has(name.toLowerCase()) ? headers.get(name.toLowerCase()) : null) },
        json: async () => JSON.parse(result.body),
        text: async () => result.body,
      };
    };
  }
}

module.exports = { FakeGitHub, blobSha };
