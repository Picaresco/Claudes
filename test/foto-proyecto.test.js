// La foto de la carpeta con la que la ficha del plan ve lo que cambian las órdenes y los guiones
// (src/main/project-look.js): qué mira, qué no, y que nunca sale de la carpeta ni guarda el texto.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { tempDir } = require('./helpers');
const { findGit, runGit } = require('../src/main/git');
const { look, lineMarks, lineDiff, plainName, MAX_FILES } = require('../src/main/project-look');
const { createPlanTracker } = require('../src/main/plan');
const { narration, toolInputSummary } = require('../src/main/hooks');

const git = findGit();
const noGit = git ? false : 'sin git en este equipo';
const quiet = (cwd, ...args) => spawnSync(git, ['-c', 'core.fsmonitor=', '-c', 'core.hooksPath=/dev/null', '-c', 'user.name=Prueba', '-c', 'user.email=prueba@localhost', ...args], { cwd, encoding: 'utf8', windowsHide: true });
const write = (dir, rel, text) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); };
const rels = (photo) => [...photo.files.keys()].sort();
const changed = (photo) => photo.changes.map((c) => [c.rel, c.add, c.del]).sort();
// Una carpeta sin git: en la de temporales no hay ningún repositorio por encima.
const plainDir = (t) => { const dir = path.join(tempDir(t), 'proyecto'); fs.mkdirSync(dir); return dir; };

test('cuenta las líneas como git: lo igual de los extremos y lo que no está en el otro no se compara', () => {
  const marks = (text) => lineMarks(Buffer.from(text));
  assert.deepEqual(lineDiff(marks('a\nb\nc\n'), marks('a\nB\nc\nd\n')), { add: 2, del: 1 });
  assert.deepEqual(lineDiff(marks(''), marks('x\ny')), { add: 2, del: 0 });
  assert.deepEqual(lineDiff(marks('abc'), marks('abc\n')), { add: 1, del: 1 }); // sin salto al final, como git
  assert.deepEqual(lineDiff(marks('a\nb\nc\nd\n'), marks('d\nc\nb\na\n')), { add: 3, del: 3 });
  assert.equal(lineMarks(Buffer.from('a\0b')), null); // binario
  assert.equal(lineMarks(Buffer.from('a\r\n')).length, 1);
  // Lo mismo da la misma huella; lo distinto, otra.
  const [a, b, c] = marks('uno\ndos\nuno\n');
  assert.deepEqual([a === c, a === b], [true, false]);
  // Con demasiadas diferencias, no se cuentan (mejor nada que una cifra inventada).
  const many = Float64Array.from({ length: 6000 }, (_, i) => i);
  assert.equal(lineDiff(many, many.slice().reverse()), null);
});

test('sin git, recorre la carpeta sin lo generado y ve lo nuevo, lo cambiado y lo borrado', async (t) => {
  const dir = plainDir(t);
  write(dir, 'a.js', 'uno\ndos\n');
  write(dir, 'b.js', 'b\n');
  write(dir, 'node_modules/x/index.js', 'x');
  write(dir, '.cache/y.js', 'y');
  const first = await look(dir);
  assert.deepEqual([rels(first), first.changes, first.partial], [['a.js', 'b.js'], [], false]);
  write(dir, 'a.js', 'uno\nDOS\ntres\n');
  write(dir, 'c/nuevo.js', 'n\n');
  fs.rmSync(path.join(dir, 'b.js'));
  write(dir, 'node_modules/x/index.js', 'otro');
  const second = await look(dir, first);
  assert.deepEqual(changed(second), [['a.js', 2, 1], ['b.js', 0, 1], ['c/nuevo.js', 1, 0]]);
  assert.deepEqual(changed(await look(dir, second)), []);
});

test('ve un cambio con el mismo tamaño y la misma fecha', async (t) => {
  const dir = plainDir(t);
  write(dir, 'a.js', 'abc\n');
  const first = await look(dir);
  const { mtime } = fs.statSync(path.join(dir, 'a.js'));
  write(dir, 'a.js', 'xyz\n');
  fs.utimesSync(path.join(dir, 'a.js'), mtime, mtime);
  assert.deepEqual(changed(await look(dir, first)), [['a.js', 1, 1]]);
  // Un archivo del que no se lee el contenido (.env), sustituido con el mismo tamaño y fecha: también.
  write(dir, '.env', 'CLAVE=uno\n');
  const withEnv = await look(dir);
  const was = fs.statSync(path.join(dir, '.env')).mtime;
  fs.rmSync(path.join(dir, '.env'));
  write(dir, '.env', 'CLAVE=dos\n');
  fs.utimesSync(path.join(dir, '.env'), was, was);
  assert.deepEqual(changed(await look(dir, withEnv)).map(([rel]) => rel), ['.env']);
});

test('no sale de la carpeta por un enlace ni por un nombre raro', async (t) => {
  const base = tempDir(t);
  const dir = path.join(base, 'proyecto');
  write(base, 'fuera/secreto.txt', 'no se lee\n');
  write(dir, 'a.js', 'a\n');
  fs.symlinkSync(path.join(base, 'fuera'), path.join(dir, 'enlace'), 'junction');
  const photo = await look(dir);
  assert.deepEqual([rels(photo), photo.partial], [['a.js'], true]);
  // Los nombres que diga git, igual: ni «..», ni unidades, ni flujos de NTFS, ni dispositivos.
  for (const bad of ['../fuera.txt', 'a/../../b.txt', 'C:/x.txt', 'a.txt:oculto', 'con.txt', 'sub/NUL', 'x\u0001.txt', 'fin.', 'a\\b.txt']) {
    assert.equal(plainName(bad), false, bad);
  }
  assert.equal(plainName('src/main/plan.js'), true);
  const run = async () => ({ ok: true, stdout: ['a.js', '../fuera/secreto.txt', 'enlace/secreto.txt', 'a.js:flujo'].join('\0') });
  const listed = await look(dir, null, { run });
  assert.deepEqual([rels(listed), listed.partial], [['a.js'], true]);
});

test('si la carpeta está en un repositorio y git falla, no la recorre por su cuenta', async (t) => {
  const dir = plainDir(t);
  fs.mkdirSync(path.join(dir, '.git'));
  write(dir, 'ignorado.log', 'lo que git dejaría fuera');
  await assert.rejects(look(dir, null, { run: async () => ({ ok: false }) }), (err) => err.why === 'git');
  // En una subcarpeta, también: el repositorio está más arriba.
  fs.mkdirSync(path.join(dir, 'sub'));
  await assert.rejects(look(path.join(dir, 'sub'), null, { run: async () => ({ ok: false }) }), (err) => err.why === 'git');
});

test('con demasiados archivos no hace la foto: nunca una a medias', async (t) => {
  const dir = plainDir(t);
  const run = async () => ({ ok: true, stdout: Array.from({ length: MAX_FILES + 1 }, (_, i) => `f${i}.js`).join('\0') });
  await assert.rejects(look(dir, null, { run }), (err) => err.why === 'big');
  await assert.rejects(look(dir, null, { run: async () => ({ ok: false, code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' }) }), (err) => err.why === 'big');
  await assert.rejects(look(dir, null, { limit: -1 }), (err) => err.why === 'slow');
});

test('no guarda el texto, y de los archivos de claves ni lo lee; nada de eso llega a la ficha', async (t) => {
  const dir = plainDir(t);
  const key = ['sk', 'ant', 'api03', 'Zq7'.repeat(14)].join('-'); // inventada, montada al ejecutar
  write(dir, 'config.js', `const clave = '${key}';\n`);
  write(dir, '.env', `CLAVE=${key}\n`);
  const first = await look(dir);
  assert.deepEqual([first.files.get('.env').hash, first.files.get('.env').lines], [null, null]);
  const dump = (value) => JSON.stringify(value, (_k, v) => (v instanceof Float64Array ? [...v] : v));
  assert.doesNotMatch(dump([...first.files]), /Zq7Zq7/);
  // Por la ficha: con una orden que cambia los dos.
  const plans = createPlanTracker({ folderOf: () => dir, log: () => {} });
  const ev = (event, payload, extra = {}) => plans.event('t1', {
    event, sessionId: 's1', toolName: payload.tool_name || null, toolUseId: payload.tool_use_id || null, cwd: dir,
    toolInput: toolInputSummary(payload.tool_name, payload.tool_input), narr: narration(event, payload), ...extra,
  });
  ev('PreToolUse', { tool_name: 'TaskCreate', tool_input: { subject: 'Uno' }, tool_use_id: 'c' });
  ev('PostToolUse', { tool_name: 'TaskCreate', tool_input: { subject: 'Uno' }, tool_use_id: 'c', tool_response: { task: { id: '1', subject: 'Uno' } } });
  ev('PostToolUse', { tool_name: 'TaskUpdate', tool_input: { taskId: '1', status: 'in_progress' }, tool_use_id: 'u', tool_response: { success: true } });
  ev('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'node rota.js' }, tool_use_id: 'b' });
  await plans.ready('t1', { event: 'PreToolUse', toolName: 'Bash', toolUseId: 'b', cwd: dir });
  write(dir, 'config.js', `const clave = '${key}';\nconst otra = '${key}x';\n`);
  write(dir, '.env', `CLAVE=${key}x\n`);
  ev('PostToolUse', { tool_name: 'Bash', tool_input: { command: 'node rota.js' }, tool_use_id: 'b', tool_response: { stdout: '' } });
  await plans.ready('t1', { event: 'PreToolUse', toolName: 'Bash', cwd: dir });
  const detail = plans.detail('t1');
  assert.deepEqual(detail.steps[0].files.map((f) => [f.name, f.add, f.del]).sort(), [['.env', null, null], ['config.js', 1, 0]]);
  assert.doesNotMatch(JSON.stringify(detail), /Zq7Zq7/);
  plans.forget('t1');
});

test('con git: lo que sigue y lo nuevo que no deja fuera, y los repositorios de dentro con su propio git', { skip: noGit }, async (t) => {
  const dir = plainDir(t);
  write(dir, '.gitignore', 'fuera.log\n');
  write(dir, 'a.js', 'a\n');
  write(dir, 'fuera.log', 'x');
  quiet(dir, 'init', '-q');
  quiet(dir, 'add', '.');
  quiet(dir, 'commit', '-q', '-m', 'inicio');
  write(dir, 'nuevo.js', 'n\n');
  const inner = path.join(dir, 'otro');
  write(inner, 'b.js', 'b\n');
  write(inner, 'tmp.log', 'y');
  write(inner, '.gitignore', '*.log\n');
  quiet(inner, 'init', '-q');
  const photo = await look(dir);
  assert.deepEqual([rels(photo), photo.partial], [['.gitignore', 'a.js', 'nuevo.js', 'otro/.gitignore', 'otro/b.js'], false]);
  fs.rmSync(path.join(dir, 'a.js'));
  write(inner, 'b.js', 'B\n');
  assert.deepEqual(changed(await look(dir, photo)), [['a.js', 0, 1], ['otro/b.js', 1, 1]]);
});

test('uno de dentro que no se puede listar se deja fuera, y se dice', async (t) => {
  const dir = plainDir(t);
  write(dir, 'a.js', 'a\n');
  write(dir, 'otro/b.js', 'b\n');
  fs.mkdirSync(path.join(dir, 'otro', '.git'));
  const run = async (_args, { cwd }) => (path.resolve(cwd) === path.resolve(dir) ? { ok: true, stdout: 'a.js\0otro/\0' } : { ok: false });
  const first = await look(dir, null, { run });
  assert.deepEqual([rels(first), first.partial, [...first.skip]], [['a.js'], true, ['otro']]);
  assert.deepEqual(changed(await look(dir, first, { run })), []);
  // Si falla uno que antes se podía, la foto entera falla (no se dan por borrados sus archivos).
  const fine = await look(dir, null, { run: async (_args, { cwd }) => ({ ok: true, stdout: path.resolve(cwd) === path.resolve(dir) ? 'a.js\0otro/\0' : 'b.js\0' }) });
  assert.deepEqual(rels(fine), ['a.js', 'otro/b.js']);
  await assert.rejects(look(dir, fine, { run }), (err) => err.why === 'git');
});

// ── Lo que ya estaba y la foto empieza a mirar no es nuevo ──
// Sin git la foto no entra en .vscode, .github, out…; con git mira lo que git no deja fuera. Si entre
// dos fotos cambia eso (aparece git, se toca un .gitignore), lo que asoma no lo ha creado nadie.
const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const exact = { slack: 0 }; // sin el margen de las fechas: en las pruebas todo pasa en milisegundos

test('al aparecer git en la carpeta, lo que ya estaba y la foto no miraba no sale como nuevo', { skip: noGit }, async (t) => {
  const dir = plainDir(t);
  write(dir, 'a.js', 'a\n');
  write(dir, '.vscode/settings.json', '{}\n');
  write(dir, '.github/ci.yml', 'on: push\n');
  write(dir, 'out/app.js', 'var a;\n');
  await pause(40);
  const first = await look(dir, null, exact);
  assert.deepEqual(rels(first), ['a.js']);
  await pause(40);
  quiet(dir, 'init', '-q');
  write(dir, 'nuevo.js', 'n\n'); // este sí lo crea alguien
  const second = await look(dir, first, exact);
  assert.deepEqual(changed(second), [['nuevo.js', 1, 0]]);
  assert.deepEqual(rels(second), ['.github/ci.yml', '.vscode/settings.json', 'a.js', 'nuevo.js', 'out/app.js']); // y ya se miran
  // Desde ahora, lo que les pase se ve como en cualquier otro.
  await pause(40);
  write(dir, 'out/app.js', 'var a;\nvar b;\n');
  fs.rmSync(path.join(dir, '.github', 'ci.yml'));
  assert.deepEqual(changed(await look(dir, second, exact)), [['.github/ci.yml', 0, 1], ['out/app.js', 1, 0]]);
});

test('al dejar de ignorar una carpeta en .gitignore, sus archivos no salen como nuevos', { skip: noGit }, async (t) => {
  const dir = plainDir(t);
  quiet(dir, 'init', '-q');
  write(dir, '.gitignore', 'datos/\n');
  write(dir, 'a.js', 'a\n');
  write(dir, 'datos/clientes.csv', 'uno\ndos\ntres\n');
  await pause(40);
  const first = await look(dir, null, exact);
  assert.deepEqual(rels(first), ['.gitignore', 'a.js']);
  await pause(40);
  write(dir, '.gitignore', '');
  const second = await look(dir, first, exact);
  assert.deepEqual(changed(second), [['.gitignore', 0, 1]]);
  assert.ok(rels(second).includes('datos/clientes.csv'));
});

test('lo que llega de verdad sigue siendo nuevo, también si a la vez cambian las reglas', { skip: noGit }, async (t) => {
  const dir = plainDir(t);
  quiet(dir, 'init', '-q');
  write(dir, '.gitignore', 'datos/\n');
  write(dir, 'a.js', 'a\n');
  write(dir, 'lib/sub/x.js', 'x\n');
  write(dir, 'datos/viejo.csv', 'v\n');
  await pause(40);
  const first = await look(dir, null, exact);
  await pause(40);
  // A la vez: cambian las reglas, se renombra un archivo, se mueve una carpeta, se copia otro y se crea uno.
  write(dir, '.gitignore', '');
  fs.renameSync(path.join(dir, 'a.js'), path.join(dir, 'b.js'));
  fs.renameSync(path.join(dir, 'lib'), path.join(dir, 'otra'));
  fs.copyFileSync(path.join(dir, 'datos', 'viejo.csv'), path.join(dir, 'datos', 'copia.csv'));
  write(dir, 'datos/nuevo.csv', 'n\n');
  const second = await look(dir, first, exact);
  // (datos/viejo.csv ya estaba, pero en su carpeta acaba de entrar algo y eso no se distingue de que
  // la hayan movido: ante la duda sale como nuevo, que es lo que se venía diciendo.)
  assert.deepEqual(changed(second).map(([rel, add, del]) => `${rel} +${add} -${del}`), [
    '.gitignore +0 -1', 'a.js +0 -1', 'b.js +1 -0', 'datos/copia.csv +1 -0', 'datos/nuevo.csv +1 -0', 'datos/viejo.csv +1 -0', 'lib/sub/x.js +0 -1', 'otra/sub/x.js +1 -0',
  ]);
});

test('sin cambio de reglas, o con un archivo demasiado reciente, todo sigue como antes', async (t) => {
  const dir = plainDir(t);
  write(dir, 'a.js', 'a\n');
  await pause(40);
  const first = await look(dir, null, exact);
  assert.ok(first.memo.at > 0 && typeof first.memo.scope === 'string' && typeof first.memo.root === 'string');
  write(dir, 'b.js', 'b\n');
  assert.deepEqual(changed(await look(dir, first, exact)), [['b.js', 1, 0]]);
  // La foto de antes, guardada sin sus reglas (o sin su hora): no se supone nada.
  assert.deepEqual(changed(await look(dir, { files: first.files, skip: first.skip })), [['b.js', 1, 0]]);
  // Quien guarda la foto entre una vez y otra conserva su hora y sus reglas.
  const keeper = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'plan-files.js'), 'utf8');
  assert.match(keeper, /w\.last = \{ files: result\.files, skip: result\.skip, memo: result\.memo \};/);
});

test('si la carpeta del proyecto se sustituye entera por otra, lo que trae es nuevo', { skip: noGit }, async (t) => {
  const base = tempDir(t);
  const dir = path.join(base, 'proyecto');
  const ready = path.join(base, 'preparado');
  write(dir, 'a.js', 'a\n');
  write(ready, 'informe.csv', 'uno\n');
  quiet(ready, 'init', '-q');
  await pause(40);
  const first = await look(dir, null, exact);
  await pause(40);
  fs.renameSync(dir, path.join(base, 'anterior'));
  fs.renameSync(ready, dir);
  // informe.csv es de ayer y nadie lo ha tocado, pero en esta ruta no estaba: la carpeta es otra.
  assert.deepEqual(changed(await look(dir, first, exact)), [['a.js', 0, 1], ['informe.csv', 1, 0]]);
});

test('las reglas de git que están por encima de la carpeta también cuentan', { skip: noGit }, async (t) => {
  const repo = plainDir(t);
  const dir = path.join(repo, 'app'); // la pestaña trabaja en una parte del repositorio
  quiet(repo, 'init', '-q');
  write(repo, '.gitignore', 'datos/\n');
  write(dir, 'a.js', 'a\n');
  write(dir, 'datos/clientes.csv', 'uno\n');
  write(dir, 'informes/enero.csv', 'e\n');
  fs.writeFileSync(path.join(repo, '.git', 'info', 'exclude'), 'informes/\n');
  await pause(40);
  const first = await look(dir, null, exact);
  assert.deepEqual(rels(first), ['a.js']);
  await pause(40);
  write(repo, '.gitignore', ''); // el de arriba, que la foto no lista
  const second = await look(dir, first, exact);
  assert.deepEqual([changed(second), rels(second)], [[], ['a.js', 'datos/clientes.csv']]);
  await pause(40);
  fs.writeFileSync(path.join(repo, '.git', 'info', 'exclude'), ''); // y la lista propia del repositorio
  const third = await look(dir, second, exact);
  assert.deepEqual([changed(third), rels(third)], [[], ['a.js', 'datos/clientes.csv', 'informes/enero.csv']]);
  // Tocar esa lista sin cambiarla no es un cambio de reglas: lo que llega después es nuevo.
  await pause(40);
  const now = new Date();
  fs.utimesSync(path.join(repo, '.git', 'info', 'exclude'), now, now);
  write(dir, 'b.js', 'b\n');
  assert.deepEqual(changed(await look(dir, third, exact)), [['b.js', 1, 0]]);
});

test('en un disco de red no se fía de las fechas: su reloj puede ir a otra hora', () => {
  const { onNetwork } = require('../src/main/project-look');
  assert.deepEqual(['//servidor/compartida/web', 'C:/Proyectos/web', '/home/ana/web', ''].map(onNetwork), [true, false, false, false]);
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'project-look.js'), 'utf8');
  assert.match(source, /!onNetwork\(top\) && !onNetwork\(folder\)/);
});

test('si la carpeta se sustituye mientras se hace la foto, esa foto no vale; la siguiente sí lo ve', { skip: noGit }, async (t) => {
  const base = tempDir(t);
  const dir = path.join(base, 'proyecto');
  const ready = path.join(base, 'preparado');
  write(dir, 'a.js', 'a\n');
  write(ready, 'informe.csv', 'uno\n');
  quiet(ready, 'init', '-q');
  await pause(40);
  const first = await look(dir, null, exact);
  await pause(40);
  let swapped = false;
  const run = (args, options) => {
    if (!swapped) { swapped = true; fs.renameSync(dir, path.join(base, 'anterior')); fs.renameSync(ready, dir); } // justo al ir a listarla
    return runGit(args, options);
  };
  await assert.rejects(look(dir, first, { ...exact, run }), (err) => err.why === 'fail');
  assert.deepEqual(changed(await look(dir, first, exact)), [['a.js', 0, 1], ['informe.csv', 1, 0]]);
});

test('en una carpeta que es otra no se hereda lo que se dejó de mirar en la anterior', async (t) => {
  const base = tempDir(t);
  const dir = path.join(base, 'proyecto');
  const other = path.join(base, 'otra');
  for (const root of [dir, other]) { write(root, 'a.js', 'a\n'); write(root, 'lib/nuevo.js', 'n\n'); fs.mkdirSync(path.join(root, 'lib', '.git')); }
  const at = (cwd) => path.relative(dir, path.resolve(cwd));
  const broken = async (_args, { cwd }) => (at(cwd) === '' ? { ok: true, stdout: 'a.js\0lib/\0' } : { ok: false });
  const fine = async (_args, { cwd }) => ({ ok: true, stdout: at(cwd) === '' ? 'a.js\0lib/\0' : 'nuevo.js\0' });
  const first = await look(dir, null, { run: broken });
  assert.deepEqual([...first.skip], ['lib']);
  fs.renameSync(dir, path.join(base, 'anterior'));
  fs.renameSync(other, dir);
  const second = await look(dir, first, { run: fine });
  assert.deepEqual([rels(second), changed(second).map(([rel]) => rel)], [['a.js', 'lib/nuevo.js'], ['lib/nuevo.js']]);
});

test('en una unidad de red conectada con letra tampoco se fía de las fechas', { skip: noGit || (process.platform !== 'win32' && 'solo en Windows') }, async (t) => {
  const dir = plainDir(t);
  write(dir, 'a.js', 'a\n');
  write(dir, 'out/app.js', 'var a;\n');
  await pause(40);
  const first = await look(dir, null, exact);
  await pause(40);
  quiet(dir, 'init', '-q');
  const letter = fs.realpathSync.native(dir).slice(0, 2).toUpperCase();
  // Como si esa letra fuera una carpeta compartida: lo que asoma sale como nuevo, que es lo de siempre.
  assert.deepEqual(changed(await look(dir, first, { ...exact, drives: async () => [letter] })), [['out/app.js', 1, 0]]);
  assert.deepEqual(changed(await look(dir, first, { ...exact, drives: async () => ['Q:'] })), []);
});

test('si la carpeta pasa a tener su propio git, las reglas son las suyas y no las del de arriba', { skip: noGit }, async (t) => {
  const repo = plainDir(t);
  const dir = path.join(repo, 'app');
  quiet(repo, 'init', '-q');
  fs.writeFileSync(path.join(repo, '.git', 'info', 'exclude'), 'datos/\n');
  write(dir, 'a.js', 'a\n');
  write(dir, 'datos/clientes.csv', 'uno\n');
  await pause(40);
  const first = await look(dir, null, exact);
  assert.deepEqual(rels(first), ['a.js']);
  await pause(40);
  quiet(dir, 'init', '-q'); // desde ahora manda este, que no deja fuera «datos»
  const second = await look(dir, first, exact);
  assert.deepEqual([changed(second), rels(second)], [[], ['a.js', 'datos/clientes.csv']]);
});
