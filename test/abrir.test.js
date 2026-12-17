// Abrir archivos desde la app (src/main/open-file.js): en Windows, «abrir» un .bat, un .js o un
// acceso directo lo ejecuta, y la ruta puede salir de la terminal, del mapa o del proyecto.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { openAction, revealTarget } = require('../src/main/open-file');
const { tempDir } = require('./helpers');

const windows = process.platform === 'win32';
function file(dir, name) {
  const full = path.join(dir, name);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, 'x');
  return full;
}

test('se abren los documentos, las imágenes, las páginas y el texto', (t) => {
  const dir = tempDir(t);
  for (const name of ['a.pdf', 'b.DOCX', 'c.xlsx', 'd.png', 'e.svg', 'f.html', 'g.md', 'h.json', 'i.mp4', 'j.ts', 'k.css', 'l.log', 'm.zip', 'con espacios y ñ.txt', 'v1.2.final.pdf']) {
    assert.equal(openAction(file(dir, name)), 'open', name);
  }
  assert.equal(openAction(dir), 'open'); // una carpeta
});

test('lo que se podría ejecutar, lo desconocido y lo que no tiene extensión solo se enseña en su carpeta', (t) => {
  const dir = tempDir(t);
  for (const name of ['a.bat', 'b.CMD', 'c.exe', 'd.js', 'e.jse', 'f.vbs', 'g.ps1', 'h.lnk', 'i.url', 'j.hta', 'k.msi', 'l.scr', 'm.reg', 'n.jar', 'o.py', 'p.sh',
    'q.docm', 'r.xlsm', 'q.doc', 'r.XLS', 's.ppt', 't.odt', 'u.ods', 'v.odp', 's.chm', 't.iso', 'u.library-ms', 'v.settingcontent-ms', 'w.appref-ms', 'x.wsf', 'y.com', 'z.sln', 'informe.pdf.exe', 'raro.zzz', 'Makefile', '.env', '.html']) {
    assert.equal(openAction(file(dir, name)), 'show', name);
  }
  fs.mkdirSync(path.join(dir, 'Panel.{21EC2020-3AEA-1069-A2DD-08002B30309D}'));
  assert.equal(openAction(path.join(dir, 'Panel.{21EC2020-3AEA-1069-A2DD-08002B30309D}')), 'show'); // carpeta que Windows abre como otra cosa
});

test('lo que no existe, lo que no es una ruta completa y los nombres con trampa no se abren', (t) => {
  const dir = tempDir(t);
  file(dir, 'a.txt');
  for (const target of [path.join(dir, 'no-existe.txt'), 'a.txt', path.relative(process.cwd(), path.join(__dirname, '..', 'README.md')), '', null, 5, path.join(dir, 'a.txt\0.exe'), 'file:///C:/Windows/System32/calc.exe', 'shell:startup', 'ms-settings:']) {
    assert.equal(openAction(target), null, String(target));
  }
});

test('los nombres que Windows entiende de otra manera no cuelan', { skip: !windows }, (t) => {
  const dir = tempDir(t);
  file(dir, 'a.bat');
  // Windows quita los puntos y espacios del final y, tras «:», hay otro contenido dentro del archivo.
  for (const name of ['a.bat.', 'a.bat ', 'a.bat. .', 'a.bat::$DATA']) assert.notEqual(openAction(path.join(dir, name)), 'open', name);
  fs.writeFileSync(path.join(dir, 'a.bat:oculto.txt'), 'x');
  assert.equal(openAction(path.join(dir, 'a.bat:oculto.txt')), null);
});

test('un enlace se juzga también por el archivo al que lleva', (t) => {
  const dir = tempDir(t);
  const real = file(dir, 'malo.bat');
  const link = path.join(dir, 'foto.png');
  try { fs.symlinkSync(real, link, 'file'); } catch { t.skip('este equipo no deja crear enlaces'); return; }
  assert.equal(openAction(link), 'show');
});

test('una pieza del mapa se enseña en el Explorador; nunca se abre y nunca fuera del proyecto', (t) => {
  const base = tempDir(t);
  const root = path.join(base, 'proyecto');
  const bat = file(root, 'scripts/preparar.bat');
  file(base, 'proyecto-otro/secreto.txt');
  file(base, 'fuera.txt');
  assert.equal(revealTarget(root, 'scripts/preparar.bat'), bat);
  assert.equal(revealTarget(root, ' scripts/preparar.bat '), bat);
  // «x.bat/y» no existe, y su «carpeta» es el .bat: se enseña (seleccionado), no se abre.
  assert.equal(revealTarget(root, 'scripts/preparar.bat/x'), bat);
  assert.equal(revealTarget(root, 'scripts/ya-no-esta.js'), path.join(root, 'scripts'));
  assert.equal(revealTarget(root, 'nunca/hubo/nada.js'), null);
  for (const rel of ['../fuera.txt', '../proyecto-otro/secreto.txt', '../proyecto-otro/nada.txt', '..', path.join(base, 'fuera.txt'), '\\\\servidor\\recurso\\x.txt', '//servidor/recurso/x.txt', '', '  ', null, 7]) {
    assert.equal(revealTarget(root, rel), null, String(rel));
  }
  assert.equal(revealTarget(null, 'a.js'), null);
  assert.equal(revealTarget(root, '.'), root);
});

test('los canales de la interfaz usan esas reglas y no abren nada por su cuenta', () => {
  // ipc.js y los canales de cada área (*-ipc.js).
  const dir = path.join(__dirname, '..', 'src', 'main');
  const ipc = fs.readdirSync(dir).filter((f) => /(^|-)ipc\.js$/.test(f)).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
  const opens = ipc.split('\n').filter((line) => /shell\.openPath\(/.test(line)).map((line) => line.trim());
  // Solo la carpeta de registros de la app y lo que openAction permite.
  assert.deepEqual(opens.filter((line) => !/logsDir\(\)/.test(line)), ["if (how === 'open') shell.openPath(target);"]);
});
