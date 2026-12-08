// Lo que dice una revisión de Codex (src/main/review.js y codex.js): cómo se leen sus hallazgos y
// cuándo vale como «sin problemas», «con hallazgos» o «no ha podido revisar».
const test = require('node:test');
const assert = require('node:assert/strict');
const { reasonFor, verdict } = require('../src/main/review');
const { parseReview } = require('../src/main/codex');
const { SAMPLE } = require('./revision-helpers');

test('parseReview separa el resumen y cada hallazgo con su prioridad', () => {
  const r = parseReview(SAMPLE);
  assert.equal(r.summary, 'The transcript scanner no longer counts appended usage records after the first read.');
  assert.equal(r.findings.length, 2);
  assert.deepEqual({ ...r.findings[0], body: r.findings[0].body.slice(0, 30) }, {
    priority: 1, title: 'Await transcript reads before storing their byte offsets', location: 'C:/x/src/limits.js:195-195', body: '`readFrom()` returns a Promise',
  });
  assert.match(r.findings[0].body, /Await the read before storing/); // las líneas sangradas se juntan
  assert.equal(r.findings[1].priority, 2);
  // Sin hallazgos: solo el resumen.
  assert.deepEqual(parseReview('The change adds a method without altering behavior.\n'), { summary: 'The change adds a method without altering behavior.', findings: [] });
  assert.deepEqual(parseReview(''), { summary: '', findings: [] });
});

test('con un solo hallazgo, el resumen no lo repite', () => {
  const one = 'The only change breaks `suma`.\n\nReview comment:\n\n- [P1] Restore addition in `suma` — C:/x/suma.js:3-3\n  `suma(2, 3)` returns -1.\n';
  const r = parseReview(one);
  assert.equal(r.summary, 'The only change breaks `suma`.');
  assert.equal(r.findings.length, 1);
  assert.equal(r.findings[0].body, '`suma(2, 3)` returns -1.');
  // Sin encabezado, el resumen acaba en el primer hallazgo.
  assert.equal(parseReview('Resumen.\n- [P2] Algo — a.js:1\n  Detalle.\n').summary, 'Resumen.');
});

test('un resultado vacío no es «sin problemas», y unas marcas [Pn] sin formato sí son hallazgos', () => {
  assert.equal(verdict(parseReview(''), '').state, 'unclear');
  assert.equal(verdict(parseReview('   \n'), '   \n').state, 'unclear');
  assert.equal(verdict(parseReview('The change looks correct.'), 'The change looks correct.').state, 'clean');
  const cannot = 'I could not inspect the changes because the repository is not accessible.';
  assert.equal(verdict(parseReview(cannot), cannot).state, 'unclear');
  assert.equal(verdict(parseReview('No he podido revisar los cambios.'), 'No he podido revisar los cambios.').state, 'unclear');
  const none = 'I could not find any issues with this change.';
  assert.equal(verdict(parseReview(none), none).state, 'clean'); // no encontrar problemas es un veredicto
  const ask = 'Please provide the diff you want me to review.';
  assert.equal(verdict(parseReview(ask), ask).state, 'unclear');
  const odd = 'Findings:\n* [P1] Something odd\n* [P3] Minor';
  assert.deepEqual(verdict(parseReview(odd), odd), { state: 'found', count: 2, priorities: [1, 3] });
  assert.match(reasonFor(parseReview(odd), odd), /\* \[P1\] Something odd/); // se pasa tal cual
  // Todo lo que recibe Claude tiene límite, también un resumen enorme.
  const big = `${'resumen '.repeat(5000)}\n- [P2] A — a.js:1\n  ${'x'.repeat(30000)}\n`;
  assert.ok(reasonFor(parseReview(big), big).length < 16000);
});

test('lo que se le dice a Claude incluye los hallazgos y le deja decidir', () => {
  const text = reasonFor(parseReview(SAMPLE), SAMPLE);
  assert.match(text, /ha encontrado 2 posibles problemas \(1 P1, 1 P2/);
  assert.match(text, /\[P1\] Await transcript reads/);
  assert.match(text, /Evalúa cada uno con criterio propio/);
  assert.match(text, /no volverá a revisar en este turno/);
  assert.match(text, /no solo los tuyos/); // también hay cambios del usuario
  assert.ok(!text.includes('Full review comments:'));
  const huge = SAMPLE + '- [P3] Otro — a.js:1\n  ' + 'x'.repeat(20000) + '\n';
  assert.match(reasonFor(parseReview(huge), huge), /\[… recortado\]/);
});

test('«no ha encontrado problemas» solo si Codex ha revisado y no señala nada', () => {
  const state = (text) => verdict(parseReview(text), text).state;
  // No ha podido revisar: no es un visto bueno.
  for (const text of [
    'I did not have access to the repository files, so there is nothing I can flag.',
    "I don't have the diff available here and can't verify the changes.",
    'The sandbox prevented every command from running; no findings.',
    'Review stopped early because the context window was exhausted.',
    'No tengo acceso a los archivos del proyecto.',
    'The diff is empty, so there was nothing to check.',
    'The review timed out before the files could be read.',
  ]) assert.equal(state(text), 'unclear', text);
  // Dice que está mal, aunque no lo etiquete: tampoco.
  for (const text of [
    'The patch is incorrect: saveAll() now returns before writing the file, so data is lost on every save.',
    'This change is incorrect and should not be merged.',
  ]) assert.equal(state(text), 'unclear', text);
  // Un hallazgo sin etiqueta de prioridad es un hallazgo, y a Claude le llega tal cual.
  const bare = 'The change drops a guard.\n\nReview comment:\n\n- Missing null check on user — src/auth.js:10-12\n  `user` can be undefined here.\n';
  assert.deepEqual(verdict(parseReview(bare), bare), { state: 'found', count: 1, priorities: [2] });
  assert.match(reasonFor(parseReview(bare), bare), /Missing null check on user — src\/auth\.js:10-12/);
  const two = 'Resumen.\n* Rompe la búsqueda vacía - a.js:1\n* Falta cerrar el archivo — C:/x/b.py:20-22\n';
  assert.equal(verdict(parseReview(two), two).count, 2);
  // Lo que sí es un visto bueno (respuestas reales de Codex sin hallazgos).
  for (const text of [
    'The change looks correct.',
    'The change adds a method without altering behavior.',
    'Relative positioning makes the rename input paint above the selected tab’s background without changing its layout. The new CSS regression test passes.',
    'I could not find any issues with this change.',
    'No findings.\n\nThe refactor keeps the same behaviour and the tests cover it.',
    'The update reads the list from disk (src/main/store.js:40) and keeps the old behaviour.', // nombrar un archivo no es un hallazgo
  ]) assert.equal(state(text), 'clean', text);
});

test('«no he revisado» no es un visto bueno, y una nota de lo comprobado no es un hallazgo', () => {
  const state = (text) => verdict(parseReview(text), text).state;
  for (const text of ['I did not review the changes.', "I haven't actually inspected the diff.", 'I was not able to check the modified files.']) assert.equal(state(text), 'unclear', text);
  assert.equal(state('No issues found.\n\n- Verified retry behavior — src/net.js:12\n- Checked the empty case — src/net.js:40-44\n'), 'clean');
  assert.equal(state('The change looks good.\n\n* Confirmed the fallback — a.js:3\n'), 'clean');
  assert.equal(state('Findings:\n\n- Verified retry never stops — src/net.js:12\n'), 'found'); // bajo su encabezado, sí
});

test('un hallazgo sin etiqueta no lo borra una frase posterior, y «no he revisado» se entiende con cualquier apóstrofo', () => {
  const state = (text) => verdict(parseReview(text), text).state;
  assert.equal(state('- Loses data on retry — src/net.js:12\n\nNo issues in the UI.\n'), 'found');
  assert.equal(state('No issues found.\n\n- Verified retry behavior — src/net.js:12\n'), 'clean');
  assert.equal(state('I didn\u2019t review the diff.'), 'unclear');
});

test('un «sin problemas» de una parte no tapa un hallazgo, y «no he revisado» se entiende en español', () => {
  const state = (text) => verdict(parseReview(text), text).state;
  assert.equal(state('No issues in the UI.\n\n- Loses data on retry - src/net.js:12\n'), 'found');
  assert.equal(state('No issues found.\n\n- Verified retry behavior — src/net.js:12\n'), 'clean');
  for (const text of ['No he revisado los cambios.', 'No se han revisado los archivos.', 'No he mirado el diff.']) assert.equal(state(text), 'unclear', text);
  assert.equal(state('No he encontrado problemas en el cambio.'), 'clean');
});

test('hablar de esperas o de contexto en el cambio revisado no es «no he podido revisar»', () => {
  const state = (text) => verdict(parseReview(text), text).state;
  for (const text of ['No issues found. The patch handles requests that timed out.', 'The change trims the context window before each call and looks correct.']) assert.equal(state(text), 'clean', text);
  for (const text of ['The review timed out before the files could be read.', 'Review stopped early because the context window was exhausted.', 'I ran out of context before finishing.']) assert.equal(state(text), 'unclear', text);
});

test('«context window» en lo revisado no es de la revisión', () => {
  const state = (text) => verdict(parseReview(text), text).state;
  assert.equal(state('No issues found. The patch retries when the context window was exhausted.'), 'clean');
  assert.equal(state('I ran out of context before finishing the review.'), 'unclear');
  assert.equal(state('Review stopped early because the context window was exhausted.'), 'unclear');
});

test('describir cómo trata el programa un repositorio que falta no es «no he podido revisar»', () => {
  const state = (text) => verdict(parseReview(text), text).state;
  assert.equal(state('The change correctly handles the case where the repository is unavailable.'), 'clean');
  assert.equal(state('The diff is empty, so there was nothing to check.'), 'unclear');
});

test('«sin problemas» dicho de una parte no quita el hallazgo de otra, tampoco en español', () => {
  const said = (text) => verdict(parseReview(text), text);
  const part = '- No he encontrado problemas en la interfaz.\n- Se pierden datos al guardar — src/db.js:12';
  assert.deepEqual(said(part), { state: 'found', count: 1, priorities: [2] });
  assert.equal(said('No he encontrado fallos en las pruebas de la API.\n- Falta comprobar el usuario — src/auth.js:10-12').state, 'found');
  // Dicho de todo el cambio, las viñetas son lo que ha comprobado.
  assert.equal(said('No he encontrado problemas.\n- Comprobado el reintento — src/net.js:12').state, 'clean');
  assert.equal(said('No he encontrado ningún problema\n- Comprobado el reintento — src/net.js:12').state, 'clean');
});

test('«sin problemas» con la parte delante («En la interfaz no se han encontrado…») tampoco quita el hallazgo', () => {
  const state = (text) => verdict(parseReview(text), text).state;
  const finding = '\n- Se pierden datos al guardar — src/db.js:12';
  for (const part of ['En la interfaz no se han encontrado problemas.', 'In the UI, no issues found.', 'The UI change looks good.', 'En las pruebas, sin problemas.']) assert.equal(state(part + finding), 'found', part);
  // Dicho del cambio entero, con las formas habituales, las viñetas son lo comprobado.
  const checked = '\n- Verified retry behavior — src/net.js:12';
  for (const whole of ['No issues found.', 'I found no issues.', 'There are no issues.', 'Looks good to me.', 'The change looks good.', 'Overall, the patch looks correct.', 'No se han encontrado problemas.', 'Sin problemas.', 'Revisado. No he encontrado fallos.']) assert.equal(state(whole + checked), 'clean', whole);
});

test('«looks good» seguido de una parte («…in the UI only») tampoco quita el hallazgo', () => {
  const state = (text) => verdict(parseReview(text), text).state;
  const finding = '\n- Saving overwrites the previous record — src/db.js:12';
  for (const part of ['The patch looks good in the UI only.', 'Looks good for the frontend.', 'The change looks correct as far as the tests go.']) assert.equal(state(part + finding), 'found', part);
  for (const whole of ['Looks good to me.', 'The patch looks good.', 'Looks good overall!', 'This looks correct']) assert.equal(state(`${whole}\n- Verified retry behavior — src/net.js:12`), 'clean', whole);
});

test('una frase partida en dos líneas («…looks good» / «in the UI only.») tampoco quita el hallazgo', () => {
  const state = (text) => verdict(parseReview(text), text).state;
  const finding = '\n- Saving overwrites the previous record — src/db.js:12';
  for (const part of ['The patch looks good\nin the UI only.', 'No issues found\nin the interface.', 'No he encontrado problemas\nen la interfaz.', 'Sin problemas\nen las pruebas.']) assert.equal(state(part + finding), 'found', part);
  // Sin punto final, pero es lo último antes de las viñetas: sigue valiendo.
  for (const whole of ['Looks good to me', 'No issues found', 'No he encontrado ningún problema', 'Revisado.\nSin problemas']) assert.equal(state(`${whole}\n- Verified retry behavior — src/net.js:12`), 'clean', whole);
});

test('la parte en la línea de arriba («In the UI,» / «no issues found.») tampoco quita el hallazgo', () => {
  const state = (text) => verdict(parseReview(text), text).state;
  const finding = '\n- Missing authorization — src/auth.js:12';
  for (const part of ['In the UI,\nno issues found.', 'En la interfaz\nno se han encontrado problemas.', 'For the frontend\nlooks good.', 'En las pruebas,\nsin problemas.']) assert.equal(state(part + finding), 'found', part);
  // Tras una frase acabada o un párrafo aparte, sí es del cambio entero.
  for (const whole of ['Reviewed the diff.\nNo issues found.', 'Resumen:\nSin problemas.', 'Summary: No issues found.']) assert.equal(state(`${whole}\n- Verified retry behavior — src/net.js:12`), 'clean', whole);
});

test('una etiqueta de parte delante («UI: No issues found.») o un apartado propio tampoco quitan el hallazgo', () => {
  const state = (text) => verdict(parseReview(text), text).state;
  const finding = '\n- Loses data on retry — src/net.js:12';
  for (const part of ['UI: No issues found.', 'Interfaz: sin problemas.', 'Frontend; no issues found.', '### UI\n\nNo issues found.\n\n### Data']) assert.equal(state(part + finding), 'found', part);
  // Un encabezado del cambio entero sí vale.
  for (const whole of ['Resumen: sin problemas.', 'Verdict: looks good.', 'Conclusión:\nNo he encontrado problemas.']) assert.equal(state(`${whole}\n- Verified retry behavior — src/net.js:12`), 'clean', whole);
});
