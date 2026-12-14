// La revisión de Codex junto a la pasada final de SuperPowers (src/main/review.js): solo con Claude
// parado (lo que se comprueba antes de enviar es lo que ve Codex), las dos rondas, la clave que ha
// escrito Claude y lo que pasa si se interrumpe.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { FOLLOW_NOTE } = require('../src/main/review');
const { waitFor } = require('./helpers');
const { SAMPLE, makeReview, gitRepo } = require('./revision-helpers');

const MAIN = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'main.js'), 'utf8');

test('tras el recordatorio de pruebas, Codex revisa en el Stop siguiente', (t) => {
  const { review, tabs } = makeReview(t);
  tabs.ensure('t1').folder = 'C:\\x';
  review.turnStarted('t1', 'Cambia a');
  review.toolUsed('t1', 'Edit', 'a.js');
  tabs.get('t1').testsAsked = true; // el primer Stop fue para pedirle las pruebas
  assert.equal(review.willReview('t1', { event: 'Stop', stopHookActive: true }), true);
});

test('con SuperPowers, Codex no revisa mientras Claude hace la pasada: revisa al terminarla, con todo lo que cambió', async (t) => {
  const dir = gitRepo(t);
  const checked = [];
  const { review, tabs, calls } = makeReview(t, {
    enabled: false, extraFor: () => true,
    checkSecrets: async (cwd) => { checked.push(cwd); return { ok: true, files: [] }; },
  });
  tabs.ensure('t1').folder = dir;
  review.turnStarted('t1', 'Cambia a');
  review.toolUsed('t1', 'Edit', path.join(dir, 'a.js'), dir);
  // Primer Stop: ClaudHome le pide la pasada final. Mientras la hace, nada sale hacia Codex.
  assert.equal(review.startEarly, undefined);
  assert.doesNotMatch(MAIN, /startEarly|startFollow/);
  review.toolUsed('t1', 'Edit', path.join(dir, 'a.js'), dir); // la pasada cambia código
  await new Promise((resolve) => { setTimeout(resolve, 20); });
  assert.equal(checked.length, 0);
  assert.equal(calls.length, 0);
  // Segundo Stop: Claude ha terminado la pasada y está parado; ahora se comprueba y revisa.
  tabs.get('t1').superAsked = true;
  assert.equal(review.willReview('t1', { event: 'Stop', stopHookActive: true }), true);
  const answer = await review.onStop('t1', { event: 'Stop', cwd: dir }, new AbortController().signal);
  assert.equal(checked.length, 1);
  assert.equal(calls.length, 1);
  assert.equal(answer.decision, 'block');
  assert.match(answer.reason, /\[P1\] Await transcript reads/);
  assert.ok(!answer.reason.startsWith(FOLLOW_NOTE)); // es la primera ronda
});

test('con SuperPowers, si Codex encuentra algo, revisa otra vez cuando Claude termina de corregir; dos rondas como mucho', async (t) => {
  const dir = gitRepo(t);
  const replies = [SAMPLE, 'Findings:\n- [P2] Falta validar el valor nuevo — a.js:3\n  Detalle.\n'];
  const { review, tabs, calls } = makeReview(t, {
    enabled: false, extraFor: () => true,
    reviewChanges: async () => ({ ok: true, code: 0, text: replies[calls.length - 1], log: '', seconds: 20, aborted: false }),
  });
  tabs.ensure('t1').folder = dir;
  review.turnStarted('t1', 'Añade los filtros');
  review.toolUsed('t1', 'Edit', path.join(dir, 'a.js'), dir);
  tabs.get('t1').superAsked = true;
  assert.equal(review.willReview('t1', { event: 'Stop', stopHookActive: true }), true);
  const first = await review.onStop('t1', { event: 'Stop', cwd: dir });
  assert.match(first.reason, /\[P1\] Await transcript reads/);
  assert.doesNotMatch(first.reason, /no volverá a revisar/); // se le dice que habrá otra ronda si cambia algo
  assert.match(first.reason, /Codex lo revisará otra vez cuando termines/);
  // Claude corrige: mientras trabaja, Codex no mira nada.
  review.toolUsed('t1', 'Edit', path.join(dir, 'a.js'), dir);
  await new Promise((resolve) => { setTimeout(resolve, 20); });
  assert.equal(calls.length, 1);
  // Termina de corregir (el Stop viene tras el aviso de ClaudHome): la segunda ronda.
  assert.equal(review.willReview('t1', { event: 'Stop', stopHookActive: true }), true);
  const second = await review.onStop('t1', { event: 'Stop', cwd: dir });
  assert.equal(calls.length, 2);
  assert.ok(second.reason.startsWith(FOLLOW_NOTE));
  assert.match(second.reason, /Falta validar el valor nuevo/);
  assert.match(second.reason, /Codex no volverá a revisar en este turno/);
  assert.equal(calls[1].effort, 'medium');
  // Y ahí se acaba: no hay una tercera.
  review.toolUsed('t1', 'Edit', path.join(dir, 'a.js'), dir);
  assert.equal(review.willReview('t1', { event: 'Stop', stopHookActive: true }), false);
  assert.equal(calls.length, 2);
});

test('no hay segunda ronda si Claude no cambia nada tras la primera, ni sin SuperPowers', async (t) => {
  const dir = gitRepo(t);
  // Con SuperPowers, Codex encuentra algo y Claude decide no tocar nada (con su motivo).
  const a = makeReview(t, { enabled: false, extraFor: () => true });
  a.tabs.ensure('t1').folder = dir;
  a.review.turnStarted('t1', 'Cambia a');
  a.review.toolUsed('t1', 'Edit', path.join(dir, 'a.js'), dir);
  a.tabs.get('t1').superAsked = true;
  a.review.willReview('t1', { event: 'Stop', stopHookActive: true });
  assert.equal((await a.review.onStop('t1', { event: 'Stop', cwd: dir })).decision, 'block');
  assert.equal(a.review.willReview('t1', { event: 'Stop', stopHookActive: true }), false);
  // Sin hallazgos en la primera: tampoco, aunque luego cambie algo.
  const b = makeReview(t, { enabled: false, extraFor: () => true, result: { ok: true, code: 0, text: 'The change looks correct.\n', log: '', seconds: 5, aborted: false } });
  b.tabs.ensure('t1').folder = dir;
  b.review.turnStarted('t1', 'Cambia a');
  b.review.toolUsed('t1', 'Edit', path.join(dir, 'a.js'), dir);
  b.tabs.get('t1').superAsked = true;
  b.review.willReview('t1', { event: 'Stop', stopHookActive: true });
  assert.equal(await b.review.onStop('t1', { event: 'Stop', cwd: dir }), null);
  b.review.toolUsed('t1', 'Edit', path.join(dir, 'a.js'), dir);
  assert.equal(b.review.willReview('t1', { event: 'Stop', stopHookActive: true }), false);
  // Con «Codex asesora» y sin SuperPowers: una ronda, como siempre.
  const c = makeReview(t);
  c.tabs.ensure('t1').folder = dir;
  c.review.turnStarted('t1', 'Cambia a');
  c.review.toolUsed('t1', 'Edit', path.join(dir, 'a.js'), dir);
  c.review.willReview('t1', { event: 'Stop' });
  const only = await c.review.onStop('t1', { event: 'Stop', cwd: dir });
  assert.equal(only.decision, 'block');
  assert.match(only.reason, /Codex no volverá a revisar en este turno/);
  c.review.toolUsed('t1', 'Edit', path.join(dir, 'a.js'), dir);
  assert.equal(c.review.willReview('t1', { event: 'Stop', stopHookActive: true }), false);
  assert.equal(c.calls.length, 1);
  // Un turno nuevo empieza sin rondas pendientes.
  a.review.turnStarted('t1', 'Otra cosa');
  a.tabs.get('t1').superAsked = false; // (superpowers.js lo pone a cero en cada turno)
  a.review.toolUsed('t1', 'Edit', path.join(dir, 'a.js'), dir);
  assert.equal(a.review.willReview('t1', { event: 'Stop', stopHookActive: true }), false); // tras otro aviso que no es de ClaudHome
  assert.equal(a.review.willReview('t1', { event: 'Stop' }), true);
});

test('si se apaga SuperPowers justo antes de lanzar Codex, no se envía nada', async (t) => {
  const dir = gitRepo(t);
  let powers = true;
  const b = makeReview(t, { enabled: false, extraFor: () => powers, checkLogin: async () => { powers = false; return true; } });
  b.tabs.ensure('t1').folder = dir;
  b.review.turnStarted('t1', 'Cambia a');
  b.review.toolUsed('t1', 'Edit', path.join(dir, 'a.js'), dir);
  assert.equal(b.review.willReview('t1', { event: 'Stop', stopHookActive: false }), true);
  assert.equal(await b.review.onStop('t1', { event: 'Stop', cwd: dir }), null);
  assert.equal(b.calls.length, 0);
  assert.equal(b.sent.at(-1)[2].state, 'nothing');
});

test('con SuperPowers, si Codex no revisa por una clave que ha escrito Claude, se le pide quitarla y luego revisa', async (t) => {
  const dir = gitRepo(t);
  let flagged = true;
  const { review, tabs, calls, logs } = makeReview(t, {
    enabled: false, extraFor: () => true,
    checkSecrets: async () => (flagged ? { ok: true, files: ['test_x.py'] } : { ok: true, files: [], lines: 10, paths: ['test_x.py'] }),
  });
  tabs.ensure('t1').folder = dir;
  review.turnStarted('t1', 'Añade pruebas');
  review.toolUsed('t1', 'Write', path.join(dir, 'test_x.py'));
  tabs.get('t1').superAsked = true;
  review.willReview('t1', { event: 'Stop', stopHookActive: true });
  const ask = await review.onStop('t1', { event: 'Stop', cwd: dir });
  assert.equal(ask.decision, 'block');
  assert.match(ask.reason, /test_x\.py lleva algo con pinta de clave/);
  assert.match(ask.reason, /secrets\.token_hex\(\)/);
  assert.ok(logs.some((l) => /no deje escrita la clave/.test(l)));
  assert.equal(calls.length, 0); // a Codex no se le ha enviado nada
  // Claude genera el valor en vez de escribirlo: ahora sí revisa Codex.
  flagged = false;
  review.toolUsed('t1', 'Edit', path.join(dir, 'test_x.py'));
  assert.equal(review.willReview('t1', { event: 'Stop', stopHookActive: true }), true);
  const answer = await review.onStop('t1', { event: 'Stop', cwd: dir });
  assert.equal(calls.length, 1);
  assert.equal(answer.decision, 'block'); // los hallazgos de SAMPLE
});

test('la petición de quitar la clave solo se hace una vez, con SuperPowers y si la ha escrito Claude', async (t) => {
  const dir = gitRepo(t);
  const secret = async () => ({ ok: true, files: ['config.py'] });
  // Un archivo con clave que no ha tocado Claude: no se le pide nada.
  const a = makeReview(t, { enabled: false, extraFor: () => true, checkSecrets: secret });
  a.tabs.ensure('t1').folder = dir;
  a.review.turnStarted('t1', 'Cambia a');
  a.review.toolUsed('t1', 'Edit', path.join(dir, 'a.js'));
  a.review.willReview('t1', { event: 'Stop' });
  assert.equal(await a.review.onStop('t1', { event: 'Stop', cwd: dir }), null);
  // Sin SuperPowers («Codex asesora»), tampoco: como siempre, se avisa en la pestaña.
  const b = makeReview(t, { checkSecrets: secret });
  b.tabs.ensure('t1').folder = dir;
  b.review.turnStarted('t1', 'Cambia config');
  b.review.toolUsed('t1', 'Edit', path.join(dir, 'config.py'));
  b.review.willReview('t1', { event: 'Stop' });
  assert.equal(await b.review.onStop('t1', { event: 'Stop', cwd: dir }), null);
  // Con SuperPowers y escrita por Claude: una vez; si la deja, la segunda vez ya no se insiste.
  const c = makeReview(t, { enabled: false, extraFor: () => true, checkSecrets: secret });
  c.tabs.ensure('t1').folder = dir;
  c.review.turnStarted('t1', 'Cambia config');
  c.review.toolUsed('t1', 'Edit', path.join(dir, 'config.py'));
  c.review.willReview('t1', { event: 'Stop' });
  assert.equal((await c.review.onStop('t1', { event: 'Stop', cwd: dir })).decision, 'block');
  c.review.toolUsed('t1', 'Edit', path.join(dir, 'config.py'));
  c.review.willReview('t1', { event: 'Stop', stopHookActive: true });
  c.tabs.get('t1').superAsked = true;
  c.review.willReview('t1', { event: 'Stop', stopHookActive: true });
  assert.equal(await c.review.onStop('t1', { event: 'Stop', cwd: dir }), null);
});

test('al parar a Claude mientras Codex revisa, lo que llegue tarde no cambia nada', async (t) => {
  const dir = gitRepo(t);
  let answer;
  let signal;
  const { review, tabs, sent } = makeReview(t, {
    reviewChanges: (opts) => { signal = opts.signal; return new Promise((resolve) => { answer = resolve; }); },
  });
  tabs.ensure('t1').folder = dir;
  review.turnStarted('t1', 'Cambia a');
  review.toolUsed('t1', 'Edit', path.join(dir, 'a.js'), dir);
  assert.equal(review.willReview('t1', { event: 'Stop' }), true);
  const pending = review.onStop('t1', { event: 'Stop', cwd: dir });
  await waitFor(() => Boolean(answer));
  review.interrupted('t1');
  review.interrupted('otra'); // una pestaña que no existe
  assert.equal(signal.aborted, true); // Codex se para
  const before = sent.length;
  answer({ ok: true, code: 0, text: SAMPLE, log: '', seconds: 9, aborted: false }); // ya había acabado
  assert.equal(await pending, null);
  assert.equal(sent.length, before);
  assert.equal(review.willReview('t1', { event: 'Stop' }), false);
  // El siguiente mensaje empieza como siempre.
  review.turnStarted('t1', 'Otra vez');
  review.toolUsed('t1', 'Edit', path.join(dir, 'a.js'), dir);
  assert.equal(review.willReview('t1', { event: 'Stop' }), true);
  // Tanto con el hook Interrupt como con el apaño de interrupted.js, al parar se avisa a la revisión.
  assert.match(MAIN, /const userStopped = \(tabId[^)]*\) => \{[\s\S]{0,200}review\.interrupted\(tabId\);/);
  assert.match(MAIN, /stopped: \(tabId\) => userStopped\(tabId\)/);
  assert.match(MAIN, /event\.event === 'Interrupt'\) \{\s*if \(!event\.fromAgent\) userStopped\(/); // un agente parado no para el turno
});

test('una clave que Claude tiene que quitar no gasta ni reinicia las rondas: dos revisiones de Codex como mucho', async (t) => {
  const dir = gitRepo(t);
  let flagged = false;
  const { review, tabs, calls, sent } = makeReview(t, {
    enabled: false, extraFor: () => true,
    checkSecrets: async () => (flagged ? { ok: true, files: ['test_x.py'] } : { ok: true, files: [], lines: 4, paths: ['a.js'] }),
  });
  tabs.ensure('t1').folder = dir;
  review.turnStarted('t1', 'Cambia a');
  review.toolUsed('t1', 'Edit', path.join(dir, 'a.js'), dir);
  tabs.get('t1').superAsked = true;
  review.willReview('t1', { event: 'Stop', stopHookActive: true });
  assert.equal((await review.onStop('t1', { event: 'Stop', cwd: dir })).decision, 'block'); // primera ronda
  // Al corregir, Claude deja escrita una clave de mentira: no se envía y se le pide quitarla.
  flagged = true;
  review.toolUsed('t1', 'Write', path.join(dir, 'test_x.py'), dir);
  assert.equal(review.willReview('t1', { event: 'Stop', stopHookActive: true }), true);
  const ask = await review.onStop('t1', { event: 'Stop', cwd: dir });
  assert.match(ask.reason, /lleva algo con pinta de clave/);
  // A la interfaz y al panel no les llega como final («secret»): Claude sigue.
  assert.deepEqual(sent.slice(-1).map(([, , r]) => r.state), ['secret-ask']);
  assert.ok(!sent.some(([, , r]) => r.state === 'secret'));
  // La quita: esa es la segunda ronda (no una primera nueva) y es la última.
  flagged = false;
  review.toolUsed('t1', 'Edit', path.join(dir, 'test_x.py'), dir);
  assert.equal(review.willReview('t1', { event: 'Stop', stopHookActive: true }), true);
  const second = await review.onStop('t1', { event: 'Stop', cwd: dir });
  assert.ok(second.reason.startsWith(FOLLOW_NOTE));
  review.toolUsed('t1', 'Edit', path.join(dir, 'a.js'), dir);
  assert.equal(review.willReview('t1', { event: 'Stop', stopHookActive: true }), false);
  assert.equal(calls.length, 2);
});

test('la petición de quitar una clave no da la tarea por terminada en la interfaz, el panel ni las estadísticas', (t) => {
  const ui = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'ui', 'session-events.js'), 'utf8');
  assert.match(ui, /if \(r\.state === 'secret-ask'\) \{ setStatus\(view, 'working'\); return; \}/);
  assert.match(MAIN, /const REVIEW_FINAL = new Set\(\[(?![^\]]*secret-ask)[^\]]*\]\)/);
  const { createNarrator } = require('../src/main/narrator');
  const { tempDir } = require('./helpers');
  const dir = tempDir(t);
  const narrator = createNarrator({ tabs: new Map([['t1', { name: 'Prueba', folder: dir }]]), gather: 30, gap: 0, findClaude: () => 'claude.exe', workDir: () => dir, send: () => {}, run: async () => ({ code: 1, stdout: '' }) });
  t.after(() => narrator.stop());
  const ev = (event, extra = {}) => narrator.event('t1', { event, cwd: dir, ...extra, narr: { input: {}, ...(extra.narr || {}) } });
  ev('UserPromptSubmit', { request: 'Cambia a' });
  ev('PreToolUse', { toolName: 'Edit', toolUseId: 'e1', narr: { input: { file_path: 'a.js' } } });
  ev('Stop', { reviewing: true, superPass: { tests: 'ok', captures: 'skip', captured: 0, lacking: [], visual: [], codex: true, seconds: 3 }, narr: { last: 'Hecho.' } });
  narrator.review('t1', { state: 'secret-ask', files: ['test_x.py'] });
  assert.equal(narrator.get('t1').tasks.at(-1).state, 'running');
  const card = () => narrator.get('t1').entries.find((e) => e.kind === 'pass');
  assert.equal(card().pass.codex, 'running'); // Codex aún no ha dicho nada
  ev('Stop', { reviewing: true, narr: { last: 'Ya no queda escrita.' } });
  narrator.review('t1', { state: 'clean', seconds: 5 });
  assert.equal(narrator.get('t1').tasks.at(-1).state, 'done');
  assert.equal(card().pass.codex, 'clean');
});
