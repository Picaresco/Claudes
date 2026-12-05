// El contexto del proyecto va por carpeta, no por pestaña (src/renderer/ui/folder-context.js): las
// pestañas de la misma carpeta lo comparten, cerrar una no lo borra y lo de antes se junta sin perder
// nada. Es un módulo ESM: se carga con import().
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { savedItems } = require('../src/main/context-cards');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'src', 'renderer', 'ui', 'folder-context.js')));

test('la misma carpeta escrita de otra forma es la misma', async () => {
  const { folderKey } = await load();
  assert.equal(folderKey('C:\\Proyectos\\Web\\'), 'c:\\proyectos\\web');
  assert.equal(folderKey('c:/proyectos/web'), 'c:\\proyectos\\web');
  assert.equal(folderKey('C:\\'), 'c:');
  assert.equal(folderKey('\\\\Servidor\\Compartida\\Obra'), '\\\\servidor\\compartida\\obra');
  assert.notEqual(folderKey('C:\\Proyectos\\Web2'), folderKey('C:\\Proyectos\\Web'));
  // La misma carpeta escrita con «.», «..» o separadores de más.
  assert.equal(folderKey('C:\\Work\\.\\App'), 'c:\\work\\app');
  assert.equal(folderKey('C:\\Work\\Otra\\..\\App\\\\'), 'c:\\work\\app');
  assert.equal(folderKey('C:\\..\\Work'), 'c:\\work');
  assert.equal(folderKey('\\\\srv\\share\\..\\..\\x'), '\\\\srv\\share\\x');
});

test('al juntar, una nota que se parece a otra no se pierde, y lo que no cabe se guarda aparte', async () => {
  const { createFolderContexts } = await load();
  const folders = createFolderContexts();
  folders.adopt('C:\\Obra', { note: 'No publiques borradores.' });
  folders.adopt('C:\\Obra', { note: 'publiques borradores.' }); // otra instrucción, aunque esté dentro de la primera
  folders.adopt('C:\\Obra', { note: 'No publiques borradores.' }); // la misma: no se repite
  assert.equal(folders.of('C:\\Obra').note, 'No publiques borradores.\n\npubliques borradores.');
  // Dos pestañas con notas largas y muchos documentos: lo que sobra no se pierde.
  const docs = (from) => Array.from({ length: 60 }, (_, i) => ({ path: `C:\\Docs\\${from}-${i}.pdf` }));
  folders.adopt('C:\\Grande', { note: 'a'.repeat(5000), items: docs('uno') });
  folders.adopt('C:\\Grande', { note: 'b'.repeat(5000), items: docs('dos') });
  const big = folders.of('C:\\Grande');
  assert.equal(big.note.length, 8000);
  assert.equal(big.items.length, 100);
  const [left] = folders.leftover();
  assert.equal(left.folder, 'C:\\Grande');
  assert.equal(left.note, 'b'.repeat(5000), 'la nota entera que no cabía');
  assert.deepEqual(left.items.map((i) => i.path), docs('dos').slice(40).map((i) => i.path));
  // Se conserva al guardar y volver a abrir.
  const again = createFolderContexts();
  again.load(folders.toJSON(), JSON.parse(JSON.stringify(folders.leftover())));
  assert.equal(again.leftover().length, 1);
});

test('las pestañas de una carpeta comparten el mismo contexto, y se guarda solo lo que tiene algo', async () => {
  const { createFolderContexts } = await load();
  const folders = createFolderContexts();
  const a = folders.of('C:\\Obra');
  const b = folders.of('c:/obra/');
  assert.equal(a, b);
  a.note = 'Usa euros.';
  assert.equal(b.note, 'Usa euros.');
  folders.of('C:\\Vacía');
  assert.deepEqual(Object.keys(folders.toJSON()), ['c:\\obra']);
  // Al volver a abrir la app, la misma carpeta lo recupera (aunque no quede ninguna pestaña).
  const again = createFolderContexts();
  again.load(JSON.parse(JSON.stringify(folders.toJSON())));
  assert.equal(again.of('C:\\OBRA').note, 'Usa euros.');
});

test('lo que se guardaba con cada pestaña (antes de la 0.45) se junta sin perder nada', async () => {
  const { createFolderContexts } = await load();
  const folders = createFolderContexts();
  folders.load({ 'c:\\obra': { note: 'Usa euros.', items: [{ path: 'C:\\Docs\\a.pdf' }] } });
  // Lo mismo, con otra forma de escribirlo: nada repetido.
  folders.adopt('C:\\Obra', { note: 'Usa euros.', items: [{ path: 'c:\\docs\\A.pdf' }, { url: 'https://ejemplo.org/' }] });
  // Otra pestaña de la misma carpeta, con otra nota: se suma.
  folders.adopt('C:\\Obra', { note: 'Fechas en español.', items: [{ path: 'C:\\Docs\\b.pdf', enabled: false }] });
  folders.adopt('C:\\Obra', null);
  const ctx = folders.of('C:\\Obra');
  assert.equal(ctx.note, 'Usa euros.\n\nFechas en español.');
  assert.deepEqual(ctx.items.map((i) => i.path || i.url), ['C:\\Docs\\a.pdf', 'https://ejemplo.org/', 'C:\\Docs\\b.pdf']);
  assert.equal(ctx.items[2].enabled, false);
  // Lo guardado que no es válido no entra.
  folders.adopt('C:\\Obra', { note: 42, items: [{ url: 'javascript:alert(1)' }, { path: '' }] });
  assert.equal(ctx.items.length, 3);
});

test('las fichas guardadas de lo que está en el contexto de alguna carpeta no se borran', () => {
  const ui = {
    tabs: [{ cwd: 'C:\\Obra' }],
    recents: [{ context: { items: [{ path: 'C:\\Viejo\\v.pdf' }] } }],
    contexts: { 'c:\\obra': { note: '', items: [{ path: 'C:\\Docs\\a.pdf' }, { url: 'https://ejemplo.org/' }] } },
  };
  assert.deepEqual(savedItems(ui).map((i) => i.path || i.url), ['C:\\Viejo\\v.pdf', 'C:\\Docs\\a.pdf', 'https://ejemplo.org/']);
});
