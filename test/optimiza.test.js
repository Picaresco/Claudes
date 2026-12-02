// «Optimiza»: cómo está el proyecto (src/main/optimize.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { checkProject, projectHead } = require('../src/main/optimize');
const { tempDir } = require('./helpers');

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=Prueba', '-c', 'user.email=prueba@example.invalid', ...args], { cwd, stdio: 'pipe' });

test('sabe si el proyecto usa git, en qué rama está y si tiene cambios sin confirmar', async (t) => {
  assert.deepEqual(await checkProject(path.join(tempDir(t), 'no-existe')), { ok: false, error: 'La carpeta de este proyecto ya no existe.' });
  assert.equal((await checkProject(null)).ok, false);
  const plain = tempDir(t);
  // Una carpeta temporal puede quedar dentro de otro repositorio; si es así, esta parte no se comprueba.
  const outside = await checkProject(plain);
  assert.equal(outside.ok, true);
  const repo = tempDir(t);
  git(repo, 'init', '-q', '-b', 'principal');
  fs.writeFileSync(path.join(repo, 'a.js'), 'x');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'inicio');
  assert.deepEqual(await checkProject(repo), { ok: true, git: true, dirty: false, branch: 'principal' });
  fs.writeFileSync(path.join(repo, 'a.js'), 'y');
  assert.deepEqual(await checkProject(repo), { ok: true, git: true, dirty: true, branch: 'principal' });
  if (!outside.git) assert.deepEqual(outside, { ok: true, git: false, dirty: false, branch: null });
});

test('para preparar una mejora: la rama y el último commit, aunque haya cambios sin confirmar', async (t) => {
  const repo = tempDir(t);
  git(repo, 'init', '-q', '-b', 'main');
  assert.equal((await projectHead(repo)).error, 'el proyecto no tiene ningún commit');
  fs.writeFileSync(path.join(repo, 'a.js'), 'x');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'inicio');
  fs.writeFileSync(path.join(repo, 'a.js'), 'sin confirmar');
  const head = await projectHead(repo);
  assert.deepEqual([head.ok, head.branch, head.sha], [true, 'main', git(repo, 'rev-parse', 'HEAD').toString().trim()]);
  git(repo, 'checkout', '-q', '--detach');
  assert.equal((await projectHead(repo)).error, 'el proyecto no está en ninguna rama');
});

const { prepState, saveState, startGit, SAVE_MESSAGE } = require('../src/main/optimize');
const { runGit } = require('../src/main/git');
const realTemp = (t) => fs.realpathSync.native(tempDir(t));

test('¿se puede preparar? lista, con cambios por guardar, sin commits, sin git o bloqueada (y por qué)', async (t) => {
  const repo = realTemp(t);
  git(repo, 'init', '-q', '-b', 'main');
  assert.match((await prepState(repo)).reason, /está vacío/); // sin commits ni archivos: nada que guardar
  fs.writeFileSync(path.join(repo, 'a.js'), 'x');
  assert.deepEqual(await prepState(repo), { state: 'save', first: true, branch: 'main', files: 1 }); // sin commits
  git(repo, 'add', '.');
  assert.match((await prepState(repo)).reason, /preparados a medias/); // un git add del usuario
  git(repo, 'commit', '-qm', 'inicio');
  assert.deepEqual(await prepState(repo), { state: 'ready', branch: 'main' });
  fs.writeFileSync(path.join(repo, 'a.js'), 'y');
  fs.writeFileSync(path.join(repo, 'b.js'), 'nuevo');
  assert.deepEqual(await prepState(repo), { state: 'save', first: false, branch: 'main', files: 2 });
  fs.mkdirSync(path.join(repo, 'sub'));
  assert.match((await prepState(path.join(repo, 'sub'))).reason, /dentro de otro proyecto de git/);
  git(repo, 'checkout', '-q', '--detach');
  assert.match((await prepState(repo)).reason, /ninguna rama/);
  git(repo, 'checkout', '-q', 'main');
  for (const mid of ['MERGE_HEAD', 'sequencer']) { // también un revert de varios commits en pausa
    fs.mkdirSync(path.join(repo, '.git', mid), { recursive: true });
    assert.match((await prepState(repo)).reason, /operación de git a medias/);
    fs.rmSync(path.join(repo, '.git', mid), { recursive: true });
  }
  // En una unidad de red, tampoco con git.
  const drive = path.parse(repo).root.slice(0, 2).toUpperCase();
  if (/^[A-Z]:$/.test(drive)) assert.match((await prepState(repo, { drives: async () => [drive] })).reason, /en la red/);
  const plain = realTemp(t);
  const outside = await prepState(plain);
  assert.ok(outside.state === 'git' || outside.state === 'blocked'); // %TEMP% puede estar dentro de otro repositorio
  assert.match((await prepState(path.join(plain, 'no-existe'))).reason, /ya no existe/);
  // Un repositorio sin carpeta de trabajo no es «sin git»: no se ofrece activarlo.
  const bare = path.join(realTemp(t), 'solo.git');
  git(path.dirname(bare), 'init', '-q', '--bare', bare);
  assert.equal((await prepState(bare)).state, 'blocked');
});

test('guardar el estado: un commit con todos los cambios, y nada si algo parece una clave', async (t) => {
  const repo = realTemp(t);
  git(repo, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'a.js'), 'x');
  fs.writeFileSync(path.join(repo, 'borrar.js'), 'x');
  fs.writeFileSync(path.join(repo, 'viejo.js'), 'renombrado sin cambiar\n');
  fs.writeFileSync(path.join(repo, 'firma.p12'), 'binario de antes');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'inicio');
  // Aunque el repositorio pida firmar los commits, el de ClaudHome no se firma (ni se queda esperando).
  git(repo, 'config', 'commit.gpgSign', 'true');
  git(repo, 'config', 'gpg.program', path.join(repo, 'no-existe.exe'));
  fs.writeFileSync(path.join(repo, 'a.js'), 'cambiado');
  fs.rmSync(path.join(repo, 'borrar.js'));
  fs.renameSync(path.join(repo, 'viejo.js'), path.join(repo, 'nuevo-nombre.js')); // un renombrado
  fs.writeFileSync(path.join(repo, 'nuevo.js'), 'nuevo');
  fs.writeFileSync(path.join(repo, 'config.js'), `const token = '${'ghp_'}${'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'}';\n`);
  const refused = await saveState(repo);
  assert.equal(refused.ok, false);
  assert.match(refused.reason, /config\.js parece llevar una clave/);
  assert.equal(git(repo, 'diff', '--cached', '--name-only').toString(), ''); // el índice del usuario, intacto
  fs.rmSync(path.join(repo, 'config.js'));
  fs.writeFileSync(path.join(repo, '.env'), 'A=1');
  assert.match((await saveState(repo)).reason, /\.env suele llevar claves/);
  fs.rmSync(path.join(repo, '.env'));
  // Un archivo con nombre de llevar claves tampoco, aunque git ya lo siga.
  fs.writeFileSync(path.join(repo, 'firma.p12'), 'otro binario');
  assert.match((await saveState(repo)).reason, /firma\.p12 suele llevar claves/);
  git(repo, 'checkout', '-q', '--', 'firma.p12');
  // Otro repositorio dentro, tampoco.
  fs.mkdirSync(path.join(repo, 'otro'));
  git(path.join(repo, 'otro'), 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'otro', 'x.js'), 'x');
  git(path.join(repo, 'otro'), 'add', '.');
  git(path.join(repo, 'otro'), 'commit', '-qm', 'otro');
  assert.match((await saveState(repo)).reason, /otro es otro repositorio de git/);
  fs.rmSync(path.join(repo, 'otro'), { recursive: true, force: true });
  // La rama que vio el usuario en la tarjeta tiene que ser la de ahora.
  assert.match((await saveState(repo, { branch: 'otra' })).reason, /ha pasado a la rama «main»/);
  const before = git(repo, 'rev-parse', 'HEAD').toString().trim();
  const logs = [];
  const saved = await saveState(repo, { branch: 'main', log: (x) => logs.push(x) });
  assert.deepEqual([saved.ok, saved.files], [true, 5], saved.reason);
  assert.equal(git(repo, 'log', '-1', '--format=%s').toString().trim(), SAVE_MESSAGE);
  assert.equal(git(repo, 'rev-parse', 'HEAD^').toString().trim(), before);
  assert.equal(git(repo, 'log', '-1', '--format=%G?').toString().trim(), 'N'); // sin firmar
  assert.equal(git(repo, 'status', '--porcelain').toString(), ''); // el índice, al día
  assert.deepEqual(git(repo, 'show', '--name-status', '--no-renames', '--format=', 'HEAD').toString().trim().split(/\r?\n/).sort(),
    ['A\tnuevo-nombre.js', 'A\tnuevo.js', 'D\tborrar.js', 'D\tviejo.js', 'M\ta.js']);
  assert.match(logs[0], /estado guardado en «main»/);
  assert.deepEqual(await saveState(repo), { ok: true, sha: null, files: 0 }); // nada que guardar
});

test('guardar el estado del primer commit, y nada si la rama se ha movido mientras', async (t) => {
  const repo = realTemp(t);
  git(repo, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'a.js'), 'x');
  fs.mkdirSync(path.join(repo, 'node_modules'));
  fs.writeFileSync(path.join(repo, 'node_modules', 'm.js'), 'x');
  assert.match((await saveState(repo)).reason, /node_modules\/m\.js suele llevar claves o no debe guardarse/);
  fs.rmSync(path.join(repo, 'node_modules'), { recursive: true });
  const saved = await saveState(repo);
  assert.deepEqual([saved.ok, saved.files], [true, 1], saved.reason);
  assert.equal(git(repo, 'rev-parse', 'HEAD').toString().trim(), saved.sha);
  assert.equal(git(repo, 'status', '--porcelain').toString(), '');
  // Si alguien hace un commit justo antes de mover la rama, no se guarda nada (update-ref lo ve).
  fs.writeFileSync(path.join(repo, 'a.js'), 'y');
  const { runGit: real } = require('../src/main/git');
  const gitModule = require('../src/main/git');
  const original = gitModule.runGit;
  t.after(() => { gitModule.runGit = original; });
  let raced = false;
  gitModule.runGit = async (args, options) => {
    if (args[0] === 'update-ref' && !raced) { raced = true; git(repo, 'commit', '-qam', 'a la vez'); }
    return real(args, options);
  };
  delete require.cache[require.resolve('../src/main/optimize')];
  const fresh = require('../src/main/optimize');
  const lost = await fresh.saveState(repo);
  gitModule.runGit = original;
  delete require.cache[require.resolve('../src/main/optimize')];
  assert.equal(raced, true);
  assert.equal(lost.ok, false);
  assert.match(lost.reason, /ha cambiado mientras se guardaba/);
  assert.equal(git(repo, 'log', '-1', '--format=%s').toString().trim(), 'a la vez');
});

test('activar git: con su foto y el mensaje de Optimiza; en carpetas no aptas, no', async (t) => {
  const dir = realTemp(t);
  fs.writeFileSync(path.join(dir, 'a.js'), 'x');
  let asked = null;
  const made = await startGit(dir, { ensure: async (folder, options) => { asked = options; return { state: 'created', files: 1, excluded: [] }; } });
  assert.deepEqual([made.ok, asked.message, asked.label], [true, SAVE_MESSAGE, 'Optimiza']);
  assert.ok(asked.git); // el git de la app, el mismo que en lo demás
  assert.deepEqual(await startGit(dir, { ensure: async () => ({ state: 'skipped', reason: 'es una carpeta de red' }) }), { ok: false, reason: 'es una carpeta de red' });
  assert.ok((await runGit(['--version'])).ok);
});
