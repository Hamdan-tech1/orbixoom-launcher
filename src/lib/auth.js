'use strict';
const crypto = require('crypto');
const { UA, sleep, Cancelled, netFetch, friendlyNetError, guarded } = require('./util');

const MS_SCOPE = 'XboxLive.signin offline_access';
const MS_DEVICE_URL = 'https://login.microsoftonline.com/consumers/oauth2/v2.0/devicecode';
const MS_TOKEN_URL = 'https://login.microsoftonline.com/consumers/oauth2/v2.0/token';

/* ---------- Offline accounts ---------- */

function validateOfflineName(name) {
  return /^[A-Za-z0-9_]{3,16}$/.test(name || '');
}

/** Same UUID the game derives for offline-mode players: UUIDv3 of "OfflinePlayer:<name>". */
function offlineUuid(name) {
  const b = crypto.createHash('md5').update('OfflinePlayer:' + name, 'utf8').digest();
  b[6] = (b[6] & 0x0f) | 0x30;
  b[8] = (b[8] & 0x3f) | 0x80;
  return b.toString('hex');
}

function dashUuid(u) {
  return `${u.slice(0, 8)}-${u.slice(8, 12)}-${u.slice(12, 16)}-${u.slice(16, 20)}-${u.slice(20)}`;
}

/* ---------- HTTP helpers ---------- */

/** fetch with a 25s stall guard and human-readable network errors. */
async function http(url, init, signal) {
  const g = guarded(signal, 25000);
  try {
    return await netFetch(url, { ...init, signal: g.signal });
  } catch (e) {
    if (signal && signal.aborted) throw new Cancelled();
    throw new Error(`Could not reach ${new URL(url).host}: ${g.timedOut ? 'the connection timed out' : friendlyNetError(e)}.`);
  } finally {
    g.done();
  }
}

async function postForm(url, fields, signal) {
  const res = await http(
    url,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json', 'User-Agent': UA },
      body: new URLSearchParams(fields).toString(),
    },
    signal
  );
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

async function postJson(url, body, signal) {
  const res = await http(
    url,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': UA },
      body: JSON.stringify(body),
    },
    signal
  );
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

/* ---------- Microsoft device-code login ---------- */

async function msDeviceStart(clientId, signal) {
  const r = await postForm(MS_DEVICE_URL, { client_id: clientId, scope: MS_SCOPE }, signal);
  if (!r.json.device_code) {
    throw new Error(
      r.json.error_description ? r.json.error_description.split('\r')[0] : 'Microsoft did not return a sign-in code.'
    );
  }
  return r.json; // { user_code, device_code, verification_uri, expires_in, interval }
}

async function msDevicePoll(clientId, device, signal) {
  const deadline = Date.now() + device.expires_in * 1000;
  let interval = (device.interval || 5) * 1000;
  while (Date.now() < deadline) {
    await sleep(interval);
    if (signal.aborted) throw new Cancelled();
    let r;
    try {
      r = await postForm(
        MS_TOKEN_URL,
        {
          grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
          client_id: clientId,
          device_code: device.device_code,
        },
        signal
      );
    } catch (e) {
      if (signal.aborted) throw new Cancelled();
      continue; // transient network error, keep polling
    }
    if (r.json.access_token) return r.json;
    if (r.json.error === 'authorization_pending') continue;
    if (r.json.error === 'slow_down') {
      interval += 5000;
      continue;
    }
    throw new Error(r.json.error_description ? r.json.error_description.split('\r')[0] : 'Sign-in was declined.');
  }
  throw new Error('The sign-in code expired. Start again to get a new one.');
}

async function msRefresh(clientId, refreshToken, signal) {
  const r = await postForm(
    MS_TOKEN_URL,
    { grant_type: 'refresh_token', client_id: clientId, refresh_token: refreshToken, scope: MS_SCOPE },
    signal
  );
  if (!r.json.access_token) {
    throw new Error('Your Microsoft session expired. Remove the account and sign in again.');
  }
  return r.json;
}

/* ---------- Xbox Live -> XSTS -> Minecraft ---------- */

const XSTS_ERRORS = {
  2148916233: 'This Microsoft account has no Xbox profile. Sign in at minecraft.net once to create it.',
  2148916235: 'Xbox Live is not available in your country or region.',
  2148916236: 'This account needs adult verification on the Xbox site.',
  2148916237: 'This account needs adult verification on the Xbox site.',
  2148916238: 'This is a child account. A family organiser must add it to a Microsoft family first.',
};

async function xboxToMinecraft(msAccessToken, signal) {
  const xbl = await postJson(
    'https://user.auth.xboxlive.com/user/authenticate',
    {
      Properties: { AuthMethod: 'RPS', SiteName: 'user.auth.xboxlive.com', RpsTicket: 'd=' + msAccessToken },
      RelyingParty: 'http://auth.xboxlive.com',
      TokenType: 'JWT',
    },
    signal
  );
  if (!xbl.json.Token) throw new Error('Xbox Live sign-in failed (HTTP ' + xbl.status + ').');

  const xsts = await postJson(
    'https://xsts.auth.xboxlive.com/xsts/authorize',
    {
      Properties: { SandboxId: 'RETAIL', UserTokens: [xbl.json.Token] },
      RelyingParty: 'rp://api.minecraftservices.com/',
      TokenType: 'JWT',
    },
    signal
  );
  if (!xsts.json.Token) {
    throw new Error(XSTS_ERRORS[xsts.json.XErr] || 'Xbox security token request failed (HTTP ' + xsts.status + ').');
  }
  const uhs = xsts.json.DisplayClaims.xui[0].uhs;

  const mc = await postJson(
    'https://api.minecraftservices.com/authentication/login_with_xbox',
    { identityToken: `XBL3.0 x=${uhs};${xsts.json.Token}` },
    signal
  );
  if (!mc.json.access_token) {
    if (mc.status === 403) {
      throw new Error(
        'Minecraft rejected this app registration. Your Azure client ID must be approved by Mojang first (see README).'
      );
    }
    throw new Error('Minecraft sign-in failed (HTTP ' + mc.status + ').');
  }

  const prof = await http(
    'https://api.minecraftservices.com/minecraft/profile',
    { headers: { Authorization: 'Bearer ' + mc.json.access_token, 'User-Agent': UA } },
    signal
  );
  if (prof.status === 404) throw new Error('This Microsoft account does not own Minecraft: Java Edition.');
  if (!prof.ok) throw new Error('Could not read the Minecraft profile (HTTP ' + prof.status + ').');
  const p = await prof.json();

  return {
    username: p.name,
    uuid: p.id,
    mcToken: mc.json.access_token,
    mcExpires: Date.now() + (mc.json.expires_in || 86400) * 1000,
  };
}

/* ---------- Skins and capes (Microsoft accounts) ---------- */

const MC_API = 'https://api.minecraftservices.com';

async function getProfile(token, signal, base = MC_API) {
  const res = await http(base + '/minecraft/profile', { headers: { Authorization: 'Bearer ' + token, 'User-Agent': UA } }, signal);
  if (!res.ok) throw new Error('Could not read your Minecraft profile (HTTP ' + res.status + ').');
  return res.json();
}

/** Upload a 64x64 (or 64x32) PNG as the account's skin. variant: 'classic' | 'slim'. */
async function uploadSkin(token, png, variant, signal, base = MC_API) {
  const form = new FormData();
  form.append('variant', variant === 'slim' ? 'slim' : 'classic');
  form.append('file', new Blob([png], { type: 'image/png' }), 'skin.png');
  const res = await http(
    base + '/minecraft/profile/skins',
    { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'User-Agent': UA }, body: form },
    signal
  );
  if (!res.ok) {
    const t = await res.text().catch(() => '');
    throw new Error('Minecraft rejected the skin (HTTP ' + res.status + ')' + (t ? ': ' + t.slice(0, 160) : '.'));
  }
}

/** Show one of the account's own capes (capeId) or hide the cape (null). */
async function setCape(token, capeId, signal, base = MC_API) {
  const headers = { Authorization: 'Bearer ' + token, 'User-Agent': UA };
  const res = capeId
    ? await http(base + '/minecraft/profile/capes/active', { method: 'PUT', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ capeId }) }, signal)
    : await http(base + '/minecraft/profile/capes/active', { method: 'DELETE', headers }, signal);
  if (!res.ok) throw new Error('Could not change the cape (HTTP ' + res.status + ').');
}

/** Download a texture from Mojang's texture host as a data URL (so the UI never touches the network). */
async function fetchTextureDataUrl(url, signal) {
  const u = new URL(url);
  if (!/(^|\.)minecraft\.net$/.test(u.hostname)) throw new Error('Unexpected texture host.');
  const res = await http(url, { headers: { 'User-Agent': UA } }, signal);
  if (!res.ok) throw new Error('Could not load a skin texture (HTTP ' + res.status + ').');
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > 1024 * 1024) throw new Error('Texture too large.');
  return 'data:image/png;base64,' + buf.toString('base64');
}

/** Full chain from a Microsoft token response (device-code or refresh). */
async function completeLogin(msTokens, signal) {
  const mc = await xboxToMinecraft(msTokens.access_token, signal);
  return { ...mc, refreshToken: msTokens.refresh_token };
}

module.exports = {
  validateOfflineName,
  offlineUuid,
  dashUuid,
  msDeviceStart,
  msDevicePoll,
  msRefresh,
  completeLogin,
  getProfile,
  uploadSkin,
  setCape,
  fetchTextureDataUrl,
};
