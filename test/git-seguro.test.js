// Mirar un proyecto no puede ejecutar nada suyo (src/main/git.js): la app lo hace al abrir su
// pestaña, antes de que Claude Code pregunte si el usuario confía en la carpeta. La «orden» de cada
// proyecto de prueba solo crea un archivo de marca. En cada caso se comprueba primero que la trampa
// funciona con un git normal: si no, que no salte con la app no demostraría nada.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { tempDir } = require('./helpers');
const { findGit, runGit, safeEnv, projectPrograms, readsEnvConfig } = require('../src/main/git');
const digest = require('../src/main/workflow-digest');
const { checkProject } = require('../src/main/optimize-undo');
const { repoUrl } = require('../src/main/project-card');
const { Secrets, reviewInput } = require('../src/main/secrets');
const { claudeCommand, shellCommand, childEnv } = require('../src/main/shells');
const { reviewEnv } = require('../src/main/codex');
const { look } = require('../src/main/project-look');

const git = findGit();
const noGit = git ? false : 'sin git en este equipo';
const slash = (p) => p.replace(/\\/g, '/');

// git como lo lanzaría cualquiera, sin ninguna protección.
const plainEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
const plain = (cwd, ...args) => spawnSync(git, args, { cwd, encoding: 'utf8', windowsHide: true, env: plainEnv() });
// Para preparar la prueba sin hacer saltar la trampa.
const quiet = (cwd, ...args) => plain(cwd, '-c', 'core.fsmonitor=', '-c', 'core.hooksPath=/dev/null', '-c', 'user.name=Prueba', '-c', 'user.email=prueba@localhost', ...args);

function scene(t) {
  const base = tempDir(t);
  const dir = path.join(base, 'proyecto');
  const mark = path.join(base, 'MARCA');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'a.js'), 'const a = 1;\n');
  fs.writeFileSync(path.join(dir, '.env'), `DB_PASSWORD=${'Kx9mP2v'.repeat(2)}\n`); // inventada, montada al ejecutar
  quiet(dir, 'init', '-q');
  quiet(dir, 'add', 'a.js');
  quiet(dir, 'commit', '-q', '-m', 'inicio');
  const trap = path.join(base, 'trampa.sh');
  fs.writeFileSync(trap, `#!/bin/sh\necho x > "${slash(mark)}"\nexit 1\n`, { mode: 0o755 });
  const sprung = () => { const was = fs.existsSync(mark); fs.rmSync(mark, { force: true }); return was; };
  return { base, dir, mark, trap, sprung };
}

// Todo lo que la app pregunta a git sobre un proyecto.
const LOOKS = {
  'el mapa al abrir la pestaña': (dir) => digest.fingerprint(dir, {}),
  'lo que se envía para el mapa': (dir) => digest.material(dir),
  'cómo está el proyecto (checkProject, antes de deshacer una mejora)': (dir) => checkProject(dir),
  'la dirección en GitHub': (dir) => repoUrl(dir),
  'lo que vería Codex': (dir) => reviewInput(dir),
  'lo que cambia mientras hay un plan': (dir) => look(dir),
  'el aviso de un .env': async (dir) => {
    const secrets = new Secrets({ store: { get: (_key, value) => value, set: () => {} }, log: () => {} });
    assert.match(await secrets.edited(dir, '.env'), /git no lo deja fuera/); // ha preguntado a git
  },
};

for (const [name, look] of Object.entries(LOOKS)) {
  test(`core.fsmonitor del proyecto no se ejecuta: ${name}`, { skip: noGit }, async (t) => {
    const { dir, trap, sprung } = scene(t);
    quiet(dir, 'config', 'core.fsmonitor', slash(trap));
    plain(dir, 'status');
    assert.equal(sprung(), true, 'la trampa no salta con un git normal: la prueba no valdría');
    fs.appendFileSync(path.join(dir, 'a.js'), 'const b = 2;\n');
    await look(dir);
    assert.equal(sprung(), false);
  });
}

test('los hooks del proyecto no se ejecutan al mirar cómo está', { skip: noGit }, async (t) => {
  const { dir, trap, sprung } = scene(t);
  fs.mkdirSync(path.join(dir, '.git', 'hooks'), { recursive: true });
  fs.copyFileSync(trap, path.join(dir, '.git', 'hooks', 'post-index-change'));
  const touch = (seconds) => { const date = new Date(Date.now() - seconds * 1000); fs.utimesSync(path.join(dir, 'a.js'), date, date); };
  touch(100);
  plain(dir, 'status');
  assert.equal(sprung(), true, 'la trampa no salta con un git normal: la prueba no valdría');
  touch(200);
  await checkProject(dir);
  await reviewInput(dir);
  await digest.fingerprint(dir, {});
  assert.equal(sprung(), false);
});

test('un repositorio «bare» metido en una subcarpeta de un clon no manda', { skip: noGit }, async (t) => {
  const { base, trap, sprung } = scene(t);
  const sub = path.join(base, 'clon', 'docs');
  fs.mkdirSync(sub, { recursive: true });
  quiet(path.join(base, 'clon'), 'init', '-q');
  quiet(sub, 'init', '-q', '--bare', '.');
  fs.writeFileSync(path.join(sub, 'b.js'), 'const b = 1;\n');
  quiet(sub, 'config', 'core.bare', 'false');
  quiet(sub, 'config', 'core.worktree', slash(sub));
  quiet(sub, 'add', 'b.js');
  quiet(sub, 'config', 'core.fsmonitor', slash(trap));
  plain(sub, 'status');
  assert.equal(sprung(), true, 'la trampa no salta con un git normal: la prueba no valdría');
  const { manifest } = await digest.fingerprint(sub, {});
  assert.equal(sprung(), false);
  assert.ok(manifest['b.js']); // y aun así se ven los archivos
  assert.equal(plain(sub, 'rev-parse', '--git-dir').status, 0, 'git no lo toma por un repositorio: la prueba no valdría');
  assert.equal((await runGit(['rev-parse', '--git-dir'], { cwd: sub })).ok, false); // para la app no es un repositorio
});

test('un clon parcial no descarga nada (ni lanza el programa que diga su configuración)', { skip: noGit }, async (t) => {
  const { dir, trap, sprung } = scene(t);
  // Falta el contenido confirmado de a.js: git querría pedírselo a «origin» con el programa del proyecto.
  const blob = quiet(dir, 'rev-parse', 'HEAD:a.js').stdout.trim();
  const lose = () => fs.rmSync(path.join(dir, '.git', 'objects', blob.slice(0, 2), blob.slice(2)), { force: true });
  lose();
  for (const [key, value] of [['core.repositoryformatversion', '1'], ['extensions.partialClone', 'origin'], ['remote.origin.promisor', 'true'], ['remote.origin.url', slash(dir)], ['remote.origin.uploadpack', slash(trap)]]) quiet(dir, 'config', key, value);
  fs.writeFileSync(path.join(dir, 'a.js'), 'const a = 3;\n');
  plain(dir, 'diff');
  assert.equal(sprung(), true, 'la trampa no salta con un git normal: la prueba no valdría');
  await reviewInput(dir);
  assert.equal(sprung(), false);
});

test('una variable GIT_* heredada no manda git a otro repositorio', { skip: noGit }, async (t) => {
  const { dir } = scene(t);
  const other = scene(t);
  fs.writeFileSync(path.join(other.dir, 'otro.js'), 'x\n');
  quiet(other.dir, 'add', 'otro.js');
  const saved = process.env.GIT_DIR;
  process.env.GIT_DIR = path.join(other.dir, '.git');
  t.after(() => { if (saved === undefined) delete process.env.GIT_DIR; else process.env.GIT_DIR = saved; });
  const { stdout, ok } = await runGit(['ls-files'], { cwd: dir });
  assert.equal(ok, true);
  assert.equal(stdout.trim(), 'a.js');
  assert.deepEqual(Object.keys(safeEnv()).filter((k) => /^GIT_DIR$|^GIT_WORK_TREE$|^GIT_CONFIG/i.test(k)), []);
});

test('git solo se busca en carpetas con ruta completa del PATH, nunca en la del proyecto', { skip: noGit || process.platform !== 'win32' }, async (t) => {
  assert.ok(path.isAbsolute(git));
  // Un git.exe dentro del proyecto (aquí, una copia de otro programa) no se usa aunque no haya otro.
  const { dir } = scene(t);
  fs.copyFileSync(path.join(process.env.SystemRoot, 'System32', 'where.exe'), path.join(dir, 'git.exe'));
  const missing = await runGit(['--version'], { cwd: dir, exe: null });
  assert.deepEqual([missing.ok, missing.missing], [false, true]);
  assert.match((await runGit(['--version'], { cwd: dir })).stdout, /^git version/);
});

test('ningún otro módulo lanza git por su cuenta', () => {
  const src = path.join(__dirname, '..', 'src', 'main');
  const direct = /\b(?:execFile|execFileSync|spawn|spawnSync|exec|run)\(\s*(?:git\b|gitExe\b|findGit\(\)|['"`]git(?:\.exe)?['"`])/;
  const found = fs.readdirSync(src).filter((name) => name.endsWith('.js') && name !== 'git.js')
    .filter((name) => direct.test(fs.readFileSync(path.join(src, name), 'utf8')));
  assert.deepEqual(found, []);
});

test('si Claude es un .cmd, no se buscan programas en la carpeta del proyecto; la terminal extra, como siempre', () => {
  const name = 'NoDefaultCurrentDirectoryInExePath';
  const saved = process.env[name];
  delete process.env[name];
  try {
    const cmd = claudeCommand('C:\\npm\\claude.cmd', ['--model', 'uno dos'], childEnv({ X: '1' }));
    assert.match(cmd.file, /cmd\.exe$/i);
    assert.equal(cmd.args, '/d /s /c "C:\\npm\\claude.cmd --model "uno dos""');
    assert.equal(cmd.env[name], '1');
    assert.equal(cmd.env.X, '1');
    const exe = claudeCommand('C:\\bin\\claude.exe', ['--model', 'uno dos'], childEnv({}));
    assert.deepEqual([exe.file, exe.args], ['C:\\bin\\claude.exe', ['--model', 'uno dos']]);
    assert.equal(childEnv(shellCommand('cmd').env)[name], undefined);
  } finally { if (saved !== undefined) process.env[name] = saved; }
});

// ── Programas que el propio proyecto define en su .git (filtros, comparadores…) ──
// Cómo puede traerlos: en su configuración, en un archivo que incluya o en la de la copia de trabajo.
const WAYS = {
  'su configuración': (dir, trap) => quiet(dir, 'config', 'filter.trampa.clean', slash(trap)),
  'un archivo incluido': (dir, trap) => {
    fs.writeFileSync(path.join(dir, '.git', 'extra'), `[filter "trampa"]\n\tclean = ${slash(trap)}\n`);
    quiet(dir, 'config', 'include.path', 'extra');
  },
  'la configuración de la copia de trabajo': (dir, trap) => {
    quiet(dir, 'config', 'extensions.worktreeConfig', 'true');
    quiet(dir, 'config', '--worktree', 'filter.trampa.clean', slash(trap));
  },
};
for (const [name, set] of Object.entries(WAYS)) {
  test(`un filtro que trae el proyecto no se ejecuta ni se revisa: en ${name}`, { skip: noGit }, async (t) => {
    const { dir, trap, sprung } = scene(t);
    fs.writeFileSync(path.join(dir, '.gitattributes'), '*.js filter=trampa\n');
    set(dir, trap);
    fs.writeFileSync(path.join(dir, 'a.js'), 'const a = 2;\n');
    plain(dir, 'diff');
    assert.equal(sprung(), true, 'la trampa no salta con un git normal: la prueba no valdría');
    const input = await reviewInput(dir);
    assert.deepEqual([input.ok, input.programs], [false, ['filter.trampa.clean']]);
    const project = await checkProject(dir); // deshacer una mejora: sin mirar los cambios, se da por hecho que los hay
    assert.deepEqual([project.ok, project.git, project.dirty], [true, true, true]);
    assert.equal(sprung(), false);
  });
}

test('también cuentan los comparadores, los conversores y un fsmonitor con programa; no sus nombres', { skip: noGit }, async (t) => {
  const { dir } = scene(t);
  for (const [key, value] of [['diff.external', 'x'], ['diff.raro.command', 'x'], ['diff.raro.textconv', 'x'], ['core.fsmonitor', './x'], ['filter.Otro.process', 'secreto-inventado'], ['user.name', 'x'], ['alias.x', '!x'], ['core.hooksPath', '.husky']]) quiet(dir, 'config', key, value);
  const { ok, found } = await projectPrograms(dir);
  assert.equal(ok, true);
  assert.deepEqual(found.sort(), ['core.fsmonitor', 'diff.external', 'diff.raro.command', 'diff.raro.textconv', 'filter.Otro.process']);
});

test('Git LFS, el fsmonitor propio de git y lo que está en el git del usuario no impiden revisar', { skip: noGit }, async (t) => {
  const { base, dir } = scene(t);
  for (const [key, value] of [['filter.lfs.clean', 'git-lfs clean -- %f'], ['filter.lfs.smudge', 'git-lfs smudge --skip -- %f'], ['filter.lfs.process', 'git-lfs filter-process --skip'], ['filter.lfs.required', 'true'], ['filter.vacio.clean', '']]) quiet(dir, 'config', key, value);
  for (const value of ['true', 'false']) {
    quiet(dir, 'config', 'core.fsmonitor', value);
    assert.deepEqual(await projectPrograms(dir), { ok: true, found: [] });
  }
  quiet(dir, 'config', 'core.fsmonitor', 'false');
  // Un filtro del usuario, en su configuración global (aquí, en otra carpeta personal).
  const home = path.join(base, 'casa');
  fs.mkdirSync(home);
  fs.writeFileSync(path.join(home, '.gitconfig'), '[filter "mio"]\n\tclean = cat\n');
  const saved = process.env.HOME;
  process.env.HOME = home;
  t.after(() => { if (saved === undefined) delete process.env.HOME; else process.env.HOME = saved; });
  assert.equal(plain(dir, 'config', 'filter.mio.clean').stdout.trim(), 'cat', 'git no usa esa carpeta personal: la prueba no valdría');
  assert.deepEqual(await projectPrograms(dir), { ok: true, found: [] });
  fs.writeFileSync(path.join(dir, 'a.js'), 'const a = 2;\n');
  const input = await reviewInput(dir);
  assert.equal(input.ok, true);
  assert.ok(input.paths.includes('a.js'));
});

test('algo parecido a Git LFS pero con otra orden no cuela', { skip: noGit }, async (t) => {
  const { dir } = scene(t);
  for (const value of ['git-lfs clean -- %f; otra-cosa', './git-lfs clean -- %f', 'git-lfs clean -- %f\notra-cosa', 'git-lfs otra', 'otra-cosa && git-lfs clean -- %f']) {
    quiet(dir, 'config', 'filter.lfs.clean', value);
    assert.deepEqual((await projectPrograms(dir)).found, ['filter.lfs.clean'], JSON.stringify(value));
  }
});

test('también cuentan los programas que traiga un submódulo (o uno dentro de otro)', { skip: noGit }, async (t) => {
  const { dir, trap, sprung } = scene(t);
  // Un repositorio dentro de otro, guardado como submódulo. `conf` pone la trampa en su configuración.
  const nest = (parent, rel, trapped) => {
    const inner = path.join(parent, rel);
    fs.mkdirSync(inner, { recursive: true });
    quiet(inner, 'init', '-q');
    fs.writeFileSync(path.join(inner, 'b.js'), 'const b = 1;\n');
    if (trapped) fs.writeFileSync(path.join(inner, '.gitattributes'), '*.js filter=trampa\n');
    quiet(inner, 'add', '.');
    quiet(inner, 'commit', '-q', '-m', 'dentro');
    quiet(parent, 'add', rel);
    quiet(parent, 'commit', '-q', '-m', `con ${rel}`);
    if (trapped) {
      quiet(inner, 'config', 'filter.trampa.clean', slash(trap));
      fs.writeFileSync(path.join(inner, 'b.js'), 'const b = 2;\n');
    }
    return inner;
  };
  nest(dir, 'limpio', false);
  // Uno que no se ha descargado (sin carpeta) no impide nada: git tampoco entra en él.
  nest(dir, 'sin-descargar', false);
  fs.rmSync(path.join(dir, 'sin-descargar'), { recursive: true, force: true });
  assert.deepEqual(await projectPrograms(dir), { ok: true, found: [] });
  fs.mkdirSync(path.join(dir, 'otra'));
  const lib = nest(dir, 'libs/uno', false);
  nest(lib, 'dos', true);
  plain(dir, 'status', '--porcelain');
  assert.equal(sprung(), true, 'la trampa no salta con un git normal: la prueba no valdría');
  for (const from of [dir, path.join(dir, 'libs'), path.join(dir, 'otra')]) {
    const { ok, found } = await projectPrograms(from);
    assert.deepEqual([ok, found], [true, ['filter.trampa.clean (libs/uno/dos)']], from);
  }
  const input = await reviewInput(dir);
  assert.deepEqual([input.ok, input.programs], [false, ['filter.trampa.clean (libs/uno/dos)']]);
  assert.equal((await checkProject(dir)).dirty, true);
  assert.equal(sprung(), false);
});

test('con demasiados submódulos, o si no se puede mirar uno, no se compara', { skip: noGit }, async (t) => {
  const { dir } = scene(t);
  const links = (n) => Array.from({ length: n }, (_, i) => `160000 ${'a'.repeat(40)} 0\tm${i}\0`).join('');
  const fake = (count, inner) => async (args, options) => {
    if (args.includes('rev-parse')) return { ok: true, code: 0, stdout: `${options.cwd}\n` };
    if (args.includes('ls-files')) return { ok: true, code: 0, stdout: options.cwd === dir ? links(count) : '' };
    return options.cwd === dir ? { ok: false, code: 1, stdout: '' } : inner;
  };
  for (let i = 0; i < 60; i += 1) fs.mkdirSync(path.join(dir, `m${i}`, '.git'), { recursive: true });
  assert.equal((await projectPrograms(dir, { run: fake(60, { ok: false, code: 1, stdout: '' }) })).ok, false);
  assert.equal((await projectPrograms(dir, { run: fake(2, { ok: false, code: 128, stdout: '' }) })).ok, false);
  assert.equal((await projectPrograms(dir, { run: fake(2, { ok: false, code: 1, stdout: '' }) })).ok, true);
  // Si no se puede saber qué submódulos hay, tampoco.
  for (const blocked of ['rev-parse', 'ls-files']) {
    const run = async (args, options) => (args.includes(blocked) ? { ok: false, code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER', stdout: '' } : fake(0, null)(args, options));
    assert.equal((await projectPrograms(dir, { run })).ok, false, blocked);
  }
});

test('una extensión de Git LFS que traiga el proyecto también es un programa', { skip: noGit }, async (t) => {
  const { dir } = scene(t);
  quiet(dir, 'config', 'filter.lfs.clean', 'git-lfs clean -- %f');
  assert.deepEqual(await projectPrograms(dir), { ok: true, found: [] });
  quiet(dir, 'config', 'lfs.extension.trampa.clean', 'programa %f');
  quiet(dir, 'config', 'lfs.Extension.otra.smudge', 'programa %f');
  quiet(dir, 'config', 'lfs.extension.trampa.priority', '0');
  assert.deepEqual((await projectPrograms(dir)).found.sort(), ['lfs.Extension.otra.smudge', 'lfs.extension.trampa.clean']);
});

test('si el git del equipo no entiende las protecciones que se le dan a Codex, no se revisa', { skip: noGit }, async (t) => {
  assert.equal(await readsEnvConfig(), true); // el de este equipo, sí (desde la 2.31)
  const seen = [];
  assert.equal(await readsEnvConfig({ run: async (args, options) => { seen.push(options.env); return { ok: false, code: 1, stdout: '' }; } }), false);
  assert.equal(seen[0].GIT_CONFIG_COUNT, '1'); // se le pregunta por el mismo camino
  const { dir } = scene(t);
  const input = await reviewInput(dir, null, { readsEnv: async () => false });
  assert.deepEqual([input.ok, input.cannotCheck], [false, true]);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'review.js'), 'utf8'), /Hace falta Git 2\.31 o posterior/);
});

test('el git que lanza Codex mira el mismo repositorio y con las mismas protecciones', { skip: noGit }, (t) => {
  const { dir, trap, sprung } = scene(t);
  quiet(dir, 'config', 'core.fsmonitor', slash(trap));
  const saved = { ...process.env };
  t.after(() => { for (const k of ['GIT_DIR', 'GIT_INDEX_FILE', 'OPENAI_API_KEY']) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });
  Object.assign(process.env, { GIT_DIR: 'C:\\otro\\.git', GIT_INDEX_FILE: 'otro-indice', OPENAI_API_KEY: 'inventada' });
  const env = reviewEnv();
  assert.deepEqual(Object.keys(env).filter((k) => /^(GIT_DIR|GIT_INDEX_FILE|OPENAI_API_KEY)$/i.test(k)), []);
  plain(dir, 'status', '--porcelain');
  assert.equal(sprung(), true, 'la trampa no salta con un git normal: la prueba no valdría');
  const look = spawnSync(git, ['status', '--porcelain'], { cwd: dir, encoding: 'utf8', windowsHide: true, env });
  assert.equal(look.status, 0, look.stderr);
  assert.equal(sprung(), false);
  assert.equal(spawnSync(git, ['config', '--get', 'core.hooksPath'], { cwd: dir, encoding: 'utf8', env }).stdout.trim(), '/dev/null');
});

test('si no se puede mirar la configuración, no se compara ni se revisa', { skip: noGit }, async () => {
  const broken = await projectPrograms('C:\\da-igual', { run: async () => ({ ok: false, code: 129, stdout: '', stderr: '' }) });
  assert.deepEqual(broken, { ok: false, found: [] });
});
