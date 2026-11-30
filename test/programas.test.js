// Cómo encuentra la app Claude Code y Codex: lo que daría where.exe (la carpeta de trabajo de la
// app y después el PATH, con las extensiones de PATHEXT), con los .exe antes que los .cmd y .bat.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { tempDir } = require('./helpers');

const windows = { skip: process.platform !== 'win32' && 'solo en Windows' };
const system = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
const EXTENSIONS = '.COM;.EXE;.BAT;.CMD';

// Las carpetas de la prueba y una función que pone un PATH, un PATHEXT y una carpeta de trabajo.
function setup(t) {
  const before = { cwd: process.cwd(), PATH: process.env.PATH, PATHEXT: process.env.PATHEXT, USERPROFILE: process.env.USERPROFILE };
  // Antes que tempDir: la carpeta no se puede borrar mientras sea la de trabajo.
  t.after(() => {
    process.chdir(before.cwd);
    for (const name of ['PATH', 'PATHEXT', 'USERPROFILE']) {
      if (before[name] === undefined) delete process.env[name]; else process.env[name] = before[name];
    }
  });
  const base = fs.realpathSync.native(tempDir(t));
  const dir = (name, ...files) => {
    const full = path.join(base, name);
    fs.mkdirSync(full, { recursive: true });
    for (const file of files) fs.writeFileSync(path.join(full, file), '');
    return full;
  };
  const empty = dir('vacia');
  const use = ({ dirs = [], ext = EXTENSIONS, cwd = empty, home = empty }) => {
    process.env.PATH = [...dirs, system].join(';'); // con System32, donde está where.exe
    if (ext === null) delete process.env.PATHEXT; else process.env.PATHEXT = ext;
    process.env.USERPROFILE = home;
    process.chdir(cwd);
  };
  return { base, dir, use };
}

// Lo que encuentra la app, sin lo que recordase de antes.
function claude() {
  const file = require.resolve('../src/main/sessions');
  delete require.cache[file];
  return require(file).findClaude();
}

test('Claude Code: primero un .exe de cualquier carpeta; si no hay, el primer .cmd o .bat', windows, (t) => {
  const { dir, use } = setup(t);
  const npm = dir('npm', 'claude', 'claude.cmd', 'claude.ps1');
  const native = dir('nativo', 'claude.exe');
  const both = dir('los dos', 'claude.cmd', 'claude.bat');
  use({ dirs: [npm, native] });
  assert.equal(claude(), path.join(native, 'claude.exe'));
  use({ dirs: [npm] });
  assert.equal(claude(), path.join(npm, 'claude.cmd'));
  use({ dirs: [both, npm] });
  assert.equal(claude(), path.join(both, 'claude.bat')); // en la misma carpeta, por orden alfabético
  use({ dirs: [npm, both] });
  assert.equal(claude(), path.join(npm, 'claude.cmd'));
  use({});
  assert.equal(claude(), null);
});

test('el claude.exe de ~\\.local\\bin vale aunque no esté en el PATH, y gana a un .cmd', windows, (t) => {
  const { dir, use } = setup(t);
  const home = dir('usuario');
  const local = dir('usuario/.local/bin', 'claude.exe');
  const npm = dir('npm', 'claude.cmd');
  const native = dir('nativo', 'claude.exe');
  use({ home });
  assert.equal(claude(), path.join(local, 'claude.exe'));
  use({ dirs: [npm], home });
  assert.equal(claude(), path.join(local, 'claude.exe'));
  use({ dirs: [native], home });
  assert.equal(claude(), path.join(native, 'claude.exe'));
});

test('se mira como where.exe: carpeta de trabajo, rutas relativas, PATHEXT y entradas raras', windows, (t) => {
  const { base, dir, use } = setup(t);
  const here = dir('aqui', 'claude.cmd');
  const native = dir('nativo', 'claude.exe');
  const npm = dir('npm', 'claude.cmd');
  const folder = dir('carpeta');
  fs.mkdirSync(path.join(folder, 'claude.exe')); // una carpeta no es un programa
  const cases = [
    [{ cwd: here }, path.join(here, 'claude.cmd')],
    [{ cwd: here, dirs: [npm] }, path.join(here, 'claude.cmd')],
    [{ cwd: here, dirs: [native] }, path.join(native, 'claude.exe')],
    [{ dirs: ['..\\nativo'] }, path.join(native, 'claude.exe')],
    [{ dirs: [`${native}\\`] }, path.join(native, 'claude.exe')],
    [{ dirs: ['', '', native, ''] }, path.join(native, 'claude.exe')],
    // Con espacios o puntos al final (un PATH escrito a mano): Windows no los cuenta.
    ...[`${native} `, `${native}\\  `, `${native}.`, `${native}. .`, '..\\nativo ', `${npm}\\..\\nativo`, `${native}\\.`]
      .map((entry) => [{ dirs: [entry] }, path.join(native, 'claude.exe')]),
    [{ cwd: native, dirs: ['..'] }, path.join(native, 'claude.exe')],
    [{ dirs: [`"${native}"`] }, null], // where.exe no entiende las comillas
    [{ dirs: [` ${native}`] }, null],
    [{ dirs: ['%RAIZ_DE_PRUEBA%\\nativo'] }, null],
    [{ dirs: [folder] }, null],
    [{ dirs: [folder, native] }, path.join(native, 'claude.exe')],
    [{ dirs: [native, npm], ext: '.CMD' }, path.join(npm, 'claude.cmd')],
    [{ dirs: [npm, native], ext: '.exe;.cmd' }, path.join(native, 'claude.exe')],
    [{ dirs: [native], ext: null }, null],
  ];
  process.env.RAIZ_DE_PRUEBA = base;
  t.after(() => { delete process.env.RAIZ_DE_PRUEBA; });
  for (const [where, wanted] of cases) {
    use(where);
    assert.equal(claude(), wanted, JSON.stringify(where));
    // Y es lo que sale de aplicar el mismo criterio a lo que dice where.exe (que escribe mal las
    // rutas con tildes: si la carpeta temporal las tiene, no se puede comparar).
    if (!/^[\x20-\x7e]+$/.test(base)) continue;
    let listed = [];
    try { listed = execFileSync('where.exe', ['claude'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split(/\r?\n/).filter(Boolean); } catch { /* no hay ninguno */ }
    assert.equal(listed.find((f) => /\.exe$/i.test(f)) || listed.find((f) => /\.(cmd|bat)$/i.test(f)) || null, wanted, `where.exe: ${JSON.stringify(where)}`);
  }
});

test('Codex se busca cada vez que se comprueba: puede haberse instalado o quitado', windows, async (t) => {
  const { dir, use } = setup(t);
  const { detect } = require('../src/main/codex');
  const bin = dir('codex');
  use({ dirs: [bin] });
  assert.equal((await detect()).installed, false);
  fs.writeFileSync(path.join(bin, 'codex.cmd'), '@exit /b 1\r\n');
  assert.deepEqual([(await detect()).installed, (await detect()).loggedIn], [true, false]);
  fs.unlinkSync(path.join(bin, 'codex.cmd'));
  assert.equal((await detect()).installed, false);
});

test('una ruta con tildes y eñes se encuentra igual', windows, (t) => {
  const { dir, use } = setup(t);
  const bin = dir('José Muñoz', 'claude.cmd');
  use({ dirs: [bin] });
  assert.equal(claude(), path.join(bin, 'claude.cmd'));
});
