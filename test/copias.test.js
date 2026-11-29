// Las copias de trabajo de git cuyas páginas se pueden capturar (src/main/worktrees.js): las de
// verdad, sí; una carpeta que el proyecto señale por su cuenta, no.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { worktreeRoots } = require('../src/main/worktrees');
const { findGit } = require('../src/main/git');
const { tempDir } = require('./helpers');

const git = findGit();
const noGit = !git && 'no hay git en este equipo';
const run = (cwd, ...args) => execFileSync(git, ['-c', 'user.name=p', '-c', 'user.email=p@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, stdio: 'pipe' });
const real = (dir) => fs.realpathSync.native(dir);
const sorted = (list) => [...list].sort();
function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}
// Un repositorio de verdad con una copia de trabajo al lado.
function repo(base, name) {
  const main = path.join(base, name);
  write(path.join(main, 'src', 'index.html'), '<p>hola</p>');
  run(main, 'init', '-q');
  run(main, 'add', '.');
  run(main, 'commit', '-q', '-m', 'uno');
  const copy = path.join(base, `${name}-idea`);
  run(main, 'worktree', 'add', '-q', '-b', 'idea', copy);
  return { main: real(main), copy: real(copy) };
}

test('la principal y su copia se encuentran desde cualquiera de las dos y desde dentro', { skip: noGit }, async (t) => {
  const { main, copy } = repo(tempDir(t), 'proyecto');
  for (const from of [main, copy, path.join(main, 'src'), path.join(copy, 'src')]) {
    assert.deepEqual(sorted(await worktreeRoots(from)), sorted([main, copy]), from);
  }
});

test('una copia que ya no existe no cuenta, y una carpeta sin git no tiene copias', { skip: noGit }, async (t) => {
  const base = tempDir(t);
  const { main, copy } = repo(base, 'proyecto');
  fs.rmSync(copy, { recursive: true });
  assert.deepEqual(await worktreeRoots(main), [main]);
  const plain = path.join(base, 'sin-git');
  fs.mkdirSync(plain);
  assert.ok(!(await worktreeRoots(plain)).some((dir) => dir === main));
  assert.deepEqual(await worktreeRoots(''), []);
  assert.deepEqual(await worktreeRoots(null), []);
  assert.deepEqual(await worktreeRoots(path.join(base, 'no-existe')), []);
});

test('un proyecto no puede hacer pasar otra carpeta por una copia suya', { skip: noGit }, async (t) => {
  const base = tempDir(t);
  const victim = repo(base, 'privado');
  const other = path.join(base, 'documentos');
  write(path.join(other, 'carta.html'), 'x');
  // Entradas que señalan una carpeta cualquiera, la principal de otro proyecto y su copia.
  const trap = path.join(base, 'trampa');
  fs.mkdirSync(trap);
  run(trap, 'init', '-q');
  for (const [name, target] of [['a', other], ['b', victim.main], ['c', victim.copy]]) {
    write(path.join(trap, '.git', 'worktrees', name, 'gitdir'), `${path.join(target, '.git')}\n`);
    write(path.join(trap, '.git', 'worktrees', name, 'commondir'), '../..\n');
    write(path.join(trap, '.git', 'worktrees', name, 'HEAD'), 'ref: refs/heads/x\n');
  }
  const listed = run(trap, 'worktree', 'list', '--porcelain').toString().replace(/\//g, path.sep).toLowerCase();
  assert.ok(listed.includes(victim.main.toLowerCase()) || listed.includes('privado'), 'git no se cree la trampa: la prueba no valdría');
  assert.deepEqual(await worktreeRoots(trap), [real(trap)]);
});

test('un .git que es un archivo no abre el proyecto de otro', { skip: noGit }, async (t) => {
  const base = tempDir(t);
  const victim = repo(base, 'privado');
  const cases = {
    'al .git de otro': path.join(victim.main, '.git'),
    'a la entrada de otra copia': path.join(victim.main, '.git', 'worktrees', 'privado-idea'),
    'a una carpeta cualquiera': base,
  };
  for (const [name, target] of Object.entries(cases)) {
    const trap = path.join(base, `trampa ${name}`);
    write(path.join(trap, '.git'), `gitdir: ${target}\n`);
    assert.deepEqual(await worktreeRoots(trap), [], name);
  }
});

test('una entrada propia no sirve para colar como principal la carpeta de otro', { skip: noGit }, async (t) => {
  const base = tempDir(t);
  const victim = repo(base, 'privado');
  // El .git señala una entrada preparada por el proyecto que sí lo nombra, pero que está en otro sitio.
  const trap = path.join(base, 'trampa');
  const entry = path.join(trap, 'falso', 'entradas', 'x');
  write(path.join(entry, 'gitdir'), `${path.join(trap, '.git')}\n`);
  write(path.join(entry, 'commondir'), `${path.join(victim.main, '.git')}\n`);
  write(path.join(trap, '.git'), `gitdir: ${entry}\n`);
  assert.deepEqual(await worktreeRoots(trap), []);
  // Ni una que no esté donde git las guarda (<.git>/worktrees), aunque cuelgue de un .git.
  const odd = path.join(base, 'rara');
  const inner = path.join(victim.main, '.git', 'otra', 'x');
  write(path.join(inner, 'gitdir'), `${path.join(odd, '.git')}\n`);
  write(path.join(odd, '.git'), `gitdir: ${inner}\n`);
  assert.deepEqual(await worktreeRoots(odd), []);
});

test('un .git que es un enlace al de otro proyecto no vale', { skip: noGit }, async (t) => {
  const base = tempDir(t);
  const victim = repo(base, 'privado');
  const trap = path.join(base, 'trampa');
  fs.mkdirSync(trap);
  fs.symlinkSync(path.join(victim.main, '.git'), path.join(trap, '.git'), 'junction');
  assert.deepEqual(await worktreeRoots(trap), []);
});

test('la lista de copias de otro proyecto, enlazada, no sirve para ver sus carpetas', { skip: noGit }, async (t) => {
  const base = tempDir(t);
  const victim = repo(base, 'privado');
  const trap = path.join(base, 'trampa');
  fs.mkdirSync(trap);
  run(trap, 'init', '-q');
  const list = path.join(trap, '.git', 'worktrees');
  // Toda la lista…
  fs.symlinkSync(path.join(victim.main, '.git', 'worktrees'), list, 'junction');
  assert.deepEqual(await worktreeRoots(trap), [real(trap)]);
  // …o solo una de sus entradas.
  fs.rmdirSync(list);
  fs.mkdirSync(list);
  fs.symlinkSync(path.join(victim.main, '.git', 'worktrees', 'privado-idea'), path.join(list, 'privado-idea'), 'junction');
  assert.deepEqual(await worktreeRoots(trap), [real(trap)]);
  assert.deepEqual(sorted(await worktreeRoots(victim.main)), sorted([victim.main, victim.copy])); // la de verdad sigue valiendo
});

test('de un .git enorme solo se lee el principio, sin parar la app', { skip: noGit }, async (t) => {
  const base = tempDir(t);
  const { copy } = repo(base, 'proyecto');
  const file = path.join(copy, '.git');
  const blocking = [];
  for (const name of ['readFileSync', 'openSync', 'readdirSync', 'lstatSync', 'existsSync']) {
    const original = fs[name];
    t.mock.method(fs, name, (p, ...rest) => { if (String(p).startsWith(base) || String(p).startsWith(real(base))) blocking.push(`${name} ${p}`); return original(p, ...rest); });
  }
  assert.equal((await worktreeRoots(copy)).length, 2);
  const sizes = [];
  const { open } = fs.promises;
  t.mock.method(fs.promises, 'open', async (...args) => {
    const handle = await open(...args);
    const { read } = handle;
    handle.read = (...a) => { sizes.push(a[2]); return read.apply(handle, a); };
    return handle;
  });
  await fs.promises.appendFile(file, ' '.repeat(50000));
  assert.deepEqual(await worktreeRoots(copy), []);
  assert.ok(sizes.length > 0 && Math.max(...sizes) < 5000);
  assert.deepEqual(blocking, []);
});

test('las copias de un submódulo también se encuentran, y un submódulo falso no cuela nada', { skip: noGit }, async (t) => {
  const base = tempDir(t);
  const origin = repo(base, 'origen');
  const top = path.join(base, 'padre');
  fs.mkdirSync(top);
  run(top, 'init', '-q');
  run(top, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', origin.main.replace(/\\/g, '/'), 'libs/sub');
  const sub = real(path.join(top, 'libs', 'sub'));
  assert.ok(fs.statSync(path.join(sub, '.git')).isFile()); // su carpeta de git está en el proyecto padre
  const copy = path.join(base, 'sub-idea');
  run(sub, 'worktree', 'add', '-q', '-b', 'otra-idea', copy);
  for (const from of [sub, real(copy), path.join(sub, 'src')]) assert.deepEqual(sorted(await worktreeRoots(from)), sorted([sub, real(copy)]), from);

  // Señalar la carpeta de git de ese submódulo, o una propia que diga ser de otro, no sirve.
  const trap = path.join(base, 'trampa');
  write(path.join(trap, '.git'), `gitdir: ${path.join(top, '.git', 'modules', 'libs', 'sub')}\n`);
  assert.deepEqual(await worktreeRoots(trap), []);
  const odd = path.join(base, 'rara');
  for (const target of [sub, origin.main, origin.copy]) {
    write(path.join(odd, 'git', 'config'), `[core]\n\tworktree = ${target.replace(/\\/g, '/')}\n`);
    write(path.join(odd, 'git', 'worktrees', 'x', 'gitdir'), `${path.join(origin.copy, '.git')}\n`);
    write(path.join(odd, '.git'), 'gitdir: git\n');
    assert.deepEqual(await worktreeRoots(odd), [], target);
  }
  write(path.join(odd, 'git', 'config'), `[core]\n\tworktree = ${odd.replace(/\\/g, '/')}\n`);
  assert.deepEqual(await worktreeRoots(odd), [real(odd)]); // dice la verdad, pero la copia que nombra es de otro
  // Desde una copia suya de verdad, tampoco puede decir que su carpeta principal es la de otro.
  const mine = path.join(odd, 'copia');
  write(path.join(odd, 'git', 'worktrees', 'mia', 'gitdir'), `${path.join(mine, '.git')}\n`);
  write(path.join(mine, '.git'), 'gitdir: ../git/worktrees/mia\n');
  for (const target of [sub, origin.main, origin.copy]) {
    write(path.join(odd, 'git', 'config'), `[core]\n\tworktree = ${target.replace(/\\/g, '/')}\n`);
    assert.deepEqual(await worktreeRoots(mine), [real(mine)], target);
  }
});

test('las rutas de red de otro servidor ni se abren', { skip: noGit || process.platform !== 'win32' }, async (t) => {
  const base = tempDir(t);
  const trap = path.join(base, 'trampa');
  fs.mkdirSync(trap);
  run(trap, 'init', '-q');
  for (const [name, target] of [['a', '\\\\servidor-que-no-existe\\c\\.git'], ['b', '//servidor-que-no-existe/c/.git']]) {
    write(path.join(trap, '.git', 'worktrees', name, 'gitdir'), `${target}\n`);
  }
  const file = path.join(base, 'archivo');
  write(path.join(file, '.git'), 'gitdir: //servidor-que-no-existe/c/.git/worktrees/x\n');

  const touched = [];
  for (const name of ['lstat', 'stat', 'open', 'readdir', 'realpath', 'access']) {
    const original = fs.promises[name];
    t.mock.method(fs.promises, name, (p, ...rest) => { touched.push(String(p)); return original.call(fs.promises, p, ...rest); });
  }
  assert.equal((await worktreeRoots(trap)).length, 1);
  assert.deepEqual(await worktreeRoots(file), []);
  t.mock.restoreAll();
  assert.ok(touched.length > 5);
  assert.deepEqual(touched.filter((p) => /servidor-que-no-existe/.test(p)), []);
});
