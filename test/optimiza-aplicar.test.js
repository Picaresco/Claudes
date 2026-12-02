// «Aplicar» una mejora comprobada de «Optimiza» (src/main/optimize-apply.js) y volver a
// comprobarla si el proyecto ha avanzado (reverify de src/main/optimize-prep.js), con
// repositorios de verdad.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { applyOffer, REF } = require('../src/main/optimize-apply');
const { createPreparer, BRANCH } = require('../src/main/optimize-prep');
const { createGuardServer } = require('../src/main/optimize-guard');
const { runGit } = require('../src/main/git');
const { gitBash } = require('../src/main/shells');
const { tempDir } = require('./helpers');

const ID = ['-c', 'user.name=Prueba', '-c', 'user.email=p@ejemplo.invalid'];
const g = (cwd, ...args) => runGit(args, { cwd, env: { GIT_ALLOW_PROTOCOL: 'file' } });
const head = async (cwd) => (await g(cwd, 'rev-parse', 'HEAD')).stdout.trim();
const commitAll = async (cwd, msg) => { await g(cwd, 'add', '-A'); await g(cwd, ...ID, 'commit', '-q', '-m', msg); return head(cwd); };

// Un proyecto y un taller con la mejora en su rama: la oferta lista para aplicar.
async function ready(t, { extra = null } = {}) {
  const root = fs.realpathSync.native(tempDir(t));
  const folder = path.join(root, 'proyecto');
  const taller = path.join(root, 'taller');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'calc.js'), 'exports.pasos = (n) => { let p = 0; for (let i = 0; i < n * n; i += 1) p += 1; return p; };\n');
  fs.writeFileSync(path.join(folder, 'otro.js'), 'exports.x = 1;\n');
  fs.writeFileSync(path.join(folder, '.gitignore'), 'gen/\n');
  await g(folder, 'init', '-q', '-b', 'main');
  const baseSha = await commitAll(folder, 'partida');
  await g(root, 'clone', '-q', folder, taller);
  fs.writeFileSync(path.join(taller, 'calc.js'), 'exports.pasos = (n) => n * n;\n');
  if (extra) await extra(taller);
  const newSha = await commitAll(taller, 'mejora');
  await g(taller, 'branch', '-f', BRANCH, newSha);
  return { root, folder, taller, offer: { folder, taller, baseSha, newSha, branch: 'main' } };
}

test('aplica exactamente lo comprobado: avanza la rama, cambia los archivos y no deja referencias', async (t) => {
  const r = await ready(t);
  const result = await applyOffer({ offer: r.offer });
  assert.deepEqual(result, { ok: true, reason: null, moved: false });
  assert.equal(await head(r.folder), r.offer.newSha);
  assert.match(fs.readFileSync(path.join(r.folder, 'calc.js'), 'utf8'), /n \* n;/);
  assert.equal((await g(r.folder, 'rev-parse', '--verify', '-q', REF)).ok, false);
  assert.equal((await g(r.folder, 'status', '--porcelain')).stdout, '');
});

test('no aplica con Claude trabajando, con cambios sin confirmar o en otra rama, y no toca nada', async (t) => {
  const r = await ready(t);
  assert.match((await applyOffer({ offer: r.offer, busy: () => ['Web'] })).reason, /Claude está trabajando en «Web»/);
  fs.writeFileSync(path.join(r.folder, 'otro.js'), 'exports.x = 2;\n');
  assert.match((await applyOffer({ offer: r.offer })).reason, /cambios sin confirmar/);
  await g(r.folder, 'checkout', '-q', '--', 'otro.js');
  await g(r.folder, 'checkout', '-q', '-b', 'pruebas');
  assert.match((await applyOffer({ offer: r.offer })).reason, /otra rama \(«pruebas»\)/);
  await g(r.folder, 'checkout', '-q', 'main');
  assert.equal(await head(r.folder), r.offer.baseSha);
});

test('si el proyecto ha avanzado, lo dice para volver a comprobarla; si la mejora no es la comprobada, no la aplica', async (t) => {
  const r = await ready(t);
  assert.deepEqual(await applyOffer({ offer: { ...r.offer, newSha: 'f'.repeat(40) } }), { ok: false, reason: 'La mejora preparada no es la que se comprobó: no se aplica.', moved: false });
  assert.equal((await g(r.folder, 'rev-parse', '--verify', '-q', REF)).ok, false);
  fs.writeFileSync(path.join(r.folder, 'otro.js'), 'exports.x = 3;\n');
  await commitAll(r.folder, 'otro cambio');
  const moved = await applyOffer({ offer: r.offer });
  assert.equal(moved.moved, true);
  assert.match(moved.reason, /ha cambiado desde que se preparó/);
});

test('se para antes de pisar un archivo ignorado del usuario', async (t) => {
  // La mejora añade gen/tabla.js (forzado: gen/ está ignorado) y el usuario tiene uno suyo, ignorado.
  const r = await ready(t, { extra: async (taller) => { fs.mkdirSync(path.join(taller, 'gen')); fs.writeFileSync(path.join(taller, 'gen', 'tabla.js'), 'nuevo\n'); await g(taller, 'add', '-f', 'gen/tabla.js'); } });
  fs.mkdirSync(path.join(r.folder, 'gen'));
  fs.writeFileSync(path.join(r.folder, 'gen', 'tabla.js'), 'mío\n');
  const result = await applyOffer({ offer: r.offer });
  assert.equal(result.ok, false);
  assert.match(result.reason, /se pisaría al aplicar la mejora: no se ha tocado nada/);
  assert.equal(await head(r.folder), r.offer.baseSha);
  assert.equal(fs.readFileSync(path.join(r.folder, 'gen', 'tabla.js'), 'utf8'), 'mío\n');
});

test('volver a comprobar sobre lo nuevo: se lleva la mejora encima si encaja; si no, se descarta', { skip: !gitBash && 'sin Git Bash' }, async (t) => {
  const r = await ready(t);
  fs.writeFileSync(path.join(r.folder, 'package.json'), JSON.stringify({ scripts: { test: 'node -e "process.exit(0)"' } }));
  const movedSha = await commitAll(r.folder, 'otro cambio');
  const guard = createGuardServer();
  await guard.start();
  t.after(() => guard.stop());
  const root = path.join(r.root, 'mejoras');
  const prep = createPreparer({
    findClaude: () => null, env: () => process.env, guard, root: () => root, bash: gitBash,
    runClaude: async () => ({ code: 0, text: '{"igual": true, "motivo": "igual"}' }),
  });
  const manifest = { tipo: 'rendimiento', pruebas: 'npm test', comprobacion: 'npm test', medidas: [{ nombre: 'Tamaño', operacion: 'el código de pasos()', orden: "node -e \"console.log(require('./calc').pasos.toString().length)\"", unidad: 'car.', mejor: 'menos' }] };
  const old = { ...r.offer, manifest, files: {} };
  const project = { folder: r.folder, name: 'proyecto', branch: 'main', sha: movedSha };
  const offer = await prep.reverify({ key: 'k', project, offer: old });
  assert.equal(offer.offer, true, offer.reason);
  assert.equal(offer.baseSha, movedSha);
  assert.notEqual(offer.newSha, r.offer.newSha);
  assert.equal((await applyOffer({ offer })).ok, true);
  assert.match(fs.readFileSync(path.join(r.folder, 'calc.js'), 'utf8'), /n \* n;/);
  assert.ok(fs.existsSync(path.join(r.folder, 'package.json')));
  // Si los últimos cambios tocan lo mismo, ya no encaja: se descarta y no queda nada.
  const r2 = await ready(t);
  fs.writeFileSync(path.join(r2.folder, 'calc.js'), 'exports.pasos = (n) => n ** 2;\n');
  const clash = await commitAll(r2.folder, 'lo mismo, a mano');
  const gone = await prep.reverify({ key: 'k2', project: { folder: r2.folder, name: 'p2', branch: 'main', sha: clash }, offer: { ...r2.offer, manifest, files: {} } });
  assert.equal(gone.offer, false);
  assert.match(gone.reason, /ya no encaja/);
});

test('deshacer la mejora aplicada: git revert (también con commits después); si choca, no toca nada', async (t) => {
  const { undoApplied } = require('../src/main/optimize-apply');
  const r = await ready(t);
  assert.equal((await applyOffer({ offer: r.offer })).ok, true);
  // Un commit del usuario después, en otro archivo: se puede deshacer igual.
  fs.writeFileSync(path.join(r.folder, 'otro.js'), 'exports.x = 5;\n');
  await commitAll(r.folder, 'después');
  const applied = { folder: r.folder, branch: 'main', baseSha: r.offer.baseSha, newSha: r.offer.newSha };
  assert.match((await undoApplied({ applied, busy: () => ['Web'] })).reason, /Claude está trabajando/);
  const done = await undoApplied({ applied });
  assert.equal(done.ok, true, done.reason);
  assert.match(fs.readFileSync(path.join(r.folder, 'calc.js'), 'utf8'), /for \(let i = 0/); // como antes de la mejora
  assert.equal(fs.readFileSync(path.join(r.folder, 'otro.js'), 'utf8'), 'exports.x = 5;\n'); // lo de después, intacto
  assert.match((await g(r.folder, 'log', '-1', '--format=%s')).stdout, /Deshacer la mejora de Optimiza/);
  assert.equal((await g(r.folder, 'status', '--porcelain')).stdout, '');
  assert.match((await undoApplied({ applied })).reason, /ya no están en el proyecto/); // ya deshecha
  // Otra mejora y un cambio posterior en el mismo sitio: choca, y no se toca nada.
  const r2 = await ready(t);
  assert.equal((await applyOffer({ offer: r2.offer })).ok, true);
  fs.writeFileSync(path.join(r2.folder, 'calc.js'), 'exports.pasos = (n) => n ** 2; // a mano\n');
  const before = await commitAll(r2.folder, 'retoque');
  const clash = await undoApplied({ applied: { folder: r2.folder, branch: 'main', baseSha: r2.offer.baseSha, newSha: r2.offer.newSha } });
  assert.equal(clash.ok, false);
  assert.match(clash.reason, /chocan con ella: no se ha tocado nada/);
  assert.equal(await head(r2.folder), before);
  assert.equal((await g(r2.folder, 'status', '--porcelain')).stdout, '');
});

test('deshacer no pisa un archivo ignorado del usuario ni toca una operación de git a medias', async (t) => {
  const { undoApplied } = require('../src/main/optimize-apply');
  // La mejora borra otro.js; el usuario vuelve a crear uno suyo y lo ignora.
  const r = await ready(t, { extra: async (taller) => fs.rmSync(path.join(taller, 'otro.js')) });
  assert.equal((await applyOffer({ offer: r.offer })).ok, true);
  fs.writeFileSync(path.join(r.folder, 'otro.js'), 'mío\n');
  fs.appendFileSync(path.join(r.folder, '.git', 'info', 'exclude'), '/otro.js\n');
  assert.equal((await g(r.folder, 'status', '--porcelain')).stdout, '');
  const applied = { folder: r.folder, branch: 'main', baseSha: r.offer.baseSha, newSha: r.offer.newSha };
  const stopped = await undoApplied({ applied });
  assert.equal(stopped.ok, false);
  assert.match(stopped.reason, /se pisaría al deshacer la mejora: no se ha tocado nada/);
  assert.equal(await head(r.folder), r.offer.newSha);
  assert.equal(fs.readFileSync(path.join(r.folder, 'otro.js'), 'utf8'), 'mío\n');
  // Un revert de varios commits en pausa (del usuario): ni se deshace ni se toca.
  fs.rmSync(path.join(r.folder, 'otro.js'));
  fs.mkdirSync(path.join(r.folder, '.git', 'sequencer'));
  fs.writeFileSync(path.join(r.folder, '.git', 'sequencer', 'todo'), 'revert abc\n');
  assert.match((await undoApplied({ applied })).reason, /operación de git a medias/);
  assert.ok(fs.existsSync(path.join(r.folder, '.git', 'sequencer', 'todo')));
  assert.equal(await head(r.folder), r.offer.newSha);
  fs.rmSync(path.join(r.folder, '.git', 'sequencer'), { recursive: true });
  // Con un programa propio para fusionar, tampoco: a mano.
  await g(r.folder, 'config', 'merge.mio.driver', 'mio %O %A %B');
  assert.match((await undoApplied({ applied })).reason, /programa propio para fusionar/);
  await g(r.folder, 'config', '--unset', 'merge.mio.driver');
  // Y ahora sí: vuelve otro.js tal como estaba antes de la mejora.
  const done = await undoApplied({ applied });
  assert.equal(done.ok, true, done.reason);
  assert.equal(fs.readFileSync(path.join(r.folder, 'otro.js'), 'utf8').replace(/\r\n/g, '\n'), 'exports.x = 1;\n'); // con autocrlf, en CRLF
});

test('aplicar tampoco sigue con una operación de git a medias', async (t) => {
  const r = await ready(t);
  fs.mkdirSync(path.join(r.folder, '.git', 'sequencer'));
  assert.match((await applyOffer({ offer: r.offer })).reason, /operación de git a medias/);
  assert.equal(await head(r.folder), r.offer.baseSha);
});
