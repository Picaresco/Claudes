// Lo que decide ClaudHome cuando Claude va a terminar (src/main/stop-flow.js): el orden (pasada
// final, pruebas, lo que dice de ellas y revisión de Codex), lo que se anota en el aviso y cuándo
// se mide la tarea.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { createStopFlow, REVIEW_FINAL } = require('../src/main/stop-flow');
const { Tabs } = require('../src/main/tabs');

// Piezas de mentira que dicen lo que se les pida y anotan lo que se les pregunta.
function setup({ superAsk = false, testsAsk = false, claim = null, reviewing = false, failing = null, pass = { tests: 'ok' }, superpowers: on = true, superAsked = false, editedAfter = false } = {}) {
  const calls = [];
  const tabs = new Tabs();
  Object.assign(tabs.ensure('t1'), { folder: 'C:/p', superpowers: on, superAsked, spRequest: 'Arregla el IVA' });
  const note = (name, value) => (...args) => { calls.push([name, ...args]); return value; };
  const parts = {
    superpowers: {
      willAsk: note('willAsk', superAsk), editedAfterPass: note('editedAfterPass', editedAfter), summary: note('summary', pass),
      turnEnded: note('turnEnded', { seconds: 3 }), codexFound: note('codexFound', 2),
    },
    testcheck: { willAsk: note('testsWillAsk', testsAsk), facts: () => ({ ran: 1 }), failing: note('failing', failing), verdict: () => 'ok' },
    claims: { atStop: note('claims', claim) },
    review: { willReview: note('willReview', reviewing) },
    ideas: { turnDone: note('ideas') },
    powerStats: { record: note('record'), codexFound: note('statsFound') },
  };
  const flow = createStopFlow({ tabs, parts: () => parts });
  return { flow, calls, tabs, names: () => calls.map(([n]) => n) };
}
const stop = (last = 'Hecho.') => ({ event: 'Stop', narr: { last } });

test('primero la pasada final: si se le pide, ni pruebas, ni contraste, ni Codex, ni se mide', () => {
  const { flow, names } = setup({ superAsk: true, testsAsk: true, claim: { ask: true }, reviewing: true });
  const ev = flow.atStop('t1', stop());
  assert.deepEqual([ev.superAsk, ev.testsAsk, ev.claimAsk, ev.reviewing, ev.testsFailing], [true, false, false, false, null]);
  assert.ok(!names().includes('testsWillAsk') && !names().includes('claims') && !names().includes('willReview') && !names().includes('record'));
  assert.equal(ev.superPass, undefined);
});

test('sin pasada, el recordatorio de pruebas; tras la pasada, solo si luego cambió código o pruebas', () => {
  const a = setup({ testsAsk: true });
  const ev = a.flow.atStop('t1', stop());
  assert.equal(ev.testsAsk, true);
  assert.deepEqual(a.calls.find(([n]) => n === 'testsWillAsk')[2], { run: true });
  assert.ok(!a.names().includes('claims') && !a.names().includes('willReview'));
  const b = setup({ superAsked: true, editedAfter: false });
  b.flow.atStop('t1', stop());
  assert.deepEqual(b.calls.find(([n]) => n === 'testsWillAsk')[2], { run: false });
  const c = setup({ superAsked: true, editedAfter: true });
  c.flow.atStop('t1', stop());
  assert.deepEqual(c.calls.find(([n]) => n === 'testsWillAsk')[2], { run: true });
});

test('lo que dice de las pruebas: retenerle o solo avisar', () => {
  const held = setup({ claim: { ask: true } });
  const ev = held.flow.atStop('t1', stop('Las pruebas pasan.'));
  assert.equal(ev.claimAsk, true);
  assert.equal(held.calls.find(([n]) => n === 'claims')[2], 'Las pruebas pasan.');
  assert.ok(!held.names().includes('willReview'));
  const warned = setup({ claim: { warn: 'No se han visto pasar' }, reviewing: true });
  const ev2 = warned.flow.atStop('t1', stop());
  assert.deepEqual([ev2.claimAsk, ev2.claimWarn, ev2.reviewing], [false, 'No se han visto pasar', true]);
});

test('sin nada que pedirle: Codex revisa y la tarea se mide al saber lo que dice; si no revisa, al momento', () => {
  const r = setup({ reviewing: true, failing: '2 fallan' });
  const ev = r.flow.atStop('t1', stop());
  assert.deepEqual([ev.reviewing, ev.testsFailing], [true, '2 fallan']);
  assert.ok(!r.names().includes('record')); // aún no: espera a Codex
  assert.deepEqual(ev.superPass, { tests: 'ok' });
  assert.deepEqual(r.calls.find(([n]) => n === 'summary')[2], { tests: 'ok', codex: true, facts: { ran: 1 } });
  assert.deepEqual(r.calls.find(([n]) => n === 'ideas').slice(1), ['t1', 'Arregla el IVA']);
  r.flow.reviewResult('t1', { state: 'running' });
  assert.ok(!r.names().includes('record'));
  r.flow.reviewResult('t1', { state: 'found', count: 2, ids: ['A|a.js', 'B|b.js'] }); // Claude sigue
  assert.ok(!r.names().includes('record'));
  assert.deepEqual(r.calls.find(([n]) => n === 'statsFound').slice(1), ['C:/p', 2]);
  r.flow.reviewResult('t1', { state: 'secret-ask', files: ['x.py'] }); // también sigue
  assert.ok(!r.names().includes('record'));
  r.flow.reviewResult('t1', { state: 'blocked', op: 'plan' }); // otra operación
  assert.ok(!r.names().includes('record'));
  r.flow.reviewResult('t1', { state: 'clean' });
  assert.deepEqual(r.calls.find(([n]) => n === 'turnEnded')[3], { early: true, ran: 1 });
  assert.deepEqual(r.calls.find(([n]) => n === 'record').slice(1), ['C:/p', { seconds: 3 }]);
  // Sin Codex: se mide en el propio Stop.
  const s = setup();
  s.flow.atStop('t1', stop());
  assert.deepEqual(s.calls.find(([n]) => n === 'turnEnded')[3], { early: false, ran: 1 });
  for (const bad of [null, {}, { state: 5 }]) s.flow.reviewResult('t1', bad);
  s.flow.reviewResult('otra', { state: 'clean' });
  assert.equal(s.names().filter((n) => n === 'record').length, 1);
  assert.deepEqual([...REVIEW_FINAL].sort(), ['aborted', 'blocked', 'clean', 'error', 'nothing', 'secret', 'skipped']);
});

test('main.js usa stop-flow para el Stop y para los resultados de Codex', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'main.js'), 'utf8');
  assert.match(main, /if \(event\.event === 'Stop' && !isClosing\(tabId\)\) stopFlow\.atStop\(tabId, event\);/);
  assert.match(main, /if \(channel === 'review:result'\) stopFlow\.reviewResult\(args\[0\], args\[1\]\);/);
  assert.match(main, /parts: \(\) => \(\{ superpowers, testcheck, claims, review, ideas, powerStats \}\)/);
});

test('con las piezas aún sin crear (main.js las crea después), medir o recibir un resultado no falla; después se usan las de ahora', () => {
  const tabs = new Tabs();
  Object.assign(tabs.ensure('t1'), { folder: 'C:/p', superpowers: true });
  let parts = { superpowers: null, testcheck: null, claims: null, review: null, ideas: null, powerStats: null };
  const flow = createStopFlow({ tabs, parts: () => parts });
  flow.measureTurn('t1');
  flow.reviewResult('t1', { state: 'found', count: 1 });
  flow.reviewResult('t1', { state: 'clean' });
  const recorded = [];
  parts = {
    ...parts,
    superpowers: { turnEnded: () => ({ seconds: 1 }), codexFound: () => 1 },
    testcheck: { verdict: () => 'ok', facts: () => ({ ran: 0 }) },
    powerStats: { record: (...a) => recorded.push(a), codexFound: () => {} },
  };
  flow.reviewResult('t1', { state: 'clean' });
  assert.deepEqual(recorded, [['C:/p', { seconds: 1 }]]);
});
