// La revisión de Codex junto a la pasada final de SuperPowers (src/main/review.js): las dos rondas,
// la clave que ha escrito Claude y lo que pasa si se interrumpe.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { EARLY_NOTE, FOLLOW_NOTE, FOLLOW_SOON } = require('../src/main/review');
const { waitFor } = require('./helpers');
const { SAMPLE, makeReview, gitRepo } = require('./revision-helpers');

test('tras el recordatorio de pruebas, Codex revisa en el Stop siguiente', (t) => {
  const { review, tabs } = makeReview(t);
  tabs.ensure('t1').folder = 'C:\\x';
  review.turnStarted('t1', 'Cambia a');
  review.toolUsed('t1', 'Edit', 'a.js');
  tabs.get('t1').testsAsked = true; // el primer Stop fue para pedirle las pruebas
  assert.equal(review.willReview('t1', { event: 'Stop', stopHookActive: true }), true);
});

test('con SuperPowers, Codex revisa a la vez que la pasada final y lo encontrado llega al terminarla', async (t) => {
  const dir = gitRepo(t);
  let finish;
  const { review, tabs, calls, logs } = makeReview(t, { reviewChanges: () => new Promise((resolve) => { finish = resolve; }) });
  tabs.ensure('t1').folder = dir;
  review.turnStarted('t1', 'Cambia a');
  review.toolUsed('t1', 'Edit');
  assert.equal(review.startEarly('t1'), true); // primer Stop: se le pide la pasada y Codex empieza
  assert.equal(review.startEarly('t1'), false); // una sola vez
  await waitFor(() => calls.length === 1);
  assert.ok(logs.some((l) => /a la vez que la pasada final/.test(l)));
  // Claude acaba la pasada (segundo Stop) antes que Codex: se espera a lo que diga.
  tabs.get('t1').superAsked = true;
  assert.equal(review.willReview('t1', { event: 'Stop', stopHookActive: true }), true);
  const pending = review.onStop('t1', { event: 'Stop', cwd: dir }, new AbortController().signal);
  finish({ ok: true, code: 0, text: SAMPLE, log: '', seconds: 30, aborted: false });
  const answer = await pending;
  assert.equal(answer.decision, 'block');
  assert.ok(answer.reason.startsWith(EARLY_NOTE));
  assert.match(answer.reason, /\[P1\] Await transcript reads/);
  assert.equal(calls.length, 1); // no se revisa dos veces
  assert.equal(await review.onStop('t1', { event: 'Stop', cwd: dir }), null);
});

test('la revisión lanzada con la pasada no empieza sin motivo y se para si cambia el turno o se interrumpe', async (t) => {
  const dir = gitRepo(t);
  const signals = [];
  const { review, tabs, calls } = makeReview(t, {
    reviewChanges: (opts) => new Promise((resolve) => {
      signals.push(opts.signal);
      opts.signal.addEventListener('abort', () => resolve({ ok: false, aborted: true, code: 1, seconds: 1, text: '', log: '' }));
    }),
  });
  tabs.ensure('t1').folder = dir;
  review.turnStarted('t1', 'Explícame a');
  assert.equal(review.startEarly('t1'), false); // sin editar nada, no
  review.toolUsed('t1', 'Edit');
  assert.equal(review.startEarly('t1'), true);
  await waitFor(() => calls.length === 1);
  review.turnStarted('t1', 'Otra cosa'); // el usuario sigue: la de antes se para
  assert.equal(signals[0].aborted, true);
  // Interrumpido mientras se espera lo que diga Codex: se para y Claude termina sin más.
  review.toolUsed('t1', 'Edit');
  review.startEarly('t1');
  await waitFor(() => calls.length === 2);
  tabs.get('t1').superAsked = true;
  review.willReview('t1', { event: 'Stop', stopHookActive: true });
  const stop = new AbortController();
  const pending = review.onStop('t1', { event: 'Stop', cwd: dir }, stop.signal);
  stop.abort();
  assert.equal(await pending, null);
  assert.equal(signals[1].aborted, true);
  // Con la revisión apagada, tampoco.
  const off = makeReview(t, { enabled: false });
  off.tabs.ensure('t1').folder = dir;
  off.review.turnStarted('t1', 'Cambia a');
  off.review.toolUsed('t1', 'Edit');
  assert.equal(off.review.startEarly('t1'), false);
});

test('si la pasada cambia código, Codex hace una segunda ronda mientras Claude corrige lo de la primera', async (t) => {
  const dir = gitRepo(t);
  const big = { lines: 400, paths: ['a.js'] }; // un cambio grande: la primera ronda va en xhigh
  const replies = [SAMPLE, 'Findings:\n- [P2] Falta validar el valor nuevo — a.js:3\n  Detalle.\n'];
  const { review, tabs, calls } = makeReview(t, {
    checkSecrets: async () => ({ ok: true, files: [], ...big }),
    reviewChanges: async () => ({ ok: true, code: 0, text: replies[calls.length - 1], log: '', seconds: 20, aborted: false }),
  });
  tabs.ensure('t1').folder = dir;
  review.turnStarted('t1', 'Añade los filtros');
  review.toolUsed('t1', 'Edit');
  assert.equal(review.startEarly('t1'), true); // primer Stop: la pasada y la primera ronda a la vez
  review.toolUsed('t1', 'Edit', 'a.js'); // la pasada final cambia código
  tabs.get('t1').superAsked = true;
  assert.equal(review.willReview('t1', { event: 'Stop', stopHookActive: true }), true);
  const first = await review.onStop('t1', { event: 'Stop', cwd: dir });
  assert.ok(first.reason.startsWith(EARLY_NOTE));
  assert.ok(first.reason.includes(FOLLOW_SOON)); // le avisa de que viene otra ronda
  assert.match(first.reason, /\[P1\] Await transcript reads/);
  await waitFor(() => calls.length === 2); // la segunda ya está en marcha mientras Claude corrige
  assert.equal(calls[0].effort, 'xhigh');
  assert.equal(calls[1].effort, 'high'); // un repaso: como mucho «high»
  // Claude termina de corregir: lo de la segunda ronda.
  assert.equal(review.willReview('t1', { event: 'Stop', stopHookActive: true }), true);
  const second = await review.onStop('t1', { event: 'Stop', cwd: dir });
  assert.ok(second.reason.startsWith(FOLLOW_NOTE));
  assert.match(second.reason, /Falta validar el valor nuevo/);
  // Y ahí se acaba: no hay una tercera.
  review.toolUsed('t1', 'Edit', 'a.js');
  assert.equal(review.willReview('t1', { event: 'Stop', stopHookActive: true }), false);
  assert.equal(calls.length, 2);
});

test('sin hallazgos en la primera ronda pero con cambios en la pasada, se revisa lo último antes de terminar; sin cambios, no', async (t) => {
  const dir = gitRepo(t);
  const clean = 'The change looks correct.\n';
  const replies = [clean, 'Findings:\n- [P1] Rompe la búsqueda vacía — a.js:1\n  Detalle.\n'];
  const { review, tabs, calls } = makeReview(t, { reviewChanges: async () => ({ ok: true, code: 0, text: replies[calls.length - 1], log: '', seconds: 5, aborted: false }) });
  tabs.ensure('t1').folder = dir;
  review.turnStarted('t1', 'Cambia a');
  review.toolUsed('t1', 'Edit');
  review.startEarly('t1');
  review.toolUsed('t1', 'Edit', 'a.js'); // la pasada cambia código
  tabs.get('t1').superAsked = true;
  review.willReview('t1', { event: 'Stop', stopHookActive: true });
  const answer = await review.onStop('t1', { event: 'Stop', cwd: dir });
  assert.equal(calls.length, 2);
  assert.ok(answer.reason.startsWith(FOLLOW_NOTE));
  assert.match(answer.reason, /Rompe la búsqueda vacía/);
  // Sin cambios en la pasada: una sola ronda, como siempre.
  const other = makeReview(t, { result: { ok: true, code: 0, text: SAMPLE, log: '', seconds: 5, aborted: false } });
  other.tabs.ensure('t1').folder = dir;
  other.review.turnStarted('t1', 'Cambia a');
  other.review.toolUsed('t1', 'Edit');
  other.review.startEarly('t1');
  other.tabs.get('t1').superAsked = true;
  other.review.willReview('t1', { event: 'Stop', stopHookActive: true });
  const only = await other.review.onStop('t1', { event: 'Stop', cwd: dir });
  assert.ok(!only.reason.includes(FOLLOW_SOON));
  assert.equal(other.review.willReview('t1', { event: 'Stop', stopHookActive: true }), false);
  assert.equal(other.calls.length, 1);
});

test('si la revisión de la pasada acaba antes que Claude, al pararse se repite cómo acabó (no se queda en «revisando»)', async (t) => {
  const dir = gitRepo(t);
  const cases = [
    [{ result: { ok: true, code: 0, text: 'The change looks correct.\n', log: '', seconds: 5, aborted: false } }, 'clean'],
    [{ checkSecrets: async () => ({ ok: true, files: ['test_x.py'] }) }, 'secret'],
  ];
  for (const [opts, state] of cases) {
    const { review, tabs, sent } = makeReview(t, opts);
    tabs.ensure('t1').folder = dir;
    review.turnStarted('t1', 'Cambia a');
    review.toolUsed('t1', 'Edit');
    review.startEarly('t1');
    await waitFor(() => sent.some(([, , r]) => r.state === state)); // acaba mientras Claude hace la pasada
    const before = sent.length;
    tabs.get('t1').superAsked = true;
    assert.equal(review.willReview('t1', { event: 'Stop', stopHookActive: true }), true); // la pestaña pasa a «revisando»
    assert.equal(await review.onStop('t1', { event: 'Stop', cwd: dir }), null);
    assert.equal(sent.length, before + 1, state);
    assert.equal(sent[sent.length - 1][2].state, state); // y se le vuelve a decir cómo acabó
  }
});

test('tampoco se queda en «revisando» si la pasada toca otro repositorio o se apaga SuperPowers justo antes de empezar', async (t) => {
  // La primera ronda acaba sin hallazgos y la pasada cambia código de otro repositorio: no hay segunda.
  const dir = gitRepo(t);
  const other = gitRepo(t);
  const a = makeReview(t, { result: { ok: true, code: 0, text: 'The change looks correct.\n', log: '', seconds: 5, aborted: false } });
  a.tabs.ensure('t1').folder = dir;
  a.review.turnStarted('t1', 'Cambia a');
  a.review.toolUsed('t1', 'Edit', path.join(dir, 'a.js'), dir);
  a.review.startEarly('t1');
  await waitFor(() => a.sent.some(([, , r]) => r.state === 'clean'));
  a.review.toolUsed('t1', 'Edit', path.join(other, 'a.js'), dir);
  a.tabs.get('t1').superAsked = true;
  assert.equal(a.review.willReview('t1', { event: 'Stop', stopHookActive: true }), true);
  const before = a.sent.length;
  assert.equal(await a.review.onStop('t1', { event: 'Stop', cwd: dir }), null);
  // No se repite que está todo bien: lo último no lo ha visto Codex.
  assert.deepEqual(a.sent.slice(before).map(([, , r]) => r.state), ['skipped']);
  assert.match(a.sent.at(-1)[2].reason, /no ha revisado lo que Claude ha cambiado después/);

  // Se apaga SuperPowers (que es quien la pedía) mientras se comprueba la cuenta, justo antes de lanzar Codex.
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
  review.startEarly('t1');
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

test('al parar a Claude, la revisión que iba a la vez se para y lo que llegue tarde no cambia nada', async (t) => {
  const dir = gitRepo(t);
  let answer;
  let signal;
  const { review, tabs, sent } = makeReview(t, {
    reviewChanges: (opts) => { signal = opts.signal; return new Promise((resolve) => { answer = resolve; }); },
  });
  tabs.ensure('t1').folder = dir;
  review.turnStarted('t1', 'Cambia a');
  review.toolUsed('t1', 'Edit', path.join(dir, 'a.js'), dir);
  assert.equal(review.startEarly('t1'), true);
  await waitFor(() => Boolean(answer));
  review.interrupted('t1');
  review.interrupted('otra'); // una pestaña que no existe
  assert.equal(signal.aborted, true);
  const before = sent.length;
  answer({ ok: true, code: 0, text: SAMPLE, log: '', seconds: 9, aborted: false }); // ya había acabado
  await new Promise((resolve) => { setTimeout(resolve, 20); });
  assert.equal(sent.length, before);
  assert.equal(review.willReview('t1', { event: 'Stop' }), false);
  // El siguiente mensaje empieza como siempre.
  review.turnStarted('t1', 'Otra vez');
  review.toolUsed('t1', 'Edit', path.join(dir, 'a.js'), dir);
  assert.equal(review.willReview('t1', { event: 'Stop' }), true);
  const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'main.js'), 'utf8');
  // Tanto con el hook Interrupt como con el apaño de interrupted.js, al parar se avisa a la revisión.
  assert.match(main, /const userStopped = \(tabId[^)]*\) => \{[\s\S]{0,200}review\.interrupted\(tabId\);/);
  assert.match(main, /stopped: \(tabId\) => userStopped\(tabId\)/);
  assert.match(main, /event\.event === 'Interrupt'\) \{\s*if \(!event\.fromAgent\) userStopped\(/); // un agente parado no para el turno
});
