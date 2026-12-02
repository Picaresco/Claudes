// «Optimiza» con mejora comprobada (src/main/optimize-hint.js): señales gratuitas, la propuesta
// de Haiku, el permiso por proyecto, la preparación en segundo plano y la oferta. El botón solo
// aparece con una mejora lista.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { createOptimizeHints, evaluate, signals, offerForUi, EDITS, BIG, OLD_DAYS, OLD_EDITS, SNOOZE_DAYS, RECHECK_DAYS, RECHECK_EDITS } = require('../src/main/optimize-hint');
const { Tabs } = require('../src/main/tabs');
const { tempDir } = require('./helpers');

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.UTC(2026, 10, 1);
const rec = (o = {}) => ({ since: T0, last: null, edits: 0, files: {}, baseline: {}, changed: {}, ai: null, attempt: null, consent: null, snoozed: 0, told: false, ...o });
const hyp = { tipo: 'estructura', objetivo: 'calc.js', causa: 'IVA repetido', como_medir: '', motivo: 'calc.js repite el cálculo del IVA' };
const yes = (o = {}) => ({ at: T0, verdict: true, reason: 'calc.js repite el cálculo del IVA', hypothesis: hyp, edits: 0, ...o });

test('las señales gratuitas: muchos cambios, archivos grandes o hace tiempo, explicadas', () => {
  assert.deepEqual(signals(null), []);
  assert.deepEqual(signals(rec({ edits: EDITS - 1 }), T0), []);
  assert.match(signals(rec({ edits: EDITS }), T0)[0], /150 cambios de código desde que ClaudHome sigue este proyecto/);
  assert.match(signals(rec({ edits: 200, last: T0 }), T0)[0], /desde la última mejora/);
  assert.match(signals(rec({ files: { 'src/main.js': BIG + 400 } }), T0)[0], /main\.js tiene 1200 líneas/);
  assert.deepEqual(signals(rec({ files: { 'src/main.js': 900 }, baseline: { 'src/main.js': 900 } }), T0), []);
  assert.equal(signals(rec({ files: { 'src/main.js': 1040 }, baseline: { 'src/main.js': 900 } }), T0).length, 1); // +15 %
  assert.match(signals(rec({ files: { 'a.js': 900, 'b.js': 1000, 'c.js': 2000, 'd.js': 850 } }), T0)[0], /y 2 más son muy grandes/);
  assert.deepEqual(signals(rec({ edits: OLD_EDITS - 1 }), T0 + OLD_DAYS * DAY), []);
  assert.match(signals(rec({ edits: OLD_EDITS }), T0 + OLD_DAYS * DAY)[0], /hace 30 días que ClaudHome lo sigue y lleva 40 cambios/);
});

test('hay propuesta solo si Haiku la hace; si dice que no, falla o ya se intentó, se espera', () => {
  const ready = rec({ edits: EDITS });
  assert.deepEqual([evaluate(ready, T0).recommended, evaluate(ready, T0).needsCheck], [false, true]);
  assert.deepEqual([evaluate(rec({ edits: 3 }), T0).recommended, evaluate(rec({ edits: 3 }), T0).needsCheck], [false, false]);
  const ok = evaluate(rec({ edits: EDITS, ai: yes() }), T0);
  assert.deepEqual([ok.recommended, ok.reasons[0], ok.hypothesis.tipo], [true, 'calc.js repite el cálculo del IVA', 'estructura']);
  // Dice que no: se espera a que pasen unos días y haya más cambios.
  const no = rec({ edits: EDITS, ai: yes({ verdict: false, edits: EDITS }) });
  assert.deepEqual([evaluate(no, T0).recommended, evaluate(no, T0).needsCheck], [false, false]);
  assert.equal(evaluate(no, T0 + RECHECK_DAYS * DAY).needsCheck, false);
  assert.equal(evaluate({ ...no, edits: EDITS + RECHECK_EDITS }, T0 + RECHECK_DAYS * DAY).needsCheck, true);
  // No se le pudo preguntar: nada, y se reintenta al día siguiente.
  const failed = rec({ edits: EDITS, ai: yes({ verdict: null, reason: '' }) });
  assert.deepEqual([evaluate(failed, T0).recommended, evaluate(failed, T0).needsCheck], [false, false]);
  assert.deepEqual([evaluate(failed, T0 + DAY).recommended, evaluate(failed, T0 + DAY).needsCheck], [false, true]);
  // Ya se intentó preparar lo que propuso: como un «no».
  const tried = rec({ edits: EDITS, ai: yes(), attempt: { at: T0 + 10, edits: EDITS, reason: 'sin mejora' } });
  assert.deepEqual([evaluate(tried, T0 + 20).recommended, evaluate(tried, T0 + 20).needsCheck], [false, false]);
  assert.equal(evaluate({ ...tried, edits: EDITS + RECHECK_EDITS }, T0 + RECHECK_DAYS * DAY + 20).needsCheck, true);
  // Una propuesta de antes de la última mejora aplicada no vale para esta ronda.
  assert.equal(evaluate(rec({ edits: EDITS, last: T0 + 10, ai: yes() }), T0 + 20).needsCheck, true);
});

test('lo que se le enseña a la interfaz de una oferta: sin rutas, guiones ni manifiesto', () => {
  const offer = { offer: true, tipo: 'rendimiento', reason: '«Sumar» 30 % mejor', resumen: 'Más rápido.', at: T0, folder: 'C:\\p', taller: 'C:\\t', files: { 'medir.js': 'x' }, manifest: {},
    rows: [{ nombre: 'Sumar', operacion: 'sumar()', unidad: 'ms', mejor: 'menos', antes: 100, despues: 70, ganancia: 0.3, ruido: 0.01 }],
    estructura: { nota: { antes: 90, despues: 90 }, rows: [{ medida: 'repetidas', nombre: 'Líneas repetidas', antes: 10, despues: 10, ganancia: 0 }], better: [], worse: [] },
    tests: { antes: { pass: 10, fail: 0 }, despues: { pass: 10, fail: 0 } }, review: { ok: true, who: 'Codex', reason: 'igual' } };
  const ui = offerForUi(offer);
  assert.deepEqual(Object.keys(ui).sort(), ['at', 'branch', 'estructura', 'id', 'reason', 'resumen', 'review', 'rows', 'tests', 'tipo']);
  assert.ok(!JSON.stringify(ui).includes('C:\\\\'));
  assert.deepEqual(ui.rows[0], { nombre: 'Sumar', operacion: 'sumar()', unidad: 'ms', mejor: 'menos', antes: 100, despues: 70, ganancia: 0.3 });
  assert.equal(offerForUi(null), null);
});

function setup(t, { answer = { recommend: true, reason: 'a.js repite código', hypothesis: hyp }, prep = null, applied = { ok: true, reason: null, moved: false } } = {}) {
  const dir = tempDir(t);
  const data = {};
  const store = { get: (k, d) => (k in data ? data[k] : d), set: (k, v) => { data[k] = JSON.parse(JSON.stringify(v)); } };
  const tabs = new Tabs();
  Object.assign(tabs.ensure('t1'), { name: 'Web', folder: dir });
  Object.assign(tabs.ensure('t2'), { name: 'Web (otra)', folder: dir });
  const sent = [];
  const logs = [];
  const asked = [];
  const prepared = [];
  let clock = T0;
  let sha = 'a'.repeat(40);
  const s = { dir, data, tabs, sent, logs, asked, prepared, answer, applied };
  s.branch = 'main';
  s.hold = null; // una promesa: el proyecto tarda en contestar
  const offerFor = (project) => ({ offer: true, tipo: 'estructura', reason: '«Líneas repetidas» 40 % menos', resumen: 'Menos repetición.', folder: project.folder, taller: 'T', baseSha: project.sha, newSha: 'b'.repeat(40), branch: 'main', rows: [], estructura: null, tests: null, review: null, at: clock });
  s.preparer = {
    busy: false,
    running: () => (s.preparer.busy ? 'otro' : null),
    prepare: async (req) => { prepared.push(['prepare', req]); return typeof prep === 'function' ? prep(req) : (prep || offerFor(req.project)); },
    reverify: async (req) => { prepared.push(['reverify', req]); return { ...req.offer, baseSha: req.project.sha }; },
    stop: (key) => { prepared.push(['stop', key]); },
    forget: (folder) => { prepared.push(['forget', folder]); },
    restore: () => [],
  };
  s.hints = createOptimizeHints({
    store, tabs, send: (ch, id, hint) => sent.push([ch, id, hint]), log: (x) => logs.push(x), now: () => clock,
    check: async (req) => { asked.push(req); return typeof s.answer === 'function' ? s.answer(req) : s.answer; },
    preparer: s.preparer, project: async (folder) => { if (s.hold) await s.hold; return { ok: true, folder, branch: s.branch, sha }; },
    apply: async () => (typeof s.applied === 'function' ? s.applied() : s.applied),
  });
  s.write = (name, lines) => { fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true }); fs.writeFileSync(path.join(dir, name), 'x\n'.repeat(lines)); };
  s.tick = (ms) => { clock += ms; };
  s.move = () => { sha = 'c'.repeat(40); };
  s.edits = async (name, n) => { for (let i = 0; i < n; i += 1) await s.hints.edited('t1', name); await s.hints.settled(); };
  s.last = (id = 't1') => { const own = sent.filter(([, i]) => i === id); return own.length ? own[own.length - 1][2] : null; };
  return s;
}

test('con una propuesta de Haiku se pide permiso una vez, y el botón no aparece todavía', async (t) => {
  const s = setup(t);
  s.write('a.js', 10);
  s.write('README.md', 10);
  await s.hints.edited('t1', 'README.md'); // un documento no cuenta
  await s.hints.edited('otra', 'a.js'); // ni de una pestaña sin carpeta
  await s.edits('a.js', EDITS - 1);
  assert.equal(s.asked.length, 0);
  await s.edits('a.js', 1);
  assert.equal(s.asked.length, 1);
  assert.match(s.asked[0].signals[0], /150 cambios/);
  const h = s.hints.hint('t1');
  assert.deepEqual([h.ready, h.preparing, h.ask && h.ask.reason, h.allowed], [false, false, 'a.js repite código', null]);
  assert.deepEqual(s.sent.filter(([, , x]) => x.first).map(([, id]) => id), ['t1', 't2']); // las dos pestañas del proyecto
  assert.equal(s.prepared.length, 0); // sin permiso no se prepara nada
  await s.edits('a.js', 3);
  assert.equal(s.sent.filter(([, , x]) => x.first).length, 2); // ni se vuelve a preguntar
});

test('con permiso se prepara en segundo plano y, si gana, aparece la mejora lista', async (t) => {
  const s = setup(t);
  s.write('a.js', 10);
  await s.edits('a.js', EDITS);
  const after = s.hints.consent('t1', 'si');
  assert.equal(after.allowed, 'si');
  await s.hints.settled();
  assert.equal(s.prepared[0][0], 'prepare');
  assert.deepEqual(s.prepared[0][1].hypothesis, hyp);
  assert.deepEqual([s.prepared[0][1].project.branch, s.prepared[0][1].project.name], ['main', 'Web']);
  const h = s.hints.hint('t1');
  assert.deepEqual([h.ready, h.preparing, h.ask], [true, false, null]);
  assert.match(h.offer.reason, /40 % menos/);
  assert.equal(s.last('t1').first, true); // se avisa de que está lista
  // Las próximas propuestas se preparan sin preguntar.
  assert.match(s.logs.join('\n'), /permite preparar mejoras[\s\S]*empieza a preparar una mejora de estructura/);
});

test('«Ahora no» calla unos días; «Nunca aquí» no vuelve a preguntar ni a preparar', async (t) => {
  const s = setup(t);
  s.write('a.js', 10);
  await s.edits('a.js', EDITS);
  assert.equal(s.hints.consent('t1', 'ahora-no').ask, null);
  s.tick((SNOOZE_DAYS + 1) * DAY);
  assert.ok(s.hints.hint('t1').ask);
  assert.equal(s.hints.consent('t1', 'nunca').allowed, 'no');
  assert.equal(s.hints.hint('t1').ask, null);
  await s.edits('a.js', 5);
  assert.equal(s.prepared.length, 0);
});

test('si la preparación no gana, no aparece nada y no se insiste hasta pasados unos días', async (t) => {
  const s = setup(t, { prep: { offer: false, reason: 'ninguna medida mejora lo bastante' } });
  s.write('a.js', 10);
  await s.edits('a.js', EDITS);
  s.hints.consent('t1', 'si');
  await s.hints.settled();
  assert.deepEqual([s.hints.hint('t1').ready, s.hints.hint('t1').ask], [false, null]);
  assert.match(s.data.optimizeHints[Object.keys(s.data.optimizeHints)[0]].attempt.reason, /ninguna medida/);
  await s.edits('a.js', RECHECK_EDITS + 5);
  assert.equal(s.asked.length, 1); // demasiado pronto
  s.tick(RECHECK_DAYS * DAY);
  await s.edits('a.js', 1);
  assert.equal(s.asked.length, 2);
});

test('si Haiku no responde, ni se pregunta ni se prepara, y se reintenta al día siguiente', async (t) => {
  const s = setup(t, { answer: () => { throw new Error('sin conexión'); } });
  s.write('a.js', 10);
  await s.edits('a.js', EDITS);
  assert.deepEqual([s.hints.hint('t1').ask, s.hints.hint('t1').ready], [null, false]);
  assert.ok(s.sent.every(([, , h]) => !h.first));
  await s.edits('a.js', 1);
  assert.equal(s.asked.length, 1);
  s.tick(DAY);
  s.answer = { recommend: false, reason: 'bien' };
  await s.edits('a.js', 1);
  assert.equal(s.asked.length, 2);
});

test('aplicar: todo a cero y se dice lo ganado; si el proyecto avanzó, se vuelve a comprobar', async (t) => {
  const s = setup(t);
  s.write('a.js', BIG + 10);
  await s.edits('a.js', 1);
  s.hints.consent('t1', 'si');
  await s.hints.settled();
  assert.equal(s.hints.hint('t1').ready, true);
  // El proyecto ha avanzado: no se aplica y se vuelve a comprobar sobre lo nuevo.
  s.move();
  s.applied = { ok: false, reason: 'El proyecto ha cambiado', moved: true };
  const moved = await s.hints.applyReady('t1');
  assert.equal(moved.moved, true);
  await s.hints.settled();
  assert.equal(s.prepared.filter(([k]) => k === 'reverify').length, 1);
  assert.equal(s.hints.offers.values().next().value.baseSha, 'c'.repeat(40));
  // Ahora sí.
  s.applied = { ok: true, reason: null, moved: false };
  const done = await s.hints.applyReady('t1');
  assert.equal(done.ok, true);
  assert.match(done.offer.reason, /40 % menos/);
  assert.equal(s.hints.hint('t1').ready, false);
  assert.ok(s.prepared.some(([k]) => k === 'forget'));
  const r = s.data.optimizeHints[Object.keys(s.data.optimizeHints)[0]];
  assert.deepEqual([r.edits, r.ai, r.attempt, r.baseline['a.js']], [0, null, null, BIG + 10]); // el nuevo punto de partida
  assert.deepEqual(await s.hints.applyReady('t1'), { ok: false, reason: 'No hay ninguna mejora lista.', moved: false });
});

test('al abrir la sesión, una oferta que se ha quedado atrás se vuelve a comprobar', async (t) => {
  const s = setup(t);
  s.write('a.js', BIG + 10);
  await s.edits('a.js', 1);
  s.hints.consent('t1', 'si');
  await s.hints.settled();
  s.move();
  s.hints.refresh('t2');
  await s.hints.settled();
  assert.equal(s.prepared.filter(([k]) => k === 'reverify').length, 1);
  assert.equal(s.hints.hint('t2').ready, true);
});

test('descartar, quitar el permiso y parar', async (t) => {
  const s = setup(t);
  s.write('a.js', BIG + 10);
  await s.edits('a.js', 1);
  s.hints.consent('t1', 'si');
  await s.hints.settled();
  assert.equal(s.hints.discard('t1').ready, false);
  assert.match(s.data.optimizeHints[Object.keys(s.data.optimizeHints)[0]].attempt.reason, /descartada/);
  s.hints.stop('t1');
  assert.deepEqual(s.prepared.find(([k]) => k === 'stop')[1], Object.keys(s.data.optimizeHints)[0]);
  const off = s.hints.setAllowed('t1', false);
  assert.equal(off.allowed, 'no');
  assert.equal(s.hints.setAllowed('t1', true).allowed, 'si');
});

test('con otra preparación en marcha en la app, se espera al siguiente aviso', async (t) => {
  const s = setup(t);
  s.preparer.busy = true;
  s.write('a.js', BIG + 10);
  await s.edits('a.js', 1);
  s.hints.consent('t1', 'si');
  await s.hints.settled();
  assert.equal(s.prepared.length, 0);
  s.preparer.busy = false;
  await s.edits('a.js', 1);
  assert.equal(s.prepared.length, 1);
});

test('quitar el permiso mientras se mira el proyecto: no se prepara nada (no se gasta del plan)', async (t) => {
  const s = setup(t);
  s.write('a.js', BIG + 10);
  await s.edits('a.js', 1);
  let release;
  s.hold = new Promise((r) => { release = r; });
  s.hints.consent('t1', 'si');
  s.hints.setAllowed('t1', false); // mientras project() no ha contestado
  release();
  await s.hints.settled();
  assert.equal(s.prepared.filter(([k]) => k === 'prepare').length, 0);
  assert.deepEqual([s.hints.hint('t1').ready, s.hints.hint('t1').allowed], [false, 'no']);
});

test('una propuesta de la 0.40 (sin hipótesis) se vuelve a preguntar, no se queda atascada', () => {
  const old = rec({ edits: EDITS, ai: { at: T0, verdict: true, reason: 'antiguo', edits: 0 } });
  assert.deepEqual([evaluate(old, T0).recommended, evaluate(old, T0).needsCheck], [false, true]);
});

test('«Aplicar» confirma la oferta que se ha visto, y una oferta no se lleva a otra rama', async (t) => {
  const s = setup(t);
  s.write('a.js', BIG + 10);
  await s.edits('a.js', 1);
  s.hints.consent('t1', 'si');
  await s.hints.settled();
  const seen = s.hints.hint('t1').offer;
  assert.equal(seen.id, 'b'.repeat(40));
  assert.match((await s.hints.applyReady('t1', 'f'.repeat(40))).reason, /ha cambiado mientras la mirabas/);
  // El proyecto está ahora en otra rama y otro commit: no se vuelve a comprobar para esa rama.
  s.branch = 'release';
  s.move();
  s.hints.refresh('t1');
  await s.hints.settled();
  assert.equal(s.prepared.filter(([k]) => k === 'reverify').length, 0);
  assert.equal(s.hints.hint('t1').offer.branch, 'main');
  assert.equal((await s.hints.applyReady('t1', seen.id)).ok, true);
});
