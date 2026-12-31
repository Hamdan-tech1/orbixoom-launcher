'use strict';
// Run with: npm test   (no Electron or internet needed)
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const AdmZip = require('adm-zip');

const auth = require('../src/lib/auth');
const { rulesAllow, resolveLibraries } = require('../src/lib/rules');
const launch = require('../src/lib/launch');
const installer = require('../src/lib/install');
const { splitArgs, download, friendlyNetError } = require('../src/lib/util');
const { Store } = require('../src/lib/store');
const skinpack = require('../src/lib/skinpack');
const { decodePng } = require('../src/lib/png');
const zlib = require('zlib');

let passed = 0;
const test = async (name, fn) => {
  try {
    await fn();
    passed++;
    console.log('  ok  ' + name);
  } catch (e) {
    console.error('FAIL  ' + name + '\n' + (e.stack || e));
    process.exitCode = 1;
  }
};

(async () => {
  await test('offline UUID matches the Java name hash', () => {
    assert.strictEqual(auth.dashUuid(auth.offlineUuid('TestPlayer')), 'bb77495a-a740-3169-a238-69654c8bd2c1');
  });

  await test('offline name validation', () => {
    assert.ok(auth.validateOfflineName('Steve_1'));
    assert.ok(!auth.validateOfflineName('ab'));
    assert.ok(!auth.validateOfflineName('has space'));
    assert.ok(!auth.validateOfflineName('a'.repeat(17)));
  });

  await test('rule evaluation', () => {
    assert.ok(rulesAllow(undefined));
    assert.ok(rulesAllow([{ action: 'allow' }, { action: 'disallow', os: { name: 'osx' } }]));
    assert.ok(!rulesAllow([{ action: 'allow', os: { name: 'linux' } }]));
    assert.ok(rulesAllow([{ action: 'allow', os: { name: 'windows' } }]));
    assert.ok(!rulesAllow([{ action: 'allow', features: { has_custom_resolution: true } }], {}));
    assert.ok(rulesAllow([{ action: 'allow', features: { has_custom_resolution: true } }], { has_custom_resolution: true }));
  });

  const modern = {
    id: '1.20.1',
    type: 'release',
    mainClass: 'net.minecraft.client.main.Main',
    assetIndex: { id: '5', url: 'x' },
    libraries: [
      { name: 'com.mojang:logging:1.1.1', downloads: { artifact: { path: 'com/mojang/logging/1.1.1/logging-1.1.1.jar', url: 'u', sha1: 'a', size: 1 } } },
      { name: 'org.lwjgl:lwjgl:3.3.1:natives-windows', rules: [{ action: 'allow', os: { name: 'windows' } }], downloads: { artifact: { path: 'org/lwjgl/lwjgl/3.3.1/lwjgl-3.3.1-natives-windows.jar', url: 'u', sha1: 'b', size: 1 } } },
      { name: 'org.lwjgl:lwjgl:3.3.1:natives-windows-arm64', rules: [{ action: 'allow', os: { name: 'windows', arch: 'arm64' } }], downloads: { artifact: { path: 'org/lwjgl/lwjgl/3.3.1/lwjgl-3.3.1-natives-windows-arm64.jar', url: 'u', sha1: 'c', size: 1 } } },
      { name: 'org.lwjgl:lwjgl:3.3.1:natives-linux', rules: [{ action: 'allow', os: { name: 'linux' } }], downloads: { artifact: { path: 'org/lwjgl/lwjgl/3.3.1/lwjgl-3.3.1-natives-linux.jar', url: 'u', sha1: 'd', size: 1 } } },
    ],
    arguments: {
      game: [
        '--username', '${auth_player_name}', '--version', '${version_name}', '--gameDir', '${game_directory}',
        '--assetsDir', '${assets_root}', '--assetIndex', '${assets_index_name}', '--uuid', '${auth_uuid}',
        '--accessToken', '${auth_access_token}', '--userType', '${user_type}', '--versionType', '${version_type}',
        { rules: [{ action: 'allow', features: { has_custom_resolution: true } }], value: ['--width', '${resolution_width}', '--height', '${resolution_height}'] },
        { rules: [{ action: 'allow', features: { is_demo_user: true } }], value: '--demo' },
      ],
      jvm: [
        { rules: [{ action: 'allow', os: { name: 'osx' } }], value: ['-XstartOnFirstThread'] },
        { rules: [{ action: 'allow', os: { name: 'windows', version: '^10\\.' } }], value: '-Dos.name=Windows 10' },
        '-Djava.library.path=${natives_directory}',
        '-Dminecraft.launcher.brand=${launcher_name}',
        '-cp', '${classpath}',
      ],
    },
    logging: { client: { argument: '-Dlog4j.configurationFile=${path}', file: { id: 'client-1.12.xml', url: 'u', sha1: 'e', size: 1 } } },
  };

  await test('library resolution drops other OSes and arm64', () => {
    const { artifacts, natives } = resolveLibraries(modern);
    const names = artifacts.map((a) => a.name);
    assert.deepStrictEqual(names, ['com.mojang:logging:1.1.1', 'org.lwjgl:lwjgl:3.3.1:natives-windows']);
    assert.strictEqual(natives.length, 0);
  });

  const baseCtx = {
    id: '1.20.1',
    gameDir: 'C:\\g dir',
    session: { name: 'Steve', uuid: 'abc', token: '0', userType: 'legacy' },
    javaMemoryMB: 3072,
    extraJvmArgs: '-XX:+UseG1GC "-Dfoo=bar baz"',
    assetsRoot: 'C:\\d\\assets',
    gameAssets: 'C:\\d\\assets',
    nativesDir: 'C:\\d\\natives',
    libraryDir: 'C:\\d\\libraries',
    versionsDir: 'C:\\d\\versions',
    assetsDir: 'C:\\d\\assets',
  };

  await test('modern argument building', () => {
    const a = launch.buildArgs({ ...baseCtx, versionJson: modern });
    assert.strictEqual(a[0], '-Xmx3072M');
    assert.ok(a.includes('-XX:+UseG1GC') && a.includes('-Dfoo=bar baz'));
    assert.ok(!a.includes('-XstartOnFirstThread'));
    assert.ok(a.includes('-Dos.name=Windows 10') === /^10\./.test(os.release()));
    const cp = a[a.indexOf('-cp') + 1];
    assert.ok(cp.endsWith(path.join('C:\\d\\versions', '1.20.1', '1.20.1.jar')));
    assert.strictEqual(cp.split(';').length, 3);
    assert.ok(a.includes('-Dlog4j.configurationFile=' + path.join('C:\\d\\assets', 'log_configs', 'client-1.12.xml')));
    const mi = a.indexOf('net.minecraft.client.main.Main');
    assert.ok(mi > a.indexOf('-cp'));
    assert.strictEqual(a[a.indexOf('--username', mi) + 1], 'Steve');
    assert.strictEqual(a[a.indexOf('--gameDir', mi) + 1], 'C:\\g dir');
    assert.ok(!a.includes('--demo') && !a.includes('--width'));
    assert.ok(!a.some((x) => /\$\{/.test(x)), 'no unresolved placeholders');
  });

  await test('custom resolution and fullscreen', () => {
    const a = launch.buildArgs({ ...baseCtx, versionJson: modern, resolution: { width: 1280, height: 720 }, fullscreen: true });
    assert.strictEqual(a[a.indexOf('--width') + 1], '1280');
    assert.strictEqual(a[a.indexOf('--height') + 1], '720');
    assert.ok(a.includes('--fullscreen'));
  });

  await test('legacy (pre-1.13) argument building', () => {
    const legacy = {
      id: '1.8.9',
      type: 'release',
      mainClass: 'net.minecraft.client.main.Main',
      assets: '1.8',
      assetIndex: { id: '1.8' },
      libraries: [],
      minecraftArguments: '--username ${auth_player_name} --version ${version_name} --gameDir ${game_directory} --assetsDir ${assets_root} --assetIndex ${assets_index_name} --uuid ${auth_uuid} --accessToken ${auth_access_token} --userProperties ${user_properties} --userType ${user_type}',
    };
    const a = launch.buildArgs({ ...baseCtx, id: '1.8.9', versionJson: legacy });
    assert.ok(a.includes('-Djava.library.path=C:\\d\\natives'));
    assert.ok(a.indexOf('-cp') >= 0);
    assert.strictEqual(a[a.indexOf('--userProperties') + 1], '{}');
    assert.strictEqual(a[a.indexOf('--assetIndex') + 1], '1.8');
  });

  await test('splitArgs honours quotes', () => {
    assert.deepStrictEqual(splitArgs('-a "b c" \'d e\' f'), ['-a', 'b c', 'd e', 'f']);
    assert.deepStrictEqual(splitArgs(''), []);
  });

  await test('store: profiles, accounts, encrypted tokens', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vx-store-'));
    const secret = { encrypt: (s) => 'raw:' + s, decrypt: (s) => s.slice(4) };
    const st = new Store(path.join(dir, 'config.json'), path.join(dir, 'data'), secret);
    assert.strictEqual(st.data.profiles.length, 1);
    st.addOffline('Alex', auth.dashUuid(auth.offlineUuid('Alex')));
    st.upsertMicrosoft({ username: 'Pro', uuid: 'f'.repeat(32), mcToken: 'tok', mcExpires: 1, refreshToken: 'ref' });
    st.upsertMicrosoft({ username: 'Pro2', uuid: 'f'.repeat(32), mcToken: 'tok2', mcExpires: 2 });
    assert.strictEqual(st.data.accounts.length, 2);
    const ms = st.data.accounts[1];
    assert.strictEqual(ms.username, 'Pro2');
    assert.deepStrictEqual(st.tokens(ms), { mcToken: 'tok2', refreshToken: 'ref' });
    assert.ok(!('mcToken' in st.publicAccount(ms)));
    const p = st.saveProfile({ name: 'Mods', version: '1.20.1', memoryMB: 6144 });
    st.deleteProfile(st.data.profiles[0].id);
    assert.strictEqual(st.data.profiles[0].id, p.id);
    assert.throws(() => st.deleteProfile(p.id));
    const again = new Store(path.join(dir, 'config.json'), path.join(dir, 'data'), secret);
    assert.strictEqual(again.data.accounts.length, 2);
    assert.strictEqual(again.data.selectedProfile, p.id);
  });

  await test('install: downloads, verifies, skips existing, extracts natives (mock server)', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vx-install-'));
    const sha1 = (b) => crypto.createHash('sha1').update(b).digest('hex');

    const clientJar = Buffer.from('fake client jar');
    const libJar = Buffer.from('fake lib jar');
    const zip = new AdmZip();
    zip.addFile('lwjgl.dll', Buffer.from('dll bytes'));
    zip.addFile('META-INF/MANIFEST.MF', Buffer.from('skip me'));
    const nativeJar = zip.toBuffer();
    const logXml = Buffer.from('<Configuration/>');
    const files = { '/client.jar': clientJar, '/lib.jar': libJar, '/native.jar': nativeJar, '/log.xml': logXml };
    let hits = 0;
    const server = http.createServer((req, res) => {
      const f = files[req.url];
      hits++;
      if (!f) { res.statusCode = 404; return res.end(); }
      res.end(f);
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = 'http://127.0.0.1:' + server.address().port;

    const versionJson = {
      id: 'test-1',
      type: 'release',
      mainClass: 'Main',
      assetIndex: { id: 'idx', url: base + '/none' },
      downloads: { client: { url: base + '/client.jar', sha1: sha1(clientJar), size: clientJar.length } },
      libraries: [
        { name: 'a:lib:1', downloads: { artifact: { path: 'a/lib/1/lib-1.jar', url: base + '/lib.jar', sha1: sha1(libJar), size: libJar.length } } },
        {
          name: 'b:nat:1',
          natives: { windows: 'natives-windows' },
          extract: { exclude: ['META-INF/'] },
          downloads: { classifiers: { 'natives-windows': { path: 'b/nat/1/nat-1-natives-windows.jar', url: base + '/native.jar', sha1: sha1(nativeJar), size: nativeJar.length } } },
        },
      ],
      logging: { client: { argument: '-Dx=${path}', file: { id: 'log.xml', url: base + '/log.xml', sha1: sha1(logXml), size: logXml.length } } },
    };
    fs.mkdirSync(path.join(dataDir, 'versions', 'test-1'), { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'versions', 'test-1', 'test-1.json'), JSON.stringify(versionJson));
    fs.mkdirSync(path.join(dataDir, 'assets', 'indexes'), { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'assets', 'indexes', 'idx.json'), JSON.stringify({ objects: {} }));

    const phases = [];
    const ctl = new AbortController();
    const run = () =>
      installer.installVersion({
        dataDir, id: 'test-1', getManifestFn: async () => { throw new Error('no manifest needed'); },
        signal: ctl.signal, verify: false, bundledJava: false, threads: 4, onProgress: (p) => phases.push(p),
      });
    await run();
    assert.ok(fs.existsSync(path.join(dataDir, 'versions', 'test-1', 'test-1.jar')));
    assert.ok(fs.existsSync(path.join(dataDir, 'libraries', 'a', 'lib', '1', 'lib-1.jar')));
    assert.ok(fs.existsSync(path.join(dataDir, 'assets', 'log_configs', 'log.xml')));
    assert.strictEqual(phases[phases.length - 1].percent, 100);
    assert.ok(phases.some((p) => /Downloading/.test(p.phase)));
    assert.deepStrictEqual(await installer.listInstalled(dataDir), ['test-1']);

    const before = hits;
    await run(); // everything present: no further downloads
    assert.strictEqual(hits, before);

    fs.writeFileSync(path.join(dataDir, 'libraries', 'a', 'lib', '1', 'lib-1.jar'), 'corrupt');
    await installer.installVersion({ dataDir, id: 'test-1', getManifestFn: async () => { throw new Error('x'); }, signal: ctl.signal, verify: true, bundledJava: false, threads: 4 });
    assert.strictEqual(fs.readFileSync(path.join(dataDir, 'libraries', 'a', 'lib', '1', 'lib-1.jar')).toString(), 'fake lib jar');

    const out = installer.extractNatives(dataDir, 'test-1', versionJson);
    assert.ok(fs.existsSync(path.join(out, 'lwjgl.dll')));
    assert.ok(!fs.existsSync(path.join(out, 'META-INF')));

    await installer.removeVersion(dataDir, 'test-1');
    assert.deepStrictEqual(await installer.listInstalled(dataDir), []);
    server.close();
  });

  await test('install reports checksum failures and supports cancel', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vx-bad-'));
    const server = http.createServer((req, res) => res.end('wrong content'));
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = 'http://127.0.0.1:' + server.address().port;
    const vj = {
      id: 'bad', type: 'release', mainClass: 'M', assetIndex: { id: 'i', url: base },
      downloads: { client: { url: base + '/c.jar', sha1: 'f'.repeat(40), size: 13 } }, libraries: [],
    };
    fs.mkdirSync(path.join(dataDir, 'versions', 'bad'), { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'versions', 'bad', 'bad.json'), JSON.stringify(vj));
    fs.mkdirSync(path.join(dataDir, 'assets', 'indexes'), { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'assets', 'indexes', 'i.json'), JSON.stringify({ objects: {} }));
    await assert.rejects(
      installer.installVersion({ dataDir, id: 'bad', getManifestFn: async () => ({}), signal: new AbortController().signal, verify: false, bundledJava: false, threads: 2 }),
      /checksum mismatch/
    );
    assert.ok(!fs.existsSync(path.join(dataDir, 'versions', 'bad', 'bad.jar')));
    const ctl = new AbortController();
    ctl.abort();
    await assert.rejects(
      installer.installVersion({ dataDir, id: 'bad', getManifestFn: async () => ({}), signal: ctl.signal, verify: false, bundledJava: false, threads: 2 }),
      /Cancelled/
    );
    server.close();
  });


  await test('download retries after a server error', async () => {
    let n = 0;
    const body = Buffer.from('payload');
    const server = http.createServer((req, res) => {
      if (++n === 1) { res.statusCode = 500; return res.end(); }
      res.end(body);
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const dest = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vx-retry-')), 'f.bin');
    await download({ url: 'http://127.0.0.1:' + server.address().port + '/f', path: dest, sha1: crypto.createHash('sha1').update(body).digest('hex'), size: body.length });
    assert.strictEqual(fs.readFileSync(dest).toString(), 'payload');
    assert.strictEqual(n, 2);
    server.close();
  });

  await test('a stalled connection times out instead of hanging', async () => {
    const server = http.createServer((req, res) => { res.write('partial'); /* never ends */ });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const dest = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vx-stall-')), 'f.bin');
    const t0 = Date.now();
    await assert.rejects(
      download({ url: 'http://127.0.0.1:' + server.address().port + '/f', path: dest }, { attempts: 1, stallMs: 400 }),
      /Could not download f\.bin.*timed out/
    );
    assert.ok(Date.now() - t0 < 4000);
    assert.ok(!fs.existsSync(dest + '.part'));
    server.closeAllConnections();
    server.close();
  });

  await test('network errors are made readable', () => {
    assert.match(friendlyNetError(new Error('net::ERR_INTERNET_DISCONNECTED')), /no internet/);
    assert.match(friendlyNetError(new Error('net::ERR_CERT_AUTHORITY_INVALID')), /certificate/);
    const e = new Error('fetch failed'); e.cause = { code: 'ENOTFOUND' };
    assert.match(friendlyNetError(e), /no internet/);
  });


  const makePng = (w, h) => {
    const chunk = (type, data) => {
      const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
      const td = Buffer.concat([Buffer.from(type), data]);
      const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(td) >>> 0);
      return Buffer.concat([len, td, crc]);
    };
    const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
    const raw = Buffer.alloc((w * 4 + 1) * h);
    return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
  };
  const asUrl = (b) => 'data:image/png;base64,' + b.toString('base64');

  await test('PNG validation reads size and rejects junk', () => {
    const r = decodePng(asUrl(makePng(64, 64)), 10000);
    assert.strictEqual(r.w, 64); assert.strictEqual(r.h, 64);
    assert.throws(() => decodePng('data:image/png;base64,AAAA', 10000), /valid PNG/);
    assert.throws(() => decodePng('data:image/jpeg;base64,AAAA', 10000), /not a PNG/);
    assert.throws(() => decodePng(asUrl(makePng(64, 64)), 10), /too large/);
  });

  await test('options.txt merging keeps everything else and is reversible', () => {
    const modern = '2018-07-18T00:00:00+00:00';
    const legacy = '2016-11-14T00:00:00+00:00';
    assert.strictEqual(skinpack.mergeResourcePacks('', modern, true), 'resourcePacks:["vanilla","file/VoxelSkin.zip"]\n');
    assert.strictEqual(skinpack.mergeResourcePacks('', legacy, true), 'resourcePacks:["VoxelSkin.zip"]\n');
    const orig = 'version:1343\nfov:0.5\nresourcePacks:["vanilla","file/Mine.zip"]\nlang:en_us\n';
    const on = skinpack.mergeResourcePacks(orig, modern, true);
    assert.ok(on.includes('resourcePacks:["vanilla","file/Mine.zip","file/VoxelSkin.zip"]'));
    assert.ok(on.includes('fov:0.5') && on.includes('lang:en_us'));
    assert.strictEqual(skinpack.mergeResourcePacks(on, modern, true), on, 'idempotent');
    assert.strictEqual(skinpack.mergeResourcePacks(on, modern, false), orig, 'disable restores the original');
    const crlf = skinpack.mergeResourcePacks('a:1\r\nresourcePacks:["vanilla"]\r\n', modern, true);
    assert.ok(crlf.includes('\r\n') && !/[^\r]\n/.test(crlf), 'keeps Windows line endings');
    const broken = 'resourcePacks:[oops\nfov:1\n';
    assert.strictEqual(skinpack.mergeResourcePacks(broken, modern, true), broken, 'unreadable line left alone');
  });

  await test('skin pack: builds the zip, installs and removes it', () => {
    const AdmZip2 = require('adm-zip');
    const png = makePng(64, 64);
    const z = new AdmZip2(skinpack.buildPack(png, '2023-06-12T00:00:00+00:00'));
    const names = z.getEntries().map((e) => e.entryName);
    for (const n of ['pack.mcmeta', 'assets/minecraft/textures/entity/steve.png', 'assets/minecraft/textures/entity/player/wide/steve.png', 'assets/minecraft/textures/entity/player/slim/zuri.png']) {
      assert.ok(names.includes(n), 'zip has ' + n);
    }
    assert.strictEqual(JSON.parse(z.readAsText('pack.mcmeta')).pack.pack_format, 34);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vx-pack-'));
    assert.match(skinpack.syncSkinPack(dir, png, '2023-06-12T00:00:00+00:00'), /applied/);
    assert.ok(fs.existsSync(path.join(dir, 'resourcepacks', 'VoxelSkin.zip')));
    assert.match(fs.readFileSync(path.join(dir, 'options.txt'), 'utf8'), /file\/VoxelSkin\.zip/);
    assert.strictEqual(skinpack.syncSkinPack(dir, null, '2023-06-12T00:00:00+00:00'), '');
    assert.ok(!fs.existsSync(path.join(dir, 'resourcepacks', 'VoxelSkin.zip')));
    assert.ok(!/VoxelSkin/.test(fs.readFileSync(path.join(dir, 'options.txt'), 'utf8')));
    assert.strictEqual(skinpack.syncSkinPack(fs.mkdtempSync(path.join(os.tmpdir(), 'vx-none-')), null, 'x'), '', 'nothing to remove is fine');
  });

  await test('store: skin and cape library with per-account selection', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vx-look-'));
    const secret = { encrypt: (x) => 'raw:' + x, decrypt: (x) => x.slice(4) };
    const st = new Store(path.join(dir, 'c.json'), dir, secret);
    const acc = st.addOffline('Alex', 'u');
    const sk = st.addSkin('Cool', 'slim'); const cp = st.addCape('Red');
    st.setLook(acc.id, { skinId: sk.id, capeId: cp.id });
    assert.deepStrictEqual(st.publicAccount(acc).look, { skinId: sk.id, capeId: cp.id });
    st.setLook(acc.id, { skinId: 'nope', capeId: cp.id });
    assert.strictEqual(acc.look.skinId, null);
    st.setLook(acc.id, { skinId: sk.id, capeId: cp.id });
    st.removeSkin(sk.id);
    assert.strictEqual(acc.look.skinId, null);
    assert.strictEqual(new Store(path.join(dir, 'c.json'), dir, secret).data.capes.length, 1);
  });

  console.log(`\n${passed} tests passed`);
})();
