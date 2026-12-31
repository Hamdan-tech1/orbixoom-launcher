'use strict';
// Applies an offline account's skin by dropping a small resource pack into the game folder.
// Vanilla Minecraft picks one of the built-in default skins for offline players, so the pack
// replaces every default-skin texture (old and new paths) with the chosen skin.
const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');

const PACK_FILE = 'VoxelSkin.zip';
const DEFAULT_NAMES = ['steve', 'alex', 'ari', 'efe', 'kai', 'makena', 'noor', 'sunny', 'zuri'];
// 1.13 snapshots (17w43a) changed how options.txt names packs: "Pack.zip" became "file/Pack.zip".
const NEW_PACK_NAMING_SINCE = '2017-10-25';

function packFormatFor(releaseTime) {
  const d = String(releaseTime || '9999').slice(0, 10);
  if (d < '2016-02-29') return 1;
  if (d < '2016-11-14') return 2;
  if (d < NEW_PACK_NAMING_SINCE) return 3;
  return 34;
}

function entryFor(releaseTime) {
  return String(releaseTime || '9999').slice(0, 10) < NEW_PACK_NAMING_SINCE ? PACK_FILE : 'file/' + PACK_FILE;
}

/** Build the resource pack zip for a 64x64 skin PNG. */
function buildPack(skinPng, releaseTime) {
  const zip = new AdmZip();
  zip.addFile(
    'pack.mcmeta',
    Buffer.from(
      JSON.stringify({
        pack: {
          pack_format: packFormatFor(releaseTime),
          supported_formats: { min_inclusive: 1, max_inclusive: 999 },
          description: 'Skin from Voxel Launcher',
        },
      })
    )
  );
  const base = 'assets/minecraft/textures/entity/';
  zip.addFile(base + 'steve.png', skinPng);
  zip.addFile(base + 'alex.png', skinPng);
  for (const n of DEFAULT_NAMES) {
    zip.addFile(`${base}player/wide/${n}.png`, skinPng);
    zip.addFile(`${base}player/slim/${n}.png`, skinPng);
  }
  return zip.toBuffer();
}

/** Add or remove our pack in the text of options.txt without touching anything else. */
function mergeResourcePacks(text, releaseTime, enable) {
  const nl = /\r\n/.test(text) ? '\r\n' : '\n';
  const lines = text ? text.split(/\r?\n/) : [];
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  const modern = entryFor(releaseTime) !== PACK_FILE;
  const mine = (e) => e === PACK_FILE || e === 'file/' + PACK_FILE;
  const i = lines.findIndex((l) => l.startsWith('resourcePacks:'));

  if (i < 0) {
    if (enable) lines.push('resourcePacks:' + JSON.stringify(modern ? ['vanilla', entryFor(releaseTime)] : [PACK_FILE]));
  } else {
    let list;
    try {
      list = JSON.parse(lines[i].slice('resourcePacks:'.length));
      if (!Array.isArray(list)) throw new Error('not a list');
    } catch {
      return text; // unreadable: leave the player's file alone
    }
    list = list.filter((e) => !mine(e));
    if (enable) list.push(entryFor(releaseTime));
    lines[i] = 'resourcePacks:' + JSON.stringify(list);
  }
  return lines.join(nl) + nl;
}

/** Install (skinPng) or remove (null) the pack for a game folder. Never throws. Returns a short note or ''. */
function syncSkinPack(gameDir, skinPng, releaseTime) {
  try {
    const packs = path.join(gameDir, 'resourcepacks');
    const zipPath = path.join(packs, PACK_FILE);
    const optPath = path.join(gameDir, 'options.txt');
    if (!skinPng && !fs.existsSync(zipPath)) return '';
    let text = '';
    try {
      text = fs.readFileSync(optPath, 'utf8');
    } catch {
      /* no options.txt yet */
    }
    if (skinPng) {
      fs.mkdirSync(packs, { recursive: true });
      fs.writeFileSync(zipPath, buildPack(skinPng, releaseTime));
      fs.writeFileSync(optPath, mergeResourcePacks(text, releaseTime, true));
      return 'Skin applied through the VoxelSkin resource pack.\n';
    }
    if (text) fs.writeFileSync(optPath, mergeResourcePacks(text, releaseTime, false));
    fs.rmSync(zipPath, { force: true });
    return '';
  } catch (e) {
    return `Could not apply the skin pack: ${e.message}\n`;
  }
}

module.exports = { PACK_FILE, buildPack, mergeResourcePacks, syncSkinPack, entryFor };
