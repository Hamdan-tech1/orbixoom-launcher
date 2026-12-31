'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const newId = () => crypto.randomBytes(6).toString('hex');

function defaults(dataDir, totalMemMB) {
  // Leave plenty of RAM for Windows: 4 GB on big machines, less on small ones.
  const memoryMB = totalMemMB >= 12288 ? 4096 : totalMemMB >= 6144 ? 3072 : 2048;
  return {
    settings: {
      dataDir,
      javaPath: '', // empty = use Mojang's bundled runtime
      memoryMB,
      jvmArgs: '',
      onLaunch: 'keep', // keep | minimize | close
      showLogOnLaunch: true,
      isolateProfiles: true,
      downloadThreads: 16,
      resolutionWidth: 0,
      resolutionHeight: 0,
      fullscreen: false,
      msClientId: '',
    },
    accounts: [],
    selectedAccount: null,
    profiles: [{ id: 'orbixoom', name: 'Orbixoom', version: 'Orbixoom-1.8.9', memoryMB: 0, jvmArgs: '', javaPath: '', gameDir: '' }],
    selectedProfile: null,
    skins: [], // uploaded skins: { id, name, model: 'classic' | 'slim' } (PNG saved as <id>.png)
    capes: [], // uploaded capes (launcher preview only): { id, name }
  };
}

/**
 * secret: { encrypt(str) -> str, decrypt(str) -> str } used for tokens at rest.
 */
class Store {
  constructor(file, defaultDataDir, secret, totalMemMB = 8192) {
    this.file = file;
    this.secret = secret;
    this.data = defaults(defaultDataDir, totalMemMB);
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      this.data.settings = { ...this.data.settings, ...(saved.settings || {}) };
      if (Array.isArray(saved.accounts)) this.data.accounts = saved.accounts;
      if (Array.isArray(saved.profiles) && saved.profiles.length) this.data.profiles = saved.profiles;
      this.data.selectedAccount = saved.selectedAccount || null;
      this.data.selectedProfile = saved.selectedProfile || null;
      if (Array.isArray(saved.skins)) this.data.skins = saved.skins;
      if (Array.isArray(saved.capes)) this.data.capes = saved.capes;
    } catch {
      /* first run or unreadable file: start from defaults */
    }
    if (!this.data.profiles.find((p) => p.id === this.data.selectedProfile)) {
      this.data.selectedProfile = this.data.profiles[0].id;
    }
    for (const profile of this.data.profiles) profile.version = 'Orbixoom-1.8.9';
    if (!this.data.accounts.find((a) => a.id === this.data.selectedAccount)) {
      this.data.selectedAccount = this.data.accounts[0] ? this.data.accounts[0].id : null;
    }
    this.save();
  }

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const text = JSON.stringify(this.data, null, 2);
    const tmp = this.file + '.tmp';
    try {
      fs.writeFileSync(tmp, text);
      fs.renameSync(tmp, this.file);
    } catch {
      // Rename can fail on Windows if an antivirus has the file open; write in place instead.
      fs.writeFileSync(this.file, text);
      try {
        fs.rmSync(tmp, { force: true });
      } catch {
        /* leftover temp file is harmless */
      }
    }
  }

  /* ----- accounts ----- */

  publicAccount(a) {
    return { id: a.id, type: a.type, username: a.username, uuid: a.uuid, look: a.look || { skinId: null, capeId: null } };
  }

  addOffline(username, uuid) {
    const acc = { id: newId(), type: 'offline', username, uuid };
    this.data.accounts.push(acc);
    this.data.selectedAccount = acc.id;
    this.save();
    return acc;
  }

  /** Add or update a Microsoft account (matched by Minecraft UUID). */
  upsertMicrosoft({ username, uuid, mcToken, mcExpires, refreshToken }) {
    let acc = this.data.accounts.find((a) => a.type === 'microsoft' && a.uuid === uuid);
    if (!acc) {
      acc = { id: newId(), type: 'microsoft', uuid };
      this.data.accounts.push(acc);
    }
    acc.username = username;
    acc.mcToken = this.secret.encrypt(mcToken);
    acc.mcExpires = mcExpires;
    if (refreshToken) acc.refreshToken = this.secret.encrypt(refreshToken);
    this.data.selectedAccount = acc.id;
    this.save();
    return acc;
  }

  tokens(acc) {
    return {
      mcToken: acc.mcToken ? this.secret.decrypt(acc.mcToken) : '',
      refreshToken: acc.refreshToken ? this.secret.decrypt(acc.refreshToken) : '',
    };
  }

  removeAccount(id) {
    this.data.accounts = this.data.accounts.filter((a) => a.id !== id);
    if (this.data.selectedAccount === id) {
      this.data.selectedAccount = this.data.accounts[0] ? this.data.accounts[0].id : null;
    }
    this.save();
  }

  /* ----- skins and capes ----- */

  addSkin(name, model) {
    const s = { id: newId(), name: String(name || 'Skin').trim().slice(0, 30) || 'Skin', model: model === 'slim' ? 'slim' : 'classic' };
    this.data.skins.push(s);
    this.save();
    return s;
  }

  addCape(name) {
    const c = { id: newId(), name: String(name || 'Cape').trim().slice(0, 30) || 'Cape' };
    this.data.capes.push(c);
    this.save();
    return c;
  }

  removeSkin(id) {
    this.data.skins = this.data.skins.filter((s) => s.id !== id);
    for (const a of this.data.accounts) if (a.look && a.look.skinId === id) a.look.skinId = null;
    this.save();
  }

  removeCape(id) {
    this.data.capes = this.data.capes.filter((c) => c.id !== id);
    for (const a of this.data.accounts) if (a.look && a.look.capeId === id) a.look.capeId = null;
    this.save();
  }

  setLook(accountId, { skinId, capeId }) {
    const a = this.data.accounts.find((x) => x.id === accountId);
    if (!a) return;
    a.look = {
      skinId: this.data.skins.some((s) => s.id === skinId) ? skinId : null,
      capeId: this.data.capes.some((c) => c.id === capeId) ? capeId : null,
    };
    this.save();
  }

  /* ----- profiles ----- */

  saveProfile(p) {
    const clean = {
      id: p.id || newId(),
      name: String(p.name || '').trim().slice(0, 40) || 'New profile',
      version: 'Orbixoom-1.8.9',
      memoryMB: Math.max(0, Math.round(Number(p.memoryMB) || 0)),
      jvmArgs: String(p.jvmArgs || ''),
      javaPath: String(p.javaPath || ''),
      gameDir: String(p.gameDir || ''),
    };
    const i = this.data.profiles.findIndex((x) => x.id === clean.id);
    if (i >= 0) this.data.profiles[i] = clean;
    else this.data.profiles.push(clean);
    this.save();
    return clean;
  }

  deleteProfile(id) {
    if (this.data.profiles.length <= 1) throw new Error('Keep at least one profile.');
    this.data.profiles = this.data.profiles.filter((p) => p.id !== id);
    if (this.data.selectedProfile === id) this.data.selectedProfile = this.data.profiles[0].id;
    this.save();
  }
}

module.exports = { Store, newId };
