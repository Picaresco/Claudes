// Lo que dice Claude, contrastado con lo visto (src/main/claims.js), la misma orden fallando una y
// otra vez (src/main/loops.js) y, con SuperPowers, reproducir un fallo antes de arreglarlo.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { createClaims, passClaim, contrast, deep, deepPrompt } = require('../src/main/claims');
const { createLoops } = require('../src/main/loops');
const { createSuperpowers } = require('../src/main/superpowers');
const { createTestReminder } = require('../src/main/testcheck');
const { Tabs } = require('../src/main/tabs');
const { tempDir } = require('./helpers');

test('reconoce cuándo dice que las pruebas pasan, y no confunde condiciones, negaciones ni partes', () => {
  for (const text of [
    'He corregido el redondeo. Las pruebas pasan.',
    'Listo: todas las pruebas han pasado sin errores.',
    '- **La suite está en verde** tras el cambio.',
    'Done. All tests pass now.',
    'Pruebas: 24/24 ✓',
    'Las pruebas pasan después del arreglo.', // «del arreglo» no es una parte de la suite
  ]) assert.ok(passClaim(text), text);
  for (const text of [
    'Las pruebas no pasan todavía.',
    'Cuando las pruebas pasen, lo subo.',
    'Las pruebas deberían pasar con este cambio.',
    'Fallan 2 pruebas; el resto pasan.',
    'Las pruebas unitarias pasan, pero las de integración fallan.',
    'Las pruebas del IVA pasan.',
    'Unit tests pass.',
    'Tests: 23/24 passed',
    'Only one test passed. The rest failed.',
    'The test passed.',
    '```\nℹ pass 12\nlas pruebas pasan\n```',
    'He leído el código.',
  ]) assert.equal(passClaim(text), null, text);
  assert.equal(passClaim('Hecho.\n\nLas pruebas pasan.'), 'Las pruebas pasan.');
  // Con el número, con «tests», con la batería, y sin tomar «sin fallos» por una negación.
  for (const text of [
    'Las 923 pruebas pasan.', 'Pasan las 923 pruebas.', 'Pasan todas las pruebas (923).', 'Las pruebas pasan sin fallos.', 'Las pruebas pasan: 923 de 923, 0 fallos.',
    '923 pruebas pasan, 0 fallan.', 'Los tests pasan.', 'Todos los tests pasan.', 'La batería pasa entera.', 'Toda la batería pasa.', 'Las pruebas siguen pasando.',
    'All 923 tests pass.', 'All tests pass with no failures.', 'Tests: 923 passed, 0 failed.', 'The test suite passes.',
    'Las 923 pruebas pasan, queda subir el cambio.', // lo pendiente es otra cosa
  ]) assert.ok(passClaim(text), text);
  // Una pregunta, un encargo o algo pendiente no afirman nada.
  for (const text of [
    '¿Las pruebas pasan?', 'Do all tests pass?', 'Comprueba tú que las pruebas pasan.', 'Falta ver que las pruebas pasan.', 'Queda pendiente confirmar que todas las pruebas pasan.',
    'Luego miro que las pruebas pasan.', 'Comprueba si pasan las 923 pruebas.', 'Make sure all tests pass before merging.', '5 pruebas pasan y 2 fallan.', 'Las pruebas no fallan todas.',
  ]) assert.equal(passClaim(text), null, text);
  // Sin claves: lo que se cita va tapado.
  assert.doesNotMatch(passClaim('Las pruebas pasan con mysql --password=SuperSecreta123 ya configurado.'), /SuperSecreta123/);
});

test('solo una contradicción clara retiene; lo demás es un aviso', () => {
  const say = 'Listo. Las pruebas pasan.';
  assert.equal(contrast(say, { verdict: 'failing', ran: true, failed: 'npm test' }).hard, true);
  assert.match(contrast(say, { verdict: 'failing', ran: true, failed: 'npm test' }).seen, /terminaron con error \(npm test\)/);
  assert.deepEqual(contrast(say, { verdict: 'none', ran: false }), { said: 'Las pruebas pasan.', seen: 'en esta tarea no se han visto pasar', hard: false });
  assert.equal(contrast(say, { verdict: 'ok', ran: true, launched: true }).hard, false);
  assert.match(contrast(say, { verdict: 'pending', ran: true }).seen, /se cambió código después/);
  assert.equal(contrast(say, { verdict: 'ok', ran: true, launched: false }), null); // cuadra
  // Solo una parte de la batería, o lanzadas en segundo plano: no es «las pruebas pasan».
  assert.deepEqual(contrast(say, { verdict: 'partial', ran: true, launched: false }), { said: 'Las pruebas pasan.', seen: 'solo se ha visto pasar una parte de la batería', hard: false });
  assert.match(contrast(say, { verdict: 'launched', ran: true, launched: false }).seen, /segundo plano/);
  assert.equal(contrast('He cambiado el texto.', { verdict: 'failing', ran: true }), null); // no dice nada de las pruebas

  const tabs = new Tabs();
  const claims = createClaims({ tabs });
  claims.turnStarted('t1');
  assert.deepEqual(claims.atStop('t1', say, { verdict: 'failing', ran: true, failed: 'npm test' }), { ask: true });
  assert.equal(tabs.get('t1').claimAsked, true); // la revisión de Codex lo mira
  const answer = claims.answer('t1');
  assert.equal(answer.decision, 'block');
  assert.match(answer.reason, /dices «Las pruebas pasan\.», pero la última vez/);
  assert.match(answer.reason, /de una forma que la app no ve/);
  assert.equal(claims.answer('t1'), null);
  // Si vuelve a decirlo, ya no se le retiene: se avisa en el panel, una vez.
  const again = claims.atStop('t1', say, { verdict: 'failing', ran: true, failed: 'npm test' });
  assert.match(again.warn, /^Dice «Las pruebas pasan\.», pero la última vez/);
  assert.equal(claims.atStop('t1', say, { verdict: 'failing', ran: true, failed: 'npm test' }), null);
  assert.equal(claims.atStop('t1', 'Hecho.', { verdict: 'failing', ran: true }), null);
  claims.turnStarted('t1');
  assert.ok(claims.atStop('t1', say, { verdict: 'none', ran: false }).warn);
});

test('las pruebas vistas del turno: si fallaron y luego pasan, y si solo se lanzaron', async (t) => {
  const dir = tempDir(t);
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }));
  const tabs = new Tabs();
  tabs.ensure('t1').folder = dir;
  const tc = createTestReminder({ tabs });
  tc.turnStarted('t1', 'Arregla el cálculo');
  const use = (tool, input, extra = {}) => tc.toolUsed('t1', tool, input, { cwd: dir, ...extra });
  assert.deepEqual(tc.facts('t1'), { verdict: 'none', ran: false, launched: false, failed: '', failedThenPassed: false });
  use('Bash', { command: 'npm test' }, { failed: true, shell: { command: 'npm test', output: 'Exit code 1\n# fail 1', interrupted: false } });
  use('Edit', { file: 'calc.js' });
  await tc.settled('t1');
  assert.equal(tc.facts('t1').verdict, 'failing');
  assert.equal(tc.facts('t1').failed, 'npm test');
  use('Bash', { command: 'npm test' }, { shell: { command: 'npm test', output: '# pass 3\n# fail 0', interrupted: false } });
  await tc.settled('t1');
  assert.deepEqual(tc.facts('t1'), { verdict: 'ok', ran: true, launched: false, failed: '', failedThenPassed: true });
  use('Edit', { file: 'calc.js' });
  use('Bash', { command: 'npm test' }, { background: true, shell: { command: 'npm test', output: '', interrupted: false } });
  await tc.settled('t1');
  const late = tc.facts('t1');
  assert.deepEqual([late.launched, late.failedThenPassed], [true, false]); // en segundo plano: no se sabe cómo acabó
  // Arreglado primero y después «falla y pasa» sin tocar nada entre medias: no es reproducirlo antes.
  tc.turnStarted('t1', 'Arregla el cálculo');
  use('Edit', { file: 'calc.js' });
  use('Bash', { command: 'npm test' }, { failed: true, shell: { command: 'npm test', output: '# fail 1', interrupted: false } });
  use('Bash', { command: 'npm test' }, { shell: { command: 'npm test', output: '# pass 3\n# fail 0', interrupted: false } });
  await tc.settled('t1');
  assert.deepEqual([tc.facts('t1').verdict, tc.facts('t1').failedThenPassed], ['ok', false]);
});

test('unas pruebas en segundo plano solo se dan por vistas con otras terminadas después en esa carpeta', async (t) => {
  const dir = tempDir(t);
  for (const sub of ['a', 'b']) {
    fs.mkdirSync(path.join(dir, sub));
    fs.writeFileSync(path.join(dir, sub, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }));
  }
  const tabs = new Tabs();
  tabs.ensure('t1').folder = dir;
  const tc = createTestReminder({ tabs });
  tc.turnStarted('t1', 'Prueba');
  tc.toolUsed('t1', 'Bash', { command: 'npm test' }, { cwd: path.join(dir, 'a'), background: true, shell: { command: 'npm test', output: '', interrupted: false } });
  tc.toolUsed('t1', 'Bash', { command: 'npm test' }, { cwd: path.join(dir, 'b'), shell: { command: 'npm test', output: '# pass 2\n# fail 0', interrupted: false } });
  await tc.settled('t1');
  assert.equal(tc.facts('t1').launched, true); // las de «a» siguen sin saberse
  tc.toolUsed('t1', 'Bash', { command: 'npm test' }, { cwd: path.join(dir, 'a'), shell: { command: 'npm test', output: '# pass 5\n# fail 0', interrupted: false } });
  await tc.settled('t1');
  assert.equal(tc.facts('t1').launched, false);
});

test('la misma orden fallando tres veces seguidas: que pare, una vez, y no si entre medias cambia código', () => {
  const tabs = new Tabs();
  const logs = [];
  const loops = createLoops({ tabs, log: (x) => logs.push(x) });
  loops.turnStarted('t1');
  const fail = (id, extra = {}) => loops.used('t1', { toolName: 'Bash', toolUseId: id, command: 'npm test', cwd: 'C:/p', failed: true, ...extra });
  assert.equal(fail('a'), false);
  assert.equal(fail('a'), false); // el mismo aviso dos veces cuenta una
  assert.equal(fail('b'), false);
  assert.equal(fail('c'), true); // tercero seguido
  const answer = loops.answer('t1');
  assert.equal(answer.hookSpecificOutput.hookEventName, 'PostToolUseFailure');
  assert.match(answer.hookSpecificOutput.additionalContext, /`npm test` ha fallado 3 veces seguidas/);
  assert.match(answer.hookSpecificOutput.additionalContext, /segunda_opinion/);
  assert.equal(loops.answer('t1'), null);
  assert.equal(fail('d'), false); // ya avisado de esta orden en este turno
  assert.match(logs.join('\n'), /se le pide parar/);
  // Al registro, sin claves.
  loops.turnStarted('t1');
  const secret = (id) => loops.used('t1', { toolName: 'Bash', toolUseId: id, command: 'mysql -u root --password=SuperSecreta123 -e "select 1"', cwd: 'C:/p', failed: true });
  secret('s1'); secret('s2');
  assert.equal(secret('s3'), true);
  assert.doesNotMatch(logs.join('\n'), /SuperSecreta123/);
  // Con cambios de código entre medias es depurar; si sale bien, vuelve a contar; interrumpida no cuenta.
  loops.turnStarted('t1');
  fail('e'); fail('f'); loops.edited('t1');
  assert.equal(fail('g'), false);
  fail('h'); loops.used('t1', { toolName: 'Bash', toolUseId: 'i', command: 'npm test', cwd: 'C:/p', failed: false });
  assert.equal(fail('j'), false);
  assert.equal(fail('k', { interrupted: true }), false);
  // Otra carpeta u otro agente son otra orden.
  loops.turnStarted('t1');
  fail('l'); fail('m', { cwd: 'C:/otra' }); fail('n', { agentId: 'a1' });
  assert.equal(fail('o'), false);
  assert.equal(loops.used('t1', { toolName: 'Read', toolUseId: 'p', command: 'x', failed: true }), false);
});

test('SuperPowers: si parece un fallo, que lo reproduzca antes de arreglarlo, y la tarjeta lo dice', (t) => {
  const dir = tempDir(t);
  const tabs = new Tabs();
  const sp = createSuperpowers({ tabs, now: () => 1000 });
  Object.assign(tabs.ensure('t1'), { superpowers: true, folder: dir });
  sp.turnStarted('t1', 'El total de la factura falla con descuentos, arréglalo');
  assert.match(sp.bugHint('t1'), /reprodúcelo: una prueba que falle/);
  assert.equal(sp.bugHint('t1'), null); // una vez por turno
  sp.toolUsed('t1', 'Edit', path.join(dir, 'src', 'factura.js'));
  assert.equal(sp.willAsk('t1'), true);
  assert.match(sp.answer('t1', { failedThenPassed: false }).reason, /no ha visto una prueba que fallara antes del arreglo/);
  assert.doesNotMatch(sp.answer('t1', { failedThenPassed: true }).reason, /no ha visto una prueba que fallara/);
  assert.equal(sp.summary('t1', { tests: 'ok', facts: { failedThenPassed: true } }).repro, 'ok');

  sp.turnStarted('t1', 'Arregla los colores del botón');
  sp.toolUsed('t1', 'Edit', path.join(dir, 'src', 'boton.css')); // solo se ve: se comprueba con capturas
  sp.willAsk('t1');
  assert.doesNotMatch(sp.answer('t1', {}).reason, /no ha visto una prueba que fallara/);
  assert.equal(sp.summary('t1', { tests: 'none', facts: {} }).repro, 'skip');

  sp.turnStarted('t1', 'Añade un campo de notas');
  assert.equal(sp.bugHint('t1'), null); // no parece un fallo
  tabs.get('t1').superpowers = false;
  sp.turnStarted('t1', 'Arregla el error');
  assert.equal(sp.bugHint('t1'), null); // sin SuperPowers, nada
});

test('con SuperPowers, Haiku contrasta lo que dice con lo visto y devuelve lo que no tiene respaldo', async () => {
  const facts = { verdict: 'failing', tests: { pass: 23, fail: 1 }, files: [{ name: 'iva.js', add: 4, del: 2 }], captures: 0, images: 1 };
  const prompt = deepPrompt('Todo comprobado: las 24 pruebas pasan y lo he revisado con capturas.', facts);
  assert.match(prompt, /Pruebas: la última vez fallaron \(última ejecución: 23 pasan, 1 fallan\)/);
  assert.match(prompt, /iva\.js \(\+4 −2\)/);
  assert.match(prompt, /Capturas de pantalla hechas: 0/);
  const reply = (lista) => async () => ({ code: 0, stdout: JSON.stringify({ type: 'result', is_error: false, result: JSON.stringify({ sin_respaldo: lista }) }) });
  const found = await deep({ last: 'x', facts, exe: 'claude.exe', ask: reply([{ dice: 'las 24 pruebas pasan', visto: '1 falla' }, { dice: '' }]) });
  assert.deepEqual(found, { state: 'found', items: [{ said: 'las 24 pruebas pasan', seen: '1 falla' }] });
  assert.deepEqual(await deep({ last: 'x', facts, exe: 'claude.exe', ask: reply([]) }), { state: 'ok', items: [] });
  assert.equal((await deep({ last: 'x', facts, exe: 'claude.exe', ask: reply([{ otra: 'forma' }]) })).state, 'none'); // no se entiende: no es un «todo cuadra»
  // Lo que se le manda va sin claves, y si la lista de archivos no cabe, lo dice.
  const many = { ...facts, launched: true, files: Array.from({ length: 45 }, (_, i) => ({ name: `f${i}.js`, add: 1, del: 0 })) };
  const sent = deepPrompt('Hecho con Authorization: Bearer abcdefghijklmnopqrstuvwxyz123456.', many);
  assert.doesNotMatch(sent, /abcdefghijklmnopqrstuvwxyz123456/);
  assert.match(sent, /y 5 más \(la lista no está completa/);
  assert.match(sent, /se lanzó en segundo plano/);
  assert.equal((await deep({ last: 'x', facts, exe: 'claude.exe', ask: async () => ({ code: 1, stdout: '' }) })).state, 'none');
  assert.equal((await deep({ last: 'x', facts, exe: null, ask: reply([]) })).state, 'none');
});

test('«pendiente» dicho de otra cosa no quita la afirmación', () => {
  assert.ok(passClaim('Tras completar el trabajo pendiente, las pruebas pasan.'));
  assert.equal(passClaim('Queda pendiente confirmar que las pruebas pasan.'), null);
});

test('una pregunta o algo pendiente en otra parte de la frase no quita la afirmación', () => {
  for (const text of ['Las pruebas pasan, ¿publicamos?', 'Queda documentar el cambio, las pruebas pasan.', 'All tests pass; ready to merge?']) assert.ok(passClaim(text), text);
  for (const text of ['¿Las pruebas pasan, o no?', 'Queda pendiente confirmar que las pruebas pasan.', 'Falta ver que las pruebas pasan, creo.', 'Do all tests pass?']) assert.equal(passClaim(text), null, text);
});
