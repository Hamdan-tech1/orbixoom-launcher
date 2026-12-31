'use strict';
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');

const UA = 'OrbixoomLauncher/1.0';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Cancelled extends Error {
  constructor() {
    super('Cancelled');
    this.name = 'Cancelled';
  }
}

/* ---------- fetch layer ----------
 * In the packaged app main.js swaps in Electron's net.fetch, which uses Windows' certificate store and proxy
 * settings. That avoids the classic "fetch failed" caused by antivirus HTTPS scanning or corporate proxies.
 * Tests (and anything outside Electron) use Node's built-in fetch.
 */
let fetchImpl = (...a) => globalThis.fetch(...a);
const netFetch = (...a) => fetchImpl(...a);
function setFetch(f) {
  fetchImpl = f;
}

/** Turn low-level network errors into something a person can act on. */
function friendlyNetError(e) {
  const code = (e && e.cause && (e.cause.code || e.cause.message)) || '';
  const text = String((e && e.message) || e) + ' ' + code;
  if (/CERT|SSL|certificate|UNABLE_TO_VERIFY|SELF_SIGNED/i.test(text)) {
    return 'a security program or proxy is blocking secure connections (certificate error)';
  }
  if (/INTERNET_DISCONNECTED|NAME_NOT_RESOLVED|ENOTFOUND|EAI_AGAIN|NETWORK_CHANGED|ENETUNREACH/i.test(text)) {
    return 'no internet connection';
  }
  if (/timed out|TIMED_OUT|ETIMEDOUT|stalled/i.test(text)) return 'the connection timed out';
  if (/ECONNRESET|CONNECTION_RESET|CONNECTION_CLOSED|CONNECTION_REFUSED|ECONNREFUSED|EPIPE|aborted/i.test(text)) {
    return 'the connection was interrupted';
  }
  return String((e && e.message) || e);
}

/** An AbortSignal that fires when `signal` does OR when nothing has happened for `ms` (call touch() on progress). */
function guarded(signal, ms) {
  const ctl = new AbortController();
  let timedOut = false;
  let timer = null;
  const onAbort = () => ctl.abort();
  if (signal) {
    if (signal.aborted) ctl.abort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  const touch = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timedOut = true;
      ctl.abort();
    }, ms);
  };
  touch();
  return {
    signal: ctl.signal,
    touch,
    get timedOut() {
      return timedOut;
    },
    done() {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    },
  };
}

async function fetchJson(url, { signal, retries = 3, timeoutMs = 20000 } = {}) {
  let lastErr;
  for (let i = 0; i < retries; i++) {
    if (signal && signal.aborted) throw new Cancelled();
    const g = guarded(signal, timeoutMs);
    try {
      const res = await netFetch(url, { signal: g.signal, headers: { 'User-Agent': UA, Accept: 'application/json' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (e) {
      if (signal && signal.aborted) throw new Cancelled();
      lastErr = g.timedOut ? new Error('timed out') : e;
      await sleep(400 * (i + 1));
    } finally {
      g.done();
    }
  }
  throw new Error(`Could not reach ${new URL(url).host}: ${friendlyNetError(lastErr)}.`);
}

async function readJson(file) {
  return JSON.parse(await fsp.readFile(file, 'utf8'));
}

/** Windows antivirus/indexers sometimes hold a freshly written file for a moment; retry the rename. */
async function safeRename(from, to) {
  for (let i = 0; ; i++) {
    try {
      await fsp.rename(from, to);
      return;
    } catch (e) {
      if (i >= 6 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e;
      await sleep(150 * (i + 1));
    }
  }
}

async function writeJson(file, data) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  await fsp.writeFile(tmp, JSON.stringify(data));
  await safeRename(tmp, file);
}

async function sha1File(file) {
  const h = crypto.createHash('sha1');
  for await (const chunk of fs.createReadStream(file)) h.update(chunk);
  return h.digest('hex');
}

/** True when the file exists, matches the expected size, and (if verify) the expected SHA-1. */
async function fileOk(file, { sha1, size } = {}, verify = false) {
  try {
    const st = await fsp.stat(file);
    if (!st.isFile()) return false;
    if (size != null && st.size !== size) return false;
    if (verify && sha1) return (await sha1File(file)) === sha1;
    return true;
  } catch {
    return false;
  }
}

/**
 * Download task.url to task.path, verifying task.sha1 when given.
 * Retries on any failure; gives up on a connection that sends nothing for stallMs.
 * onBytes(n) is called as bytes arrive; a negative value rolls back a failed attempt.
 */
async function download(task, { signal, onBytes, attempts = 4, stallMs = 30000 } = {}) {
  await fsp.mkdir(path.dirname(task.path), { recursive: true });
  const tmp = task.path + '.part';
  let lastErr;
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (signal && signal.aborted) throw new Cancelled();
    let counted = 0;
    const g = guarded(signal, stallMs);
    try {
      const res = await netFetch(task.url, { signal: g.signal, headers: { 'User-Agent': UA } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const src = Readable.fromWeb(res.body);
      src.on('data', (c) => {
        counted += c.length;
        g.touch();
        if (onBytes) onBytes(c.length);
      });
      await pipeline(src, fs.createWriteStream(tmp));
      if (task.sha1) {
        const got = await sha1File(tmp);
        if (got !== task.sha1) throw new Error('checksum mismatch');
      }
      await safeRename(tmp, task.path);
      return;
    } catch (e) {
      if (onBytes && counted) onBytes(-counted);
      await fsp.rm(tmp, { force: true }).catch(() => {});
      if (signal && signal.aborted) throw new Cancelled();
      lastErr = g.timedOut ? new Error('stalled, timed out') : e;
      if (attempt < attempts - 1) await sleep(500 * (attempt + 1));
    } finally {
      g.done();
    }
  }
  throw new Error(`Could not download ${path.basename(task.path)}: ${friendlyNetError(lastErr)}`);
}

/** Run worker(item) over items with at most `limit` in flight. Stops handing out work after a failure. */
async function pool(items, limit, worker) {
  let next = 0;
  let failed = false;
  const runners = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (!failed) {
      const i = next++;
      if (i >= items.length) return;
      try {
        await worker(items[i], i);
      } catch (e) {
        failed = true;
        throw e;
      }
    }
  });
  await Promise.all(runners);
}

/** Split a command-line style string into args, honouring "double" and 'single' quotes. */
function splitArgs(s) {
  const out = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(s || ''))) out.push(m[1] !== undefined ? m[1] : m[2] !== undefined ? m[2] : m[3]);
  return out;
}

module.exports = {
  UA, sleep, Cancelled, netFetch, setFetch, friendlyNetError, guarded,
  fetchJson, readJson, writeJson, safeRename, sha1File, fileOk, download, pool, splitArgs,
};
