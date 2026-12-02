// fs-tree.js: borrar una carpeta con archivos de solo lectura (los objetos que git escribe al
// confirmar). Con el Node de Electron, fs.rmSync falla en Windows (EPERM) y la deja a medias: las
// copias de «Optimiza» se quedaban en el disco (prueba real del 2026-12-02).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { removeTree } = require('../src/main/fs-tree');
const { tempDir } = require('./helpers');

// Una carpeta como la copia de un proyecto tras un commit: objetos de git de solo lectura.
function makeCopy(dir) {
  fs.mkdirSync(path.join(dir, '.git', 'objects', 'ab'), { recursive: true });
  const object = path.join(dir, '.git', 'objects', 'ab', 'cdef01');
  fs.writeFileSync(object, 'objeto');
  fs.chmodSync(object, 0o444);
  fs.writeFileSync(path.join(dir, 'a.js'), 'x');
}

test('borra una carpeta con archivos de solo lectura, sin seguir las uniones que lleva dentro', (t) => {
  const dir = tempDir(t);
  const copy = path.join(dir, 'copia');
  const outside = path.join(dir, 'fuera');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'mio.txt'), 'no se toca');
  fs.chmodSync(path.join(outside, 'mio.txt'), 0o444);
  makeCopy(copy);
  fs.symlinkSync(outside, path.join(copy, 'node_modules'), 'junction');
  removeTree(copy);
  assert.equal(fs.existsSync(copy), false);
  assert.equal(fs.readFileSync(path.join(outside, 'mio.txt'), 'utf8'), 'no se toca');
  assert.equal(fs.statSync(path.join(outside, 'mio.txt')).mode & 0o200, 0); // lo de fuera, ni la marca
  removeTree(copy); // si ya no está, no pasa nada
});

test('también con el Node de Electron, el de la app (donde fs.rmSync no puede)', (t) => {
  let electron = null;
  try { electron = require('electron'); } catch { /* sin Electron */ }
  if (typeof electron !== 'string' || !fs.existsSync(electron)) { t.skip('sin Electron'); return; }
  const dir = tempDir(t);
  const plain = path.join(dir, 'con-rmSync');
  const copy = path.join(dir, 'con-removeTree');
  makeCopy(plain);
  makeCopy(copy);
  const helper = path.join(__dirname, '..', 'src', 'main', 'fs-tree.js');
  const script = [
    "const fs = require('fs');",
    `const { removeTree } = require(${JSON.stringify(helper)});`,
    `let plain = 'borrada'; try { fs.rmSync(${JSON.stringify(plain)}, { recursive: true, force: true }); } catch (e) { plain = e.code; }`,
    `removeTree(${JSON.stringify(copy)});`,
    `process.stdout.write(JSON.stringify({ plain, removeTree: fs.existsSync(${JSON.stringify(copy)}) ? 'queda' : 'borrada' }));`,
  ].join('\n');
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
  const r = spawnSync(electron, ['-e', script], { env, encoding: 'utf8', timeout: 60000, windowsHide: true });
  const out = JSON.parse(r.stdout || '{}');
  t.diagnostic(`fs.rmSync con el Node de Electron: ${out.plain}`);
  assert.equal(out.removeTree, 'borrada', r.stderr);
});

// Visto en la 0.41.0 ya publicada: con ClaudHome como proyecto, copiar sus dependencias fallaba
// dentro de la app con «Invalid package …default_app.asar» (el fs de Electron trata los .asar como
// carpetas), y borrar la copia también. Las copias usan original-fs (`disk` de fs-tree.js).
test('copiar y borrar las dependencias de un proyecto de Electron, con el Node de Electron', async (t) => {
  let electron = null;
  try { electron = require('electron'); } catch { /* sin Electron */ }
  const asar = typeof electron === 'string' ? path.join(path.dirname(electron), 'resources', 'default_app.asar') : null;
  if (!asar || !fs.existsSync(asar)) { t.skip('sin Electron'); return; }
  const { runGit } = require('../src/main/git');
  const dir = fs.realpathSync.native(tempDir(t));
  const project = path.join(dir, 'proyecto');
  const resources = path.join(project, 'node_modules', 'electron', 'dist', 'resources');
  fs.mkdirSync(resources, { recursive: true });
  fs.copyFileSync(asar, path.join(resources, 'default_app.asar'));
  fs.writeFileSync(path.join(project, 'a.js'), '1;\n');
  for (const args of [['init', '-q', '-b', 'main'], ['add', 'a.js'], ['-c', 'user.name=P', '-c', 'user.email=p@e.invalid', 'commit', '-qm', 'a']]) await runGit(args, { cwd: project });
  const sha = (await runGit(['rev-parse', 'HEAD'], { cwd: project })).stdout.trim();
  const copy = path.join(dir, 'copia');
  const main = (name) => JSON.stringify(path.join(__dirname, '..', 'src', 'main', name));
  const script = [
    `const { cloneAt } = require(${main('optimize-verify.js')});`,
    `const { removeTree, disk } = require(${main('fs-tree.js')});`,
    `cloneAt({ from: ${JSON.stringify(project)}, sha: ${JSON.stringify(sha)}, dest: ${JSON.stringify(copy)}, deps: ${JSON.stringify(project)} })`,
    `  .then((r) => { const copied = disk.existsSync(${JSON.stringify(path.join(copy, 'node_modules', 'electron', 'dist', 'resources', 'default_app.asar'))});`,
    `    removeTree(${JSON.stringify(copy)}); process.stdout.write(JSON.stringify({ ok: r.ok, error: r.error, copied, left: disk.existsSync(${JSON.stringify(copy)}) })); })`,
    "  .catch((e) => process.stdout.write(JSON.stringify({ ok: false, error: e.message })));",
  ].join('\n');
  const r = spawnSync(electron, ['-e', script], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', timeout: 120000, windowsHide: true });
  assert.deepEqual(JSON.parse(r.stdout || '{}'), { ok: true, error: null, copied: true, left: false }, r.stderr);
});
