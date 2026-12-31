'use strict';
const os = require('os');

// We always run 64-bit Java (even on Windows-on-ARM, via emulation) unless the host is 32-bit.
const ARCH = process.arch === 'ia32' ? 'x86' : 'x64';
const JAVA_PLATFORM = ARCH === 'x86' ? 'windows-x86' : 'windows-x64';

function osMatches(rule) {
  if (!rule) return true;
  if (rule.name && rule.name !== 'windows') return false;
  if (rule.arch && rule.arch !== ARCH) return false;
  if (rule.version && !new RegExp(rule.version).test(os.release())) return false;
  return true;
}

function ruleMatches(rule, features) {
  if (!osMatches(rule.os)) return false;
  if (rule.features) {
    for (const [k, v] of Object.entries(rule.features)) {
      if (!!features[k] !== !!v) return false;
    }
  }
  return true;
}

/** Mojang semantics: no rules = allowed; otherwise the last matching rule decides (default deny). */
function rulesAllow(rules, features = {}) {
  if (!rules || !rules.length) return true;
  let allowed = false;
  for (const r of rules) {
    if (ruleMatches(r, features)) allowed = r.action === 'allow';
  }
  return allowed;
}

/**
 * Split a version's libraries into classpath artifacts and legacy natives (jars that must be extracted).
 * Modern (1.19+) natives are plain artifacts on the classpath; LWJGL unpacks them itself.
 */
function resolveLibraries(versionJson) {
  const artifacts = [];
  const natives = [];
  for (const lib of versionJson.libraries || []) {
    if (!rulesAllow(lib.rules)) continue;
    const dl = lib.downloads || {};
    if (dl.artifact && dl.artifact.path) {
      artifacts.push({
        name: lib.name,
        rel: dl.artifact.path,
        url: dl.artifact.url,
        sha1: dl.artifact.sha1,
        size: dl.artifact.size,
      });
    }
    if (lib.natives && lib.natives.windows) {
      const classifier = lib.natives.windows.replace('${arch}', ARCH === 'x86' ? '32' : '64');
      const c = dl.classifiers && dl.classifiers[classifier];
      if (c && c.path) {
        natives.push({
          name: lib.name,
          rel: c.path,
          url: c.url,
          sha1: c.sha1,
          size: c.size,
          exclude: (lib.extract && lib.extract.exclude) || [],
        });
      }
    }
  }
  return { artifacts, natives };
}

module.exports = { ARCH, JAVA_PLATFORM, osMatches, rulesAllow, resolveLibraries };
