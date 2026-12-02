// La foto de la carpeta con la que la ficha del plan ve lo que cambian las órdenes y los guiones
// (src/main/project-look.js): qué mira, qué no, y que nunca sale de la carpeta ni guarda el texto.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { tempDir } = require('./helpers');
const { findGit } = require('../src/main/git');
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
