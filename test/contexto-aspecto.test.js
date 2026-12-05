// El panel «Contexto»: la hoja de cada elemento, lo que dice debajo de su nombre y las hojas de la
// carpeta (src/renderer/ui/context-look.js). Es un módulo ESM: se carga con import().
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'src', 'renderer', 'ui', 'context-look.js')));
const file = (name, kind, extra = {}) => ({ name, kind, exists: true, isDir: false, files: 0, ...extra });
const folder = (files, many = false) => ({ name: 'Plantillas', kind: 'carpeta', exists: true, isDir: true, files, many });
const web = { name: 'Guía', kind: 'web', exists: true, isLink: true, host: 'ejemplo.org' };
const lost = { name: 'borrado.pdf', kind: 'archivo', exists: false, isDir: false, files: 0 };
const ON = { enabled: true };
const OFF = { enabled: false };

test('cada tipo tiene su hoja, con su extensión', async () => {
  const { leafOf } = await load();
  assert.deepEqual(leafOf(file('Manual.pdf', 'PDF')), { type: 'PDF', label: 'PDF' });
  assert.deepEqual(leafOf(file('Normas.docx', 'Word')), { type: 'Word', label: 'DOC' });
  assert.deepEqual(leafOf(file('foto.jpeg', 'imagen')), { type: 'imagen', label: 'JPG' });
  assert.deepEqual(leafOf(file('notas.md', 'texto')), { type: 'texto', label: 'MD' });
  assert.deepEqual(leafOf(file('cuentas.xlsx', 'Excel')), { type: 'Excel', label: 'XLSX' });
  assert.deepEqual(leafOf(file('charla.pptx', 'PowerPoint')), { type: 'PowerPoint', label: 'PPTX' });
  assert.deepEqual(leafOf(file('plano.dwg', 'archivo')), { type: 'archivo', label: 'DWG' });
  assert.deepEqual(leafOf(web), { type: 'web', label: 'WEB' });
});

test('una extensión que no cabe, o que no hay, deja la hoja en blanco', async () => {
  const { leafOf } = await load();
  assert.equal(leafOf(file('copia.torrent', 'archivo')).label, '');
  assert.equal(leafOf(file('LICENSE', 'archivo')).label, '');
  assert.equal(leafOf(file('LEEME.markdown', 'texto')).label, 'MD');
});

test('la carpeta dice cuántos archivos tiene, sin salirse de la hoja', async () => {
  const { leafOf } = await load();
  assert.deepEqual(leafOf(folder(8)), { type: 'carpeta', label: '8' });
  assert.equal(leafOf(folder(999)).label, '999');
  assert.equal(leafOf(folder(1000)).label, '999+');
});

test('lo que no se encuentra no lleva el color de su tipo', async () => {
  const { leafOf } = await load();
  assert.deepEqual(leafOf(lost), { type: 'perdido', label: '' });
});

test('debajo del nombre van los datos del archivo', async () => {
  const { textOf, hintOf } = await load();
  assert.deepEqual(textOf(ON, file('Manual.pdf', 'PDF'), { size: '1,2 MB' }), { meta: '1,2 MB', note: '', warn: false });
  assert.equal(textOf(ON, file('Manual.pdf', 'PDF'), { size: '1,2 MB', pages: 12 }).meta, '1,2 MB, 12 páginas');
  assert.equal(textOf(ON, file('Manual.pdf', 'PDF'), { size: '9 KB', pages: 1 }).meta, '9 KB, 1 página');
  assert.equal(textOf(ON, file('foto.png', 'imagen'), { size: '80 KB', width: 640, height: 480 }).meta, '80 KB, 640 × 480');
  for (const [name, kind] of [['Normas.docx', 'Word'], ['cuentas.xlsx', 'Excel'], ['charla.pptx', 'PowerPoint']]) {
    assert.equal(textOf(ON, file(name, kind), { size: '48 KB' }).meta, '48 KB, pasado a texto');
    assert.match(hintOf({ path: name }, file(name, kind)), /Pasado a texto; Claude lo lee cuando le hace falta/);
  }
});

test('de un archivo que no conoce, avisa de que Claude lo intentará', async () => {
  const { textOf } = await load();
  assert.deepEqual(textOf(ON, file('plano.dwg', 'archivo'), { size: '20 KB' }),
    { meta: '20 KB', note: 'Claude intentará abrirlo con sus herramientas', warn: false });
});

test('las carpetas y los enlaces dicen qué son', async () => {
  const { textOf } = await load();
  assert.equal(textOf(ON, folder(8)).meta, 'Carpeta con 8 archivos');
  assert.equal(textOf(ON, folder(1)).meta, 'Carpeta con 1 archivo');
  assert.equal(textOf(ON, folder(0)).meta, 'Carpeta con 0 archivos'); // puede tener subcarpetas: no se dice «vacía»
  assert.equal(textOf(ON, folder(2000, true)).meta, 'Carpeta con más de 2000 archivos');
  assert.deepEqual(textOf(ON, web), { meta: 'Enlace a ejemplo.org', note: '', warn: false });
});

test('lo desactivado lo dice, sin datos ni avisos que despisten', async () => {
  const { textOf } = await load();
  const off = { meta: 'Desactivado: Claude no lo recibe', note: '', warn: false };
  assert.deepEqual(textOf(OFF, file('Manual.pdf', 'PDF'), { size: '1,2 MB', pages: 12 }), off);
  assert.deepEqual(textOf(OFF, file('cuentas.xlsx', 'archivo'), { size: '20 KB' }), off);
  assert.deepEqual(textOf({ enabled: false, warning: 'login' }, web), off);
  assert.equal(textOf(OFF, folder(8)).meta, 'Desactivada: Claude no la recibe');
});

test('avisa de lo que Claude no va a poder leer', async () => {
  const { textOf } = await load();
  assert.deepEqual(textOf({ enabled: true, warning: 'login' }, web),
    { meta: 'Enlace a ejemplo.org', note: 'Parece que pide iniciar sesión: Claude no podrá leerla.', warn: true });
  assert.deepEqual(textOf({ enabled: true, warning: 'error' }, web),
    { meta: 'Enlace a ejemplo.org', note: 'No se ha podido abrir desde aquí; puede que Claude tampoco.', warn: true });
  for (const item of [ON, OFF]) {
    assert.deepEqual(textOf(item, lost), { meta: 'No encontrado', note: '¿Se ha movido o borrado? Claude no puede leerlo.', warn: true });
  }
});

test('la carpeta de la cabecera enseña una hoja por tipo, solo de lo que Claude recibe', async () => {
  const { sheetsOf } = await load();
  const pdf = file('a.pdf', 'PDF');
  const word = file('b.docx', 'Word');
  const image = file('c.png', 'imagen');
  assert.deepEqual(sheetsOf([ON, ON, ON], [pdf, pdf, word]), ['PDF', 'Word']);
  assert.deepEqual(sheetsOf([OFF, ON, ON], [pdf, lost, word]), ['Word']);
  assert.deepEqual(sheetsOf([ON, ON, ON, ON], [pdf, word, image, web]), ['PDF', 'Word', 'imagen']); // como mucho, tres
  assert.deepEqual(sheetsOf([{}, ON], [pdf]), ['PDF']); // sin «enabled» está activo; sin datos, no cuenta
  assert.deepEqual(sheetsOf([], []), []);
});

// El botón «Contexto» de la barra.
const pdf = file('a.pdf', 'PDF');
const word = file('b.docx', 'Word');
const image = file('c.png', 'imagen');
const context = (items, note = '') => ({ note, items });

test('el botón enseña una hoja por tipo: primero el que más hay y al final la nota', async () => {
  const { buttonOf } = await load();
  const look = buttonOf(context([ON, ON, ON, OFF], 'Responde en español.'), [word, pdf, pdf, image]);
  assert.equal(look.state, 'on');
  assert.deepEqual(look.sheets, ['PDF', 'Word', 'nota']);
  assert.equal(look.count, 4); // los tres activos y la nota
  assert.equal(look.lost, 0);
  // Con los mismos, en el orden de la lista. Como mucho, cuatro hojas; el número sigue siendo el total.
  const many = buttonOf(context([ON, ON, ON, ON, ON], 'Nota'), [web, image, word, pdf, folder(8)]);
  assert.deepEqual(many.sheets, ['web', 'imagen', 'Word', 'PDF']);
  assert.equal(many.count, 6);
  assert.deepEqual(buttonOf(context([], 'Solo la nota'), []).sheets, ['nota']);
});

test('el botón vacío, y con todo desactivado, se apaga', async () => {
  const { buttonOf } = await load();
  const empty = buttonOf(context([], '  \n'), []);
  assert.deepEqual([empty.state, empty.sheets, empty.count, empty.lost], ['empty', [], 0, 0]);
  const off = buttonOf(context([OFF, OFF, OFF]), [pdf, word, lost]);
  assert.deepEqual([off.state, off.sheets, off.count, off.lost], ['off', ['apagado', 'apagado'], 0, 0]);
  assert.deepEqual(buttonOf(context([OFF]), [pdf]).sheets, ['apagado']);
  assert.match(off.title, /todo desactivado/);
  assert.equal(buttonOf(context([OFF], 'Nota'), [pdf]).state, 'on'); // la nota sí la recibe
});

test('el botón avisa de lo activo que Claude quizá no pueda leer', async () => {
  const { buttonOf } = await load();
  const look = buttonOf(context([ON, ON, { enabled: true, warning: 'login' }, OFF]), [pdf, lost, web, lost]);
  assert.equal(look.lost, 2); // lo desactivado no cuenta: Claude no lo recibe
  assert.deepEqual(look.sheets, ['PDF', 'web']); // lo perdido no tiene hoja
  assert.equal(look.title, 'Contexto del proyecto: 1 PDF, 1 enlace y 1 más.\nHay 2 que Claude quizá no pueda leer: están señalados en el panel.');
  assert.match(buttonOf(context([ON]), [lost]).title, /\nHay 1 que Claude quizá no pueda leer: está señalado en el panel\.$/);
});

test('de lo que aún no se sabe nada, el botón no enseña hoja ni da la alarma', async () => {
  const { buttonOf } = await load();
  const slow = { ...lost, slow: true }; // una carpeta de red que no contesta: no se sabe si está
  for (const infos of [[], [null, null], [slow, undefined]]) {
    const look = buttonOf(context([ON, ON]), infos);
    assert.deepEqual([look.state, look.sheets, look.count, look.lost], ['on', [], 2, 0]);
    assert.equal(look.title, 'Contexto del proyecto: 2 elementos.');
  }
  assert.equal(buttonOf(context([ON]), []).title, 'Contexto del proyecto: 1 elemento.');
});

test('al pasar el ratón por el botón, dice qué hay dentro', async () => {
  const { buttonOf } = await load();
  const title = (items, infos, note) => buttonOf(context(items, note), infos).title;
  assert.equal(title([ON, ON, ON], [pdf, pdf, word], 'Nota'), 'Contexto del proyecto: 2 PDF, 1 Word y una nota.');
  assert.equal(title([], [], 'Nota'), 'Contexto del proyecto: una nota.');
  const each = [image, file('a.txt', 'texto'), file('a.dwg', 'archivo'), folder(3), web, file('a.xlsx', 'Excel'), file('a.pptx', 'PowerPoint')];
  assert.equal(title(each.map(() => ON), each), 'Contexto del proyecto: 1 imagen, 1 texto, 1 archivo, 1 carpeta, 1 enlace, 1 Excel y 1 PowerPoint.');
  const twice = each.flatMap((info) => [info, info]);
  assert.equal(title(twice.map(() => ON), twice), 'Contexto del proyecto: 2 imágenes, 2 textos, 2 archivos, 2 carpetas, 2 enlaces, 2 Excel y 2 PowerPoint.');
  assert.match(title([], []), /^Contexto del proyecto: las instrucciones y los documentos .* de esta carpeta$/); // vacío: para qué sirve
});

test('al pasar el ratón, dice cómo lo usa Claude y cómo abrirlo', async () => {
  const { hintOf } = await load();
  const at = { path: 'C:\\Docs\\Manual.pdf' };
  const url = 'https://ejemplo.org/';
  assert.equal(hintOf(at, file('Manual.pdf', 'PDF')), 'C:\\Docs\\Manual.pdf\nClaude lo lee cuando le hace falta\nDoble clic para abrirlo');
  assert.equal(hintOf({ url }, web), `${url}\nClaude la abre cuando le hace falta\nDoble clic para abrirla en el navegador`);
});

test('al pasar el ratón, no dice que Claude lo usa si no lo recibe o no podrá leerlo', async () => {
  const { hintOf } = await load();
  const url = 'https://ejemplo.org/';
  const open = `${url}\nDoble clic para abrirla en el navegador`;
  assert.equal(hintOf({ url, warning: 'login' }, web), open);
  assert.equal(hintOf({ url, warning: 'error' }, web), open);
  assert.equal(hintOf({ url, enabled: false }, web), open);
  assert.equal(hintOf({ path: 'C:\\a.pdf', enabled: false }, file('a.pdf', 'PDF')), 'C:\\a.pdf\nDoble clic para abrirlo');
  assert.equal(hintOf({ path: 'C:\\borrado.pdf' }, lost), 'C:\\borrado.pdf'); // no está: no se puede abrir
});

test('al arrastrar, dice cuántas cosas se van a añadir, y que son de esta pestaña', async () => {
  const { dropText } = await load();
  assert.deepEqual(dropText(1), { sheet: '+', title: 'Suéltalo en la carpeta', text: 'Claude lo tendrá presente en todas las sesiones de esta pestaña.' });
  assert.deepEqual(dropText(3), { sheet: '+3', title: 'Suéltalos en la carpeta', text: 'Claude los tendrá presentes en todas las sesiones de esta pestaña.' });
  assert.equal(dropText(0).sheet, '+');
});
