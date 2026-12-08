'use strict';
/*
 * Saves the tracker state as one JSON file on a branch of the GitHub repository.
 *
 * Every save is a commit, so the branch history is a permanent record of who changed
 * what and when. A save always starts from the latest saved file and is refused by
 * GitHub if somebody else saved in between; the save is then repeated on top of their
 * change, so two people never overwrite each other.
 *
 * Reading needs no key (the repository is public). Saving needs the team key: a
 * fine-grained GitHub token that may write the repository's contents. The key is only
 * ever sent to api.github.com.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.GitHubStore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const MESSAGES = {
    auth: 'This team key no longer works (expired, revoked or mistyped). Ask for the current key.',
    forbidden: 'This key is not allowed to save here. It needs "Contents: Read and write" on the repository.',
    'rate-limit': 'GitHub is limiting requests right now. Try again in a few minutes.',
    conflict: 'Someone else saved at the same moment.',
    network: 'Could not reach GitHub. Check the connection and try again.',
    server: 'GitHub had a problem. Try again in a moment.',
    'not-found': 'The saved tracker file was not found.',
    invalid: 'GitHub did not accept the change.',
    damaged: 'The saved tracker file could not be read, so nothing was overwritten.',
  };

  class StoreError extends Error {
    constructor(code, detail, extra) {
      super(MESSAGES[code] || detail || 'Something went wrong.');
      this.name = 'StoreError';
      this.code = code;
      this.detail = detail || '';
      Object.assign(this, extra || {});
    }
  }

  // Text <-> base64 that is safe for any Unicode text and for large files.
  function encodeBase64(text) {
    const bytes = new TextEncoder().encode(text);
    let binary = '';
    for (let index = 0; index < bytes.length; index += 0x8000) {
      binary += String.fromCharCode.apply(null, bytes.subarray(index, index + 0x8000));
    }
    return btoa(binary);
  }
  function decodeBase64(encoded) {
    const binary = atob(String(encoded).replace(/\s+/g, ''));
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  }

  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

  function createStore(options) {
    const storage = options.storage || {};
    for (const field of ['owner', 'repo', 'branch', 'path']) {
      if (typeof storage[field] !== 'string' || !storage[field]) throw new Error(`Storage setting "${field}" is missing.`);
    }
    const fetchImpl = options.fetch || ((...args) => globalThis.fetch(...args));
    const apiBase = (options.apiBase || 'https://api.github.com').replace(/\/$/, '');
    const rawBase = (options.rawBase || 'https://raw.githubusercontent.com').replace(/\/$/, '');
    const wait = options.sleep || sleep;
    const repoUrl = `${apiBase}/repos/${encodeURIComponent(storage.owner)}/${encodeURIComponent(storage.repo)}`;
    const filePath = storage.path.split('/').map(encodeURIComponent).join('/');
    let token = options.token || null;

    async function call(method, url, body, headers) {
      // Only headers that GitHub documents as accepted from web pages (Accept, Authorization,
      // Content-Type, If-None-Match): anything else would make the browser block the call.
      const init = {
        method,
        cache: 'no-store',
        headers: { Accept: 'application/vnd.github+json', ...(headers || {}) },
      };
      if (token) init.headers.Authorization = `Bearer ${token}`;
      if (body !== undefined) {
        init.headers['Content-Type'] = 'application/json';
        init.body = JSON.stringify(body);
      }
      let response;
      try {
        response = await fetchImpl(url, init);
      } catch (error) {
        throw new StoreError('network', String(error && error.message || error));
      }
      let json = null;
      if (response.status !== 304 && response.status !== 204) {
        try { json = await response.json(); } catch { json = null; }
      }
      return { status: response.status, json, headers: response.headers };
    }

    function failure(result) {
      const message = result.json && typeof result.json.message === 'string' ? result.json.message : '';
      const header = name => (result.headers && typeof result.headers.get === 'function' ? result.headers.get(name) : null);
      if (result.status === 401) return new StoreError('auth', message);
      if (result.status === 403 || result.status === 429) {
        if (result.status === 429 || header('x-ratelimit-remaining') === '0' || header('retry-after') || /rate limit/i.test(message)) {
          return new StoreError('rate-limit', message, { resetAt: Number(header('x-ratelimit-reset')) || null, retryAfter: Number(header('retry-after')) || null });
        }
        return new StoreError('forbidden', message);
      }
      if (result.status === 404) return new StoreError('not-found', message);
      if (result.status === 409) return new StoreError('conflict', message);
      if (result.status === 422) return new StoreError(/sha|already exists|fast.forward/i.test(message) ? 'conflict' : 'invalid', message);
      if (result.status >= 500) return new StoreError('server', message);
      return new StoreError('invalid', message || `Unexpected response ${result.status}`);
    }

    // Latest saved file through the API. Needs the key only for the higher request allowance.
    async function read(previous) {
      const url = `${repoUrl}/contents/${filePath}?ref=${encodeURIComponent(storage.branch)}`;
      const result = await call('GET', url, undefined, previous && previous.etag ? { 'If-None-Match': previous.etag } : undefined);
      if (result.status === 304) return { notModified: true };
      if (result.status === 404) {
        const message = result.json && result.json.message || '';
        return { text: null, sha: null, etag: null, missing: /no commit found/i.test(message) ? 'branch' : 'file' };
      }
      if (result.status !== 200) throw failure(result);
      const file = result.json;
      if (!file || Array.isArray(file) || file.type !== 'file' || typeof file.sha !== 'string') throw new StoreError('damaged', 'Unexpected file listing.');
      let encoded = file.content;
      if (!encoded && file.size > 0) {
        // Files above 1 MB come without content; the blob endpoint serves up to 100 MB.
        const blob = await call('GET', `${repoUrl}/git/blobs/${file.sha}`);
        if (blob.status !== 200 || !blob.json || blob.json.encoding !== 'base64') throw failure(blob);
        encoded = blob.json.content;
      }
      let text;
      try { text = decodeBase64(encoded || ''); } catch { throw new StoreError('damaged', 'File is not valid UTF-8 text.'); }
      return { text, sha: file.sha, etag: result.headers && result.headers.get ? result.headers.get('etag') : null, missing: null };
    }

    // Keyless copy for people who only look. GitHub may serve it a few minutes late.
    async function readPublic() {
      const url = `${rawBase}/${encodeURIComponent(storage.owner)}/${encodeURIComponent(storage.repo)}/${encodeURIComponent(storage.branch)}/${filePath}?t=${Date.now()}`;
      let response;
      try {
        response = await fetchImpl(url, { cache: 'no-store' });
      } catch (error) {
        throw new StoreError('network', String(error && error.message || error));
      }
      if (response.status === 404) return { text: null, missing: 'file' };
      if (!response.ok) throw new StoreError(response.status >= 500 ? 'server' : 'invalid', `Unexpected response ${response.status}`);
      return { text: await response.text(), missing: null };
    }

    function identity(author) {
      // The saved history shows the analyst's name. The address is a placeholder that cannot
      // belong to anyone, so no GitHub account or real mailbox is attached to the entry.
      return author && author.name ? { name: String(author.name).slice(0, 100), email: author.email || 'model-tracker@noreply.invalid' } : undefined;
    }

    async function write(text, details) {
      const body = { message: details.message || 'Update model tracker', content: encodeBase64(text), branch: storage.branch };
      if (details.sha) body.sha = details.sha;
      const who = identity(details.author);
      if (who) { body.author = who; body.committer = who; }
      const result = await call('PUT', `${repoUrl}/contents/${filePath}`, body);
      if (result.status === 200 || result.status === 201) {
        return { sha: result.json && result.json.content ? result.json.content.sha : null, commit: result.json && result.json.commit ? result.json.commit.sha : null };
      }
      if (result.status === 404 && /branch .*not found/i.test(result.json && result.json.message || '')) throw new StoreError('no-branch', result.json.message);
      throw failure(result);
    }

    // First save ever: start the data branch as its own history holding just this file.
    async function createBranch(text, details) {
      const tree = await call('POST', `${repoUrl}/git/trees`, { tree: [{ path: storage.path, mode: '100644', type: 'blob', content: text }] });
      if (tree.status !== 201) throw failure(tree);
      const commitBody = { message: details.message || 'Start model tracker data', tree: tree.json.sha, parents: [] };
      const who = identity(details.author);
      if (who) { commitBody.author = who; commitBody.committer = who; }
      const commit = await call('POST', `${repoUrl}/git/commits`, commitBody);
      if (commit.status !== 201) throw failure(commit);
      const ref = await call('POST', `${repoUrl}/git/refs`, { ref: `refs/heads/${storage.branch}`, sha: commit.json.sha });
      if (ref.status !== 201) throw failure(ref);
      const entry = (tree.json.tree || []).find(node => node.path === storage.path);
      return { sha: entry ? entry.sha : null, commit: commit.json.sha };
    }

    // Read the latest file, let `transform` produce the new text, save; repeat on top of
    // the newer file whenever somebody else saved first. `transform` returns the new text,
    // or { text, message } to word the history entry itself, or null when there is nothing
    // to change (the file is then left alone and its history gets no entry).
    async function update(transform, details) {
      const options = details || {};
      const attempts = options.attempts || 6;
      let lastError = null;
      for (let attempt = 0; attempt < attempts; attempt += 1) {
        if (attempt) await wait(150 * attempt + Math.floor(Math.random() * 200));
        const current = await read();
        const produced = await transform(current.text, current);
        const detailed = produced !== null && typeof produced === 'object';
        const next = detailed ? produced.text : produced;
        if (next === null || next === undefined || next === current.text) {
          return { text: current.text, sha: current.sha, commit: null, unchanged: true, attempts: attempt + 1 };
        }
        if (typeof next !== 'string') throw new Error('The new tracker file must be text.');
        const info = { ...options, message: (detailed && produced.message) || options.message };
        try {
          const saved = current.missing === 'branch'
            ? await createBranch(next, info)
            : await write(next, { ...info, sha: current.sha });
          return { text: next, sha: saved.sha, commit: saved.commit, attempts: attempt + 1 };
        } catch (error) {
          // 'no-branch': the branch vanished between read and write; the next round starts it again.
          if (error.code !== 'conflict' && error.code !== 'no-branch') throw error;
          lastError = error;
        }
      }
      throw new StoreError('conflict', lastError ? lastError.detail : '', { exhausted: true });
    }

    // Confirms the key can save, without touching any branch: GitHub stores a tiny
    // unreferenced blob, which it later discards.
    async function checkKey() {
      if (!token) throw new StoreError('auth', 'No key.');
      const result = await call('POST', `${repoUrl}/git/blobs`, { content: 'model tracker key check', encoding: 'utf-8' });
      if (result.status === 201) return { ok: true };
      if (result.status === 404) throw new StoreError('forbidden', result.json && result.json.message || '');
      throw failure(result);
    }

    return {
      storage,
      setToken(value) { token = value || null; },
      hasToken() { return Boolean(token); },
      read,
      readPublic,
      write,
      createBranch,
      update,
      checkKey,
      historyUrl: `https://github.com/${encodeURIComponent(storage.owner)}/${encodeURIComponent(storage.repo)}/commits/${encodeURIComponent(storage.branch)}/${filePath}`,
    };
  }

  return { createStore, StoreError, encodeBase64, decodeBase64, MESSAGES };
});
