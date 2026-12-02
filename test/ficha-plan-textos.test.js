// Los textos y las cuentas de la ficha «Ver detalle» (src/renderer/ui/plan-sheet-data.js): lo que no
// se sabe no se inventa, y unas pruebas solo salen en verde si nada ha cambiado desde que empezaron.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'src', 'renderer', 'ui', 'plan-sheet-data.js')).href);
const step = (more = {}) => ({ id: '1', text: 'Uno', status: 'work', files: [], reads: [], tests: null, ...more });
const tests = (more = {}) => ({ command: 'npm test', state: 'ok', pass: 24, fail: 0, fresh: 'yes', changed: [], more: 0, docs: false, ...more });

test('el tiempo: cuánto lleva, si sigue contando y si solo se sabe una parte', async () => {
  const { duration, timeText } = await load();
  assert.deepEqual([duration(4400), duration(61000), duration(3725000)], ['4 s', '1 min 01 s', '1 h 02 min']);
  assert.equal(timeText(step({ ms: null })), '');
  assert.equal(timeText(step({ ms: 5000, running: true }), 3000), '8 s');
  assert.equal(timeText(step({ ms: 5000, running: false }), 3000), '5 s');
  assert.equal(timeText(step({ ms: 5000, partial: true })), 'al menos 5 s');
});

test('el título cuenta lo hecho y lo quitado; los nombres se juntan como se diría', async () => {
  const { titleText, namesText } = await load();
  const steps = [step({ status: 'done' }), step()];
  assert.equal(titleText(steps), 'Plan de la tarea · 1 de 2 hechos');
  assert.equal(titleText(steps, { names: ['Viejo'], total: 1 }), 'Plan de la tarea · 1 de 2 hechos · 1 quitado');
  assert.equal(titleText([step({ status: 'done' })], { names: [], total: 0 }), 'Plan de la tarea · 1 de 1 hecho');
  assert.deepEqual([namesText([]), namesText(['a.js']), namesText(['a.js', 'b.js']), namesText(['a.js', 'b.js'], 3)], ['', 'a.js', 'a.js y b.js', 'a.js, b.js y 3 más']);
});

test('las pruebas: verde solo si pasan y nada ha cambiado desde que empezaron', async () => {
  const { testInfo } = await load();
  const info = (t, status = 'work') => { const i = testInfo(step({ status, tests: t })); return [i.text, i.tone]; };
  assert.deepEqual(info(null, 'todo'), ['pendiente', 'wait']);
  assert.deepEqual(info(null), ['sin pruebas vistas', 'wait']);
  assert.deepEqual(info(tests()), ['24 pasan', 'ok']);
  assert.deepEqual(info(tests({ pass: null, fail: null })), ['han pasado', 'ok']);
  assert.match(testInfo(step({ tests: tests({ docs: true }) })).title, /solo han cambiado documentos/);
  assert.deepEqual(info(tests({ fresh: 'unknown' })), ['24 pasan; no se sabe si después cambió algo', 'wait']);
  assert.deepEqual(info(tests({ fresh: 'no', changed: ['a.js', 'b.js'], more: 2 })), ['pasaron, pero después ha cambiado a.js, b.js y 2 más', 'warn']);
  assert.deepEqual(info(tests({ fresh: 'then', changed: ['c.js'] }), 'done'), ['pasaron al terminarlo; después ha cambiado c.js', 'wait']);
  assert.deepEqual(info(tests({ state: 'bad', pass: 23, fail: 1 })), ['23 pasan · 1 falla', 'bad']);
  assert.deepEqual(info(tests({ state: 'bad', pass: 23, fail: 1, fresh: 'no', changed: ['a.js'] })), ['fallaron, pero después ha cambiado a.js', 'warn']);
  assert.deepEqual(info(tests({ state: 'bad', pass: null, fail: null, fresh: 'unknown' })), ['han fallado', 'bad']);
  assert.deepEqual(info(tests({ state: 'launched' })), ['en segundo plano, sin resultado', 'wait']);
  assert.deepEqual(info(tests({ state: 'unclear' })), ['resultado sin confirmar', 'wait']);
  assert.match(testInfo(step({ tests: tests() })).title, /^npm test: 24 pasan/);
});

test('los archivos: cómo han quedado, con qué y cuántos más hay', async () => {
  const { fileRows, fileChips } = await load();
  const s = step({
    files: [
      { name: 'src/a.js', add: 3, del: 1, times: 2, kind: '', cmd: false, mixed: false },
      { name: 'nuevo.js', add: 4, del: 0, times: 1, kind: 'new', cmd: true, mixed: false },
      { name: 'viejo.js', add: 0, del: 9, times: 1, kind: 'gone', cmd: true, mixed: true },
      { name: 'igual.js', add: 2, del: 2, times: 2, kind: 'same', cmd: false, mixed: false },
      { name: 'tmp.js', add: null, del: null, times: 2, kind: 'temp', cmd: true, mixed: false },
    ],
    moreFiles: 3,
    reads: ['LEEME.md'],
    moreReads: 1,
  });
  assert.deepEqual(fileRows(s).map((f) => f.note || f.name), [
    '2 cambios', 'nuevo · 1 cambio · con una orden', 'borrado · 1 cambio · con una orden · también lo cambió otro punto',
    'queda como estaba · 2 cambios', 'creado y borrado · 2 cambios · con una orden', 'y 3 archivos cambiados más', 'LEEME.md', 'y 1 archivos leídos más',
  ]);
  assert.deepEqual(fileChips(s), ['a.js', 'nuevo.js', 'viejo.js', 'y 7 más']);
  assert.deepEqual(fileChips(step({ files: [{ name: 'a/b.js', times: 1 }], reads: ['a/b.js'] })), ['b.js']);
});

test('los cambios del propio plan y lo que se dice al pie', async () => {
  const { marks, planNotes } = await load();
  assert.deepEqual(marks(step()), []);
  assert.deepEqual(marks(step({ added: true, was: 'Antes', reopened: true })).map((m) => [m.text, m.title]), [
    ['Añadido', 'Se añadió con el plan ya empezado'], ['Cambiado', 'Antes: «Antes»'], ['Reabierto', 'Se dio por terminado y se volvió a abrir'],
  ]);
  assert.equal(marks(step({ changed: true }))[0].title, 'Ha cambiado lo que se iba a hacer');
  const on = { state: 'on', why: '', partial: false };
  assert.equal(planNotes({ loose: { names: [], total: 0 }, watch: on }), '');
  assert.equal(planNotes({ loose: { names: ['c.js', 'b.js'], total: 4 }, watch: on }), 'Sin punto claro: c.js, b.js y 2 más.');
  assert.equal(planNotes({ loose: { names: [], total: 0 }, watch: { state: 'off', why: 'big', partial: false } }), 'Solo se ven los cambios de las herramientas de edición: la carpeta tiene demasiados archivos para mirarla.');
  assert.equal(planNotes({ watch: { ...on, partial: true } }), 'Hay carpetas dentro (enlaces u otros repositorios) que no se miran.');
  assert.equal(planNotes({ watch: { state: 'starting', why: '', partial: false } }), '');
});

test('con la ficha abierta, los atajos de la app no actúan sobre la sesión de detrás', () => {
  const state = require('fs').readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'ui', 'state.js'), 'utf8');
  assert.match(state, /export const dialogOpen = \(\) => [^\n]*#dlg-plan/);
});

test('con muchos puntos: columnas, páginas y pestañas, sin dejar nada fuera', async () => {
  const { grid, pageOf, tabWindow, largest } = await load();
  assert.deepEqual(grid(5, 800, 400), { cols: 1, rows: 5, per: 5 });
  assert.deepEqual(grid(60, 1200, 400), { cols: 5, rows: 12, per: 60 });
  const tight = grid(60, 360, 100);
  assert.ok(tight.per < 60 && tight.per >= 1);
  assert.deepEqual(pageOf(14, 8, 9), { from: 8, to: 14, pages: 2 });
  assert.deepEqual(pageOf(0, 8, 3), { from: 0, to: 0, pages: 1 });
  assert.deepEqual(tabWindow(60, 30, 9), { from: 26, to: 35 });
  assert.deepEqual(tabWindow(60, 0, 9), { from: 0, to: 9 });
  assert.deepEqual(tabWindow(60, 59, 9), { from: 51, to: 60 });
  assert.equal(largest(0.74, 1.15, (k) => k <= 0.93), 0.93);
  assert.equal(largest(0.74, 1.15, () => false), null);
});
