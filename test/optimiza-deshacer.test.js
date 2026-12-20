// «Deshacer la última mejora» de «Optimiza» (src/main/optimize-undo.js), lo único que queda de él:
// deshacer con repositorios de verdad, cuándo lo ofrece la rueda y el borrado de las copias viejas.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { createUndo, undoApplied, checkProject, sweep, appliedOf } = require('../src/main/optimize-undo');
const { runGit } = require('../src/main/git');
const { norm } = require('../src/main/growth');
const { tempDir } = require('./helpers');

const ID = ['-c', 'user.name=Prueba', '-c', 'user.email=p@ejemplo.invalid'];
const g = (cwd, ...args) => runGit(args, { cwd });
const head = async (cwd) => (await g(cwd, 'rev-parse', 'HEAD')).stdout.trim();
const commitAll = async (cwd, msg) => { await g(cwd, 'add', '-A'); await g(cwd, ...ID, 'commit', '-q', '-m', msg); return head(cwd); };

// Un proyecto con una mejora ya aplicada (como la dejaba «Aplicar»: la rama avanzada hasta ella).
async function improved(t, { extra = null } = {}) {
  const folder = path.join(fs.realpathSync.native(tempDir(t)), 'proyecto');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'calc.js'), 'exports.pasos = (n) => { let p = 0; for (let i = 0; i < n * n; i += 1) p += 1; return p; };\n');
  fs.writeFileSync(path.join(folder, 'otro.js'), 'exports.x = 1;\n');
  fs.writeFileSync(path.join(folder, '.gitignore'), 'gen/\n');
  await g(folder, 'init', '-q', '-b', 'main');
  const baseSha = await commitAll(folder, 'partida');
  fs.writeFileSync(path.join(folder, 'calc.js'), 'exports.pasos = (n) => n * n;\n');
  if (extra) await extra(folder);
  const newSha = await commitAll(folder, 'mejora');
  return { folder, applied: { folder, branch: 'main', baseSha, newSha, reason: 'pasos() sin el bucle' } };
}

test('deshacer la mejora aplicada: un commit nuevo (también con commits después); si choca, no toca nada', async (t) => {
  const r = await improved(t);
  // Un commit del usuario después, en otro archivo: se puede deshacer igual.
  fs.writeFileSync(path.join(r.folder, 'otro.js'), 'exports.x = 5;\n');
  await commitAll(r.folder, 'después');
  assert.match((await undoApplied({ applied: r.applied, busy: () => ['Web'] })).reason, /Claude está trabajando/);
  const done = await undoApplied({ applied: r.applied });
  assert.equal(done.ok, true, done.reason);
  assert.match(fs.readFileSync(path.join(r.folder, 'calc.js'), 'utf8'), /for \(let i = 0/); // como antes de la mejora
  assert.equal(fs.readFileSync(path.join(r.folder, 'otro.js'), 'utf8'), 'exports.x = 5;\n'); // lo de después, intacto
  assert.match((await g(r.folder, 'log', '-1', '--format=%s')).stdout, /Deshacer la mejora de Optimiza/);
  assert.equal((await g(r.folder, 'status', '--porcelain')).stdout, '');
  assert.match((await undoApplied({ applied: r.applied })).reason, /ya no están en el proyecto/); // ya deshecha
  // Otra mejora y un cambio posterior en el mismo sitio: choca, y no se toca nada.
  const r2 = await improved(t);
  fs.writeFileSync(path.join(r2.folder, 'calc.js'), 'exports.pasos = (n) => n ** 2; // a mano\n');
  const before = await commitAll(r2.folder, 'retoque');
  const clash = await undoApplied({ applied: r2.applied });
  assert.equal(clash.ok, false);
  assert.match(clash.reason, /chocan con ella: no se ha tocado nada/);
  assert.equal(await head(r2.folder), before);
  assert.equal((await g(r2.folder, 'status', '--porcelain')).stdout, '');
});

test('deshacer no pisa un archivo ignorado del usuario ni toca una operación de git a medias', async (t) => {
  // La mejora borra otro.js; el usuario vuelve a crear uno suyo y lo ignora.
  const r = await improved(t, { extra: async (folder) => fs.rmSync(path.join(folder, 'otro.js')) });
  fs.writeFileSync(path.join(r.folder, 'otro.js'), 'mío\n');
  fs.appendFileSync(path.join(r.folder, '.git', 'info', 'exclude'), '/otro.js\n');
  assert.equal((await g(r.folder, 'status', '--porcelain')).stdout, '');
  const stopped = await undoApplied({ applied: r.applied });
  assert.equal(stopped.ok, false);
  assert.match(stopped.reason, /se pisaría al deshacer la mejora: no se ha tocado nada/);
  assert.equal(await head(r.folder), r.applied.newSha);
  assert.equal(fs.readFileSync(path.join(r.folder, 'otro.js'), 'utf8'), 'mío\n');
  // Un revert de varios commits en pausa (del usuario): ni se deshace ni se toca.
  fs.rmSync(path.join(r.folder, 'otro.js'));
  fs.mkdirSync(path.join(r.folder, '.git', 'sequencer'));
  fs.writeFileSync(path.join(r.folder, '.git', 'sequencer', 'todo'), 'revert abc\n');
  assert.match((await undoApplied({ applied: r.applied })).reason, /operación de git a medias/);
  assert.ok(fs.existsSync(path.join(r.folder, '.git', 'sequencer', 'todo')));
  assert.equal(await head(r.folder), r.applied.newSha);
  fs.rmSync(path.join(r.folder, '.git', 'sequencer'), { recursive: true });
  // Con un programa propio para fusionar, tampoco: a mano.
  await g(r.folder, 'config', 'merge.mio.driver', 'mio %O %A %B');
  assert.match((await undoApplied({ applied: r.applied })).reason, /programa propio para fusionar/);
  await g(r.folder, 'config', '--unset', 'merge.mio.driver');
  // Con cambios sin guardar o en otra rama, tampoco.
  fs.writeFileSync(path.join(r.folder, 'nuevo.js'), 'x\n');
  assert.match((await undoApplied({ applied: r.applied })).reason, /cambios sin guardar/);
  fs.rmSync(path.join(r.folder, 'nuevo.js'));
  assert.match((await undoApplied({ applied: { ...r.applied, branch: 'otra' } })).reason, /otra rama/);
  // Y ahora sí: vuelve otro.js tal como estaba antes de la mejora.
  const done = await undoApplied({ applied: r.applied });
  assert.equal(done.ok, true, done.reason);
  assert.equal(fs.readFileSync(path.join(r.folder, 'otro.js'), 'utf8').replace(/\r\n/g, '\n'), 'exports.x = 1;\n'); // con autocrlf, en CRLF
});

test('sabe si el proyecto usa git, en qué rama está y si tiene cambios sin confirmar', async (t) => {
  assert.deepEqual(await checkProject(path.join(tempDir(t), 'no-existe')), { ok: false, error: 'La carpeta de este proyecto ya no existe.' });
  assert.equal((await checkProject(null)).ok, false);
  // Una carpeta temporal puede quedar dentro de otro repositorio; si es así, esta parte no se comprueba.
  const outside = await checkProject(tempDir(t));
  assert.equal(outside.ok, true);
  const repo = tempDir(t);
  await g(repo, 'init', '-q', '-b', 'principal');
  fs.writeFileSync(path.join(repo, 'a.js'), 'x');
  await commitAll(repo, 'inicio');
  assert.deepEqual(await checkProject(repo), { ok: true, git: true, dirty: false, branch: 'principal' });
  fs.writeFileSync(path.join(repo, 'a.js'), 'y');
  assert.deepEqual(await checkProject(repo), { ok: true, git: true, dirty: true, branch: 'principal' });
  if (!outside.git) assert.deepEqual(outside, { ok: true, git: false, dirty: false, branch: null });
});

// La rueda: un almacén y unas pestañas de mentira.
function setup({ applied = null, other = {} } = {}) {
  const folder = 'C:\\Proyectos\\Web';
  const data = { optimizeHints: { [norm(folder)]: { edits: 12, consent: 'si', ...other, ...(applied ? { applied } : {}) } } };
  const store = { get: (k, d) => (k in data ? data[k] : d), set: (k, v) => { data[k] = v; } };
  // t3: otra pestaña del mismo proyecto (escrito de otra forma); t4: de otro proyecto.
  const list = new Map([['t1', { folder }], ['t2', {}], ['t3', { folder: 'c:/proyectos/web' }], ['t4', { folder: 'C:\\Otro' }]]);
  const tabs = { map: list, get: (id) => list.get(id) || null, label: (id) => `«${id}»` };
  const sent = [];
  const undone = [];
  const s = { data, sent, undone, result: { ok: true, reason: null }, key: norm(folder) };
  s.undo = createUndo({ store, tabs, send: (...a) => sent.push(a), undo: async (a) => { undone.push(a); return s.result; } });
  return s;
}
const APPLIED = { at: 5, folder: 'C:\\Proyectos\\Web', branch: 'main', baseSha: 'a'.repeat(40), newSha: 'b'.repeat(40), reason: 'pasos() un 40 % menos' };

test('la rueda ofrece deshacer solo con una mejora aplicada; si sale, se olvida y lo demás se queda', async () => {
  const s = setup({ applied: APPLIED });
  assert.deepEqual(s.undo.hint('t1'), { undo: { reason: APPLIED.reason, at: 5 } });
  assert.deepEqual(s.undo.hint('t2'), { undo: null }); // sin carpeta
  s.undo.refresh('t1');
  s.undo.refresh('t2');
  assert.deepEqual(s.sent, [['optimize:hint', 't1', { undo: { reason: APPLIED.reason, at: 5 } }]]); // solo la que tiene
  s.result = { ok: false, reason: 'chocan' };
  assert.equal((await s.undo.undoLast('t1')).ok, false);
  assert.ok(s.undo.hint('t1').undo); // sigue ahí
  s.result = { ok: true, reason: null };
  assert.equal((await s.undo.undoLast('t1')).ok, true);
  assert.deepEqual([s.undone[1].baseSha, s.undone[1].newSha, s.undone[1].branch, s.undone[1].folder], [APPLIED.baseSha, APPLIED.newSha, 'main', APPLIED.folder]);
  assert.equal(s.undo.hint('t1').undo, null);
  // Las dos pestañas de ese proyecto dejan de ofrecerla; la del otro, no se entera.
  assert.deepEqual(s.sent.slice(1), [['optimize:hint', 't1', { undo: null }], ['optimize:hint', 't3', { undo: null }]]);
  assert.deepEqual([s.data.optimizeHints[s.key].edits, s.data.optimizeHints[s.key].consent], [12, 'si']); // lo demás no se borra
  assert.match((await s.undo.undoLast('t1')).reason, /No hay ninguna mejora aplicada/);
});

test('un registro sin la forma de una mejora aplicada no ofrece deshacer nada', async () => {
  for (const bad of [null, 'texto', { ...APPLIED, newSha: 'HEAD' }, { ...APPLIED, baseSha: '--help' }, { ...APPLIED, folder: '' }, { ...APPLIED, branch: 7 },
    // Un SHA que no es texto, y un registro de otra carpeta: no se deshace nada en otro proyecto.
    { ...APPLIED, newSha: ['b'.repeat(40)] }, { ...APPLIED, folder: 'C:\\Otro' }]) {
    const s = setup({ applied: bad });
    assert.deepEqual(s.undo.hint('t1'), { undo: null }, JSON.stringify(bad));
    assert.match((await s.undo.undoLast('t1')).reason, /No hay ninguna mejora aplicada/);
    assert.equal(s.undone.length, 0);
  }
  assert.equal(appliedOf({ applied: { ...APPLIED, reason: 'x'.repeat(900) } }, norm(APPLIED.folder)).reason.length, 300);
});

test('dos clics seguidos en «Deshacer» no deshacen dos veces', async () => {
  const s = setup({ applied: APPLIED });
  let release;
  s.result = new Promise((resolve) => { release = resolve; });
  const first = s.undo.undoLast('t1');
  assert.match((await s.undo.undoLast('t1')).reason, /Ya se está deshaciendo/);
  release({ ok: true, reason: null });
  assert.equal((await first).ok, true);
  assert.equal(s.undone.length, 1);
});

test('al abrir se borran las copias que dejaron las preparaciones, y nada más', async (t) => {
  const root = path.join(tempDir(t), 'Claudes-mejoras');
  const outside = tempDir(t);
  fs.writeFileSync(path.join(outside, 'del-usuario.txt'), 'no se toca');
  fs.mkdirSync(path.join(root, '0123456789', 'copia', '.git', 'objects'), { recursive: true });
  fs.writeFileSync(path.join(root, '0123456789', 'copia', 'a.js'), 'x');
  fs.writeFileSync(path.join(root, '0123456789', 'copia', '.git', 'objects', 'pack'), 'y');
  fs.chmodSync(path.join(root, '0123456789', 'copia', '.git', 'objects', 'pack'), 0o444); // como los objetos de git
  fs.mkdirSync(path.join(root, 'registros'));
  fs.mkdirSync(path.join(root, 'otra-cosa'));
  // Una unión dentro de una copia (las de node_modules se rehacían así): lo de fuera no se borra.
  let junction = true;
  try { fs.symlinkSync(outside, path.join(root, '0123456789', 'copia', 'node_modules'), 'junction'); } catch { junction = false; }
  assert.equal(await sweep(root), 2);
  assert.deepEqual(fs.readdirSync(root), ['otra-cosa']); // lo que no tiene forma de copia se queda
  if (junction) assert.equal(fs.readFileSync(path.join(outside, 'del-usuario.txt'), 'utf8'), 'no se toca');
  fs.rmdirSync(path.join(root, 'otra-cosa'));
  assert.equal(await sweep(root), 0);
  assert.equal(fs.existsSync(root), false); // vacía: también se quita
  assert.equal(await sweep(path.join(root, 'no-existe')), 0);
});

test('si la propia carpeta de las copias es una unión, no se borra nada de donde apunta', async (t) => {
  const target = tempDir(t);
  fs.mkdirSync(path.join(target, '0123456789'));
  fs.writeFileSync(path.join(target, '0123456789', 'del-usuario.txt'), 'no se toca');
  fs.mkdirSync(path.join(target, 'registros'));
  const root = path.join(tempDir(t), 'Claudes-mejoras');
  try { fs.symlinkSync(target, root, 'junction'); } catch { t.skip('este equipo no puede crear uniones'); return; }
  assert.equal(await sweep(root), 0);
  assert.equal(fs.readFileSync(path.join(target, '0123456789', 'del-usuario.txt'), 'utf8'), 'no se toca');
  assert.ok(fs.existsSync(path.join(target, 'registros')));
  assert.ok(fs.existsSync(root)); // la unión tampoco se quita
  fs.unlinkSync(root);
});
