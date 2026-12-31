'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, Menu, safeStorage, clipboard, net } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { Store } = require('./lib/store');
const util = require('./lib/util');
const { Cancelled } = util;
const auth = require('./lib/auth');
const installer = require('./lib/install');
const launch = require('./lib/launch');
const skinpack = require('./lib/skinpack');
const { decodePng } = require('./lib/png');

let win = null;
let store = null;
let op = null; // current install/play operation: { label, ctl }
let game = null; // running game ChildProcess
let stopRequested = false; // true when the user pressed Stop (so a non-zero exit is not an error)
let msFlow = null; // AbortController for a pending Microsoft sign-in

const send = (channel, payload) => {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
};

const manifestCache = () => path.join(app.getPath('userData'), 'version_manifest.json');
const dataDir = () => store.data.settings.dataDir;

/* ------------------------------------------------------------------ window */

function createWindow() {
  win = new BrowserWindow({
    width: 1040,
    height: 660,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#1b1f27',
    title: 'Orbixoom Launcher',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#14171d', symbolColor: '#e9ece6', height: 36 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
}

/* ------------------------------------------------------------------- state */

async function publicState() {
  const d = store.data;
  return {
    settings: d.settings,
    accounts: d.accounts.map((a) => store.publicAccount(a)),
    selectedAccount: d.selectedAccount,
    profiles: d.profiles,
    selectedProfile: d.selectedProfile,
    installed: await installer.listInstalled(dataDir()),
    busy: op ? op.label : null,
    gameRunning: !!game,
    totalMemMB: Math.floor(os.totalmem() / 1048576),
    appVersion: app.getVersion(),
  };
}

function handle(channel, fn) {
  ipcMain.handle(channel, async (_e, ...args) => {
    try {
      return { ok: true, data: await fn(...args) };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  });
}

async function runOp(label, fn) {
  if (op) throw new Error('Another install is already running. Wait for it to finish or cancel it.');
  const ctl = new AbortController();
  op = { label, ctl };
  send('op:state', { busy: label });
  try {
    return await fn(ctl.signal);
  } catch (e) {
    if (e instanceof Cancelled || ctl.signal.aborted) throw new Error('Cancelled');
    throw e;
  } finally {
    op = null;
    send('op:state', { busy: null });
  }
}

const progress = (p) => send('op:progress', p);

/* --------------------------------------------------------------- accounts */

async function getSession(account, signal) {
  if (account.type === 'offline') {
    return { name: account.username, uuid: account.uuid.replace(/-/g, ''), token: '0', userType: 'legacy' };
  }
  const t = store.tokens(account);
  if (t.mcToken && account.mcExpires - 120000 > Date.now()) {
    return { name: account.username, uuid: account.uuid, token: t.mcToken, userType: 'msa' };
  }
  const clientId = store.data.settings.msClientId.trim();
  if (!clientId) throw new Error('NO_CLIENT_ID');
  progress({ phase: 'Refreshing Microsoft sign-in', percent: 0 });
  const ms = await auth.msRefresh(clientId, t.refreshToken, signal);
  const full = await auth.completeLogin(ms, signal);
  const saved = store.upsertMicrosoft(full);
  return { name: saved.username, uuid: saved.uuid, token: full.mcToken, userType: 'msa' };
}

async function startMicrosoftLogin() {
  const clientId = store.data.settings.msClientId.trim();
  if (!clientId) throw new Error('NO_CLIENT_ID');
  if (msFlow) msFlow.abort();
  const ctl = new AbortController();
  msFlow = ctl;
  const device = await auth.msDeviceStart(clientId, ctl.signal);
  if (/^https:\/\//.test(device.verification_uri)) shell.openExternal(device.verification_uri);

  (async () => {
    try {
      const tokens = await auth.msDevicePoll(clientId, device, ctl.signal);
      send('ms:status', 'Signing in to Xbox Live and Minecraft');
      const full = await auth.completeLogin(tokens, ctl.signal);
      store.upsertMicrosoft(full);
      send('ms:done', await publicState());
    } catch (e) {
      if (!(e instanceof Cancelled) && !ctl.signal.aborted) send('ms:error', e.message);
    } finally {
      if (msFlow === ctl) msFlow = null;
    }
  })();

  return { user_code: device.user_code, verification_uri: device.verification_uri, expires_in: device.expires_in };
}

/* ------------------------------------------------------------------- play */

function pickProfileAndAccount() {
  const d = store.data;
  const account = d.accounts.find((a) => a.id === d.selectedAccount);
  if (!account) throw new Error('NO_ACCOUNT');
  const profile = d.profiles.find((p) => p.id === d.selectedProfile);
  if (!profile) throw new Error('Pick a profile first.');
  return { account, profile };
}

function gameDirFor(profile) {
  const s = store.data.settings;
  if (profile.gameDir) return profile.gameDir;
  return s.isolateProfiles ? path.join(dataDir(), 'instances', profile.id) : path.join(dataDir(), 'minecraft');
}

const skinsDir = () => path.join(app.getPath('userData'), 'skins');
const capesDir = () => path.join(app.getPath('userData'), 'capes');
const dataUrlOf = (file) => {
  try {
    return 'data:image/png;base64,' + fs.readFileSync(file).toString('base64');
  } catch {
    return null;
  }
};

/** Offline accounts get their chosen skin through a resource pack; other accounts get the pack removed. */
function syncSkinFor(account, gameDir, versionJson) {
  let png = null;
  if (account.type === 'offline' && account.look && account.look.skinId) {
    try {
      png = fs.readFileSync(path.join(skinsDir(), account.look.skinId + '.png'));
    } catch {
      /* skin file missing: fall back to the game default */
    }
  }
  return skinpack.syncSkinPack(gameDir, png, versionJson.releaseTime);
}

async function fetchRemoteLook(acc) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 30000);
  try {
    const session = await getSession(acc, ctl.signal);
    const prof = await auth.getProfile(session.token, ctl.signal);
    const skin = (prof.skins || []).find((x) => x.state === 'ACTIVE');
    const out = { skin: null, capes: [] };
    if (skin) {
      out.skin = {
        dataUrl: await auth.fetchTextureDataUrl(skin.url, ctl.signal),
        variant: String(skin.variant || 'CLASSIC').toLowerCase() === 'slim' ? 'slim' : 'classic',
      };
    }
    for (const c of prof.capes || []) {
      out.capes.push({
        id: c.id,
        alias: c.alias || 'Cape',
        active: c.state === 'ACTIVE',
        dataUrl: await auth.fetchTextureDataUrl(c.url, ctl.signal).catch(() => null),
      });
    }
    return out;
  } finally {
    clearTimeout(timer);
  }
}

async function lookState(withRemote) {
  const acc = store.data.accounts.find((a) => a.id === store.data.selectedAccount);
  const withUrl = (dir) => (x) => ({ ...x, dataUrl: dataUrlOf(path.join(dir, x.id + '.png')) });
  const out = {
    skins: store.data.skins.map(withUrl(skinsDir())).filter((x) => x.dataUrl),
    capes: store.data.capes.map(withUrl(capesDir())).filter((x) => x.dataUrl),
    active: (acc && acc.look) || { skinId: null, capeId: null },
    accountType: acc ? acc.type : null,
    remote: null,
    remoteError: '',
  };
  if (withRemote && acc && acc.type === 'microsoft') {
    try {
      out.remote = await fetchRemoteLook(acc);
    } catch (e) {
      out.remoteError = e instanceof Cancelled ? 'Minecraft took too long to answer.' : e.message;
    }
  }
  return out;
}

async function play() {
  if (game) throw new Error('The game is already running.');
  const { account, profile } = pickProfileAndAccount();
  const s = store.data.settings;

  await runOp('play', async (signal) => {
    progress({ phase: 'Signing in', percent: 0 });
    const session = await getSession(account, signal);
    const getManifestFn = () => installer.getManifest(manifestCache(), signal);

    const id = installer.ORBIXOOM_ID;
    await installer.stageOrbixoom(dataDir(), app.isPackaged
      ? path.join(process.resourcesPath, 'orbixoom-profile')
      : path.join(__dirname, '..', 'orbixoom-profile'));

    const customJava = profile.javaPath || s.javaPath;
    const { versionJson, assetIndex, javaExe } = await installer.installVersion({
      dataDir: dataDir(),
      id,
      getManifestFn,
      signal,
      verify: false,
      bundledJava: !customJava,
      threads: s.downloadThreads,
      onProgress: progress,
    });

    const java = customJava || javaExe;
    if (!fs.existsSync(java)) throw new Error(`Java was not found at ${java}`);

    progress({ phase: 'Preparing game files', percent: 100 });
    const gameDir = gameDirFor(profile);
    fs.mkdirSync(gameDir, { recursive: true });
    const d = installer.dirs(dataDir());
    const nativesDir = installer.extractNatives(dataDir(), id, versionJson);
    const { assetsRoot, gameAssets } = await installer.prepareLegacyAssets(
      dataDir(),
      assetIndex,
      versionJson.assetIndex.id,
      gameDir
    );

    // Never ask Java for more than ~80% of the PC's RAM: that is the most common reason a game closes instantly.
    const cap = Math.max(1024, Math.floor((os.totalmem() / 1048576) * 0.8));
    let memory = profile.memoryMB || s.memoryMB;
    const memNote = memory > cap ? `Memory lowered from ${memory} MB to ${cap} MB to fit this PC.\n` : '';
    if (memNote) memory = cap;

    const skinNote = syncSkinFor(account, gameDir, versionJson);

    const args = launch.buildArgs({
      versionJson,
      id,
      gameDir,
      session,
      javaMemoryMB: memory,
      extraJvmArgs: [s.jvmArgs, profile.jvmArgs].filter(Boolean).join(' '),
      resolution: { width: s.resolutionWidth, height: s.resolutionHeight },
      fullscreen: s.fullscreen,
      assetsRoot,
      gameAssets,
      nativesDir,
      libraryDir: d.libraries,
      versionsDir: d.versions,
      assetsDir: d.assets,
      profileName: profile.name,
    });

    progress({ phase: 'Starting Minecraft', percent: 100 });
    spawnGame({ java, args, gameDir, id, session, memNote: memNote + skinNote });
  });
}

function spawnGame({ java, args, gameDir, id, session, memNote }) {
  const s = store.data.settings;
  const detached = s.onLaunch === 'close';
  const child = launch.start({ javaExe: java, args, gameDir, detached });

  if (detached) {
    setTimeout(() => app.quit(), 1500);
    return;
  }

  game = child;
  stopRequested = false;
  send('game:started', { version: id, user: session.name });
  send('game:log', `Starting Minecraft ${id} as ${session.name}\nJava: ${java}\nGame folder: ${gameDir}\n${memNote || ''}`);

  const pipe = (stream) => stream.on('data', (d) => send('game:log', d.toString('utf8')));
  pipe(child.stdout);
  pipe(child.stderr);

  child.on('error', (e) => {
    send('game:log', `Could not start Java: ${e.message}\n`);
    game = null;
    send('game:exit', { code: -1 });
  });
  child.on('exit', (code) => {
    game = null;
    send('game:exit', { code, stopped: stopRequested });
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  if (s.onLaunch === 'minimize' && win) win.minimize();
}

/* ------------------------------------------------------------------- IPC */

function registerIpc() {
  handle('state:get', publicState);

  handle('settings:set', async (patch) => {
    const cur = store.data.settings;
    for (const [k, v] of Object.entries(patch || {})) {
      if (!(k in cur)) continue;
      if (typeof cur[k] === 'boolean') cur[k] = !!v;
      else if (typeof cur[k] === 'number') cur[k] = Number(v) || 0;
      else cur[k] = String(v);
    }
    cur.memoryMB = Math.min(Math.max(cur.memoryMB, 512), Math.max(1024, Math.floor(os.totalmem() / 1048576)));
    cur.downloadThreads = Math.min(Math.max(Math.round(cur.downloadThreads), 1), 32);
    if (!['keep', 'minimize', 'close'].includes(cur.onLaunch)) cur.onLaunch = 'keep';
    if (!cur.dataDir.trim()) throw new Error('The data folder cannot be empty.');
    fs.mkdirSync(cur.dataDir, { recursive: true });
    store.save();
    return publicState();
  });

  handle('accounts:addOffline', async (name) => {
    name = String(name || '').trim();
    if (!auth.validateOfflineName(name)) throw new Error('Use 3 to 16 letters, numbers or underscores.');
    if (store.data.accounts.some((a) => a.type === 'offline' && a.username.toLowerCase() === name.toLowerCase())) {
      throw new Error(`An offline account named ${name} already exists.`);
    }
    store.addOffline(name, auth.dashUuid(auth.offlineUuid(name)));
    return publicState();
  });
  handle('accounts:select', async (id) => {
    if (store.data.accounts.some((a) => a.id === id)) {
      store.data.selectedAccount = id;
      store.save();
    }
    return publicState();
  });
  handle('accounts:remove', async (id) => {
    store.removeAccount(id);
    return publicState();
  });
  handle('ms:start', startMicrosoftLogin);
  handle('ms:cancel', async () => {
    if (msFlow) msFlow.abort();
    msFlow = null;
  });

  handle('look:get', (withRemote) => lookState(!!withRemote));
  handle('look:addSkin', async ({ name, model, dataUrl }) => {
    const { buf, w, h } = decodePng(dataUrl, 200 * 1024);
    if (w !== 64 || h !== 64) throw new Error('Skins must be 64 × 64 pixels.');
    const sk = store.addSkin(name, model);
    fs.mkdirSync(skinsDir(), { recursive: true });
    fs.writeFileSync(path.join(skinsDir(), sk.id + '.png'), buf);
    return { look: await lookState(false), id: sk.id };
  });
  handle('look:addCape', async ({ name, dataUrl }) => {
    const { buf, w, h } = decodePng(dataUrl, 200 * 1024);
    if (!((w === 64 && h === 32) || (w === 22 && h === 17))) throw new Error('Capes must be 64 × 32 (or 22 × 17) pixels.');
    const c = store.addCape(name);
    fs.mkdirSync(capesDir(), { recursive: true });
    fs.writeFileSync(path.join(capesDir(), c.id + '.png'), buf);
    return { look: await lookState(false), id: c.id };
  });
  handle('look:removeSkin', async (id) => {
    store.removeSkin(String(id));
    fs.rmSync(path.join(skinsDir(), path.basename(String(id)) + '.png'), { force: true });
    return lookState(false);
  });
  handle('look:removeCape', async (id) => {
    store.removeCape(String(id));
    fs.rmSync(path.join(capesDir(), path.basename(String(id)) + '.png'), { force: true });
    return lookState(false);
  });
  handle('look:select', async ({ skinId, capeId }) => {
    if (!store.data.selectedAccount) throw new Error('NO_ACCOUNT');
    store.setLook(store.data.selectedAccount, { skinId, capeId });
    return lookState(false);
  });
  // Microsoft accounts only: push the chosen skin and/or cape to Minecraft's servers.
  handle('look:apply', async ({ skinId, msCapeId }) => {
    const acc = store.data.accounts.find((a) => a.id === store.data.selectedAccount);
    if (!acc || acc.type !== 'microsoft') throw new Error('Switch to a Microsoft account to change your skin on Minecraft.');
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 45000);
    try {
      const session = await getSession(acc, ctl.signal);
      if (skinId) {
        const sk = store.data.skins.find((x) => x.id === skinId);
        if (!sk) throw new Error('That skin is no longer in your library.');
        await auth.uploadSkin(session.token, fs.readFileSync(path.join(skinsDir(), sk.id + '.png')), sk.model, ctl.signal);
      }
      if (msCapeId !== undefined) await auth.setCape(session.token, msCapeId, ctl.signal);
    } catch (e) {
      if (e instanceof Cancelled) throw new Error('Minecraft took too long to answer. Try again.');
      throw e;
    } finally {
      clearTimeout(timer);
    }
    return lookState(true);
  });
  handle('dialog:image', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'PNG image', extensions: ['png'] }] });
    if (r.canceled) return null;
    const file = r.filePaths[0];
    if (fs.statSync(file).size > 2 * 1024 * 1024) throw new Error('That image is too large.');
    return { name: path.basename(file, path.extname(file)), dataUrl: 'data:image/png;base64,' + fs.readFileSync(file).toString('base64') };
  });

  handle('profiles:save', async (p) => {
    const saved = store.saveProfile(p || {});
    return { state: await publicState(), id: saved.id };
  });
  handle('profiles:delete', async (id) => {
    store.deleteProfile(id);
    return publicState();
  });
  handle('profiles:select', async (id) => {
    if (store.data.profiles.some((p) => p.id === id)) {
      store.data.selectedProfile = id;
      store.save();
    }
    return publicState();
  });

  handle('versions:list', async () => ({
    latest: { release: installer.ORBIXOOM_ID },
    versions: [{ id: installer.ORBIXOOM_ID, type: 'release', releaseTime: '2015-12-03' }],
  }));

  handle('versions:install', async (id, verify) => {
    id = String(id);
    if (id !== installer.ORBIXOOM_ID) throw new Error('Only Orbixoom 1.8.9 is supported.');
    await installer.stageOrbixoom(dataDir(), app.isPackaged
      ? path.join(process.resourcesPath, 'orbixoom-profile')
      : path.join(__dirname, '..', 'orbixoom-profile'));
    const s = store.data.settings;
    await runOp('install', async (signal) => {
      const getManifestFn = () => installer.getManifest(manifestCache(), signal);
      await installer.installVersion({
        dataDir: dataDir(),
        id,
        getManifestFn,
        signal,
        verify: !!verify,
        bundledJava: !s.javaPath,
        threads: s.downloadThreads,
        onProgress: progress,
      });
    });
    return publicState();
  });
  handle('versions:remove', async (id) => {
    if (id === installer.ORBIXOOM_ID) throw new Error('The bundled Orbixoom version cannot be removed.');
    if (op) throw new Error('Wait for the current install to finish first.');
    await installer.removeVersion(dataDir(), String(id));
    return publicState();
  });

  handle('game:play', play);
  handle('game:stop', async () => {
    if (game) {
      stopRequested = true;
      game.kill();
    }
  });
  handle('op:cancel', async () => {
    if (op) op.ctl.abort();
  });

  handle('app:openFolder', async (which) => {
    let target = dataDir();
    if (which === 'profile') {
      const p = store.data.profiles.find((x) => x.id === store.data.selectedProfile);
      if (p) target = gameDirFor(p);
    }
    fs.mkdirSync(target, { recursive: true });
    await shell.openPath(target);
  });
  handle('app:copy', async (text) => clipboard.writeText(String(text)));
  handle('app:openExternal', async (url) => {
    if (/^https:\/\//.test(String(url))) await shell.openExternal(url);
  });
  handle('dialog:folder', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });
  handle('client:import', async () => {
    if (op || game) throw new Error('Stop the game and wait for downloads before importing.');
    const r = await dialog.showOpenDialog(win, {
      properties: ['openFile'],
      filters: [{ name: 'Client JAR', extensions: ['jar'] }],
    });
    if (r.canceled) return false;
    const source = r.filePaths[0];
    const zip = new (require('adm-zip'))(source);
    if (!zip.getEntry('net/minecraft/client/main/Main.class')) {
      throw new Error('Choose a compatible Minecraft client JAR.');
    }
    const dir = path.join(installer.dirs(dataDir()).versions, installer.ORBIXOOM_ID);
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dir, installer.ORBIXOOM_ID + '.jar');
    if (path.resolve(source) !== path.resolve(target)) fs.copyFileSync(source, target);
    return true;
  });
  handle('dialog:java', async () => {
    const r = await dialog.showOpenDialog(win, {
      properties: ['openFile'],
      filters: [{ name: 'Java', extensions: ['exe'] }],
    });
    return r.canceled ? null : r.filePaths[0];
  });
}

/* -------------------------------------------------------------- bootstrap */

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  app.whenReady().then(() => {
    app.setAppUserModelId('local.orbixoom.launcher');
    util.setFetch((url, init) => net.fetch(url, init));
    Menu.setApplicationMenu(null);

    const secret = {
      encrypt: (s) =>
        safeStorage.isEncryptionAvailable() ? 'enc:' + safeStorage.encryptString(s).toString('base64') : 'raw:' + s,
      decrypt: (s) =>
        s.startsWith('enc:') ? safeStorage.decryptString(Buffer.from(s.slice(4), 'base64')) : s.slice(4),
    };
    store = new Store(
      path.join(app.getPath('userData'), 'config.json'),
      path.join(app.getPath('appData'), '.orbixoom-launcher'),
      secret,
      Math.floor(os.totalmem() / 1048576)
    );
    registerIpc();
    createWindow();
  });

  app.on('window-all-closed', () => app.quit());
}
