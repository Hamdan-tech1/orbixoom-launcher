'use strict';
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const AdmZip = require('adm-zip');
const { fetchJson, readJson, writeJson, fileOk, download, pool, Cancelled } = require('./util');
const { JAVA_PLATFORM, resolveLibraries } = require('./rules');

const MANIFEST_URL = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json';
const RUNTIME_INDEX_URL =
  'https://launchermeta.mojang.com/v1/products/java-runtime/2ec0cc96c44e5a76b9c8b7c39df7210883d12871/all.json';
const ASSET_BASE = 'https://resources.download.minecraft.net';
const ORBIXOOM_ID = 'Orbixoom-1.8.9';

// The client is shipped with the launcher. Never replace it with Mojang's vanilla jar.
async function stageOrbixoom(dataDir, bundleDir) {
  const dest = path.join(dirs(dataDir).versions, ORBIXOOM_ID);
  await fsp.mkdir(dest, { recursive: true });
  for (const ext of ['jar', 'json']) {
    const name = ORBIXOOM_ID + '.' + ext;
    const target = path.join(dest, name);
    const source = path.join(bundleDir, name);
    const a = await fsp.stat(source).catch(() => null);
    const b = await fsp.stat(target).catch(() => null);
    if (!a) {
      if (b) continue;
      throw new Error('Import your local Orbixoom client JAR from Launcher settings first.');
    }
      if (!b || a.size !== b.size || Math.abs(a.mtimeMs - b.mtimeMs) > 2000) {
      await fsp.copyFile(source, target);
      await fsp.utimes(target, a.atime, a.mtime);
    }
  }
}

const KIND_LABEL = {
  game: 'game files',
  libraries: 'libraries',
  assets: 'game assets',
  logging: 'logging config',
  java: 'Java runtime',
};

function dirs(dataDir) {
  return {
    versions: path.join(dataDir, 'versions'),
    libraries: path.join(dataDir, 'libraries'),
    assets: path.join(dataDir, 'assets'),
    runtime: path.join(dataDir, 'runtime'),
  };
}

const relPath = (rel) => rel.split('/');

/** Fetch Mojang's version list, falling back to the last saved copy when offline. */
async function getManifest(cacheFile, signal) {
  try {
    const m = await fetchJson(MANIFEST_URL, { signal, retries: 2 });
    await writeJson(cacheFile, m).catch(() => {});
    return m;
  } catch (e) {
    if (e instanceof Cancelled) throw e;
    try {
      return await readJson(cacheFile);
    } catch {
      throw new Error(
        'Could not reach Mojang to get the version list and there is no saved copy yet. Check your internet connection.'
      );
    }
  }
}

async function getVersionJson(dataDir, id, getManifestFn, signal, refresh) {
  const file = path.join(dirs(dataDir).versions, id, id + '.json');
  // This custom profile is not part of Mojang's version manifest.
  if (id === ORBIXOOM_ID) return readJson(file);
  if (!refresh) {
    try {
      return await readJson(file);
    } catch {
      /* not installed yet */
    }
  }
  try {
    const manifest = await getManifestFn();
    const entry = manifest.versions.find((v) => v.id === id);
    if (!entry) throw new Error(`Version ${id} is not in Mojang's version list.`);
    const json = await fetchJson(entry.url, { signal });
    await writeJson(file, json);
    return json;
  } catch (e) {
    if (e instanceof Cancelled) throw e;
    if (refresh) {
      // Verifying while offline: fall back to the copy we already have.
      try {
        return await readJson(file);
      } catch {
        /* nothing local either */
      }
    }
    throw e;
  }
}

async function getAssetIndex(dataDir, versionJson, signal, refresh) {
  const ai = versionJson.assetIndex;
  if (!ai) throw new Error('This version has no asset index.');
  const file = path.join(dirs(dataDir).assets, 'indexes', ai.id + '.json');
  if (!refresh) {
    try {
      return await readJson(file);
    } catch {
      /* fetch below */
    }
  }
  try {
    const json = await fetchJson(ai.url, { signal });
    await writeJson(file, json);
    return json;
  } catch (e) {
    if (e instanceof Cancelled) throw e;
    if (refresh) {
      try {
        return await readJson(file);
      } catch {
        /* nothing local either */
      }
    }
    throw e;
  }
}

/** Locate (and describe the files of) Mojang's bundled Java runtime for a component like "java-runtime-gamma". */
async function getRuntime(dataDir, component, signal, refresh) {
  const root = path.join(dirs(dataDir).runtime, component, JAVA_PLATFORM, component);
  const cache = path.join(dirs(dataDir).runtime, component, JAVA_PLATFORM + '.manifest.json');
  let manifest = null;
  if (!refresh) {
    try {
      manifest = await readJson(cache);
    } catch {
      /* fetch below */
    }
  }
  if (!manifest) {
    const all = await fetchJson(RUNTIME_INDEX_URL, { signal });
    const entry = all[JAVA_PLATFORM] && all[JAVA_PLATFORM][component] && all[JAVA_PLATFORM][component][0];
    if (!entry) {
      throw new Error(
        `Mojang has no Java runtime "${component}" for ${JAVA_PLATFORM}. Set a Java path in Settings instead.`
      );
    }
    manifest = await fetchJson(entry.manifest.url, { signal });
    await writeJson(cache, manifest);
  }
  const tasks = [];
  for (const [rel, f] of Object.entries(manifest.files)) {
    const raw = f.type === 'file' && f.downloads && f.downloads.raw;
    if (raw) tasks.push({ kind: 'java', url: raw.url, path: path.join(root, ...relPath(rel)), sha1: raw.sha1, size: raw.size });
  }
  return { javaExe: path.join(root, 'bin', 'java.exe'), tasks };
}

/**
 * Make sure everything needed to run `id` is on disk. Downloads only what is missing
 * (or, with verify, anything whose SHA-1 does not match).
 * Returns { versionJson, assetIndex, javaExe }.
 */
async function installVersion({ dataDir, id, getManifestFn, signal, verify, bundledJava, threads, onProgress }) {
  const d = dirs(dataDir);
  const report = (phase, percent) => onProgress && onProgress({ phase, percent });
  const check = () => {
    if (signal.aborted) throw new Cancelled();
  };

  report('Reading version info', 0);
  const versionJson = await getVersionJson(dataDir, id, getManifestFn, signal, verify);
  check();
  const assetIndex = await getAssetIndex(dataDir, versionJson, signal, verify);
  check();

  const byPath = new Map();
  const add = (kind, url, file, sha1, size) => {
    if (url && !byPath.has(file)) byPath.set(file, { kind, url, path: file, sha1, size });
  };

  const client = versionJson.downloads && versionJson.downloads.client;
  if (id === ORBIXOOM_ID) {
    if (!fs.existsSync(path.join(d.versions, id, id + '.jar'))) throw new Error('Orbixoom client is missing. Reinstall the launcher.');
  } else {
    if (!client) throw new Error('This version has no client download.');
    add('game', client.url, path.join(d.versions, id, id + '.jar'), client.sha1, client.size);
  }

  const { artifacts, natives } = resolveLibraries(versionJson);
  for (const l of artifacts.concat(natives)) {
    add('libraries', l.url, path.join(d.libraries, ...relPath(l.rel)), l.sha1, l.size);
  }

  const logFile = versionJson.logging && versionJson.logging.client && versionJson.logging.client.file;
  if (logFile) add('logging', logFile.url, path.join(d.assets, 'log_configs', logFile.id), logFile.sha1, logFile.size);

  for (const obj of Object.values(assetIndex.objects || {})) {
    const sub = obj.hash.slice(0, 2);
    add('assets', `${ASSET_BASE}/${sub}/${obj.hash}`, path.join(d.assets, 'objects', sub, obj.hash), obj.hash, obj.size);
  }

  let javaExe = null;
  if (bundledJava) {
    const component = (versionJson.javaVersion && versionJson.javaVersion.component) || 'jre-legacy';
    report('Looking up Java runtime', 0);
    const rt = await getRuntime(dataDir, component, signal, verify);
    javaExe = rt.javaExe;
    for (const t of rt.tasks) if (!byPath.has(t.path)) byPath.set(t.path, t);
  }
  check();

  report(verify ? 'Verifying files' : 'Checking files', 0);
  const all = [...byPath.values()];
  const missing = [];
  await pool(all, 64, async (t) => {
    check();
    if (!(await fileOk(t.path, t, verify))) missing.push(t);
  });

  if (missing.length) {
    const total = missing.reduce((s, t) => s + (t.size || 0), 0);
    let bytes = 0;
    let finished = 0;
    let kind = missing[0].kind;
    let lastEmit = 0;
    const emit = (force) => {
      const now = Date.now();
      if (!force && now - lastEmit < 100) return;
      lastEmit = now;
      const pct = total ? Math.min(99, Math.round((bytes / total) * 100)) : Math.round((finished / missing.length) * 100);
      report(`Downloading ${KIND_LABEL[kind] || 'files'} (${finished}/${missing.length})`, pct);
    };

    const ctl = new AbortController();
    const onAbort = () => ctl.abort();
    signal.addEventListener('abort', onAbort);
    try {
      await pool(missing, threads || 16, async (t) => {
        kind = t.kind;
        await download(t, {
          signal: ctl.signal,
          onBytes: (n) => {
            bytes += n;
            emit(false);
          },
        });
        finished++;
        emit(false);
      });
    } catch (e) {
      ctl.abort();
      throw signal.aborted ? new Cancelled() : e;
    } finally {
      signal.removeEventListener('abort', onAbort);
    }
  }

  report('Ready', 100);
  return { versionJson, assetIndex, javaExe };
}

/** Unpack legacy native jars (pre-1.19 style) into versions/<id>/natives. */
function extractNatives(dataDir, id, versionJson) {
  const d = dirs(dataDir);
  const out = path.join(d.versions, id, 'natives');
  fs.mkdirSync(out, { recursive: true });
  const { natives } = resolveLibraries(versionJson);
  for (const n of natives) {
    const zip = new AdmZip(path.join(d.libraries, ...relPath(n.rel)));
    for (const e of zip.getEntries()) {
      if (e.isDirectory) continue;
      if (n.exclude.some((x) => e.entryName.startsWith(x))) continue;
      const target = path.resolve(out, e.entryName);
      if (!target.startsWith(out + path.sep)) continue; // zip-slip guard
      try {
        if (fs.existsSync(target) && fs.statSync(target).size === e.header.size) continue;
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, e.getData());
      } catch {
        /* a DLL still in use by a running game; the existing copy is fine */
      }
    }
  }
  return out;
}

/** Pre-1.7 style asset indexes expect real file names instead of hashed objects. */
async function prepareLegacyAssets(dataDir, assetIndex, assetId, gameDir) {
  const d = dirs(dataDir);
  let assetsRoot = d.assets;
  let gameAssets = d.assets;
  if (!(assetIndex.virtual || assetIndex.map_to_resources)) return { assetsRoot, gameAssets };

  const target = assetIndex.map_to_resources
    ? path.join(gameDir, 'resources')
    : path.join(d.assets, 'virtual', assetId);
  for (const [name, obj] of Object.entries(assetIndex.objects)) {
    const dest = path.join(target, ...relPath(name));
    if (await fileOk(dest, { size: obj.size })) continue;
    await fsp.mkdir(path.dirname(dest), { recursive: true });
    await fsp.copyFile(path.join(d.assets, 'objects', obj.hash.slice(0, 2), obj.hash), dest);
  }
  if (assetIndex.virtual) gameAssets = path.join(d.assets, 'virtual', assetId);
  if (assetIndex.map_to_resources) gameAssets = target;
  return { assetsRoot, gameAssets };
}

async function listInstalled(dataDir) {
  const root = dirs(dataDir).versions;
  let names = [];
  try {
    names = await fsp.readdir(root);
  } catch {
    return [];
  }
  const out = [];
  for (const id of names) {
    if (fs.existsSync(path.join(root, id, id + '.json')) && fs.existsSync(path.join(root, id, id + '.jar'))) out.push(id);
  }
  return out;
}

async function removeVersion(dataDir, id) {
  if (!id || id.includes('..') || id.includes('/') || id.includes('\\')) throw new Error('Invalid version id.');
  await fsp.rm(path.join(dirs(dataDir).versions, id), { recursive: true, force: true });
}

module.exports = {
  ORBIXOOM_ID,
  stageOrbixoom,
  dirs,
  getManifest,
  installVersion,
  extractNatives,
  prepareLegacyAssets,
  listInstalled,
  removeVersion,
};
