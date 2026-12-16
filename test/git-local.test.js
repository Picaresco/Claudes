// SuperPowers con Codex (src/main/git-init.js): si la carpeta no tiene git, uno local con una foto
// de partida para que Codex pueda revisar; nunca en carpetas generales, de red o con otro repo dentro.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { tempDir } = require('./helpers');
const { findGit } = require('../src/main/git');
const { runGit } = require('../src/main/git');
const { ensureRepo, unsuitable, inside, literal, leftOut, MARK } = require('../src/main/git-init');

const git = findGit();
const noGit = git ? false : 'git no está instalado';
// Las claves de prueba se montan al ejecutar: así este archivo no dispara el aviso de claves.
const fakeKey = () => `sk-ant-${'Ab3'.repeat(12)}`;
const run = (cwd, ...args) => execFileSync(git, args, { cwd, encoding: 'utf8', windowsHide: true }).trim();

// Un proyecto de prueba fuera de las carpetas generales (env y home de mentira).
function project(t, files) {
  const base = tempDir(t);
  const dir = path.join(base, 'web');
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  fs.mkdirSync(dir, { recursive: true });
  const opts = { env: {}, home: path.join(base, 'casa'), drives: async () => [] };
  return { base, dir, opts };
}

test('no en la raíz de un disco, la carpeta del usuario, las generales, el sistema, OneDrive ni la red', () => {
  const home = path.resolve('/Usuarios/ana');
  const env = { OneDrive: path.join(home, 'OneDrive - Clinica'), SystemRoot: path.resolve('/Windows'), ProgramFiles: path.resolve('/Program Files'), LOCALAPPDATA: path.join(home, 'AppData', 'Local') };
  const why = (dir) => unsuitable(path.resolve(dir), env, home);
  assert.match(why('/'), /raíz/);
  assert.match(why(home), /usuario/);
  assert.match(why(path.join(home, 'Documents')), /general/);
  assert.match(why(path.join(home, 'Escritorio')), /general/);
  assert.match(why(path.join(home, 'OneDrive - Clinica', 'web')), /OneDrive/);
  assert.match(why(path.join(home, 'AppData', 'Local', 'Temp', 'x')), /sistema/);
  assert.match(why(path.resolve('/Program Files/App')), /sistema/);
  assert.match(unsuitable('\\\\servidor\\proyectos\\web', env, home), /red/);
  assert.equal(why(path.join(home, 'Documents', 'web')), null); // un proyecto dentro de Documentos, sí
  assert.equal(why(path.join(home, 'proyectos', 'web')), null);
  assert.equal(inside(path.join(home, 'OneDriveX'), path.join(home, 'OneDrive')), false); // por componentes, no por texto
});

test('un nombre de archivo raro se deja fuera tal cual (sin comodines)', () => {
  assert.equal(literal('conf/clave [1].json'), '/conf/clave\\ \\[1\\].json');
  assert.equal(literal('#notas!.txt'), '/\\#notas\\!.txt');
});

test('crea el git con la foto de partida: sin lo pesado, sin claves y sin tocar el proyecto', { skip: noGit }, async (t) => {
  const { base, dir, opts } = project(t, {
    'index.js': 'console.log(1);\n',
    'src/calc.js': 'module.exports = (a, b) => a + b;\n',
    'node_modules/x/index.js': 'module.exports = 1;\n',
    '.env': 'CLAVE=1\n',
    'config.js': `module.exports = { key: "${fakeKey()}" };\n`,
  });
  // Un GIT_DIR heredado no puede mandar git a otra parte.
  const elsewhere = path.join(base, 'otro');
  fs.mkdirSync(elsewhere);
  const saved = process.env.GIT_DIR;
  process.env.GIT_DIR = elsewhere;
  t.after(() => { if (saved === undefined) delete process.env.GIT_DIR; else process.env.GIT_DIR = saved; });
  const result = await ensureRepo(dir, opts);
  delete process.env.GIT_DIR;
  assert.equal(result.state, 'created');
  assert.equal(result.files, 2);
  assert.deepEqual(result.excluded, ['config.js']);
  assert.deepEqual(fs.readdirSync(elsewhere), []);
  assert.deepEqual(run(dir, 'ls-files').split('\n').sort(), ['index.js', 'src/calc.js']);
  assert.equal(run(dir, 'log', '-1', '--format=%an <%ae>'), 'ClaudHome <claudhome@localhost>');
  assert.equal(run(dir, 'rev-list', '--count', 'HEAD'), '1');
  assert.equal(run(dir, 'remote'), ''); // sin remoto: nada sale del equipo
  assert.equal(fs.existsSync(path.join(dir, '.gitignore')), false); // las exclusiones van en .git/info/exclude
  assert.equal(fs.existsSync(path.join(dir, '.git', MARK)), true);
  assert.equal(run(dir, 'status', '--porcelain'), ''); // lo de fuera no aparece como cambio
  // Un cambio de Claude sí aparece: es lo que revisará Codex.
  fs.appendFileSync(path.join(dir, 'src', 'calc.js'), '// cambio\n');
  assert.equal(run(dir, 'status', '--porcelain'), 'M src/calc.js');
  // La segunda vez ya es un repositorio.
  assert.equal((await ensureRepo(dir, opts)).state, 'exists');
});

test('una carpeta vacía también tiene su punto de partida', { skip: noGit }, async (t) => {
  const { dir, opts } = project(t, {});
  const result = await ensureRepo(dir, opts);
  assert.equal(result.state, 'created');
  assert.equal(run(dir, 'rev-list', '--count', 'HEAD'), '1');
});

test('con otro repositorio dentro o demasiado grande no se crea, y no queda nada a medias', { skip: noGit }, async (t) => {
  const nested = project(t, { 'a.js': '1\n', 'lib/b.js': '2\n' });
  run(path.join(nested.dir, 'lib'), 'init', '-q');
  const one = await ensureRepo(nested.dir, nested.opts);
  assert.equal(one.state, 'skipped');
  assert.match(one.reason, /otro repositorio git \(lib\)/);
  assert.equal(fs.existsSync(path.join(nested.dir, '.git')), false);

  const big = project(t, { 'a.js': '1\n', 'b.js': '2\n', 'c.js': '3\n' });
  const two = await ensureRepo(big.dir, { ...big.opts, maxFiles: 2 });
  assert.equal(two.state, 'skipped');
  assert.match(two.reason, /demasiados archivos/);
  assert.equal(fs.existsSync(path.join(big.dir, '.git')), false);
});

test('ni en la carpeta del usuario ni en una unidad de red', { skip: noGit }, async (t) => {
  const { dir, opts } = project(t, { 'a.js': '1\n' });
  const home = await ensureRepo(dir, { ...opts, home: dir });
  assert.equal(home.state, 'skipped');
  assert.equal(fs.existsSync(path.join(dir, '.git')), false);
  if (process.platform === 'win32') {
    const drive = path.parse(dir).root.slice(0, 2).toUpperCase();
    const net = await ensureRepo(dir, { ...opts, drives: async () => [drive] });
    assert.equal(net.state, 'skipped');
    assert.match(net.reason, /unidad de red/);
  }
});

const committed = (dir) => run(dir, 'ls-tree', '-r', '--name-only', 'HEAD').split('\n').filter(Boolean).sort();

test('lo que se deja fuera se reconoce por su nombre, esté donde esté', () => {
  for (const rel of ['.env', 'api/.env.local', '.ENV', 'certs/clave.pem', 'web/node_modules/x/a.js', '.ssh/config', 'config/credentials-prod.json', 'salida.log', 'app/dist/a.js']) assert.equal(leftOut(rel), true, rel);
  for (const rel of ['src/env.js', 'environment.ts', 'docs/pem.md', 'distribucion.md', 'src/build.js', 'credentials.js', 'logs.txt']) assert.equal(leftOut(rel), false, rel);
});

test('un «!» en .gitignore no mete en la foto ni el .env ni los archivos con claves', { skip: noGit }, async (t) => {
  const { dir, opts } = project(t, {
    '.gitignore': '*\n!*/\n!.gitignore\n!*.js\n!.env\n!*.pem\n',
    'app.js': 'console.log(1);\n',
    'src/b.js': 'console.log(2);\n',
    'config.js': `module.exports = "${fakeKey()}";\n`,
    '.env': 'VALOR=inventado\n',
    'certs/clave.pem': 'inventado\n',
  });
  const result = await ensureRepo(dir, opts);
  assert.equal(result.state, 'created');
  assert.deepEqual(result.excluded, ['config.js']);
  assert.deepEqual(committed(dir), ['.gitignore', 'app.js', 'src/b.js']);
  assert.equal(result.files, 3);
});

test('un texto enorme se queda fuera porque no se revisa; un binario grande sí entra', { skip: noGit }, async (t) => {
  const { dir, opts } = project(t, {
    'app.js': 'console.log(1);\n',
    'datos.json': `{"k":"${fakeKey()}","relleno":"${'x'.repeat(2200000)}"}\n`,
  });
  fs.writeFileSync(path.join(dir, 'foto.bin'), Buffer.alloc(2200000, 0));
  const result = await ensureRepo(dir, opts);
  assert.equal(result.state, 'created');
  assert.deepEqual(result.unchecked, ['datos.json']);
  assert.deepEqual(committed(dir), ['app.js', 'foto.bin']);
  assert.equal(run(dir, 'status', '--porcelain'), ''); // no sale como nuevo: si saliera, Codex no podría revisar
});

test('si un archivo cambia entre que se revisa y se guarda, no queda ninguna clave en la foto', { skip: noGit }, async (t) => {
  const { dir, opts } = project(t, { 'app.js': 'console.log(1);\n', 'config.js': 'module.exports = {};\n' });
  // Justo antes de preparar los archivos, un editor guarda una clave en uno ya revisado.
  const git2 = (args, options) => {
    if (args.includes('add')) fs.writeFileSync(path.join(dir, 'config.js'), `module.exports = "${fakeKey()}";\n`);
    return runGit(args, options);
  };
  const result = await ensureRepo(dir, { ...opts, run: git2 });
  assert.equal(result.state, 'failed');
  assert.match(result.reason, /ha cambiado/);
  assert.equal(fs.existsSync(path.join(dir, '.git')), false); // no queda nada, tampoco dentro de .git
});

test('lo grande también se mira ya preparado: un binario que se cambia por un texto enorme no entra', { skip: noGit }, async (t) => {
  for (const text of [`${fakeKey()}\n${'x'.repeat(2200000)}`, 'y'.repeat(2200000)]) {
    const { dir, opts } = project(t, { 'app.js': 'console.log(1);\n' });
    fs.writeFileSync(path.join(dir, 'datos.bin'), Buffer.alloc(2200000, 0)); // al revisarlo, un binario
    const git2 = (args, options) => {
      if (args.includes('add')) fs.writeFileSync(path.join(dir, 'datos.bin'), text);
      return runGit(args, options);
    };
    const result = await ensureRepo(dir, { ...opts, run: git2 });
    assert.equal(result.state, 'failed');
    assert.match(result.reason, /datos\.bin ha cambiado/);
    assert.equal(fs.existsSync(path.join(dir, '.git')), false);
  }
});

test('si mientras tanto alguien hace un commit, ni se pisa ni se borra', { skip: noGit }, async (t) => {
  for (const moment of ['commit-tree', 'update-ref', 'write-tree']) {
    const { dir, opts } = project(t, { 'app.js': 'console.log(1);\n' });
    let mine = '';
    const git2 = async (args, options) => {
      if (args.includes(moment) && !mine) {
        run(dir, '-c', 'user.name=Ana', '-c', 'user.email=ana@localhost', 'commit', '-q', '--allow-empty', '-m', 'mío');
        mine = run(dir, 'rev-parse', 'HEAD');
      }
      // En un caso, además, la foto falla por otra cosa: tampoco se borra.
      return moment === 'write-tree' && args.includes('write-tree') ? { ok: false, code: 1, stdout: '', stderr: 'fallo inventado' } : runGit(args, options);
    };
    const result = await ensureRepo(dir, { ...opts, run: git2 });
    assert.equal(result.state, 'exists', moment);
    assert.equal(run(dir, 'rev-parse', 'HEAD'), mine, moment);
    assert.equal(run(dir, 'log', '--format=%s'), 'mío');
  }
});

test('si se prepara algo que no se había elegido, no se hace la foto', { skip: noGit }, async (t) => {
  const { dir, opts } = project(t, { 'app.js': 'console.log(1);\n', '.env': 'VALOR=inventado\n' });
  const git2 = async (args, options) => {
    const result = await runGit(args, options);
    if (args.includes('add')) await runGit(['add', '-f', '.env'], { cwd: dir });
    return result;
  };
  const result = await ensureRepo(dir, { ...opts, run: git2 });
  assert.equal(result.state, 'failed');
  assert.equal(fs.existsSync(path.join(dir, '.git')), false);
});

test('los nombres raros entran tal cual (comodines, espacios, tildes y los que empiezan por «:» o «!»)', { skip: noGit }, async (t) => {
  const names = ['a [1].js', 'ñandú é.js', '!importante.js', '#nota.js', '-rf.js', 'sub dir/x.js'];
  const { dir, opts } = project(t, Object.fromEntries(names.map((n) => [n, '1;\n'])));
  const result = await ensureRepo(dir, opts);
  assert.equal(result.state, 'created');
  assert.equal(result.files, names.length);
  assert.equal(run(dir, 'ls-files', '-z').split('\0').filter(Boolean).length, names.length);
});

test('un nombre con comodines no arrastra a otro archivo que se ha dejado fuera', { skip: noGit }, async (t) => {
  // Como comodín, «a [1].js» también nombraría a «a 1.js», que lleva una clave y que el «!» vuelve a incluir.
  const { dir, opts } = project(t, { '.gitignore': '!*.js\n', 'a [1].js': '1;\n', 'a 1.js': `module.exports = "${fakeKey()}";\n` });
  const result = await ensureRepo(dir, opts);
  assert.equal(result.state, 'created');
  assert.deepEqual(result.excluded, ['a 1.js']);
  assert.deepEqual(committed(dir), ['.gitignore', 'a [1].js']);
});

test('muchos archivos: se revisan y guardan todos', { skip: noGit }, async (t) => {
  const { dir, opts } = project(t, Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`src/m${i}.js`, `module.exports = ${i}; // ${'y'.repeat(i * 10)}\n`])));
  const result = await ensureRepo(dir, opts);
  assert.deepEqual([result.state, result.files], ['created', 400]);
  assert.equal(committed(dir).length, 400);
});

// Las carpetas llamadas dist, build o coverage se dejan fuera porque suelen ser resultados generados,
// pero a veces son código (scripts/build/…): Codex no revisará lo que cambie en ellas, así que se dice.
test('las carpetas que se quedan fuera por su nombre se dicen, salvo las que el proyecto ya ignora', { skip: noGit }, async (t) => {
  const { dir, opts } = project(t, {
    'index.js': 'console.log(1);\n',
    'scripts/build/empaquetar.js': 'module.exports = 1;\n',
    'dist/app.js': 'var a = 1;\n',
    'coverage/lcov.info': 'TN:\n',
    'salida/build/x.js': 'var b = 2;\n',
    'node_modules/x/index.js': 'module.exports = 1;\n',
    '.venv/lib/a.py': 'a = 1\n',
    '.gitignore': 'coverage/\nsalida/\n',
  });
  const logs = [];
  const result = await ensureRepo(dir, { ...opts, log: (text) => logs.push(text) });
  assert.equal(result.state, 'created');
  assert.deepEqual(result.left, ['dist', 'scripts/build']); // ni coverage ni salida (del proyecto), ni node_modules ni .venv (dependencias)
  assert.deepEqual(run(dir, 'ls-files').split('\n').sort(), ['.gitignore', 'index.js']);
  assert.match(logs.join('\n'), /2 carpetas fuera por su nombre \(dist, scripts\/build\)/);
  // Sin ninguna, no se dice nada.
  const plain = project(t, { 'index.js': 'console.log(1);\n', 'node_modules/x/index.js': 'module.exports = 1;\n' });
  assert.deepEqual((await ensureRepo(plain.dir, plain.opts)).left, []);
});

test('el aviso de las carpetas que se quedan fuera, con palabras sencillas', () => {
  const { describeLeft } = require('../src/main/git-init');
  assert.equal(describeLeft([]), '');
  assert.equal(describeLeft(undefined), '');
  assert.equal(describeLeft(['scripts/build']), 'La carpeta «scripts/build» se ha quedado fuera porque por su nombre parece de resultados generados: Codex no revisará lo que cambie en ella.');
  assert.equal(describeLeft(['dist', 'scripts/build']), 'Las carpetas «dist» y «scripts/build» se han quedado fuera porque por su nombre parecen de resultados generados: Codex no revisará lo que cambie en ellas.');
  assert.equal(describeLeft(['a/build', 'b/build', 'c/dist', 'd/dist', 'e/coverage']), 'Las carpetas «a/build», «b/build», «c/dist» y 2 más se han quedado fuera porque por su nombre parecen de resultados generados: Codex no revisará lo que cambie en ellas.');
  const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'main.js'), 'utf8');
  assert.match(main, /left: describeLeft\(git\.left\)/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'ui', 'sessions.js'), 'utf8'), /git\.left \? ` \$\{git\.left\}` : ''/);
});

// El aviso de arriba sale al crear el git. Después, cuando Claude cambia algo en una de esas carpetas,
// Codex tampoco lo revisa: se reconoce el caso para volver a decirlo.
test('se sabe si un archivo está en una carpeta que quedó fuera de la foto por su nombre', { skip: noGit }, async (t) => {
  const { outsidePhoto } = require('../src/main/git-init');
  const { dir, opts } = project(t, {
    'index.js': 'console.log(1);\n',
    'src/calc.js': 'module.exports = 1;\n',
    'scripts/build/empaquetar.js': 'module.exports = 1;\n',
    'dist/app.js': 'var a = 1;\n',
    'coverage/lcov.info': 'TN:\n',
    'node_modules/x/index.js': 'module.exports = 1;\n',
    '.gitignore': 'coverage/\n',
  });
  assert.equal((await ensureRepo(dir, opts)).state, 'created');
  const at = (rel) => outsidePhoto(path.join(dir, rel));
  const real = fs.realpathSync.native(dir);
  assert.deepEqual(await at('scripts/build/empaquetar.js'), { root: real, folder: 'scripts/build' });
  assert.deepEqual(await at('dist/js/nuevo.js'), { root: real, folder: 'dist' }); // uno que Claude acaba de crear, más adentro
  assert.equal(await at('src/calc.js'), null); // dentro de la foto
  assert.equal(await at('index.js'), null);
  assert.equal(await at('coverage/lcov.info'), null); // lo ignora el propio proyecto: no es cosa de la foto
  assert.equal(await at('node_modules/x/index.js'), null); // dependencias: nunca se revisan, no se nombran
  assert.equal(await outsidePhoto('scripts/build/empaquetar.js'), null); // sin ruta completa no se sabe de dónde es
  assert.equal(await outsidePhoto(null), null);
  // Lo que alguien ha metido después en git ya se revisa: no se avisa.
  run(dir, 'add', '-f', 'dist/app.js');
  assert.equal(await at('dist/app.js'), null);
  // Un proyecto con su propio git (no lo creó ClaudHome): sus carpetas son cosa suya.
  const own = project(t, { 'index.js': 'console.log(1);\n', 'build/x.js': 'var b = 2;\n' });
  run(own.dir, 'init', '-q');
  assert.equal(await outsidePhoto(path.join(own.dir, 'build', 'x.js')), null);
});

test('al editar Claude en una carpeta que quedó fuera, se avisa a la ventana una vez por pestaña y carpeta', () => {
  const read = (rel) => fs.readFileSync(path.join(__dirname, '..', 'src', rel), 'utf8');
  const main = read('main/main.js');
  assert.match(main, /if \(told\.has\(out\.folder\)\) return;\s+told\.add\(out\.folder\);/);
  assert.match(main, /send\('git:left', tabId, \{ folder: out\.folder \}\)/);
  // Que cada edición pase por tellLeftOut lo prueba avisos-reparto.test.js.
  assert.match(read('preload/preload.js'), /onGitLeft: on\('git:left'\)/);
  assert.match(read('renderer/renderer.js'), /api\.onGitLeft\(/);
});
