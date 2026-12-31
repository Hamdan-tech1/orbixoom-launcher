'use strict';
const { contextBridge, ipcRenderer } = require('electron');

async function call(channel, ...args) {
  const r = await ipcRenderer.invoke(channel, ...args);
  if (!r.ok) throw new Error(r.error);
  return r.data;
}

const EVENTS = ['op:state', 'op:progress', 'game:started', 'game:log', 'game:exit', 'ms:status', 'ms:done', 'ms:error'];

contextBridge.exposeInMainWorld('api', {
  state: () => call('state:get'),
  setSettings: (patch) => call('settings:set', patch),

  addOffline: (name) => call('accounts:addOffline', name),
  selectAccount: (id) => call('accounts:select', id),
  removeAccount: (id) => call('accounts:remove', id),
  msStart: () => call('ms:start'),
  msCancel: () => call('ms:cancel'),

  lookGet: (withRemote) => call('look:get', !!withRemote),
  lookAddSkin: (o) => call('look:addSkin', o),
  lookAddCape: (o) => call('look:addCape', o),
  lookRemoveSkin: (id) => call('look:removeSkin', id),
  lookRemoveCape: (id) => call('look:removeCape', id),
  lookSelect: (o) => call('look:select', o),
  lookApply: (o) => call('look:apply', o),
  pickImage: () => call('dialog:image'),

  saveProfile: (p) => call('profiles:save', p),
  deleteProfile: (id) => call('profiles:delete', id),
  selectProfile: (id) => call('profiles:select', id),

  listVersions: () => call('versions:list'),
  installVersion: (id, verify) => call('versions:install', id, !!verify),
  removeVersion: (id) => call('versions:remove', id),
  importClient: () => call('client:import'),

  play: () => call('game:play'),
  stop: () => call('game:stop'),
  cancel: () => call('op:cancel'),

  openFolder: (which) => call('app:openFolder', which),
  openExternal: (url) => call('app:openExternal', url),
  copy: (text) => call('app:copy', text),
  pickFolder: () => call('dialog:folder'),
  pickJava: () => call('dialog:java'),

  on: (channel, fn) => {
    if (!EVENTS.includes(channel)) return;
    ipcRenderer.on(channel, (_e, payload) => fn(payload));
  },
});
