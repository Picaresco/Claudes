// La actualización completa, contra un servidor local que hace de GitHub, y el instalador.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const Module = require('module');
const { spawn, spawnSync } = require('child_process');
const { Updater, parseManifest, packedVersion, PACKAGE_DIR, EXE } = require('../src/main/updater');
const { tempDir, makeZip } = require('./helpers');

const windows = process.platform === 'win32'; // se descomprime con el tar.exe de Windows

test('parseManifest solo acepta un latest.json completo', () => {
  const good = { version: '1.2.3', file: 'ClaudHome-win32-x64.zip', size: 10, sha256: 'A'.repeat(64) };
  assert.deepEqual(parseManifest(good), { ...good, sha256: 'a'.repeat(64) });
  for (const bad of [null, {}, { ...good, version: 'última' }, { ...good, file: '../otro.zip' }, { ...good, file: 'x.exe' }, { ...good, sha256: 'abc' }, { ...good, size: 0 }]) {
    assert.equal(parseManifest(bad), null, JSON.stringify(bad));
  }
});

// Publica una versión falsa: latest.json y su zip. `tweak` permite estropearla.
async function publish(t, version, tweak = (m) => m, asar = 'código nuevo') {
  const zip = makeZip({
    [`${PACKAGE_DIR}/${EXE}`]: 'programa nuevo',
    [`${PACKAGE_DIR}/resources/app.asar`]: asar,
    [`${PACKAGE_DIR}/locales/es.pak`]: 'x'.repeat(5000),
  });
  const manifest = tweak({ version, file: 'ClaudHome-win32-x64.zip', size: zip.length, sha256: crypto.createHash('sha256').update(zip).digest('hex') });
  const hits = [];
  const server = http.createServer((req, res) => {
    hits.push(req.url);
    if (req.url === '/latest/download/latest.json') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(manifest));
    } else if (req.url === `/download/v${version}/${manifest.file}`) {
      res.writeHead(200); // en dos trozos, para que haya avance que contar
      res.write(zip.subarray(0, 300));
      setTimeout(() => res.end(zip.subarray(300)), 20);
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const before = process.env.CLAUDES_UPDATE_URL;
  process.env.CLAUDES_UPDATE_URL = `http://127.0.0.1:${server.address().port}/`;
  t.after(() => { if (before === undefined) delete process.env.CLAUDES_UPDATE_URL; else process.env.CLAUDES_UPDATE_URL = before; });
  return { manifest, hits };
}

function makeUpdater(t, current = '1.0.0', Class = Updater) {
  const base = tempDir(t);
  const installDir = path.join(base, 'programa');
  fs.mkdirSync(path.join(installDir, 'resources'), { recursive: true });
  fs.writeFileSync(path.join(installDir, 'resources', 'app.asar'), 'código viejo');
  fs.writeFileSync(path.join(installDir, EXE), 'programa viejo');
  const states = [];
  const logs = [];
  const updater = new Class({
    app: { getVersion: () => current, isPackaged: true, getPath: () => path.join(base, 'escritorio'), getAppPath: () => base },
    net: { fetch },
    shell: { readShortcutLink: () => { throw new Error('ilegible'); }, writeShortcutLink: (file) => { fs.writeFileSync(file, 'lnk'); return true; } },
    log: (text) => logs.push(text),
    logsDir: () => path.join(base, 'logs'),
    onChange: (info) => states.push(info),
    installDir,
    workDir: path.join(base, 'trabajo'),
  });
  return { updater, base, installDir, states, logs };
}

test('sin versión nueva (o sin ninguna publicada) no ofrece nada', async (t) => {
  await publish(t, '1.0.0');
  const { updater, logs } = makeUpdater(t, '1.0.0');
  assert.equal((await updater.check()).status, 'idle');
  process.env.CLAUDES_UPDATE_URL += 'no-existe/';
  assert.equal((await updater.check()).status, 'idle');
  assert.match(logs.join('\n'), /todavía no hay ninguna versión publicada/);
});

test('un latest.json incompleto se ignora', async (t) => {
  await publish(t, '2.0.0', (m) => ({ ...m, sha256: 'no-es-un-hash' }));
  const { updater, logs } = makeUpdater(t);
  assert.equal((await updater.check()).status, 'idle');
  assert.match(logs.join('\n'), /latest\.json incompleto/);
});

test('descarga, comprueba y deja lista la versión nueva', { skip: !windows }, async (t) => {
  const { hits } = await publish(t, '2.0.0');
  const { updater, base, states } = makeUpdater(t);
  let ready = null;
  updater.onReady = (info) => { ready = info; };
  const found = await updater.check();
  assert.equal(found.status, 'available');
  assert.equal(found.latest, '2.0.0');
  await updater.start();
  assert.equal(updater.info().status, 'ready', updater.info().error);
  assert.equal(ready.latest, '2.0.0');
  const built = path.join(base, 'trabajo', 'build', PACKAGE_DIR);
  assert.equal(updater.ready.dir, built);
  assert.equal(fs.readFileSync(path.join(built, EXE), 'utf8'), 'programa nuevo');
  assert.equal(fs.readFileSync(path.join(built, 'locales', 'es.pak'), 'utf8').length, 5000);
  assert.ok(!fs.existsSync(path.join(base, 'trabajo', 'ClaudHome-win32-x64.zip')), 'el zip se borra tras descomprimir');
  assert.ok(fs.existsSync(path.join(base, 'escritorio', 'ClaudHome.lnk')));
  assert.ok(states.some((s) => /^Descargando \(\d+ %\)$/.test(s.step)), 'avisa del avance de la descarga');
  assert.deepEqual(hits, ['/latest/download/latest.json', '/download/v2.0.0/ClaudHome-win32-x64.zip']);
  // Con la versión ya lista no vuelve a consultar ni a descargar.
  await updater.check();
  await updater.start();
  assert.equal(hits.length, 2);
  const log = fs.readFileSync(path.join(base, 'logs', fs.readdirSync(path.join(base, 'logs'))[0]), 'utf8');
  assert.match(log, /descarga comprobada \(tamaño y SHA-256\)/);
});

test('una descarga que no coincide con lo publicado no se instala', async (t) => {
  await publish(t, '2.0.0', (m) => ({ ...m, sha256: 'f'.repeat(64) }));
  const { updater, base } = makeUpdater(t);
  await updater.check();
  await updater.start();
  assert.equal(updater.info().status, 'error');
  assert.match(updater.info().error, /no coincide con la versión publicada/);
  assert.equal(updater.ready, null);
  assert.equal(updater.installOnQuit(), null);
  assert.ok(!fs.existsSync(path.join(base, 'trabajo', 'build')));
});

// ── El app.asar de lo descargado ──

// Un app.asar como los de Electron: su índice en JSON y, detrás, los archivos.
function makeAsar(files) {
  const index = { files: {} };
  const bodies = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content);
    index.files[name] = { size: data.length, offset: String(offset) };
    bodies.push(data);
    offset += data.length;
  }
  const json = Buffer.from(JSON.stringify(index));
  const padded = Math.ceil(json.length / 4) * 4;
  const head = Buffer.alloc(16 + padded);
  [4, 8 + padded, 4 + padded, json.length].forEach((n, i) => head.writeUInt32LE(n, i * 4));
  json.copy(head, 16);
  return Buffer.concat([head, ...bodies]);
}

// Carga el actualizador como dentro de Electron (comprobado en la 45): su `fs` abre cualquier .asar
// que se le nombre, o que encuentre al borrar, y lo deja ocupado hasta cerrar la app. `original-fs`
// no ocupa nada, pero lo que ya esté ocupado tampoco lo puede borrar. `wait` retrasa un borrado.
function asElectron() {
  const file = require.resolve('../src/main/updater');
  const s = { busy: new Set(), wait: null, retries: 0 };
  const name = (target) => { const m = /^.*?\.asar(?=[\\/]|$)/i.exec(String(target)); if (m) s.busy.add(path.resolve(m[0])); };
  const asars = (dir) => (fs.existsSync(dir) && fs.statSync(dir).isDirectory()
    ? fs.readdirSync(dir, { recursive: true }).filter((n) => /\.asar$/i.test(n)).map((n) => path.resolve(dir, n)) : []);
  const rm = (opens) => async (target, options) => {
    const { wait } = s;
    s.wait = null;
    s.retries += (options && options.maxRetries) || 0;
    if (wait) await wait;
    if (opens) asars(target).forEach(name);
    if (asars(target).some((asar) => s.busy.has(asar))) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
    return fs.promises.rm(target, options);
  };
  const electronFs = new Proxy(fs, {
    get: (real, key) => {
      if (key === 'promises') return { ...real.promises, rm: rm(true) };
      return typeof real[key] === 'function' && /^[a-z]/.test(key) ? (...args) => { name(args[0]); return real[key](...args); } : real[key];
    },
  });
  const originalFs = { ...fs, promises: { ...fs.promises, rm: rm(false) } };
  const load = Module._load;
  Module._load = function fake(request, parent, ...rest) {
    if (request === 'original-fs') return originalFs;
    if (request === 'fs' && parent && parent.filename === file) return electronFs;
    return load.call(this, request, parent, ...rest);
  };
  delete require.cache[file];
  try {
    return Object.assign(s, { Updater: require(file).Updater });
  } finally {
    Module._load = load;
    delete require.cache[file];
  }
}

const leftover = (base) => {
  const asar = path.join(base, 'trabajo', 'build', PACKAGE_DIR, 'resources', 'app.asar');
  fs.mkdirSync(path.dirname(asar), { recursive: true });
  fs.writeFileSync(asar, 'código a medias');
  return asar;
};
const busyIn = (s, dir) => [...s.busy].filter((file) => file.startsWith(path.join(dir, 'trabajo') + path.sep));

test('lo que quedó de otra actualización no impide actualizar, aunque tenga un app.asar', { skip: !windows }, async (t) => {
  await publish(t, '2.0.0');
  const s = asElectron();
  const { updater, base } = makeUpdater(t, '1.0.0', s.Updater);
  leftover(base);
  fs.writeFileSync(path.join(base, 'trabajo', 'viejo.txt'), 'x');
  await updater.check();
  await updater.start();
  assert.equal(updater.info().status, 'ready', updater.info().error);
  assert.ok(!fs.existsSync(path.join(base, 'trabajo', 'viejo.txt')), 'lo anterior se borra');
  assert.equal(updater.ready.dir, path.join(base, 'trabajo', 'build', PACKAGE_DIR));
  assert.deepEqual(busyIn(s, base), [], 'lo nuevo no se queda ocupado');
});

test('la limpieza de después de arrancar borra los restos sin dejarlos ocupados', async (t) => {
  const s = asElectron();
  const { updater, base } = makeUpdater(t, '1.0.0', s.Updater);
  leftover(base);
  updater.check = async () => updater.info();
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  updater.schedule();
  t.mock.timers.tick(30000);
  t.mock.timers.reset();
  await updater.cleaning;
  assert.deepEqual(busyIn(s, base), []);
  assert.ok(!fs.existsSync(path.join(base, 'trabajo')));
});

test('si falla después de descomprimir, se puede volver a intentar sin cerrar ClaudHome', { skip: !windows }, async (t) => {
  const s = asElectron();
  const { updater, base } = makeUpdater(t, '1.0.0', s.Updater);
  await publish(t, '2.0.0', undefined, makeAsar({ 'otro.txt': 'ñ', 'package.json': '{"version":"1.5.0"}' }));
  await updater.check();
  await updater.start();
  assert.equal(updater.info().status, 'error');
  assert.match(updater.info().error, /trae la versión 1\.5\.0 y se esperaba la 2\.0\.0/);
  await publish(t, '2.0.0', undefined, makeAsar({ 'package.json': '{"version":"2.0.0"}' }));
  await updater.check();
  await updater.start();
  assert.equal(updater.info().status, 'ready', updater.info().error);
  assert.deepEqual(busyIn(s, base), []);
});

test('si otro programa tiene ocupado algo de la anterior, se actualiza en otra carpeta', { skip: !windows }, async (t) => {
  await publish(t, '2.0.0');
  const s = asElectron();
  const { updater, base, logs } = makeUpdater(t, '1.0.0', s.Updater);
  const old = leftover(base);
  s.busy.add(old);
  await updater.check();
  await updater.start();
  assert.equal(updater.info().status, 'ready', updater.info().error);
  // Con algo ocupado, los reintentos de Node se multiplican en cada nivel de carpeta: con 3, unos 13 minutos.
  assert.equal(s.retries, 0);
  const { dir, work } = updater.ready;
  assert.equal(path.dirname(work), path.join(base, 'trabajo'));
  assert.equal(dir, path.join(work, 'build', PACKAGE_DIR));
  assert.equal(fs.readFileSync(path.join(dir, EXE), 'utf8'), 'programa nuevo');
  assert.equal(fs.readFileSync(old, 'utf8'), 'código a medias');
  assert.match(logs.join('\n'), /no se ha podido borrar todo lo de la anterior \(EBUSY\)/);
});

test('una limpieza que tarda no se lleva la descarga que acaba de empezar', { skip: !windows }, async (t) => {
  await publish(t, '2.0.0');
  const s = asElectron();
  const { updater } = makeUpdater(t, '1.0.0', s.Updater);
  await updater.check();
  let go;
  s.wait = new Promise((resolve) => { go = resolve; });
  const cleaned = updater.clean();
  const started = updater.start();
  // Si la actualización no espera a la limpieza, aquí ya habría acabado.
  await Promise.race([started, new Promise((resolve) => { setTimeout(resolve, 1500); })]);
  go();
  await Promise.all([cleaned, started]);
  assert.equal(updater.info().status, 'ready', updater.info().error);
  assert.ok(fs.existsSync(path.join(updater.ready.dir, EXE)), 'la versión nueva sigue ahí');
});

test('packedVersion lee la versión de dentro de un app.asar, y solo si lo es', (t) => {
  const file = path.join(tempDir(t), 'app.asar');
  const read = (content) => { fs.writeFileSync(file, content); return packedVersion(file); };
  const good = makeAsar({ 'primero.txt': 'áé'.repeat(9), 'package.json': '{"name":"x","version":"3.2.1"}', 'otro.txt': 'fin' });
  assert.equal(read(good), '3.2.1');
  assert.equal(read('esto no es un app.asar, aunque ocupe más de dieciséis bytes'), null);
  assert.equal(read(''), null);
  assert.equal(read(good.subarray(0, 60)), null, 'cortado');
  assert.equal(read(makeAsar({ 'otro.txt': 'x' })), null, 'sin package.json');
  const huge = Buffer.from(good);
  huge.writeUInt32LE(0xfffffff0, 12); // dice que su índice ocupa 4 GB: no se reserva esa memoria
  const before = process.memoryUsage().arrayBuffers;
  assert.equal(read(huge), null);
  assert.ok(process.memoryUsage().arrayBuffers - before < 1e8);
  assert.equal(packedVersion(path.join(path.dirname(file), 'no-existe.asar')), null);
});

// ── El instalador (install-update.js), con el Node de las pruebas ──
const installer = path.join(__dirname, '..', 'src', 'main', 'install-update.js');

function installScene(t) {
  const base = tempDir(t);
  const target = path.join(base, 'Programa');
  const source = path.join(base, 'trabajo', 'nueva');
  const build = (dir, label) => {
    fs.mkdirSync(path.join(dir, 'resources'), { recursive: true });
    fs.writeFileSync(path.join(dir, EXE), `programa ${label}`);
    fs.writeFileSync(path.join(dir, 'resources', 'app.asar'), `código ${label}`);
  };
  build(target, 'viejo');
  build(source, 'nuevo');
  const dead = spawnSync(process.execPath, ['-e', '']).pid; // un proceso que ya ha terminado
  const log = path.join(base, 'instalar.log');
  const run = (options = {}) => spawnSync(process.execPath, [installer, String(dead), source, target, EXE, log, '0', '5'], { encoding: 'utf8', ...options });
  return { base, target, source, log, run, build };
}
const put = (root, rel, text = 'del usuario') => {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};
const has = (root, rel) => fs.existsSync(path.join(root, rel)) && fs.readFileSync(path.join(root, rel), 'utf8') === 'del usuario';
// Todo lo que hay dentro de una carpeta, con «/».
const tree = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }).map((f) => f.replace(/\\/g, '/')) : []);

test('lo que el usuario tiene en la carpeta del programa sigue ahí tras dos actualizaciones', (t) => {
  const { base, target, source, log, run, build } = installScene(t);
  const mine = ['notas.txt', 'proyectos/web/index.html', 'resources/mi-configuracion.json', 'resources/copias/a.txt', 'locales/apuntes.txt',
    'resources/app.asar.unpacked/suelto.txt', 'resources/app.asar.unpacked/node_modules/mio/b.txt'];
  for (const rel of mine) put(target, rel);
  // Una carpeta que es un enlace a otra: se mueve el enlace, no lo que hay al otro lado.
  put(base, 'fuera/importante.txt');
  fs.symlinkSync(path.join(base, 'fuera'), path.join(target, 'enlace'), 'junction');
  // Piezas de la versión vieja que la nueva ya no trae: no son del usuario.
  const app = ['libEGL.dll', 'locales/fr.pak', 'resources/default_app.asar', 'resources/app.asar.unpacked/node_modules/node-pty/viejo.js'];
  for (const rel of app) put(target, rel, 'de la app');

  for (const label of ['nuevo', 'más nuevo']) {
    if (label !== 'nuevo') build(source, label);
    assert.equal(run().status, 0);
    assert.equal(fs.readFileSync(path.join(target, EXE), 'utf8'), `programa ${label}`);
    for (const rel of mine) assert.ok(has(target, rel), `falta ${rel} con «${label}»`);
    assert.ok(fs.lstatSync(path.join(target, 'enlace')).isSymbolicLink());
    assert.ok(has(base, 'fuera/importante.txt'));
    for (const rel of app) assert.ok(!fs.existsSync(path.join(target, rel)), rel);
  }
  assert.equal(fs.readFileSync(path.join(`${target}.anterior`, EXE), 'utf8'), 'programa nuevo');
  assert.ok(!tree(`${target}.anterior`).some((rel) => mine.includes(rel)), 'se mueven, no se duplican');
  assert.ok(!fs.existsSync(`${target}-tus-archivos`));
  assert.match(fs.readFileSync(log, 'utf8'), /archivos tuyos.*notas\.txt/);
});

test('lo del usuario que quedó en una copia anterior se aparta antes de borrarla', (t) => {
  const { base, target, run } = installScene(t);
  // Lo que dejaban las versiones de antes: los archivos del usuario, solo en la copia.
  put(`${target}.anterior`, EXE, 'programa antiguo');
  put(`${target}.anterior`, 'notas.txt');
  put(`${target}.anterior`, 'resources/mio/a.txt');
  put(`${target}.anterior`, 'resources/app.asar', 'código antiguo');
  put(`${target}.anterior-1700000000000`, 'resources/app.asar', 'código antiguo'); // sin el programa, pero es una copia
  put(`${target}.anterior-1700000000000`, 'otra.txt');
  put(`${target}.anterior-mia`, 'no-es-de-la-app.txt'); // se llama parecido, pero no es una copia de la app
  put(base, 'fuera/importante.txt');
  fs.symlinkSync(path.join(base, 'fuera'), path.join(`${target}.anterior`, 'enlace'), 'junction');
  assert.equal(run().status, 0);
  const kept = tree(`${target}-tus-archivos`);
  for (const rel of ['notas.txt', 'resources/mio/a.txt', 'otra.txt', 'enlace']) assert.ok(kept.some((file) => file.endsWith(`/${rel}`)), `falta ${rel} en ${kept}`);
  assert.ok(!kept.some((file) => /app\.asar|\.exe$/.test(file)), 'lo de la app no se guarda');
  assert.ok(has(base, 'fuera/importante.txt'), 'lo del otro lado del enlace no se toca');
  assert.equal(fs.readFileSync(path.join(`${target}.anterior`, EXE), 'utf8'), 'programa viejo');
  assert.ok(!fs.existsSync(`${target}.anterior-1700000000000`));
  assert.ok(has(`${target}.anterior-mia`, 'no-es-de-la-app.txt'));
});

test('algo del usuario que se llama como una pieza nueva de la app no se pierde', (t) => {
  const { target, source, run } = installScene(t);
  put(target, 'resources/plantillas/mio.txt');
  put(target, 'novedades.txt');
  put(source, 'resources/plantillas/app.txt', 'de la app');
  put(source, 'novedades.txt', 'de la app');
  assert.equal(run().status, 0);
  assert.equal(fs.readFileSync(path.join(target, 'resources/plantillas/app.txt'), 'utf8'), 'de la app');
  assert.equal(fs.readFileSync(path.join(target, 'novedades.txt'), 'utf8'), 'de la app');
  const kept = tree(`${target}-tus-archivos`);
  for (const rel of ['resources/plantillas/mio.txt', 'novedades.txt']) assert.ok(kept.some((file) => file.endsWith(`/${rel}`)), `falta ${rel} en ${kept}`);
});

// Las piezas de la app son las de la lista: lo demás se considera del usuario.
test('la lista de piezas de la app está completa', (t) => {
  const dist = path.join(__dirname, '..', 'node_modules', 'electron', 'dist');
  // Descargado del todo: en GitHub otra prueba lo descarga a mitad de la batería, y con la carpeta a
  // medio descomprimir (ya hay dist, aún no resources) esta fallaba. Electron escribe path.txt al acabar.
  const ready = fs.existsSync(path.join(dist, 'resources')) && fs.existsSync(path.join(dist, '..', 'path.txt'));
  if (!ready) { t.skip('Electron no está descargado (o se está descargando)'); return; }
  const code = fs.readFileSync(installer, 'utf8');
  const names = [...fs.readdirSync(dist), ...fs.readdirSync(path.join(dist, 'resources'))].filter((name) => name !== 'electron.exe');
  assert.deepEqual(names.filter((name) => !code.includes(`'${name}'`)), []);
});

test('si una copia anterior no se puede leer, no se borra', (t) => {
  const { base, target, log, run } = installScene(t);
  put(`${target}.anterior`, EXE, 'programa antiguo');
  put(`${target}.anterior`, 'notas.txt');
  put(`${target}.anterior`, 'resources/mio.txt');
  // Windows dice que «resources» está ocupada.
  const hook = path.join(base, 'ocupada.js');
  fs.writeFileSync(hook, `const fs = require('fs'); const real = fs.readdirSync;
    fs.readdirSync = (dir, ...rest) => { if (/\\.anterior[\\\\/]resources$/.test(String(dir))) throw Object.assign(new Error('ocupada'), { code: 'EBUSY' }); return real(dir, ...rest); };`);
  assert.equal(run({ env: { ...process.env, NODE_OPTIONS: `--require="${hook.replace(/\\/g, '/')}"` } }).status, 0);
  assert.equal(fs.readFileSync(path.join(target, EXE), 'utf8'), 'programa nuevo');
  assert.ok(has(`${target}.anterior`, 'resources/mio.txt'));
  assert.ok(has(`${target}.anterior`, 'notas.txt'));
  assert.match(fs.readFileSync(log, 'utf8'), /no se ha podido leer.*anterior.*EBUSY/);
});

test('lo que se llama como una copia pero no lo es no se toca', (t) => {
  // Un archivo, una carpeta del usuario, un enlace a otra carpeta (aunque dentro esté la app) y
  // una carpeta con la app a la que se llega por un enlace.
  for (const kind of ['archivo', 'carpeta', 'enlace', 'dentro']) {
    const { base, target, run } = installScene(t);
    const old = `${target}.anterior`;
    put(base, `fuera/${EXE}`, 'otro programa');
    put(base, 'fuera/app.asar', 'otro código');
    put(base, 'fuera/importante.txt');
    if (kind === 'archivo') fs.writeFileSync(old, 'del usuario');
    if (kind === 'carpeta') put(old, 'notas.txt');
    if (kind === 'enlace') fs.symlinkSync(path.join(base, 'fuera'), old, 'junction');
    if (kind === 'dentro') { fs.mkdirSync(old); fs.symlinkSync(path.join(base, 'fuera'), path.join(old, 'resources'), 'junction'); }
    const before = JSON.stringify([tree(path.join(base, 'fuera')), fs.lstatSync(old).isDirectory() ? tree(old).sort() : fs.lstatSync(old).isSymbolicLink()]);
    assert.equal(run().status, 0);
    assert.equal(fs.readFileSync(path.join(target, EXE), 'utf8'), 'programa nuevo', kind);
    assert.equal(JSON.stringify([tree(path.join(base, 'fuera')), fs.lstatSync(old).isDirectory() ? tree(old).sort() : fs.lstatSync(old).isSymbolicLink()]), before, kind);
    assert.ok(!fs.existsSync(`${target}-tus-archivos`), kind);
    // La versión que había se guarda con otro nombre.
    const other = fs.readdirSync(base).find((name) => /\.anterior-\d{13}$/.test(name));
    assert.equal(fs.readFileSync(path.join(base, other, EXE), 'utf8'), 'programa viejo', kind);
  }
});

test('al buscar lo del usuario no se entra en carpetas enlazadas', (t) => {
  const { base, target, run } = installScene(t);
  put(base, 'fuera/node_modules/importante/a.txt');
  put(base, 'fuera/importante.txt');
  fs.symlinkSync(path.join(base, 'fuera'), path.join(target, 'resources', 'app.asar.unpacked'), 'junction');
  assert.equal(run().status, 0);
  assert.equal(fs.readFileSync(path.join(target, EXE), 'utf8'), 'programa nuevo');
  assert.ok(has(base, 'fuera/node_modules/importante/a.txt'));
  assert.ok(has(base, 'fuera/importante.txt'));
});

test('si algo del usuario no se puede mover, la copia se conserva entera', { skip: !windows }, async (t) => {
  const { target, log, run } = installScene(t);
  put(`${target}.anterior`, EXE, 'programa antiguo');
  put(`${target}.anterior`, 'en-uso/a.txt');
  // Windows no deja mover la carpeta en la que trabaja un programa.
  const busy = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000); console.log("listo")'], { cwd: path.join(`${target}.anterior`, 'en-uso') });
  await new Promise((resolve) => { busy.stdout.once('data', resolve); });
  try {
    assert.equal(run().status, 0);
    assert.equal(fs.readFileSync(path.join(target, EXE), 'utf8'), 'programa nuevo'); // la actualización sigue
    assert.ok(has(`${target}.anterior`, 'en-uso/a.txt'));
    assert.ok(fs.existsSync(path.join(`${target}.anterior`, EXE)));
    const other = fs.readdirSync(path.dirname(target)).find((name) => /\.anterior-\d+$/.test(name));
    assert.equal(fs.readFileSync(path.join(path.dirname(target), other, EXE), 'utf8'), 'programa viejo');
    assert.match(fs.readFileSync(log, 'utf8'), /no se ha podido mover.*en-uso/);
  } finally {
    const gone = new Promise((resolve) => { busy.once('exit', resolve); });
    busy.kill();
    await gone; // si no, la carpeta de la prueba no se puede borrar
  }
});

test('si la versión nueva no se puede colocar, vuelve la que había con lo del usuario', { skip: !windows }, async (t) => {
  const { base, target, source, run } = installScene(t);
  put(target, 'notas.txt');
  fs.rmSync(path.join(source, EXE));
  fs.mkdirSync(path.join(source, EXE)); // existe, pero no es el programa
  assert.equal(run().status, 0);
  assert.ok(has(target, 'notas.txt'));
  assert.equal(fs.readFileSync(path.join(target, EXE), 'utf8'), 'programa viejo');
  assert.ok(!fs.readdirSync(base).some((name) => /tus-archivos/.test(name)));
});

test('el instalador cambia la carpeta del programa y guarda la anterior', (t) => {
  const { target, source, log, run } = installScene(t);
  assert.equal(run().status, 0);
  assert.equal(fs.readFileSync(path.join(target, EXE), 'utf8'), 'programa nuevo');
  assert.equal(fs.readFileSync(path.join(target, 'resources', 'app.asar'), 'utf8'), 'código nuevo');
  assert.equal(fs.readFileSync(path.join(`${target}.anterior`, EXE), 'utf8'), 'programa viejo');
  assert.ok(!fs.existsSync(source));
  assert.match(fs.readFileSync(log, 'utf8'), /versión nueva instalada .*movida entera/);
});

test('si la carpeta nueva está en uso, el instalador la mueve pieza a pieza', { skip: !windows }, (t) => {
  // Windows no deja mover la carpeta de trabajo de un proceso en marcha: es lo que
  // pasa de verdad, porque el instalador corre con el Claudes.exe de la carpeta nueva.
  const { target, source, log, run } = installScene(t);
  assert.equal(run({ cwd: source }).status, 0);
  assert.equal(fs.readFileSync(path.join(target, EXE), 'utf8'), 'programa nuevo');
  assert.equal(fs.readFileSync(path.join(target, 'resources', 'app.asar'), 'utf8'), 'código nuevo');
  assert.equal(fs.readFileSync(path.join(`${target}.anterior`, EXE), 'utf8'), 'programa viejo');
  assert.match(fs.readFileSync(log, 'utf8'), /2 elementos movidos/);
});

test('sin versión nueva que poner, el instalador no toca el programa', (t) => {
  const { target, source, log, run } = installScene(t);
  fs.rmSync(source, { recursive: true });
  assert.equal(run().status, 0);
  assert.equal(fs.readFileSync(path.join(target, EXE), 'utf8'), 'programa viejo');
  assert.ok(!fs.existsSync(`${target}.anterior`));
  assert.match(fs.readFileSync(log, 'utf8'), /no está la versión nueva/);
});
