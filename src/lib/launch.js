'use strict';
const path = require('path');
const { spawn } = require('child_process');
const { rulesAllow, resolveLibraries } = require('./rules');
const { splitArgs } = require('./util');

const LAUNCHER_NAME = 'OrbixoomLauncher';
const LAUNCHER_VERSION = '1.0.0';

function substitute(str, vars) {
  return str.replace(/\$\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
}

/** Expand a Mojang arguments list (plain strings and rule-gated objects) into a flat argv. */
function expandArgs(list, vars, features) {
  const out = [];
  for (const a of list || []) {
    if (typeof a === 'string') {
      out.push(substitute(a, vars));
    } else if (rulesAllow(a.rules, features)) {
      const values = Array.isArray(a.value) ? a.value : [a.value];
      for (const v of values) out.push(substitute(v, vars));
    }
  }
  return out;
}

/**
 * Assemble the full argv for java.
 * ctx: { versionJson, id, dataDir, gameDir, session, javaMemoryMB, extraJvmArgs, resolution, fullscreen,
 *        assetsRoot, gameAssets, nativesDir, libraryDir, versionsDir, assetsDir }
 */
function buildArgs(ctx) {
  const { versionJson, id } = ctx;
  const sep = ';';
  const { artifacts } = resolveLibraries(versionJson);
  const seen = new Set();
  const cp = [];
  for (const a of artifacts) {
    const p = path.join(ctx.libraryDir, ...a.rel.split('/'));
    if (!seen.has(p)) {
      seen.add(p);
      cp.push(p);
    }
  }
  cp.push(path.join(ctx.versionsDir, id, id + '.jar'));

  const hasRes = !!(ctx.resolution && ctx.resolution.width && ctx.resolution.height);
  const features = { has_custom_resolution: hasRes };

  const vars = {
    auth_player_name: ctx.session.name,
    auth_uuid: ctx.session.uuid,
    auth_access_token: ctx.session.token,
    auth_session: `token:${ctx.session.token}:${ctx.session.uuid}`,
    auth_xuid: '',
    clientid: '',
    user_type: ctx.session.userType,
    user_properties: '{}',
    version_name: id,
    version_type: versionJson.type || 'release',
    game_directory: ctx.gameDir,
    assets_root: ctx.assetsRoot,
    game_assets: ctx.gameAssets,
    assets_index_name: versionJson.assetIndex ? versionJson.assetIndex.id : versionJson.assets,
    natives_directory: ctx.nativesDir,
    library_directory: ctx.libraryDir,
    classpath_separator: sep,
    classpath: cp.join(sep),
    launcher_name: LAUNCHER_NAME,
    launcher_version: LAUNCHER_VERSION,
    resolution_width: hasRes ? ctx.resolution.width : '',
    resolution_height: hasRes ? ctx.resolution.height : '',
    profile_name: ctx.profileName || id,
  };

  // JVM arguments
  let jvm;
  if (versionJson.arguments && versionJson.arguments.jvm) {
    jvm = expandArgs(versionJson.arguments.jvm, vars, features);
  } else {
    // Pre-1.13 versions ship no JVM arguments.
    jvm = [
      `-Djava.library.path=${vars.natives_directory}`,
      `-Dminecraft.launcher.brand=${LAUNCHER_NAME}`,
      `-Dminecraft.launcher.version=${LAUNCHER_VERSION}`,
      '-cp',
      vars.classpath,
    ];
  }

  const logging = versionJson.logging && versionJson.logging.client;
  if (logging && logging.argument && logging.file) {
    jvm.push(substitute(logging.argument, { path: path.join(ctx.assetsDir, 'log_configs', logging.file.id) }));
  }

  const mem = Math.max(512, Math.round(ctx.javaMemoryMB));
  const own = [`-Xmx${mem}M`, `-Xms${Math.min(mem, 512)}M`, ...splitArgs(ctx.extraJvmArgs)];

  // Game arguments
  let game;
  if (versionJson.arguments && versionJson.arguments.game) {
    game = expandArgs(versionJson.arguments.game, vars, features);
  } else {
    game = splitArgs(versionJson.minecraftArguments || '').map((s) => substitute(s, vars));
    if (hasRes) game.push('--width', String(ctx.resolution.width), '--height', String(ctx.resolution.height));
  }
  if (ctx.fullscreen) game.push('--fullscreen');

  return [...own, ...jvm, versionJson.mainClass, ...game];
}

/** Start the game. Returns the ChildProcess. */
function start({ javaExe, args, gameDir, detached }) {
  const opts = { cwd: gameDir, windowsHide: true };
  if (detached) {
    const child = spawn(javaExe, args, { ...opts, detached: true, stdio: 'ignore' });
    child.unref();
    return child;
  }
  return spawn(javaExe, args, { ...opts, stdio: ['ignore', 'pipe', 'pipe'] });
}

module.exports = { buildArgs, expandArgs, substitute, start };
