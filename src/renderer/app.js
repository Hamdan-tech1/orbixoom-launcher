'use strict';
// `api` is exposed on window by preload.js (contextBridge). `Voxel3D` comes from skin3d.js.

/* ------------------------------------------------------------ helpers */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const esc = (s) =>
  String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let S = null; // launcher state from the main process
let L = null; // skins and capes: { skins, capes, active, remote, remoteError }
let versions = { latest: { release: 'Orbixoom-1.8.9' }, versions: [{ id: 'Orbixoom-1.8.9', type: 'release', releaseTime: '2015-12-03' }] };
let versionsError = '';
let page = 'home';
let tab = 'profiles';
let acctTab = 'offline';
const filt = { release: true, snapshot: false, old: false, q: '' };
const run = { phase: '', percent: 0, installingId: null };
const dress = { tab: 'skins', skin: 'default', cape: 'none', loading: false };
let msModal = null;
const modals = [];
let homeToken = 0;
let stageToken = 0;

const profileOf = () => S.profiles.find((p) => p.id === S.selectedProfile);
const accountOf = () => S.accounts.find((a) => a.id === S.selectedAccount);
const gb = (mb) => {
  const g = mb / 1024;
  return (Number.isInteger(g) ? g : g.toFixed(1)) + ' GB';
};
const resolveVersion = (id) => (id === 'latest-release' ? (versions ? versions.latest.release : null) : id);
const versionLabel = (id) => (id === 'latest-release' ? 'Latest release' + (versions ? ' ' + versions.latest.release : '') : id);
const typeLabel = { release: 'Release', snapshot: 'Snapshot', old_beta: 'Beta', old_alpha: 'Alpha' };

function colorClass(name) {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return 'c' + (h % 6);
}

function avatarHtml(a) {
  if (!a) return '<span class="avatar c-empty">?</span>';
  const initial = esc(a.username.charAt(0).toUpperCase());
  return `<span class="avatar ${colorClass(a.username)}">${initial}</span>`;
}

function toast(msg, kind = 'info', ms = 3500) {
  const t = document.createElement('div');
  t.className = 'toast ' + kind;
  t.textContent = msg;
  $('#toasts').append(t);
  setTimeout(() => t.remove(), ms);
}

function fail(e) {
  const m = (e && e.message) || String(e);
  if (m === 'NO_ACCOUNT') {
    toast('Add an account first.', 'warn');
    go('accounts');
  } else if (m === 'NO_CLIENT_ID') {
    openClientIdModal(false);
  } else if (m === 'Cancelled') {
    toast('Cancelled.');
  } else {
    toast(m, 'error', 9000);
  }
}

/* ------------------------------------------------------------ modals */
function modal({ title, body, actions = [], dismissable = true }) {
  const wrap = document.createElement('div');
  wrap.className = 'modal-backdrop';
  wrap.innerHTML = `<div class="modal" role="dialog" aria-modal="true" aria-label="${esc(title)}"><h3>${esc(title)}</h3><div class="modal-body">${body}</div><div class="modal-actions"></div></div>`;
  const box = $('.modal-actions', wrap);
  const m = {
    el: wrap,
    dismissable,
    close() {
      wrap.remove();
      const i = modals.indexOf(m);
      if (i >= 0) modals.splice(i, 1);
    },
  };
  for (const a of actions) {
    const b = document.createElement('button');
    b.className = 'bb sm ' + (a.cls || '');
    b.textContent = a.label;
    b.addEventListener('click', async () => {
      if (a.onClick) {
        const r = await a.onClick(wrap);
        if (r === false) return;
      }
      if (!a.keepOpen) m.close();
    });
    box.append(b);
  }
  $('#modal-root').append(wrap);
  modals.push(m);
  const first = $('input, select', wrap);
  if (first) first.focus();
  return m;
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && modals.length) {
    const top = modals[modals.length - 1];
    if (top.dismissable) top.close();
  }
  if ((e.key === 'Enter' || e.key === ' ') && e.target.classList && (e.target.classList.contains('card') || e.target.classList.contains('skin-card'))) {
    e.preventDefault();
    e.target.click();
  }
  if (e.key === 'Enter' && e.target.id === 'offline-name') addOffline();
});

function ask({ title, text, ok = 'Confirm', danger = false }) {
  return new Promise((resolve) => {
    modal({
      title,
      body: `<p>${esc(text)}</p>`,
      actions: [
        { label: 'Cancel', onClick: () => resolve(false) },
        { label: ok, cls: danger ? 'red' : 'green', onClick: () => resolve(true) },
      ],
    });
  });
}

/* ------------------------------------------------------------ navigation */
function go(p) {
  page = p;
  $('#app').dataset.page = p;
  $$('.page').forEach((el) => el.classList.toggle('active', el.id === 'page-' + p));
  if (p === 'home') renderHome();
  if (p === 'accounts') {
    const a = accountOf();
    if (a) acctTab = a.type;
    renderAccounts();
  }
  if (p === 'profiles') {
    renderProfiles();
    // The bundled Orbixoom version is available without a version-list request.
  }
  if (p === 'settings') renderSettings();
  if (p === 'dress') enterDress();
}

function render() {
  renderHome();
  if (page === 'accounts') renderAccounts();
  if (page === 'profiles') renderProfiles();
  if (page === 'settings') renderSettings();
}

/* ------------------------------------------------------------ main menu */
function renderHome() {
  if (!S) return;
  const acc = accountOf();
  $('#nametag').textContent = acc ? acc.username : 'No account';
  $('#app-ver').textContent = 'v' + S.appVersion;
  renderPlayArea();
}

function renderPlayArea() {
  const area = $('#play-area');
  const prof = profileOf();
  if (S.busy) {
    area.innerHTML = `<div class="progress"><div class="top"><span class="phase" id="pg-phase"></span><span class="pct" id="pg-pct"></span></div><div class="bar"><i id="pg-bar"></i></div><div><button class="bb sm" data-act="cancel">Cancel</button></div></div>`;
    updateProgress();
  } else if (S.gameRunning) {
    area.innerHTML = `<button class="bb red launch" data-act="stop"><span>Stop</span><span class="bb-sub">Minecraft is running</span></button>`;
  } else {
    const name = prof ? prof.name : '';
    const ver = prof ? versionLabel(prof.version) : '';
    const sub = !accountOf() ? '<span>Add an account first</span>' : name === ver ? `<span>${esc(name)}</span>` : `<span>${esc(name)}</span><span>${esc(ver)}</span>`;
    area.innerHTML = `<button class="bb launch" data-act="play"><span>Launch</span><span class="bb-sub">${sub}</span></button>`;
  }
}

function updateProgress() {
  const pct = Math.max(0, Math.min(100, run.percent || 0));
  const ph = $('#pg-phase');
  if (ph) {
    ph.textContent = run.phase || 'Working';
    $('#pg-pct').textContent = Math.round(pct) + '%';
    $('#pg-bar').style.width = pct + '%';
  }
  if (run.installingId) {
    const row = $$('.vrow').find((r) => r.dataset.id === run.installingId);
    if (row) {
      $('.row-progress i', row).style.width = pct + '%';
      $('.row-progress small', row).textContent = `${run.phase} (${Math.round(pct)}%)`;
    }
  }
}

async function doPlay() {
  if (!accountOf()) {
    toast('Add an account first.', 'warn');
    go('accounts');
    return;
  }
  run.phase = 'Starting';
  run.percent = 0;
  try {
    await api.play();
  } catch (e) {
    fail(e);
  }
  S = await api.state();
  render();
}

/* ------------------------------------------------------------ skins and capes: shared look logic */
/** Turn a skin selection ('default' | 'remote' | library id) and cape selection ('none' | 'remote:id' | 'lib:id') into images. */
function resolveLook(skinSel, capeSel) {
  const out = { skin: Voxel3D.defaultSkin(), slim: false, cape: null };
  if (!L) return out;
  if (skinSel === 'remote' && L.remote && L.remote.skin) {
    out.skin = L.remote.skin.dataUrl;
    out.slim = L.remote.skin.variant === 'slim';
  } else {
    const s = L.skins.find((x) => x.id === skinSel);
    if (s) {
      out.skin = s.dataUrl;
      out.slim = s.model === 'slim';
    }
  }
  if (capeSel && capeSel.startsWith('remote:') && L.remote) {
    const c = L.remote.capes.find((x) => x.id === capeSel.slice(7));
    if (c && c.dataUrl) out.cape = c.dataUrl;
  } else if (capeSel && capeSel.startsWith('lib:')) {
    const c = L.capes.find((x) => x.id === capeSel.slice(4));
    if (c) out.cape = c.dataUrl;
  }
  return out;
}

/** What the active account is wearing right now, as selections. */
function appliedSelection() {
  const acc = accountOf();
  if (acc && acc.type === 'microsoft' && L && L.remote) {
    const cape = L.remote.capes.find((c) => c.active);
    return { skin: L.remote.skin ? 'remote' : 'default', cape: cape ? 'remote:' + cape.id : 'none' };
  }
  const a = (L && L.active) || {};
  return { skin: a.skinId || 'default', cape: a.capeId ? 'lib:' + a.capeId : 'none' };
}

async function loadLook(withRemote) {
  try {
    L = await api.lookGet(!!withRemote);
  } catch {
    return;
  }
  refreshHomePlayer();
}

async function refreshHomePlayer() {
  if (!S) return;
  const token = ++homeToken;
  const sel = appliedSelection();
  const look = resolveLook(sel.skin, sel.cape);
  try {
    const p = await Voxel3D.createPlayer({ skin: look.skin, slim: look.slim, cape: look.cape, k: 9 });
    if (token !== homeToken) return;
    Voxel3D.mount($('#home-stage'), p, { sway: 14, lookAtPointer: true });
  } catch {
    /* the preview is decoration; ignore failures */
  }
}

async function afterAccountChange() {
  S = await api.state();
  render();
  const a = accountOf();
  await loadLook(!!a && a.type === 'microsoft');
}

/* ------------------------------------------------------------ account */
function renderAccounts() {
  $$('[data-act="acct-tab"]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.t === acctTab)));
  const pane = $('#acct-pane');
  const list = S.accounts.filter((a) => a.type === acctTab);
  const rows = list.length
    ? list
        .map((a) => {
          const active = a.id === S.selectedAccount;
          return `<li class="item${active ? ' selected' : ''}">${avatarHtml(a)}
            <div class="grow"><div class="name">${esc(a.username)}</div>
            <div class="meta"><span class="tag${a.type === 'microsoft' ? ' ms' : ''}">${a.type === 'microsoft' ? 'Microsoft' : 'Offline'}</span></div></div>
            <div class="actions">${
              active ? '<span class="tag ok">Active</span>' : `<button class="bb sm" data-act="acc-select" data-id="${esc(a.id)}">Use</button>`
            }<button class="bb sm red" data-act="acc-remove" data-id="${esc(a.id)}">Remove</button></div></li>`;
        })
        .join('')
    : `<li class="empty">No ${acctTab === 'offline' ? 'offline' : 'Microsoft'} accounts yet.</li>`;

  if (acctTab === 'offline') {
    pane.innerHTML = `<div class="panel"><h3>Add an offline account</h3>
      <p class="hint">Pick any name to play single-player and offline-mode servers. No sign-in needed. Servers that check Microsoft logins will refuse it.</p>
      <div class="inline-form"><input id="offline-name" type="text" maxlength="16" placeholder="Username" autocomplete="off" spellcheck="false" aria-label="Offline username"><button class="bb sm green" data-act="add-offline">Add</button></div></div>
      <h3 class="list-title">Offline accounts</h3><ul class="list">${rows}</ul>`;
  } else {
    pane.innerHTML = `<div class="panel"><h3>Sign in with Microsoft</h3>
      <p class="hint">The premium account that owns Minecraft: Java Edition. Needed for online servers and your real skin.</p>
      <div class="inline-form"><button class="bb sm green" data-act="ms-start">Sign in with Microsoft</button><button class="link-btn" data-act="ms-setup">Azure client ID</button></div></div>
      <h3 class="list-title">Microsoft accounts</h3><ul class="list">${rows}</ul>`;
  }
}

async function addOffline() {
  const input = $('#offline-name');
  if (!input) return;
  try {
    S = await api.addOffline(input.value);
    input.value = '';
    toast('Offline account added.', 'ok', 2200);
    await afterAccountChange();
  } catch (e) {
    toast(e.message, 'error');
  }
}

async function startMicrosoft() {
  let info;
  try {
    info = await api.msStart();
  } catch (e) {
    if (e.message === 'NO_CLIENT_ID') return openClientIdModal(true);
    return fail(e);
  }
  msModal = modal({
    title: 'Sign in with Microsoft',
    dismissable: false,
    body: `<p>A browser page opened. Enter this code there and finish signing in.</p><span class="code">${esc(info.user_code)}</span><p class="status" id="ms-status">Waiting for you to finish in the browser…</p>`,
    actions: [
      {
        label: 'Copy code',
        keepOpen: true,
        onClick: async () => {
          await api.copy(info.user_code);
          toast('Code copied.', 'ok', 1800);
          return false;
        },
      },
      {
        label: 'Open page',
        keepOpen: true,
        onClick: () => {
          api.openExternal(info.verification_uri);
          return false;
        },
      },
      { label: 'Cancel', onClick: () => api.msCancel() },
    ],
  });
}

function openClientIdModal(thenStart) {
  return modal({
    title: 'Set up Microsoft sign-in',
    body: `<p>Premium sign-in needs your own free Azure app ID, and Mojang has to approve that ID before it can reach Minecraft.</p>
      <ol>
        <li>Open <a data-ext="https://portal.azure.com">the Azure portal</a>, go to App registrations and choose New registration. Set the account type to Personal Microsoft accounts only.</li>
        <li>Under Authentication, turn on Allow public client flows.</li>
        <li>Copy the Application (client) ID from the Overview page and paste it below.</li>
        <li>Send the ID to Mojang with <a data-ext="https://aka.ms/mce-reviewappid">their review form</a>. Until it’s approved, sign-in ends with “Invalid app registration”.</li>
      </ol>
      <div class="field"><label for="cid">Azure client ID</label><input id="cid" type="text" spellcheck="false" autocomplete="off" value="${esc(S.settings.msClientId)}" placeholder="00000000-0000-0000-0000-000000000000"></div>`,
    actions: [
      { label: 'Cancel' },
      {
        label: 'Save',
        cls: 'green',
        onClick: async (wrap) => {
          try {
            S = await api.setSettings({ msClientId: $('#cid', wrap).value.trim() });
            if (page === 'settings') renderSettings();
          } catch (e) {
            toast(e.message, 'error');
            return false;
          }
          if (thenStart && S.settings.msClientId) setTimeout(startMicrosoft, 50);
        },
      },
    ],
  });
}

/* ------------------------------------------------------------ profiles + versions */
async function loadVersions() {
  versionsError = '';
  try {
    versions = await api.listVersions();
  } catch (e) {
    versionsError = e.message;
  }
  renderHome();
  if (page === 'profiles') renderProfiles();
}

function renderProfiles() {
  $$('.tab').forEach((t) => t.setAttribute('aria-selected', String(t.dataset.tab === tab)));
  const body = $('#profiles-body');
  if (tab === 'profiles') {
    const installed = new Set(S.installed);
    body.innerHTML =
      '<div class="cards">' +
      S.profiles
        .map((p) => {
          const rv = resolveVersion(p.version);
          const inst = rv && installed.has(rv);
          return `<div class="card${p.id === S.selectedProfile ? ' selected' : ''}" tabindex="0" data-act="prof-select" data-id="${esc(p.id)}">
            <div class="name">${esc(p.name)}</div>
            <div class="meta">${esc(versionLabel(p.version))}</div>
            <div class="meta">${p.memoryMB ? gb(p.memoryMB) + ' memory' : 'Default memory'}</div>
            <div>${inst ? '<span class="tag ok">Installed</span>' : '<span class="tag">Installs on first launch</span>'}</div>
            <div class="actions"><button class="bb sm" data-act="prof-edit" data-id="${esc(p.id)}">Edit</button>${
              S.profiles.length > 1 ? `<button class="bb sm red" data-act="prof-delete" data-id="${esc(p.id)}">Delete</button>` : ''
            }</div></div>`;
        })
        .join('') +
      '<div class="card new-card" tabindex="0" data-act="prof-new">New profile</div></div>';
  } else {
    body.innerHTML = `<div class="filters">
      <input id="ver-q" type="search" placeholder="Search versions" value="${esc(filt.q)}" aria-label="Search versions">
      <button class="chip" data-act="filter" data-f="release" aria-pressed="${filt.release}">Releases</button>
      <button class="chip" data-act="filter" data-f="snapshot" aria-pressed="${filt.snapshot}">Snapshots</button>
      <button class="chip" data-act="filter" data-f="old" aria-pressed="${filt.old}">Old beta and alpha</button>
    </div><div id="ver-list"></div>`;
    renderVersionList();
  }
}

function renderVersionList() {
  const box = $('#ver-list');
  if (!box) return;
  box.innerHTML = '<div class="vrow"><span class="vid">Orbixoom 1.8.9</span><span class="tag">OptiFine</span><span>Bundled with launcher</span></div>';
  return;
  if (!versions) {
    box.innerHTML = versionsError
      ? `<div class="empty">${esc(versionsError)}<br><br><button class="bb sm" data-act="reload-versions">Try again</button></div>`
      : '<div class="empty">Loading versions…</div>';
    return;
  }
  const installed = new Set(S.installed);
  const q = filt.q.trim().toLowerCase();
  const all = versions.versions.filter((v) => {
    const on = v.type === 'release' ? filt.release : v.type === 'snapshot' ? filt.snapshot : filt.old;
    return on && (!q || v.id.toLowerCase().includes(q));
  });
  const shown = all.slice(0, 250);
  if (!shown.length) {
    box.innerHTML = '<div class="empty">No versions match. Try another search or turn on more filters.</div>';
    return;
  }
  const busy = !!S.busy;
  box.innerHTML =
    shown
      .map((v) => {
        const working = run.installingId === v.id;
        const isInst = installed.has(v.id);
        const latest = v.id === versions.latest.release || v.id === versions.latest.snapshot;
        let actions;
        if (working) actions = '<button class="bb sm" data-act="cancel">Cancel</button>';
        else if (isInst)
          actions = `<span class="tag ok">Installed</span><button class="bb sm" data-act="ver-verify" data-id="${esc(v.id)}"${busy ? ' disabled' : ''}>Verify</button><button class="bb sm red" data-act="ver-remove" data-id="${esc(v.id)}"${busy ? ' disabled' : ''}>Remove</button>`;
        else actions = `<button class="bb sm green" data-act="ver-install" data-id="${esc(v.id)}"${busy ? ' disabled' : ''}>Install</button>`;
        const date = new Date(v.releaseTime).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
        return `<div class="vrow${working ? ' working' : ''}" data-id="${esc(v.id)}">
          <span class="vid">${esc(v.id)}</span>
          <span><span class="tag">${typeLabel[v.type] || esc(v.type)}</span> ${latest ? '<span class="tag new">Latest</span>' : ''}</span>
          <span class="vdate">${esc(date)}</span>
          <span class="actions">${actions}</span>
          <div class="row-progress"><div class="bar"><i></i></div><small></small></div></div>`;
      })
      .join('') + (all.length > shown.length ? `<p class="note">Showing the newest ${shown.length} of ${all.length}. Search to find an older one.</p>` : '');
  updateProgress();
}

async function installVersion(id, verify) {
  run.installingId = id;
  run.phase = 'Starting';
  run.percent = 0;
  try {
    S = await api.installVersion(id, verify);
    toast(verify ? `${id} verified.` : `${id} is ready to launch.`, 'ok');
  } catch (e) {
    fail(e);
  } finally {
    run.installingId = null;
    if (page === 'profiles' && tab === 'versions') renderVersionList();
  }
  render();
}

async function openProfileModal(id) {
  if (!versions && !versionsError) await loadVersions();
  const p = id
    ? S.profiles.find((x) => x.id === id)
    : { id: '', name: '', version: 'Orbixoom-1.8.9', memoryMB: 0, jvmArgs: '', javaPath: '', gameDir: '' };
  let picked = false;
  const opt = (v, label) => {
    const sel = !picked && v === p.version;
    if (sel) picked = true;
    return `<option value="${esc(v)}"${sel ? ' selected' : ''}>${esc(label)}</option>`;
  };
  let opts = opt('Orbixoom-1.8.9', 'Orbixoom 1.8.9 · OptiFine');

  modal({
    title: id ? 'Edit profile' : 'New profile',
    body: `<div class="field first"><label for="pf-name">Name</label><input id="pf-name" type="text" maxlength="40" value="${esc(p.name)}" placeholder="My survival world"></div>
      <div class="field"><label for="pf-version">Minecraft version</label><select id="pf-version">${opts}</select>
        <span class="hint">Not installed yet? It downloads the first time you press Launch, or install it from the Install versions tab.</span></div>
      <div class="field"><label for="pf-mem">Memory in MB</label><input id="pf-mem" type="number" min="0" step="256" value="${p.memoryMB || 0}"><span class="hint">0 uses the launcher’s default.</span></div>
      <div class="field"><label for="pf-jvm">Extra Java arguments</label><input id="pf-jvm" type="text" value="${esc(p.jvmArgs)}"></div>
      <div class="field"><label for="pf-java">Java program</label><div class="with-btn"><input id="pf-java" type="text" value="${esc(p.javaPath)}" placeholder="Use the launcher default"><button class="bb sm" data-act="pick-file" data-target="#pf-java">Browse</button></div></div>
      <div class="field"><label for="pf-dir">Game folder</label><div class="with-btn"><input id="pf-dir" type="text" value="${esc(p.gameDir)}" placeholder="Automatic"><button class="bb sm" data-act="pick-dir" data-target="#pf-dir">Browse</button></div></div>`,
    actions: [
      { label: 'Cancel' },
      {
        label: 'Save profile',
        cls: 'green',
        onClick: async (wrap) => {
          const val = (s) => $(s, wrap).value;
          try {
            const r = await api.saveProfile({
              id: p.id || undefined,
              name: val('#pf-name'),
              version: val('#pf-version'),
              memoryMB: Number(val('#pf-mem')) || 0,
              jvmArgs: val('#pf-jvm'),
              javaPath: val('#pf-java'),
              gameDir: val('#pf-dir'),
            });
            S = r.state;
            if (!p.id) S = await api.selectProfile(r.id);
            render();
          } catch (e) {
            toast(e.message, 'error');
            return false;
          }
        },
      },
    ],
  });
}

/* ------------------------------------------------------------ launcher settings */
function renderSettings() {
  if (!S) return;
  const s = S.settings;
  const maxMem = Math.max(2048, Math.floor(S.totalMemMB / 256) * 256);
  const chk = (v) => (v ? ' checked' : '');
  const optn = (v, label) => `<option value="${v}"${s.onLaunch === v ? ' selected' : ''}>${label}</option>`;
  $('#settings-body').innerHTML = `<div class="settings-grid">
    <div class="panel"><h3>Local client</h3>
      <p class="hint">Import your own compatible client JAR. The public source does not include game files.</p>
      <button class="bb sm green" data-act="import-client">Import client JAR</button>
    </div>
    <div class="panel"><h3>When the game starts</h3>
      <div class="field"><label for="s-onLaunch">Launcher window</label>
        <select id="s-onLaunch" data-setting="onLaunch">${optn('keep', 'Stay open')}${optn('minimize', 'Minimize while playing')}${optn('close', 'Close the launcher')}</select></div>
      <label class="check"><input type="checkbox" data-setting="showLogOnLaunch"${chk(s.showLogOnLaunch)}> Show the game log</label>
      <label class="check"><input type="checkbox" data-setting="fullscreen"${chk(s.fullscreen)}> Start in fullscreen</label>
      <div class="field"><span class="lbl">Window size</span>
        <div class="two"><input type="number" min="0" data-setting="resolutionWidth" value="${s.resolutionWidth}" aria-label="Width" placeholder="Width"><input type="number" min="0" data-setting="resolutionHeight" value="${s.resolutionHeight}" aria-label="Height" placeholder="Height"></div>
        <span class="hint">Leave both at 0 for the game’s default size.</span></div>
    </div>
    <div class="panel"><h3>Memory and Java</h3>
      <div class="field"><label for="s-mem">Memory <span class="range-val" id="mem-val">${gb(s.memoryMB)}</span></label>
        <input id="s-mem" type="range" min="1024" max="${maxMem}" step="256" value="${Math.min(s.memoryMB, maxMem)}" data-setting="memoryMB">
        <span class="hint">Profiles can set their own amount.</span></div>
      <div class="field"><label for="s-jvm">Extra Java arguments</label><input id="s-jvm" type="text" data-setting="jvmArgs" value="${esc(s.jvmArgs)}" placeholder="-XX:+UseG1GC"></div>
      <div class="field"><label for="s-java">Java program</label>
        <div class="with-btn"><input id="s-java" type="text" data-setting="javaPath" value="${esc(s.javaPath)}" placeholder="Automatic (Mojang’s Java)"><button class="bb sm" data-act="pick-file" data-target="#s-java">Browse</button></div>
        <span class="hint">Leave it empty and the launcher downloads the Java each version needs.</span></div>
    </div>
    <div class="panel"><h3>Storage and downloads</h3>
      <div class="field"><label for="s-dir">Data folder</label>
        <div class="with-btn"><input id="s-dir" type="text" data-setting="dataDir" value="${esc(s.dataDir)}"><button class="bb sm" data-act="pick-dir" data-target="#s-dir">Browse</button><button class="bb sm" data-act="open-data">Open</button></div>
        <span class="hint">Versions, libraries and worlds live here. Changing it doesn’t move existing files.</span></div>
      <label class="check"><input type="checkbox" data-setting="isolateProfiles"${chk(s.isolateProfiles)}> Give each profile its own game folder</label>
      <div class="field"><label for="s-threads">Parallel downloads</label><input id="s-threads" type="number" min="1" max="32" data-setting="downloadThreads" value="${s.downloadThreads}"></div>
    </div>
    <div class="panel"><h3>Microsoft sign-in</h3>
      <div class="field"><label for="s-client">Azure client ID</label><input id="s-client" type="text" spellcheck="false" data-setting="msClientId" value="${esc(s.msClientId)}" placeholder="00000000-0000-0000-0000-000000000000">
        <span class="hint">Needed for premium accounts. <button class="link-btn" data-act="ms-setup">How to get one</button></span></div>
      <div class="field"><span class="lbl">Game folder of the active profile</span><div><button class="bb sm" data-act="open-profile">Open folder</button></div></div>
    </div>
  </div>`;
}

async function saveSetting(el) {
  const key = el.dataset.setting;
  let v;
  if (el.type === 'checkbox') v = el.checked;
  else if (el.type === 'number' || el.type === 'range') v = Number(el.value);
  else v = el.value.trim();
  try {
    S = await api.setSettings({ [key]: v });
    renderHome();
  } catch (e) {
    toast(e.message, 'error');
    renderSettings();
  }
}

document.addEventListener('change', (e) => {
  if (e.target.dataset && e.target.dataset.setting) saveSetting(e.target);
});
document.addEventListener('input', (e) => {
  if (e.target.id === 'ver-q') {
    filt.q = e.target.value;
    renderVersionList();
  }
  if (e.target.dataset && e.target.dataset.setting === 'memoryMB') $('#mem-val').textContent = gb(Number(e.target.value));
});

/* ------------------------------------------------------------ skins and capes screen */
async function enterDress() {
  const acc = accountOf();
  dress.loading = true;
  renderDress();
  try {
    L = await api.lookGet(!!acc && acc.type === 'microsoft');
  } catch (e) {
    fail(e);
    L = L || { skins: [], capes: [], active: {}, remote: null, remoteError: '' };
  }
  dress.loading = false;
  const sel = appliedSelection();
  dress.skin = sel.skin;
  dress.cape = sel.cape;
  renderDress();
  renderStage();
  refreshHomePlayer();
}

function renderDress() {
  $$('[data-act="dress-tab"]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.t === dress.tab)));
  const acc = accountOf();
  const ms = !!acc && acc.type === 'microsoft';
  const apply = $('#dress-apply');
  apply.textContent = ms ? 'Apply to my account' : 'Save';
  apply.disabled = dress.loading || !acc;
  const pane = $('#dress-pane');
  if (dress.loading || !L) {
    pane.innerHTML = '<div class="empty">Loading…</div>';
    return;
  }
  pane.replaceChildren();

  const card = ({ pressed, name, sub, thumb, onClick, onRemove, cls }) => {
    const b = document.createElement('div');
    b.className = 'skin-card' + (cls ? ' ' + cls : '');
    b.tabIndex = 0;
    b.setAttribute('role', 'button');
    b.setAttribute('aria-pressed', String(!!pressed));
    if (thumb) b.append(thumb);
    const nm = document.createElement('span');
    nm.className = 'nm';
    nm.textContent = name;
    b.append(nm);
    if (sub) {
      const s = document.createElement('span');
      s.className = 'sub';
      s.textContent = sub;
      b.append(s);
    }
    b.addEventListener('click', onClick);
    if (onRemove) {
      const x = document.createElement('button');
      x.className = 'x';
      x.textContent = '×';
      x.title = 'Remove';
      x.setAttribute('aria-label', 'Remove ' + name);
      x.addEventListener('click', (e) => {
        e.stopPropagation();
        onRemove();
      });
      b.append(x);
    }
    return b;
  };
  const addCard = (label, onClick) => {
    const b = document.createElement('div');
    b.className = 'skin-card add';
    b.tabIndex = 0;
    b.setAttribute('role', 'button');
    b.innerHTML = `<span class="plus">+</span><span>${esc(label)}</span>`;
    b.addEventListener('click', onClick);
    return b;
  };
  const grid = () => {
    const g = document.createElement('div');
    g.className = 'skin-grid';
    return g;
  };
  const title = (t) => {
    const h = document.createElement('h3');
    h.className = 'group-title';
    h.textContent = t;
    return h;
  };
  const pick = (key, val) => () => {
    dress[key] = val;
    renderDress();
    renderStage();
  };

  if (dress.tab === 'skins') {
    const g = grid();
    if (ms && L.remote && L.remote.skin) {
      g.append(card({ pressed: dress.skin === 'remote', name: 'Your skin', sub: 'On Minecraft', thumb: Voxel3D.skinThumb(L.remote.skin.dataUrl, 64), onClick: pick('skin', 'remote') }));
    }
    if (!ms) {
      g.append(card({ pressed: dress.skin === 'default', name: 'Default', sub: 'Steve or Alex', thumb: Voxel3D.skinThumb(Voxel3D.defaultSkin(), 64), onClick: pick('skin', 'default') }));
    }
    for (const s of L.skins) {
      g.append(card({
        pressed: dress.skin === s.id, name: s.name, sub: s.model === 'slim' ? 'Slim arms' : 'Classic arms',
        thumb: Voxel3D.skinThumb(s.dataUrl, 64), onClick: pick('skin', s.id), onRemove: () => removeSkin(s),
      }));
    }
    g.append(addCard('Upload skin', uploadSkin));
    pane.append(g);
    const hint = document.createElement('p');
    hint.className = 'hint';
    hint.textContent = ms
      ? 'Pick a skin, then press Apply to send it to your Minecraft account. It can take a minute to show up in game.'
      : 'Offline accounts get their skin through a small resource pack the launcher adds when you launch. Skins are 64 × 64 PNG files.';
    pane.append(hint);
  } else {
    const g0 = grid();
    g0.append(card({ pressed: dress.cape === 'none', name: 'No cape', onClick: pick('cape', 'none') }));
    pane.append(g0);
    if (ms) {
      pane.append(title('Capes on your account'));
      if (L.remote && L.remote.capes.length) {
        const g = grid();
        for (const c of L.remote.capes) {
          g.append(card({ pressed: dress.cape === 'remote:' + c.id, name: c.alias, sub: c.active ? 'Shown now' : '', thumb: c.dataUrl ? Voxel3D.capeThumb(c.dataUrl, 4) : null, onClick: pick('cape', 'remote:' + c.id) }));
        }
        pane.append(g);
      } else {
        const p = document.createElement('p');
        p.className = 'hint';
        p.textContent = L.remoteError ? 'Could not load your capes.' : 'This account has no capes. Mojang hands them out for events and promotions.';
        pane.append(p);
      }
    }
    pane.append(title('Uploaded capes (launcher preview)'));
    const g = grid();
    for (const c of L.capes) {
      g.append(card({ pressed: dress.cape === 'lib:' + c.id, name: c.name, thumb: Voxel3D.capeThumb(c.dataUrl, 4), onClick: pick('cape', 'lib:' + c.id), onRemove: () => removeCape(c) }));
    }
    g.append(addCard('Upload cape', uploadCape));
    pane.append(g);
    const hint = document.createElement('p');
    hint.className = 'hint';
    hint.textContent = 'Minecraft only shows capes that Mojang gives to an account, so an uploaded cape appears on the preview player here but not in the game.';
    pane.append(hint);
  }
}

async function renderStage() {
  const token = ++stageToken;
  const acc = accountOf();
  $('#dress-name').textContent = acc ? acc.username : 'No account';
  const note = $('#dress-note');
  note.textContent = '';
  if (L && L.remoteError) {
    note.textContent = L.remoteError === 'NO_CLIENT_ID' ? 'Add your Azure client ID in Launcher settings to load your Microsoft skin.' : 'Could not load your Minecraft skin: ' + L.remoteError;
  }
  if (!L) return;
  const look = resolveLook(dress.skin, dress.cape);
  try {
    const p = await Voxel3D.createPlayer({ skin: look.skin, slim: look.slim, cape: look.cape, k: 10 });
    if (token !== stageToken) return;
    Voxel3D.mount($('#dress-stage'), p, { sway: 12 });
  } catch (e) {
    toast(e.message, 'error');
  }
}

async function pickImageFile() {
  try {
    return await api.pickImage();
  } catch (e) {
    fail(e);
    return null;
  }
}

async function uploadSkin() {
  const f = await pickImageFile();
  if (!f) return;
  let png;
  try {
    png = await Voxel3D.normalizeSkin(f.dataUrl);
  } catch (e) {
    return toast(e.message, 'error', 8000);
  }
  const m = modal({
    title: 'Add skin',
    body: `<div class="field first"><label for="sk-name">Name</label><input id="sk-name" type="text" maxlength="30" value="${esc(f.name.slice(0, 30))}"></div>
      <div class="field"><label for="sk-model">Arm style</label><select id="sk-model"><option value="classic">Classic (wide arms)</option><option value="slim">Slim (thin arms)</option></select>
      <span class="hint">Choose Slim if the skin was made for the Alex model.</span></div>`,
    actions: [
      { label: 'Cancel' },
      {
        label: 'Add skin',
        cls: 'green',
        onClick: async (wrap) => {
          try {
            const r = await api.lookAddSkin({ name: $('#sk-name', wrap).value, model: $('#sk-model', wrap).value, dataUrl: png });
            L = r.look;
            dress.skin = r.id;
            renderDress();
            renderStage();
          } catch (e) {
            toast(e.message, 'error');
            return false;
          }
        },
      },
    ],
  });
  m.el.querySelector('.modal-body').prepend(Voxel3D.skinThumb(png, 64));
}

async function uploadCape() {
  const f = await pickImageFile();
  if (!f) return;
  try {
    await Voxel3D.checkCape(f.dataUrl);
  } catch (e) {
    return toast(e.message, 'error', 8000);
  }
  modal({
    title: 'Add cape',
    body: `<div class="field first"><label for="cp-name">Name</label><input id="cp-name" type="text" maxlength="30" value="${esc(f.name.slice(0, 30))}"></div>
      <p class="hint">Capes are shown on the preview player in the launcher only. Minecraft itself ignores capes that Mojang didn’t issue.</p>`,
    actions: [
      { label: 'Cancel' },
      {
        label: 'Add cape',
        cls: 'green',
        onClick: async (wrap) => {
          try {
            const r = await api.lookAddCape({ name: $('#cp-name', wrap).value, dataUrl: f.dataUrl });
            L = r.look;
            dress.cape = 'lib:' + r.id;
            renderDress();
            renderStage();
          } catch (e) {
            toast(e.message, 'error');
            return false;
          }
        },
      },
    ],
  });
}

async function removeSkin(s) {
  if (!(await ask({ title: 'Remove skin', text: `Remove “${s.name}” from your library?`, ok: 'Remove', danger: true }))) return;
  try {
    L = await api.lookRemoveSkin(s.id);
    if (dress.skin === s.id) dress.skin = accountOf() && accountOf().type === 'microsoft' && L.remote && L.remote.skin ? 'remote' : 'default';
    S = await api.state();
    renderDress();
    renderStage();
    refreshHomePlayer();
  } catch (e) {
    fail(e);
  }
}

async function removeCape(c) {
  if (!(await ask({ title: 'Remove cape', text: `Remove “${c.name}” from your library?`, ok: 'Remove', danger: true }))) return;
  try {
    L = await api.lookRemoveCape(c.id);
    if (dress.cape === 'lib:' + c.id) dress.cape = 'none';
    S = await api.state();
    renderDress();
    renderStage();
    refreshHomePlayer();
  } catch (e) {
    fail(e);
  }
}

async function applyDress() {
  const acc = accountOf();
  if (!acc) return fail(new Error('NO_ACCOUNT'));
  const btn = $('#dress-apply');
  btn.disabled = true;
  try {
    if (acc.type === 'microsoft') {
      const isLib = L.skins.some((s) => s.id === dress.skin);
      const current = L.remote ? L.remote.capes.find((c) => c.active) : null;
      let msCapeId; // undefined = leave the cape alone
      if (dress.cape === 'none') msCapeId = current ? null : undefined;
      else if (dress.cape.startsWith('remote:') && (!current || current.id !== dress.cape.slice(7))) msCapeId = dress.cape.slice(7);
      if (!isLib && msCapeId === undefined) {
        toast('Nothing to change.');
        return;
      }
      L = await api.lookApply({ skinId: isLib ? dress.skin : undefined, msCapeId });
      const sel = appliedSelection();
      dress.skin = sel.skin;
      dress.cape = sel.cape;
      toast('Updated on your Minecraft account.', 'ok');
    } else {
      const skinId = L.skins.some((s) => s.id === dress.skin) ? dress.skin : null;
      const capeId = dress.cape.startsWith('lib:') ? dress.cape.slice(4) : null;
      L = await api.lookSelect({ skinId, capeId });
      toast(skinId ? 'Saved. Your skin is applied when you press Launch.' : 'Saved.', 'ok');
    }
    S = await api.state();
    renderDress();
    renderStage();
    refreshHomePlayer();
  } catch (e) {
    fail(e);
  } finally {
    btn.disabled = false;
  }
}

/* ------------------------------------------------------------ game log */
const logEl = $('#log');
function appendLog(text) {
  logEl.textContent += text;
  if (logEl.textContent.length > 200000) logEl.textContent = logEl.textContent.slice(-150000);
  logEl.scrollTop = logEl.scrollHeight;
}
function toggleLog(force) {
  const d = $('#log-drawer');
  d.hidden = force === undefined ? !d.hidden : !force;
}

/* ------------------------------------------------------------ click routing */
document.addEventListener('click', async (e) => {
  const ext = e.target.closest('[data-ext]');
  if (ext) return api.openExternal(ext.dataset.ext);
  const nav = e.target.closest('[data-nav]');
  if (nav) return go(nav.dataset.nav);
  const tabEl = e.target.closest('[data-tab]');
  if (tabEl) {
    tab = tabEl.dataset.tab;
    return renderProfiles();
  }
  const el = e.target.closest('[data-act]');
  if (!el || el.disabled) return;
  const id = el.dataset.id;
  try {
    switch (el.dataset.act) {
      case 'play': return await doPlay();
      case 'stop': return await api.stop();
      case 'cancel': return await api.cancel();
      case 'store': return toast('Coming soon');
      case 'toggle-log': return toggleLog();
      case 'log-clear': logEl.textContent = ''; return;
      case 'log-copy': await api.copy(logEl.textContent); return toast('Log copied.', 'ok', 1800);

      case 'acct-tab': acctTab = el.dataset.t; return renderAccounts();
      case 'add-offline': return await addOffline();
      case 'ms-start': return await startMicrosoft();
      case 'import-client': {
        try {
          if (await api.importClient()) toast('Client imported.', 'ok');
        } catch (e) { fail(e); }
        return;
      }
      case 'ms-setup': return openClientIdModal(false);
      case 'acc-select': S = await api.selectAccount(id); return await afterAccountChange();
      case 'acc-remove': {
        const a = S.accounts.find((x) => x.id === id);
        if (await ask({ title: 'Remove account', text: `Remove ${a.username} from the launcher?`, ok: 'Remove', danger: true })) {
          S = await api.removeAccount(id);
          await afterAccountChange();
        }
        return;
      }

      case 'dress-tab': dress.tab = el.dataset.t; return renderDress();
      case 'dress-apply': return await applyDress();

      case 'prof-select': S = await api.selectProfile(id); return render();
      case 'prof-new': return await openProfileModal(null);
      case 'prof-edit': return await openProfileModal(id);
      case 'prof-delete': {
        const p = S.profiles.find((x) => x.id === id);
        if (await ask({ title: 'Delete profile', text: `Delete “${p.name}”? Its worlds stay on disk.`, ok: 'Delete', danger: true })) {
          S = await api.deleteProfile(id);
          render();
        }
        return;
      }

      case 'filter': filt[el.dataset.f] = !filt[el.dataset.f]; return renderProfiles();
      case 'reload-versions': versions = null; versionsError = ''; renderVersionList(); return await loadVersions();
      case 'ver-install': return await installVersion(id, false);
      case 'ver-verify': return await installVersion(id, true);
      case 'ver-remove':
        if (await ask({ title: 'Remove version', text: `Remove Minecraft ${id}? Libraries and assets shared with other versions stay.`, ok: 'Remove', danger: true })) {
          S = await api.removeVersion(id);
          render();
        }
        return;

      case 'pick-file':
      case 'pick-dir': {
        const p = el.dataset.act === 'pick-file' ? await api.pickJava() : await api.pickFolder();
        if (p) {
          const input = $(el.dataset.target);
          input.value = p;
          input.dispatchEvent(new Event('change', { bubbles: true }));
        }
        return;
      }
      case 'open-data': return await api.openFolder('data');
      case 'open-profile': return await api.openFolder('profile');
    }
  } catch (err) {
    fail(err);
  }
});

/* ------------------------------------------------------------ events from main */
api.on('op:state', ({ busy }) => {
  if (!S) return;
  S.busy = busy;
  if (!busy) run.installingId = null;
  renderHome();
  if (page === 'profiles' && tab === 'versions') renderVersionList();
});
api.on('op:progress', (p) => {
  run.phase = p.phase;
  run.percent = p.percent;
  updateProgress();
});
api.on('game:started', () => {
  if (!S) return;
  S.gameRunning = true;
  logEl.textContent = '';
  renderHome();
  if (S.settings.showLogOnLaunch) toggleLog(true);
});
api.on('game:log', appendLog);
api.on('game:exit', ({ code, stopped }) => {
  if (!S) return;
  S.gameRunning = false;
  renderHome();
  if (code && !stopped) {
    toast('Minecraft closed unexpectedly. The game log shows why. Too much memory or a wrong Java path are the usual causes.', 'warn', 10000);
    toggleLog(true);
  }
});
api.on('ms:status', (t) => {
  const el = $('#ms-status');
  if (el) el.textContent = t + '…';
});
api.on('ms:done', async (st) => {
  S = st;
  if (msModal) msModal.close();
  msModal = null;
  render();
  const a = accountOf();
  if (a) toast(`Signed in as ${a.username}.`, 'ok');
  await loadLook(true);
});
api.on('ms:error', (m) => {
  const el = $('#ms-status');
  if (el) {
    el.textContent = m;
    el.classList.add('err');
  } else {
    toast(m, 'error', 9000);
  }
});

/* ------------------------------------------------------------ underwater background (drawn, not a screenshot) */
function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function drawBackground() {
  const c = $('#bg');
  const W = (c.width = c.clientWidth);
  const H = (c.height = c.clientHeight);
  const g = c.getContext('2d');
  const backdrop = new Image();
  backdrop.onload = () => {
    const scale = Math.max(W / backdrop.width, H / backdrop.height);
    g.imageSmoothingEnabled = false;
    g.drawImage(backdrop, (W - backdrop.width * scale) / 2, (H - backdrop.height * scale) / 2, backdrop.width * scale, backdrop.height * scale);
    const shade = g.createLinearGradient(0, 0, 0, H);
    shade.addColorStop(0, 'rgba(8,30,55,.10)');
    shade.addColorStop(1, 'rgba(8,30,55,.42)');
    g.fillStyle = shade;
    g.fillRect(0, 0, W, H);
  };
  backdrop.src = '../assets/ice-backdrop.png';
  return;

}

let resizeTimer = 0;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(drawBackground, 120);
});

/* ------------------------------------------------------------ start */
(async function init() {
  drawBackground();
  S = await api.state();
  go('home');
  const a = accountOf();
  loadLook(!!a && a.type === 'microsoft');
})();
