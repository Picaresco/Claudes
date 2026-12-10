// Los cuatro fallos de SuperPowers que encontró la auditoría del 2026-12-10, con los datos del uso real:
//   1. «Lo que dice, a fondo» marcaba algo en 40 de 40 tareas: no veía las órdenes ejecutadas.
//   2. Lo que Claude cambia con una orden de la terminal no tenía pasada final.
//   3. Tras pedir la pasada, lo que se editara después no lo comprobaba nadie.
//   4. La tarjeta decía «corrigió» de cualquier edición y contaba como probadas tareas sin pruebas.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { createSuperpowers } = require('../src/main/superpowers');
const { createShellChanges } = require('../src/main/shell-changes');
const { createPowerStats } = require('../src/main/power-stats');
const { createTestReminder } = require('../src/main/testcheck');
const { createNarrator } = require('../src/main/narrator');
const { deepPrompt } = require('../src/main/claims');
const { Tabs } = require('../src/main/tabs');
const { tempDir, waitFor } = require('./helpers');

const DIR = path.resolve('proyecto-de-prueba');
function make() {
  const tabs = new Tabs();
  let clock = 1000;
  const logs = [];
  const sp = createSuperpowers({ tabs, now: () => clock, log: (x) => logs.push(x) });
  Object.assign(tabs.ensure('t1'), { superpowers: true, folder: DIR });
  return { sp, tabs, logs, tick: (ms) => { clock += ms; } };
}

// ── 2. Los cambios hechos con órdenes de la terminal ──
test('lo que cambia una orden de la terminal también tiene su pasada final, si es código o algo que se ve', () => {
  const { sp, tabs, logs } = make();
  sp.turnStarted('t1', 'Renombra la función en todo el proyecto');
  sp.toolUsed('t1', 'Bash'); // la orden, por sí sola, no dice que haya cambiado nada
  assert.equal(sp.willAsk('t1'), false);
  // Una orden también deja registros, cachés y datos: eso no es cambiar el proyecto.
  assert.deepEqual(sp.shellChanged('t1', ['salida.log', 'datos/cache.json', 'coverage/lcov.info', '__pycache__/calc.cpython-312.pyc', 'package-lock.json']), []);
  assert.equal(sp.willAsk('t1'), false);
  // Devuelve los que cuentan, para avisar con esos mismos a la revisión de Codex y a las pruebas.
  assert.deepEqual(sp.shellChanged('t1', ['src/calc.js', 'web/estilo.css', 'README.md']), [{ file: 'src/calc.js', diff: null }, { file: 'web/estilo.css', diff: null }]);
  assert.match(logs.join('\n'), /una orden ha cambiado 2 archivos/);
  assert.equal(sp.willAsk('t1'), true);
  const reason = sp.answer('t1').reason;
  assert.match(reason, /cambio pequeño/); // dos archivos: cuenta para el tamaño del cambio
  assert.match(reason, /estilo\.css/); // y lo que se ve, para las capturas
  assert.equal(tabs.get('t1').spLogic, true);
  // Lo que no se entiende no rompe nada.
  for (const bad of [null, undefined, 'src/a.js', [5, null, {}]]) assert.deepEqual(sp.shellChanged('t1', bad), []);
  assert.deepEqual(sp.shellChanged('sin-pestaña', ['a.js']), []);
});

function fakeLook() {
  const calls = [];
  let next = [];
  let fail = null;
  const look = async (folder, last) => {
    calls.push({ folder, hadLast: Boolean(last) });
    if (fail) { const err = new Error(fail); err.why = fail; throw err; }
    const changes = next.map((rel) => ({ rel }));
    next = [];
    return { files: new Map(), skip: [], memo: {}, changes, partial: false };
  };
  return { look, calls, change: (...rels) => { next = rels; }, failWith: (why) => { fail = why; } };
}

test('el detector: foto al empezar el turno y otra tras cada orden de la terminal, solo donde hace falta', async () => {
  const f = fakeLook();
  const found = [];
  const logs = [];
  let wanted = true;
  let folder = DIR;
  const shell = createShellChanges({ look: f.look, folderOf: () => folder, wanted: () => wanted, found: (tabId, files) => found.push([tabId, files]), log: (x) => logs.push(x), wait: 1 });
  const done = async () => { await new Promise((r) => { setTimeout(r, 15); }); await shell.settled('t1'); };

  shell.toolDone('t1', 'Bash'); // sin turno empezado no hay con qué comparar
  await done();
  assert.equal(f.calls.length, 0);

  f.change('viejo.js'); // lo que cambió a mano antes del turno queda dentro de la foto de partida
  shell.turnStarted('t1');
  await done();
  assert.deepEqual(f.calls, [{ folder: DIR, hadLast: false }]);
  assert.deepEqual(found, []);

  for (const tool of ['Read', 'Edit', 'Grep', 'mcp__x__y', null]) shell.toolDone('t1', tool); // solo las órdenes
  await done();
  assert.equal(f.calls.length, 1);

  f.change('src/calc.js', 'salida.log');
  shell.toolDone('t1', 'Bash');
  shell.toolDone('t1', 'PowerShell'); // dos seguidas, una sola foto
  await done();
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[1].hadLast, true); // compara con la anterior
  assert.deepEqual(found, [['t1', ['src/calc.js', 'salida.log']]]);

  shell.toolDone('t1', 'Bash'); // una orden que no cambia nada no avisa
  await done();
  assert.equal(found.length, 1);

  // Un fallo pasajero: no se mira más en ese turno, y en el siguiente se vuelve a intentar.
  f.failWith('slow');
  shell.toolDone('t1', 'Bash');
  await done();
  assert.match(logs.join('\n'), /no se mira .*\(slow\)/);
  const before = f.calls.length;
  shell.toolDone('t1', 'Bash');
  await done();
  assert.equal(f.calls.length, before);
  f.failWith(null);
  shell.turnStarted('t1');
  await done(); // la foto de partida del turno nuevo
  f.change('otro.js');
  shell.toolDone('t1', 'Bash');
  await done();
  assert.deepEqual(found[1], ['t1', ['otro.js']]);

  // Una carpeta demasiado grande no se vuelve a intentar.
  f.failWith('big');
  shell.turnStarted('t1');
  await done();
  f.failWith(null);
  const stuck = f.calls.length;
  shell.turnStarted('t1');
  shell.toolDone('t1', 'Bash');
  await done();
  assert.equal(f.calls.length, stuck);

  // Otra carpeta empieza de cero; sin SuperPowers, ni se mira ni se guarda nada.
  shell.forget('t1');
  folder = path.resolve('otra-carpeta');
  shell.turnStarted('t1');
  await done();
  assert.deepEqual(f.calls[f.calls.length - 1], { folder, hadLast: false });
  wanted = false;
  const quiet = f.calls.length;
  shell.turnStarted('t1');
  shell.toolDone('t1', 'Bash');
  await done();
  assert.equal(f.calls.length, quiet);
});

test('lo que se ve tras una orden de un turno anterior ya no cuenta para el nuevo', async () => {
  let release = null;
  let looks = 0;
  const found = [];
  const look = async () => {
    looks += 1;
    if (looks === 2) await new Promise((r) => { release = r; }); // la foto de después de la orden tarda
    return { files: new Map(), skip: [], memo: {}, changes: looks === 2 ? [{ rel: 'tarde.js' }] : [], partial: false };
  };
  const shell = createShellChanges({ look, folderOf: () => DIR, found: (tabId, files) => found.push(files), wait: 1 });
  shell.turnStarted('t1');
  shell.toolDone('t1', 'Bash');
  await waitFor(() => release);
  shell.turnStarted('t1'); // el usuario ya ha escrito otra cosa
  release();
  await shell.settled('t1');
  assert.deepEqual(found, []);
});

// ── 3. Lo que se edita después de pedir la pasada ──
test('tras la pasada: tocar código o pruebas pide comprobarlo otra vez; un documento, no', () => {
  const { sp } = make();
  sp.turnStarted('t1', 'Arregla el cálculo');
  sp.toolUsed('t1', 'Edit', 'src/calc.js', DIR);
  assert.equal(sp.editedAfterPass('t1'), false); // aún no se le ha pedido la pasada
  assert.equal(sp.willAsk('t1'), true);
  assert.equal(sp.editedAfterPass('t1'), false);
  sp.toolUsed('t1', 'Edit', 'README.md', DIR);
  sp.toolUsed('t1', 'Write', path.resolve('temporal-de-claude', 'comprobar.js'), DIR); // un guion de fuera
  assert.equal(sp.editedAfterPass('t1'), false);
  sp.toolUsed('t1', 'Write', 'test/calc.test.js', DIR);
  assert.equal(sp.editedAfterPass('t1'), true);
  // También si lo cambia con una orden.
  sp.turnStarted('t1', 'Otra');
  sp.toolUsed('t1', 'Edit', 'src/calc.js', DIR);
  sp.willAsk('t1');
  assert.equal(sp.editedAfterPass('t1'), false);
  sp.shellChanged('t1', ['src/iva.js']);
  assert.equal(sp.editedAfterPass('t1'), true);
  assert.equal(sp.editedAfterPass('sin-pestaña'), false);
});

function reminderWith(t) {
  const dir = tempDir(t);
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }));
  const tabs = new Tabs();
  tabs.ensure('t1').folder = dir;
  const reminder = createTestReminder({ tabs, log: () => {} });
  const use = (tool, input, extra = {}) => reminder.toolUsed('t1', tool, input, { cwd: dir, ...extra });
  return { reminder, use };
}

test('el recordatorio de pruebas, tras la pasada: no repite «pásalas», pero sí dice que fallan', async (t) => {
  const { reminder, use } = reminderWith(t);
  reminder.turnStarted('t1', 'Arregla el cálculo');
  use('Edit', { file: 'src/calc.js' });
  await reminder.settled('t1');
  // La pasada ya le pidió pasarlas y no ha cambiado nada después: no se insiste…
  assert.equal(reminder.willAsk('t1', { run: false }), false);
  // …y no se gasta el aviso: si después cambia código, se le recuerda (una vez).
  assert.equal(reminder.willAsk('t1', { run: true }), true);
  assert.match(reminder.answer('t1').reason, /pruebas/);
  assert.equal(reminder.willAsk('t1'), false);

  // Si las pasa y fallan, se le dice aunque ya haya tenido su pasada.
  reminder.turnStarted('t1', 'Otra cosa');
  use('Edit', { file: 'src/calc.js' });
  use('Bash', { command: 'npm test' }, { failed: true, shell: { command: 'npm test', output: 'Exit code 1\n# fail 1', interrupted: false } });
  await reminder.settled('t1');
  assert.equal(reminder.willAsk('t1', { run: false }), true);
  assert.match(reminder.answer('t1').reason, /han terminado con error/);
  assert.equal(reminder.willAsk('t1', { run: false }), false); // una vez
});

// ── 4. Las cifras de la tarjeta ──
test('la medida separa qué tocó tras la pasada: código, pruebas o solo un documento', () => {
  const { sp, tick } = make();
  const run = (after) => {
    sp.turnStarted('t1', 'Arregla el cálculo');
    sp.toolUsed('t1', 'Edit', 'src/calc.js', DIR);
    sp.willAsk('t1');
    for (const file of after) sp.toolUsed('t1', 'Edit', file, DIR);
    tick(60_000);
    return sp.turnEnded('t1', 'ok', { ran: true });
  };
  assert.deepEqual(run([]), { mode: 'with', seconds: 60, fixed: false, code: false, added: false, tests: 'ok', ran: true });
  // Retocar el README no es corregir nada: «volvió a cambiar algo», y ya.
  assert.deepEqual(run(['README.md', 'docs/guia.txt']), { mode: 'with', seconds: 60, fixed: true, code: false, added: false, tests: 'ok', ran: true });
  // Una prueba nueva es añadir pruebas, no corregir el código.
  for (const file of ['test/calc.test.js', 'src/calc.spec.ts', 'tests/test_calc.py', 'src/__tests__/calc.js', 'e2e/compra.js']) {
    assert.deepEqual(run([file]), { mode: 'with', seconds: 60, fixed: true, code: false, added: true, tests: 'ok', ran: true }, file);
  }
  assert.deepEqual(run(['src/calc.js', 'test/calc.test.js', 'web/estilo.css']), { mode: 'with', seconds: 60, fixed: true, code: true, added: true, tests: 'ok', ran: true });
  // «contest.js» o «latest.py» no son pruebas.
  assert.equal(run(['src/contest.js']).added, false);
  assert.equal(run(['src/latest.py']).code, true);
});

test('las cifras: «probada» es que se vio pasar alguna prueba, y el detalle solo cuenta desde que se apunta', () => {
  const saved = {};
  const stats = createPowerStats({ store: { get: (k, f) => (k in saved ? saved[k] : f), set: (k, v) => { saved[k] = v; } } });
  // Lo ya acumulado (sin detalle) se conserva tal cual.
  saved.powerStats = { [path.resolve('C:/p').toLowerCase()]: { with: { turns: 31, seconds: 43840, fixed: 4, tested: 21, green: 21 }, without: { turns: 60, seconds: 46318, fixed: 0, tested: 39, green: 34 }, codex: 31, since: 1 } };
  const old = createPowerStats({ store: { get: (k, f) => (k in saved ? saved[k] : f), set: (k, v) => { saved[k] = v; } } });
  assert.deepEqual(old.get('C:/p').with, { turns: 31, minutes: 23.6, fixed: 4, tested: 21, green: 21, detail: 0, code: 0, added: 0 });
  // Lo nuevo se suma encima, con su detalle aparte.
  old.record('C:/p', { mode: 'with', seconds: 60, fixed: true, code: false, added: true, tests: 'ok', ran: true });
  old.record('C:/p', { mode: 'with', seconds: 60, fixed: true, code: true, added: false, tests: 'pending', ran: true });
  old.record('C:/p', { mode: 'with', seconds: 60, fixed: false, code: false, added: false, tests: 'pending', ran: false }); // pendientes que nunca se lanzaron
  old.record('C:/p', { mode: 'with', seconds: 60, fixed: false, code: false, added: false, tests: 'none', ran: false });
  const now = old.get('C:/p').with;
  assert.deepEqual([now.turns, now.fixed, now.tested, now.green, now.detail, now.code, now.added], [35, 6, 23, 22, 4, 1, 1]);

  // Sin saber si se lanzaron (un aviso antiguo), vale el veredicto, como antes.
  stats.record('C:/q', { mode: 'with', seconds: 60, fixed: false, tests: 'pending' });
  assert.deepEqual(stats.get('C:/q').with, { turns: 1, minutes: 1, fixed: 0, tested: 1, green: 0, detail: 0, code: 0, added: 0 });
});

// ── 1. «Lo que dice, a fondo» ──
test('a quien contrasta lo que dice Claude se le cuentan las órdenes ejecutadas y las demás herramientas', () => {
  const facts = {
    verdict: 'ok', tests: { pass: 12, fail: 0 }, files: [{ name: 'src/calc.js', add: 6, del: 2 }], captures: 0, images: 0,
    commands: [{ command: 'npx eslint .', failed: false }, { command: 'node scripts/check.mjs', failed: true }, { command: 'curl -H "Authorization: Bearer abcdefghijklmnopqrstuvwxyz123456" https://x', failed: false }],
    tools: [['mcp__navegador__abrir', 3], ['WebFetch', 1]],
  };
  const prompt = deepPrompt('El lint no da errores.', facts);
  assert.match(prompt, /Órdenes de terminal ejecutadas \(3\): `npx eslint \.`; `node scripts\/check\.mjs` \(terminó con error\); `curl /);
  assert.ok(!prompt.includes('abcdefghijklmnopqrstuvwxyz123456')); // sin claves, también en las órdenes
  assert.match(prompt, /Otras herramientas usadas: mcp__navegador__abrir ×3, WebFetch\./);
  // La regla: solo lo que contradice lo visto o tendría que constar y no consta; en la duda, nada.
  assert.match(prompt, /contradigan lo visto/);
  assert.match(prompt, /tendría que constar en lo visto y no consta/);
  assert.match(prompt, /Ante la duda, no la señales/);
  assert.match(prompt, /mensajes anteriores de la conversación/);
  // Sin órdenes ni herramientas se dice así, y unos datos antiguos (sin esos campos) no rompen nada.
  assert.match(deepPrompt('x', { verdict: 'none', files: [] }), /Órdenes de terminal ejecutadas \(0\): ninguna\.\n- Otras herramientas usadas: ninguna\./);
  assert.match(deepPrompt('x', { commands: 'mal', tools: [5, null] }), /ejecutadas \(0\): ninguna/);
  // Con muchas, las últimas, y avisando de que hubo más.
  const many = deepPrompt('x', { commands: Array.from({ length: 55 }, (_, i) => ({ command: `orden-${i}`, failed: false })) });
  assert.ok(!many.includes('`orden-14`'));
  assert.ok(many.includes('`orden-15`') && many.includes('`orden-54`'));
  assert.match(many, /ejecutadas \(55\).*antes hubo 15 más/);
});

test('el panel apunta las órdenes y herramientas de cada tarea y se las pasa al contraste', async (t) => {
  const dir = tempDir(t);
  const tabs = new Map([['t1', { name: 'Prueba', folder: dir }]]);
  const deep = [];
  const ok = (text) => ({ code: 0, stdout: JSON.stringify({ type: 'result', is_error: false, result: text }) });
  const narrator = createNarrator({
    tabs, gather: 30, gap: 0, claimsDelay: 20, findClaude: () => 'claude.exe', workDir: () => dir, send: () => {},
    run: async (_cmd, input) => {
      if (/Lo que ClaudHome ha visto/.test(input)) { deep.push(input); return ok(JSON.stringify({ sin_respaldo: [] })); }
      return ok(JSON.stringify({ lineas: [{ tipo: 'otro', texto: 'Sigo' }] }));
    },
  });
  t.after(() => narrator.stop());
  const ev = (event, extra = {}) => narrator.event('t1', { event, cwd: dir, ...extra, narr: { input: {}, ...(extra.narr || {}) } });
  ev('UserPromptSubmit', { request: 'Arregla el cálculo' });
  ev('PostToolUse', { toolName: 'Bash', toolUseId: 'a1', toolInput: { command: 'npx eslint .\n  --max-warnings 0' } });
  ev('PostToolUseFailure', { toolName: 'PowerShell', toolUseId: 'a2', toolInput: { command: 'npm test' }, narr: { error: 'Exit code 1' } });
  ev('PostToolUse', { toolName: 'Read', toolUseId: 'a3', toolInput: { file: 'calc.js' } }); // leer no comprueba nada
  ev('PostToolUse', { toolName: 'mcp__navegador__abrir', toolUseId: 'a4', toolInput: { summary: 'localhost' } });
  ev('PostToolUse', { toolName: 'mcp__navegador__abrir', toolUseId: 'a5', toolInput: { summary: 'localhost' } });
  ev('PostToolUse', { toolName: 'Bash', toolUseId: 'a6', toolInput: {} }); // sin orden: nada
  ev('Stop', { superPass: { tests: 'failing', captures: 'skip', captured: 0, visual: [], codex: false, seconds: 3 }, narr: { last: 'El lint no da errores y lo he abierto en el navegador.' } });
  await waitFor(() => deep.length === 1);
  assert.match(deep[0], /Órdenes de terminal ejecutadas \(2\): `npx eslint \. --max-warnings 0`; `npm test` \(terminó con error\)\./);
  assert.match(deep[0], /Otras herramientas usadas: mcp__navegador__abrir ×2\./);
  // Cada tarea, las suyas.
  ev('UserPromptSubmit', { request: 'Otra cosa' });
  ev('Stop', { superPass: { tests: 'none', captures: 'skip', captured: 0, visual: [], codex: false, seconds: 1 }, narr: { last: 'Hecho.' } });
  await waitFor(() => deep.length === 2);
  assert.match(deep[1], /ejecutadas \(0\): ninguna/);
});
