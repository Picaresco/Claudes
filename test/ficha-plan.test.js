// La ficha «Ver detalle» del plan: de qué punto es cada cosa, cuánto se ha trabajado en él y qué
// se da por comprobado (src/main/plan-detail.js, con plan.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { createPlanTracker, savedTasks, PLAN_NOTE } = require('../src/main/plan');
const { parseDescription, testSeen } = require('../src/main/plan-detail');
const { narration, toolInputSummary } = require('../src/main/hooks');
const { createTestReminder } = require('../src/main/testcheck');
const { Tabs } = require('../src/main/tabs');
const { lineMarks, lineDiff, same } = require('../src/main/project-look');
const { tempDir } = require('./helpers');

const FOLDER = path.resolve('/proyecto');
const PATCH = (add, del) => ({ structuredPatch: [{ lines: [...Array(add).fill('+x'), ...Array(del).fill('-y')] }] });

// Un plan con relojes de mentira: `tick(s)` adelanta los dos. Los avisos, como los de hooks.js.
function setup(options = {}) {
  let time = 1_000_000;
  let mono = 500;
  let seq = 0;
  const sent = [];
  // Sin look, no se mira la carpeta: solo lo que dicen las herramientas.
  const plans = createPlanTracker({ send: (...args) => sent.push(args), folderOf: () => FOLDER, now: () => time, clock: () => mono, look: null, ...options });
  const ev = (event, payload = {}, extra = {}) => plans.event('t1', {
    event, sessionId: payload.session_id || 's1', toolName: payload.tool_name || null, toolUseId: payload.tool_use_id || null,
    toolInput: toolInputSummary(payload.tool_name, payload.tool_input), cwd: payload.cwd || FOLDER, narr: narration(event, payload), ...extra,
  });
  // Como main.js: tras el aviso, la respuesta espera a que se haya mirado lo anterior.
  const pre = (id, tool, input = {}, more = {}) => {
    ev('PreToolUse', { tool_name: tool, tool_input: input, tool_use_id: id, ...more });
    return plans.ready('t1', { event: 'PreToolUse', toolName: tool, toolUseId: id, cwd: more.cwd || FOLDER });
  };
  const post = (id, tool, input = {}, response = {}, more = {}, extra = {}) => ev('PostToolUse', { tool_name: tool, tool_input: input, tool_use_id: id, tool_response: response, ...more }, extra);
  const use = (tool, input, response, more, extra) => { seq += 1; pre(`u${seq}`, tool, input, more); post(`u${seq}`, tool, input, response, more, extra); };
  // Una orden (o un guion) que cambia el disco mientras corre, como la ejecutaría Claude.
  const run = async (command, change = () => {}, { more = {}, response = {}, extra = {} } = {}) => {
    seq += 1;
    await pre(`r${seq}`, 'Bash', { command }, more);
    change();
    post(`r${seq}`, 'Bash', { command }, response, more, extra);
  };
  // Espera a que se haya mirado todo lo de antes (como al empezar la siguiente herramienta).
  const seen = () => plans.ready('t1', { event: 'PreToolUse', toolName: 'Bash', cwd: FOLDER });
  return {
    plans, sent, ev, pre, post, use, run, seen,
    tick: (s) => { time += s * 1000; mono += s * 1000; },
    add: (id, subject, input = {}, more = {}) => use('TaskCreate', { subject, ...input }, { task: { id, subject } }, more),
    set: (taskId, status, input = {}, more = {}) => use('TaskUpdate', { taskId, status, ...input }, { success: true }, more),
    edit: (file, add = 1, del = 0, more = {}) => use('Edit', { file_path: path.join(FOLDER, file) }, PATCH(add, del), more),
    read: (file, more = {}) => use('Read', { file_path: path.join(FOLDER, file) }, {}, more),
    step: (id) => plans.detail('t1').steps.find((s) => s.id === id),
  };
}
const names = (step) => step.files.map((f) => f.name);

// Un disco de mentira y la foto que haría project-look.js (sin leer nada de verdad).
function fakeDisk(initial = {}) {
  const disk = new Map(Object.entries(initial));
  let failing = null;
  let partial = false;
  let photos = 0;
  const mark = (content) => ({ stamp: content, size: content.length, mtime: 0, hash: `h:${content}`, lines: lineMarks(Buffer.from(content)) });
  // Cada vigilancia ve lo de su carpeta (FOLDER o una de dentro).
  const look = async (root, last) => {
    await new Promise((resolve) => { setImmediate(resolve); });
    photos += 1;
    if (failing) { const err = new Error(failing); err.why = failing; throw err; }
    const base = path.relative(FOLDER, root).replace(/\\/g, '/');
    const mine = [...disk].filter(([rel]) => !base || rel.startsWith(`${base}/`)).map(([rel, content]) => [base ? rel.slice(base.length + 1) : rel, content]);
    const old = last ? last.files : new Map();
    const files = new Map(mine.map(([rel, content]) => [rel, old.has(rel) && old.get(rel).stamp === content ? old.get(rel) : mark(content)]));
    const changes = [];
    const add = (rel, before, after) => {
      const d = lineDiff(before ? before.lines : new Float64Array(), after ? after.lines : new Float64Array());
      changes.push({ rel, before, after, add: d.add, del: d.del });
    };
    if (last) {
      for (const [rel, after] of files) if (!same(old.get(rel) || null, after)) add(rel, old.get(rel) || null, after);
      for (const [rel, before] of old) if (!files.has(rel)) add(rel, before, null);
    }
    return { files, skip: new Set(), changes, partial };
  };
  return { disk, look, fail: (why) => { failing = why; }, part: (on) => { partial = on; }, photos: () => photos };
}
const shown = (step) => step.files.map(({ name, add, del, times, kind, cmd }) => [name, add, del, times, kind, cmd]);
const brief = (step) => step.files.map(({ name, add, del, times }) => ({ name, add, del, times }));

test('la descripción de una tarea se separa por sus etiquetas', () => {
  assert.deepEqual(parseDescription('Para qué: que cuadre la factura.\nQué hace: redondea al final.\nComprobación: pasa la prueba.\nOjo: no toca las emitidas.'), {
    why: 'que cuadre la factura.', work: 'redondea al final.', check: 'pasa la prueba.', note: 'no toca las emitidas.', result: '',
  });
  // Con negritas, guiones, sin tildes, en una línea o con otras palabras.
  assert.deepEqual(parseDescription('- **Para que:** saberlo. - **Que hara:** mirarlo; **Comprobacion**: verlo · Riesgo: ninguno. Resultado: visto'), {
    why: 'saberlo.', work: 'mirarlo', check: 'verlo', note: 'ninguno.', result: 'visto',
  });
  assert.equal(parseDescription('FINALIDAD: una\nObjetivo: dos').why, 'una dos');
  assert.equal(parseDescription('Qué hace: rutas con __dirname y __init__.py').work, 'rutas con __dirname y __init__.py');
  // Sin etiquetas, es lo que hace; si repite el título, nada. Lo suelto no tapa lo etiquetado.
  assert.equal(parseDescription('Mira  el\ncálculo').work, 'Mira el cálculo');
  assert.equal(parseDescription('Mirar el cálculo.', 'mirar el cálculo').work, '');
  assert.deepEqual(parseDescription('Una nota.\nQué hace: lo suyo').work, 'lo suyo');
  assert.equal(parseDescription('Una nota.\nPara qué: algo').work, 'Una nota.');
  // «ojo:» a mitad de una frase no es una etiqueta, y lo largo se recorta.
  assert.deepEqual(parseDescription('Qué hace: cambia el color de ojo: azul').work, 'cambia el color de ojo: azul');
  assert.equal(parseDescription('x'.repeat(900)).work.length, 400);
  for (const none of [undefined, null, '', '   ', 'Para qué:']) {
    assert.deepEqual(parseDescription(none), { why: '', work: '', check: '', note: '', result: '' });
  }
});

test('unas pruebas solo salen en verde si no hay duda de que han pasado', () => {
  const run = (result, clear = true, command = 'npm test') => ({ command, result, clear });
  const seen = (runs, counts = null) => { const t = testSeen(runs, counts); return [t.state, t.pass, t.fail]; };
  assert.deepEqual(seen([run('passed')], { pass: 24, fail: 0 }), ['ok', 24, 0]);
  assert.deepEqual(seen([run('passed', false)], { pass: 24, fail: 0 }), ['ok', 24, 0]); // npm test | tail
  assert.deepEqual(seen([run('passed')]), ['ok', null, null]); // sin cifras, lo dice el código de salida
  assert.deepEqual(seen([run('passed', false)]), ['unclear', null, null]); // npm test || true
  assert.deepEqual(seen([run('passed')], { pass: 23, fail: 1 }), ['unclear', null, null]); // no cuadra
  assert.deepEqual(seen([run('passed')], { pass: 0, fail: 0 }), ['unclear', null, null]); // no ha probado nada
  assert.deepEqual(seen([run('failed')], { pass: 23, fail: 1 }), ['bad', 23, 1]);
  assert.deepEqual(seen([run('failed')], { pass: 24, fail: 0 }), ['bad', null, null]);
  assert.deepEqual(seen([run('launched')]), ['launched', null, null]);
  assert.deepEqual(seen([run(null)], { pass: 24, fail: 0 }), ['unclear', null, null]);
  // Varias en una orden: manda lo peor, y las cifras no se sabe de cuál son.
  assert.deepEqual(seen([run('passed'), run('passed')], { pass: 5, fail: 0 }), ['ok', null, null]);
  assert.deepEqual(seen([run('passed'), run('failed')], { pass: 5, fail: 1 }), ['bad', null, null]);
  assert.deepEqual(seen([run('passed'), run('launched')]), ['launched', null, null]);
  // Sin claves a la vista.
  const key = ['sk', 'ant', 'api03', 'A'.repeat(40)].join('-');
  assert.doesNotMatch(testSeen([run('passed', true, `CLAVE=${key} npm test`)], null).command, /A{20}/);
});

test('testcheck.js dice qué pruebas lleva una orden y si su código de salida es el suyo', (t) => {
  const tabs = new Tabs();
  tabs.ensure('t1').folder = tempDir(t);
  const tests = createTestReminder({ tabs, log: () => {} });
  tests.turnStarted('t1', 'hola');
  const runs = (command, extra = {}) => tests.toolUsed('t1', 'Bash', { command }, { cwd: tabs.get('t1').folder, shell: { command, output: '', interrupted: false }, ...extra });
  assert.deepEqual(runs('npm test').map((r) => [r.result, r.clear]), [['passed', true]]);
  assert.deepEqual(runs('cd sub && node --test prueba/').map((r) => r.command), ['cd sub && node --test prueba/']); // la orden entera
  assert.equal(testSeen([...runs('node --test a.js && npm test')], null).command, 'node --test a.js && npm test');
  assert.deepEqual(runs('npm test', { failed: true }).map((r) => r.result), ['failed']);
  assert.equal(runs('npm test || true')[0].clear, false); // pase lo que pase, sale bien
  assert.deepEqual(runs('git status'), []);
  assert.deepEqual(tests.toolUsed('t1', 'Edit', { file: 'a.js' }, {}), []);
  // La que Claude Code pasa sola a segundo plano no ha terminado: main.js la da por lanzada.
  assert.deepEqual(runs('npm test', { background: true }).map((r) => r.result), ['launched']);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'main.js'), 'utf8'), /background: event\.background \|\| Boolean\(event\.narr && event\.narr\.leftRunning\)/);
  assert.equal(runs('npm test')[0].dir, tabs.get('t1').folder);
  assert.deepEqual(tests.toolUsed('t1', 'Edit', null), []);
});

test('cada cosa es del punto en curso al empezar, si solo hay uno', () => {
  const s = setup();
  s.ev('UserPromptSubmit', { prompt: 'Arregla el IVA' }, { request: 'Arregla el IVA' });
  s.add('1', 'Mirar'); s.add('2', 'Arreglar'); s.add('3', 'Probar');
  s.read('antes.js'); // aún no hay ninguno en curso
  s.set('1', 'in_progress');
  s.read('src/calc.js'); s.read('src/calc.js'); s.read('iva.js');
  s.set('1', 'completed');
  s.read('entre-puntos.js');
  s.set('2', 'in_progress');
  s.edit('iva.js', 4, 2); s.edit('iva.js', 1, 0); s.read('iva.js'); s.read('otro.js');
  assert.deepEqual(s.step('1').reads, ['src/calc.js', 'iva.js']);
  assert.deepEqual(brief(s.step('2')), [{ name: 'iva.js', add: 5, del: 2, times: 2 }]);
  assert.deepEqual(s.step('2').reads, ['otro.js']); // el que también cambia va solo con los cambios
  // Dos en curso a la vez: no se sabe de cuál es, así que de ninguno.
  s.set('3', 'in_progress');
  s.edit('dudoso.js');
  assert.deepEqual([names(s.step('2')), names(s.step('3'))], [['iva.js'], []]);
  // Un fallo no cambia nada.
  s.set('3', 'pending');
  s.pre('f1', 'Edit', { file_path: path.join(FOLDER, 'no.js') });
  s.ev('PostToolUseFailure', { tool_name: 'Edit', tool_input: { file_path: path.join(FOLDER, 'no.js') }, tool_use_id: 'f1', error: 'no' });
  assert.deepEqual(names(s.step('2')), ['iva.js']);
  // Si de un cambio no se saben las líneas, no se enseña una suma a medias.
  s.use('Write', { file_path: path.join(FOLDER, 'iva.js'), content: 'x' }, {});
  assert.deepEqual(brief(s.step('2')), [{ name: 'iva.js', add: null, del: null, times: 3 }]);
  s.edit('iva.js', 9, 9);
  assert.equal(s.step('2').files[0].add, null);
  assert.equal(s.plans.detail('t1').request, 'Arregla el IVA');
});

test('un cambio de punto vale desde que Claude lo pide, y lo que ya estaba en marcha no cambia', () => {
  const s = setup();
  s.add('1', 'Uno'); s.add('2', 'Dos');
  s.set('1', 'in_progress');
  // Un cambio largo del 1 que termina con el 2 ya en curso.
  const file = { file_path: path.join(FOLDER, 'largo.js') };
  s.pre('e1', 'Edit', file);
  // A la vez: cierra el 1, empieza el 2 y lee un archivo (que ya es del 2), antes de saber si han salido.
  s.pre('a', 'TaskUpdate', { taskId: '1', status: 'completed' });
  s.pre('b', 'TaskUpdate', { taskId: '2', status: 'in_progress' });
  const look = { file_path: path.join(FOLDER, 'nuevo.js') };
  s.pre('c', 'Read', look);
  s.post('c', 'Read', look);
  s.post('b', 'TaskUpdate', { taskId: '2', status: 'in_progress' }, { success: true });
  s.post('a', 'TaskUpdate', { taskId: '1', status: 'completed' }, { success: true });
  s.post('e1', 'Edit', file, PATCH(2, 0));
  assert.deepEqual([names(s.step('1')), s.step('1').reads], [['largo.js'], []]);
  assert.deepEqual([names(s.step('2')), s.step('2').reads], [[], ['nuevo.js']]);
  // Si el cambio no sale, sigue el de antes. Y uno que se quedó a medias no estorba en el siguiente encargo.
  s.pre('d', 'TaskUpdate', { taskId: '2', status: 'completed' });
  s.post('d', 'TaskUpdate', { taskId: '2', status: 'completed' }, { success: false });
  s.edit('dos.js');
  s.pre('perdido', 'TaskUpdate', { taskId: '2', status: 'completed' });
  s.ev('UserPromptSubmit', { prompt: 'sigue' });
  s.edit('mas.js');
  assert.deepEqual(names(s.step('2')), ['dos.js', 'mas.js']);
  // Un resultado sin número no se sabe de qué es: de nadie.
  s.post(null, 'Write', { file_path: path.join(FOLDER, 'enorme.js') }, {});
  assert.deepEqual(names(s.step('2')), ['dos.js', 'mas.js']);
});

test('lo de un agente es del punto en el que se lanzó, aunque siga en segundo plano', () => {
  const s = setup();
  const agent = (id, type = 'general-purpose') => ({ agent_id: id, agent_type: type });
  s.add('1', 'Uno'); s.add('2', 'Dos'); s.add('3', 'Tres');
  s.set('1', 'in_progress');
  s.use('Agent', { subagent_type: 'general-purpose', description: 'Buscar' }, { isAsync: true });
  s.ev('SubagentStart', agent('a1'));
  s.set('1', 'completed'); s.set('2', 'in_progress');
  s.edit('del-agente.js', 3, 0, agent('a1'));
  s.edit('de-claude.js');
  assert.deepEqual([names(s.step('1')), names(s.step('2'))], [['del-agente.js'], ['de-claude.js']]);
  // El que nadie ha pedido (el de un plugin), de ninguno; y sus tareas no son de este plan.
  s.ev('SubagentStart', agent('plugin', 'vigilante'));
  s.read('cotilla.js', agent('plugin', 'vigilante'));
  s.set('2', 'completed', {}, agent('a1'));
  assert.deepEqual([s.step('2').reads, s.step('2').status], [[], 'work']);
  // Dos del mismo tipo pedidos en puntos distintos: no se sabe cuál empieza.
  s.pre('l1', 'Agent', { subagent_type: 'Explore' });
  s.set('2', 'completed'); s.set('3', 'in_progress');
  s.pre('l2', 'Agent', { subagent_type: 'Explore' });
  s.ev('SubagentStart', agent('x1', 'Explore'));
  s.read('duda.js', agent('x1', 'Explore'));
  assert.deepEqual([s.step('2').reads, s.step('3').reads], [[], []]);
  // El segundo tampoco: no se sabe cuál de los dos pedidos es. Y si uno no llega a empezar, se olvida.
  s.ev('SubagentStart', agent('x2', 'Explore'));
  s.read('tampoco.js', agent('x2', 'Explore'));
  assert.deepEqual([s.step('2').reads, s.step('3').reads], [[], []]);
  s.pre('l4', 'Agent', { subagent_type: 'Explore' });
  s.ev('SubagentStart', agent('x3', 'Explore'));
  s.read('claro.js', agent('x3', 'Explore'));
  assert.deepEqual(s.step('3').reads, ['claro.js']); // uno nuevo, sin duda
  s.pre('l3', 'Agent', { subagent_type: 'Plan' });
  s.ev('PostToolUseFailure', { tool_name: 'Agent', tool_input: {}, tool_use_id: 'l3', error: 'no' });
  s.ev('SubagentStart', agent('p1', 'Plan'));
  s.read('nadie.js', agent('p1', 'Plan'));
  assert.deepEqual(s.step('3').reads, ['claro.js']);
});

test('el tiempo solo corre con el punto en curso y Claude trabajando', () => {
  const s = setup();
  const secs = (id) => { const { ms } = s.step(id); return ms === null ? null : ms / 1000; };
  s.ev('UserPromptSubmit', { prompt: 'hola' });
  s.add('1', 'Uno'); s.add('2', 'Dos');
  s.tick(5);
  assert.deepEqual([secs('1'), s.step('1').startedAt], [null, null]); // sin empezar no hay tiempo
  s.set('1', 'in_progress');
  s.tick(10);
  assert.deepEqual([secs('1'), s.step('1').running, s.step('1').startedAt], [10, true, 1_005_000]);
  // Espera el permiso o la respuesta del usuario: no cuenta. Al seguir, sí.
  s.ev('PermissionRequest', { tool_name: 'Bash' });
  s.tick(600);
  assert.deepEqual([secs('1'), s.step('1').running], [10, false]);
  s.read('a.js');
  s.tick(2);
  s.pre('q', 'AskUserQuestion', {});
  s.tick(600);
  s.post('q', 'AskUserQuestion', {});
  s.tick(3);
  assert.equal(secs('1'), 15);
  s.ev('Notification', { notification_type: 'idle' }, { notificationType: 'idle_prompt' }); // no es una espera
  s.tick(1);
  assert.equal(secs('1'), 16);
  // ClaudHome le pide algo más al pararse: sigue. Una parada de verdad, no.
  s.ev('Stop', {}, { testsAsk: true });
  s.tick(4);
  s.ev('Stop', {});
  s.tick(3600);
  assert.deepEqual([secs('1'), s.step('1').running], [20, false]);
  // Un agente en segundo plano no lo vuelve a poner en marcha.
  s.read('b.js', { agent_id: 'a1', agent_type: 'Explore' });
  s.ev('Stop', { agent_id: 'a1' });
  s.tick(60);
  assert.equal(secs('1'), 20);
  // Otro mensaje: sigue. El usuario lo para (y el aviso de la herramienta cortada llega después).
  s.ev('UserPromptSubmit', { prompt: 'sigue' });
  s.tick(5);
  s.plans.event('t1', { event: 'Interrupted' });
  s.ev('PostToolUseFailure', { tool_name: 'Bash', tool_input: {}, tool_use_id: 'z', is_interrupt: true });
  s.tick(100);
  assert.equal(secs('1'), 25);
  // Terminado, guarda la hora. Si se reabre, sigue desde lo que llevaba y ya no tiene fin.
  s.ev('UserPromptSubmit', { prompt: 'sigue' });
  s.set('1', 'completed');
  s.set('1', 'completed'); // repetido: igual
  const { endedAt } = s.step('1');
  s.tick(50);
  assert.deepEqual([secs('1'), s.step('1').endedAt], [25, endedAt]);
  s.set('1', 'in_progress');
  s.tick(5);
  assert.deepEqual([secs('1'), s.step('1').endedAt, s.step('1').startedAt], [30, null, 1_005_000]);
  // Se cierra el proceso sin avisar.
  s.plans.exited('t1');
  s.tick(500);
  assert.equal(secs('1'), 30);
  // Hecho sin haberlo empezado: no se sabe cuánto ha llevado.
  s.set('2', 'completed');
  assert.deepEqual([secs('2'), s.step('2').startedAt], [null, null]);
  s.plans.exited('otra'); // una pestaña sin plan: nada
});

test('con la extensión, cada cambio llega dos veces y los datos quedan igual', () => {
  const s = setup();
  s.ev('UserPromptSubmit', { prompt: 'hola' });
  s.add('1', 'Uno');
  const input = { taskId: '1', status: 'in_progress' };
  s.pre('toolu_1', 'TaskUpdate', input);
  s.pre('toolu_plugin_1', 'TaskUpdate', input);
  s.post('toolu_plugin_1', 'TaskUpdate', input, { success: true });
  s.tick(2);
  s.post('toolu_1', 'TaskUpdate', input, { success: true });
  s.tick(3);
  s.edit('a.js');
  assert.deepEqual([s.step('1').ms, names(s.step('1'))], [5000, ['a.js']]);
});

test('sin mirar la carpeta, unas pruebas valen hasta el siguiente cambio de código que se vea', async () => {
  const s = setup();
  const runs = [{ command: 'npm test', result: 'passed', clear: true }];
  const bash = { command: 'npm test' };
  const out = { stdout: 'ℹ pass 24\nℹ fail 0\n', stderr: '' };
  const fresh = (id) => { const t = s.step(id).tests; return t && [t.state, t.fresh, t.changed]; };
  s.add('1', 'Arreglar'); s.add('2', 'Otro');
  s.set('1', 'in_progress');
  s.edit('a.js');
  s.use('Bash', bash, out, {}, { testRuns: runs });
  assert.deepEqual([s.step('1').tests.pass, fresh('1')], [24, ['ok', 'unknown', []]]); // no se sabe si algo más ha cambiado
  s.edit('LEEME.md'); // no es código
  assert.deepEqual(fresh('1'), ['ok', 'unknown', []]);
  s.edit('b.js');
  assert.deepEqual(fresh('1'), ['ok', 'no', ['b.js']]);
  // Un cambio mientras corren: tampoco lo cubren.
  s.pre('t', 'Bash', bash);
  s.edit('c.js');
  s.post('t', 'Bash', bash, out, {}, { testRuns: runs });
  assert.deepEqual(fresh('1'), ['ok', 'no', ['c.js']]);
  // Otra orden que no lanza pruebas no las borra; unas que fallan sí mandan.
  s.set('1', 'completed'); s.set('2', 'in_progress');
  s.use('Bash', bash, { stdout: 'ℹ pass 23\nℹ fail 1\n' }, {}, { testRuns: [{ ...runs[0], result: 'failed' }] });
  s.use('Bash', { command: 'git status' }, {}, {}, { testRuns: [] });
  assert.deepEqual([s.step('2').tests.state, s.step('2').tests.pass, s.step('2').tests.fail], ['bad', 23, 1]);
});

test('las capturas son del punto desde el que se piden', () => {
  const s = setup();
  const tool = 'mcp__claudhome-codex__capturar_pantalla';
  s.add('1', 'Uno'); s.add('2', 'Dos');
  s.set('1', 'in_progress');
  s.plans.captured('t1', 3); // sin la herramienta en marcha no se sabe de quién son
  s.pre('c1', tool, {});
  s.set('1', 'completed'); s.set('2', 'in_progress'); // termina más tarde
  s.plans.captured('t1', 3);
  s.plans.captured('t1', 0);
  s.post('c1', tool, {});
  assert.deepEqual([s.step('1').captures, s.step('2').captures], [3, 0]);
  s.plans.captured('otra', 3);
});

test('tras /clear o con un plan nuevo, lo de antes no llega a los puntos con el mismo número', () => {
  const s = setup();
  const file = { file_path: path.join(FOLDER, 'viejo.js') };
  s.ev('UserPromptSubmit', { prompt: 'uno' }, { request: 'El primero' });
  s.add('1', 'Viejo', { description: 'Para qué: lo de antes' });
  s.set('1', 'in_progress');
  s.use('Agent', { subagent_type: 'Explore' }, {});
  s.ev('SubagentStart', { agent_id: 'a1', agent_type: 'Explore' });
  s.pre('tarde', 'Edit', file);
  const next = { session_id: 's2' };
  s.ev('UserPromptSubmit', { prompt: 'dos', ...next }, { request: 'El segundo' });
  assert.equal(s.plans.detail('t1'), null);
  s.add('1', 'Nuevo', {}, next);
  s.set('1', 'in_progress', {}, next);
  // Un agente de la conversación anterior sigue trabajando: ni borra el plan nuevo ni se apunta en él.
  s.edit('del-agente.js', 1, 0, { agent_id: 'a1', agent_type: 'Explore' });
  s.post('tarde', 'Edit', file, PATCH(1, 0), next);
  assert.deepEqual([s.step('1').text, names(s.step('1')), s.step('1').why], ['Nuevo', [], '']);
  assert.equal(s.plans.detail('t1').request, 'El segundo');
  // Un plan nuevo en la misma conversación, con un cambio del anterior que llega tarde.
  s.pre('tarde2', 'Edit', file, next);
  s.set('1', 'completed', {}, next);
  s.ev('UserPromptSubmit', { prompt: 'tres', ...next }, { request: 'El tercero' });
  s.add('1', 'Otro más', {}, next);
  s.post('tarde2', 'Edit', file, PATCH(1, 0), next);
  assert.deepEqual([s.step('1').text, names(s.step('1')), s.plans.detail('t1').request], ['Otro más', [], 'El tercero']);
});

test('los textos de Claude llegan con la tarea, y el resultado al completarla', async (t) => {
  const s = setup();
  s.add('1', 'Arreglar', { description: 'Para qué: que cuadre\nComprobación: npm test' });
  assert.deepEqual([s.step('1').why, s.step('1').check, s.step('1').result], ['que cuadre', 'npm test', '']);
  s.set('1', 'completed', { metadata: { resultado: 'Redondea una vez' } });
  assert.deepEqual([s.step('1').why, s.step('1').result], ['que cuadre', 'Redondea una vez']);
  s.set('1', 'completed', { metadata: { otra: 1 } });
  assert.equal(s.step('1').result, 'Redondea una vez');
  s.set('1', 'completed', { metadata: { resultado: null } }); // null lo borra
  s.set('1', 'completed', { description: 'Qué hace: otra cosa. Resultado: al final' });
  assert.deepEqual([s.step('1').why, s.step('1').work, s.step('1').result], ['', 'otra cosa.', 'al final']);
  // Lo mismo, de las tareas guardadas.
  const config = tempDir(t);
  const dir = path.join(config, 'tasks', 's-1');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '1.json'), JSON.stringify({ subject: 'Uno', status: 'completed', description: 'Para qué: x', metadata: { resultado: 'hecho' } }));
  fs.writeFileSync(path.join(dir, '2.json'), JSON.stringify({ subject: 'Dos', status: 'pending', description: 5, metadata: { resultado: {} } }));
  assert.deepEqual(await savedTasks('s-1', { CLAUDE_CONFIG_DIR: config }), [
    { id: '1', subject: 'Uno', status: 'completed', description: 'Para qué: x', result: 'hecho' },
    { id: '2', subject: 'Dos', status: 'pending' },
  ]);
  for (const label of ['Para qué:', 'Qué hace:', 'Comprobación:', 'Ojo:', '"resultado"']) assert.ok(PLAN_NOTE.includes(label), label);
});

test('al retomar, los textos vuelven y lo que no se vio se queda vacío', () => {
  const s = setup();
  s.plans.restore('t1', 's1', [
    { id: '1', subject: 'Uno', status: 'completed', description: 'Para qué: saberlo', result: 'Sabido' },
    { id: '2', subject: 'Dos', status: 'in_progress' },
    { id: '3', subject: 'Tres', status: 'pending' },
  ]);
  const { why, result, ms, startedAt, endedAt, partial } = s.step('1');
  assert.deepEqual({ why, result, ms, startedAt, endedAt, partial }, { why: 'saberlo', result: 'Sabido', ms: null, startedAt: null, endedAt: null, partial: true });
  assert.deepEqual([s.step('2').ms, s.step('2').partial, s.step('3').partial], [null, true, false]);
  assert.equal(s.plans.detail('t1').request, '');
  // Desde que sigue, se cuenta lo visto; cuándo empezó, no se sabe. El que empieza ahora, entero.
  s.ev('UserPromptSubmit', { prompt: 'sigue' });
  s.tick(7);
  s.edit('dos.js');
  assert.deepEqual([s.step('2').ms, s.step('2').startedAt, names(s.step('2'))], [7000, null, ['dos.js']]);
  s.set('2', 'completed'); s.set('3', 'in_progress');
  assert.deepEqual([s.step('3').partial, s.step('3').startedAt !== null], [false, true]);
});

test('con TodoWrite, un punto conserva lo suyo si conserva su texto', () => {
  const s = setup();
  const todos = (list) => s.use('TodoWrite', { todos: list.map(([content, status]) => ({ content, status })) }, {});
  s.ev('UserPromptSubmit', { prompt: 'x' }, { request: 'Lo pedido' });
  todos([['Mirar', 'in_progress'], ['Probar', 'pending'], ['Igual', 'pending'], ['Igual', 'pending']]);
  s.edit('a.js');
  s.tick(4);
  todos([['Nuevo', 'pending'], ['Mirar', 'completed'], ['Probar', 'in_progress'], ['Igual', 'pending'], ['Igual', 'pending']]);
  assert.deepEqual(s.plans.detail('t1').steps.map((x) => [x.id, x.text, names(x).length]), [['t1', 'Nuevo', 0], ['t2', 'Mirar', 1], ['t3', 'Probar', 0], ['t4', 'Igual', 0], ['t5', 'Igual', 0]]);
  assert.deepEqual([s.step('t2').ms, s.plans.detail('t1').request], [4000, 'Lo pedido']);
  // Otro encargo con todo terminado: un plan nuevo, aunque repita un texto.
  todos([['Mirar', 'completed']]);
  s.ev('UserPromptSubmit', { prompt: 'y' }, { request: 'Otra cosa' });
  todos([['Mirar', 'pending']]);
  assert.deepEqual([names(s.step('t1')), s.plans.detail('t1').request], [[], 'Otra cosa']);
});

test('la ficha se entera de los cambios una vez por vuelta, y sin plan no hay ficha', async () => {
  const s = setup();
  assert.equal(s.plans.detail('t1'), null);
  s.read('a.js');
  await new Promise((resolve) => { setImmediate(resolve); });
  assert.equal(s.sent.length, 0); // sin plan no se avisa
  s.add('1', 'Uno');
  s.set('1', 'in_progress');
  s.edit('a.js'); s.edit('b.js'); s.read('c.js');
  const changed = () => s.sent.filter(([channel]) => channel === 'plan:changed');
  assert.equal(changed().length, 0);
  await new Promise((resolve) => { setImmediate(resolve); });
  assert.deepEqual(changed(), [['plan:changed', 't1']]);
  // Lo de la ficha no viaja con el plan del panel.
  assert.deepEqual(Object.keys(s.sent.filter(([channel]) => channel === 'plan:update').at(-1)[2].steps[0]), ['id', 'text', 'status']);
});

test('lo que cambia una orden o un guion es del punto en curso, con sus líneas', async () => {
  const d = fakeDisk({ 'a.js': 'uno\ndos\n', 'b.js': 'x\n' });
  const s = setup({ look: d.look });
  s.ev('UserPromptSubmit', { prompt: 'hola' });
  s.add('1', 'Uno'); s.add('2', 'Dos');
  s.set('1', 'in_progress');
  await s.run('node arregla.js', () => {
    d.disk.set('a.js', 'uno\nDOS\ntres\n');
    d.disk.set('nuevo.js', 'n\n');
    d.disk.delete('b.js');
  });
  await s.seen();
  assert.deepEqual(shown(s.step('1')), [['a.js', 2, 1, 1, '', true], ['nuevo.js', 1, 0, 1, 'new', true], ['b.js', 0, 1, 1, 'gone', true]]);
  // Lo deshace con otra orden: queda como estaba. Uno que se crea y se borra en la misma orden no se ve.
  await s.run('git checkout a.js', () => { d.disk.set('a.js', 'uno\ndos\n'); d.disk.set('tmp.js', 't'); d.disk.delete('tmp.js'); });
  await s.seen();
  assert.deepEqual(shown(s.step('1'))[0], ['a.js', 3, 3, 2, 'same', true]);
  // Lo del siguiente punto, del siguiente.
  s.set('1', 'completed'); s.set('2', 'in_progress');
  await s.run('npm run genera', () => d.disk.set('gen.js', 'g\n'));
  await s.seen();
  assert.deepEqual([names(s.step('1')), names(s.step('2')), s.step('2').gap], [['a.js', 'nuevo.js', 'b.js'], ['gen.js'], false]);
  assert.deepEqual(s.plans.detail('t1').watch, { state: 'on', why: '', partial: false });
});

test('si trabajaban dos puntos a la vez, lo que cambia no es de ninguno, salvo con una herramienta de edición', async () => {
  const d = fakeDisk({ 'a.js': 'a\n' });
  const s = setup({ look: d.look });
  const agent = { agent_id: 'a1', agent_type: 'Explore' };
  s.add('1', 'Uno'); s.add('2', 'Dos');
  s.set('1', 'in_progress');
  s.use('Agent', { subagent_type: 'Explore' }, {});
  s.ev('SubagentStart', agent);
  s.set('1', 'completed'); s.set('2', 'in_progress');
  await s.pre('del-agente', 'Bash', { command: 'npm run largo' }, agent); // sigue en marcha
  await s.run('node otro.js', () => d.disk.set('c.js', 'c\n'));
  await s.seen();
  const file = { file_path: path.join(FOLDER, 'd.js') };
  await s.pre('e', 'Edit', file);
  d.disk.set('d.js', 'd\nd2\n');
  s.post('e', 'Edit', file, PATCH(2, 0));
  await s.seen();
  // Otro punto trabajaba a la vez: las líneas, las de su herramienta, y se dice.
  assert.deepEqual([names(s.step('1')), shown(s.step('2')), s.step('2').files[0].mixed], [[], [['d.js', 2, 0, 1, '', false]], true]);
  assert.deepEqual(s.plans.detail('t1').loose, { names: ['c.js'], total: 1 });
  // Termina la del agente: lo siguiente vuelve a ser del 2. Otra pestaña sin plan en la misma carpeta también cuenta.
  s.post('del-agente', 'Bash', { command: 'npm run largo' }, {}, agent);
  await s.seen();
  await s.run('node e.js', () => d.disk.set('e.js', 'e\n'));
  await s.seen();
  s.plans.event('t2', { event: 'PreToolUse', sessionId: 'x', toolName: 'Bash', toolUseId: 'otra', narr: {} });
  await s.plans.ready('t2', { event: 'PreToolUse', toolName: 'Bash', toolUseId: 'otra', cwd: FOLDER }); // como main.js: empieza
  await s.run('node f.js', () => d.disk.set('f.js', 'f\n'));
  await s.seen();
  assert.deepEqual([names(s.step('2')), s.plans.detail('t1').loose.names], [['d.js', 'e.js'], ['f.js', 'c.js']]);
});

test('una edición cuenta sus líneas una vez, aunque la foto la vea antes del aviso o la retoque un formateador', async () => {
  const d = fakeDisk({ 'f.js': 'a\n', 'g.js': '' });
  const s = setup({ look: d.look });
  s.add('1', 'Uno');
  s.set('1', 'in_progress');
  await s.seen();
  const f = { file_path: path.join(FOLDER, 'f.js') };
  await s.pre('e1', 'Edit', f);
  d.disk.set('f.js', 'a\nb\n');
  s.post('e1', 'Edit', f, PATCH(1, 0));
  assert.deepEqual(shown(s.step('1')), [['f.js', 1, 0, 1, '', false]]); // hasta la foto, lo que dice la herramienta
  d.disk.set('f.js', 'a\nb\nc\n'); // el formateador de un hook, después
  await s.seen();
  assert.deepEqual(shown(s.step('1')), [['f.js', 2, 0, 1, '', false]]);
  // La foto lo ve cambiar antes de que avise la herramienta (otra orden termina a la vez).
  const g = { file_path: path.join(FOLDER, 'g.js') };
  await s.pre('e2', 'Edit', g);
  d.disk.set('g.js', 'g\n');
  await s.run('ls');
  await s.seen();
  s.post('e2', 'Edit', g, PATCH(1, 0));
  await s.seen();
  assert.deepEqual(shown(s.step('1'))[1], ['g.js', 1, 0, 1, '', false]);
  // Fuera de la carpeta (o de lo que git mira), lo que dice la herramienta.
  const fuera = { file_path: path.resolve('/otro/x.js') };
  await s.pre('e3', 'Edit', fuera);
  s.post('e3', 'Edit', fuera, PATCH(4, 1));
  await s.seen();
  await s.run('ls');
  await s.seen();
  assert.deepEqual(shown(s.step('1'))[2], ['x.js', 4, 1, 1, '', false]);
});

test('unas pruebas solo siguen en verde si no ha cambiado nada desde que empezaron', async () => {
  const d = fakeDisk({ 'a.js': 'a\n', 'LEEME.md': 'x\n' });
  const s = setup({ look: d.look });
  const tests = { response: { stdout: 'ℹ pass 24\nℹ fail 0\n' }, extra: { testRuns: [{ command: 'npm test', result: 'passed', clear: true }] } };
  const fresh = (id) => { const t = s.step(id).tests; return [t.fresh, t.changed, t.docs]; };
  s.add('1', 'Uno'); s.add('2', 'Dos');
  s.set('1', 'in_progress');
  await s.run('npm test', () => {}, tests);
  assert.deepEqual(fresh('1'), ['unknown', [], false]); // aún no se ha mirado si cambió algo mientras corrían
  await s.seen();
  assert.deepEqual([s.step('1').tests.pass, fresh('1')], [24, ['yes', [], false]]);
  await s.run('node notas.js', () => d.disk.set('LEEME.md', 'y\n'));
  await s.seen();
  assert.deepEqual(fresh('1'), ['yes', [], true]); // solo documentos
  await s.run('node arregla.js', () => d.disk.set('a.js', 'b\n'));
  await s.seen();
  assert.deepEqual(fresh('1'), ['no', ['a.js'], false]);
  // La misma orden cambia código y pasa las pruebas: no se sabe qué fue antes.
  await s.run('node arregla.js && npm test', () => d.disk.set('a.js', 'c\n'), tests);
  await s.seen();
  assert.deepEqual(fresh('1'), ['no', ['a.js'], false]);
  await s.run('npm test', () => {}, tests);
  await s.seen();
  assert.deepEqual(fresh('1'), ['yes', [], false]);
  // Terminado el punto, lo que cambie otro ya no es suyo, pero se dice.
  s.set('1', 'completed'); s.set('2', 'in_progress');
  await s.run('node otro.js', () => d.disk.set('b.js', 'b\n'));
  await s.seen();
  assert.deepEqual([fresh('1'), s.step('2').tests], [['then', ['b.js'], false], null]);
  // Lo que cambia entre un mensaje y otro (a mano, otro programa) también cuenta, sin punto.
  await s.run('npm test', () => {}, tests);
  await s.seen();
  s.ev('Stop', {});
  await s.seen();
  d.disk.set('c.js', 'c\n');
  s.ev('UserPromptSubmit', { prompt: 'sigue' });
  await s.seen();
  assert.deepEqual([fresh('2'), s.plans.detail('t1').loose.names], [['no', ['c.js'], false], ['c.js']]);
  // Si deja de poder mirarse, nada se da por bueno.
  await s.run('npm test', () => {}, tests);
  d.fail('slow');
  await s.seen();
  assert.deepEqual([fresh('2'), s.plans.detail('t1').watch.state, s.step('2').gap], [['unknown', [], false], 'off', true]);
});

test('lo que sigue en segundo plano cuenta hasta que avisa de que ha terminado', async () => {
  const d = fakeDisk({});
  const s = setup({ look: d.look });
  s.add('1', 'Uno'); s.add('2', 'Dos');
  s.set('1', 'in_progress');
  await s.run('npm run vigila', () => {}, { response: { backgroundTaskId: 'bg1' } });
  s.set('1', 'completed'); s.set('2', 'in_progress');
  await s.run('node uno.js', () => d.disk.set('x.js', 'x\n'));
  await s.seen();
  assert.deepEqual([names(s.step('2')), s.plans.detail('t1').loose.names], [[], ['x.js']]);
  const notice = '<task-notification><task-id>bg1</task-id></task-notification>';
  s.ev('UserPromptSubmit', { prompt: notice }, { request: notice, finishedTasks: ['bg1'], agentReport: true });
  await s.seen();
  await s.run('node dos.js', () => d.disk.set('y.js', 'y\n'));
  await s.seen();
  assert.deepEqual(names(s.step('2')), ['y.js']);
  // Al pararse, Claude Code dice qué sigue en marcha: lo demás ha terminado.
  await s.run('npm run otro', () => {}, { response: { backgroundTaskId: 'bg2' } });
  s.ev('Stop', { background_tasks: [] });
  await s.seen();
  s.ev('UserPromptSubmit', { prompt: 'sigue' });
  await s.seen();
  await s.run('node tres.js', () => d.disk.set('z.js', 'z\n'));
  await s.seen();
  assert.deepEqual(names(s.step('2')), ['y.js', 'z.js']);
});

test('tras /clear, lo que cambia un agente de la conversación anterior no es del plan nuevo', async () => {
  const d = fakeDisk({});
  const s = setup({ look: d.look });
  const agent = { agent_id: 'a1', agent_type: 'Explore' };
  s.add('1', 'Viejo');
  s.set('1', 'in_progress');
  s.use('Agent', { subagent_type: 'Explore' }, {});
  s.ev('SubagentStart', agent);
  const next = { session_id: 's2' };
  s.ev('UserPromptSubmit', { prompt: 'otra', ...next });
  s.add('1', 'Nuevo', {}, next);
  s.set('1', 'in_progress', {}, next);
  await s.run('node viejo.js', () => d.disk.set('viejo.js', 'v\n'), { more: agent });
  await s.seen();
  assert.deepEqual([s.step('1').text, names(s.step('1')), s.plans.detail('t1').loose.names], ['Nuevo', [], ['viejo.js']]);
});

test('los cambios del propio plan con el trabajo empezado se señalan, y lo de un punto quitado no se pierde', () => {
  const s = setup();
  s.add('1', 'Uno', { description: 'Para qué: a' }); s.add('2', 'Dos', { description: 'Para qué: b' });
  s.use('TaskUpdate', { taskId: '2', subject: 'Dos y medio' }, { success: true }); // antes de empezar: no es un cambio
  assert.deepEqual([s.step('2').text, s.step('2').was], ['Dos y medio', '']);
  s.set('1', 'in_progress');
  s.edit('a.js');
  s.add('3', 'Tres');
  s.use('TaskUpdate', { taskId: '2', subject: 'Dos, otra vez' }, { success: true });
  s.use('TaskUpdate', { taskId: '2', description: 'Para qué: otra cosa' }, { success: true });
  assert.deepEqual([s.step('3').added, s.step('2').was, s.step('2').changed, s.step('1').added], [true, 'Dos y medio', true, false]);
  s.use('TaskUpdate', { taskId: '2', subject: 'Dos y medio' }, { success: true }); // vuelve a lo de antes
  assert.equal(s.step('2').was, '');
  s.set('1', 'completed'); s.set('1', 'in_progress');
  assert.equal(s.step('1').reopened, true);
  s.set('1', 'deleted');
  const plan = s.plans.detail('t1');
  assert.deepEqual([plan.steps.map((x) => x.id), plan.removed, plan.loose.names], [['2', '3'], { names: ['Uno'], total: 1 }, ['a.js']]);
  // Repetidos por la extensión, igual.
  s.add('3', 'Tres');
  assert.equal(s.plans.detail('t1').steps.length, 2);
  // Con TodoWrite, también.
  const t = setup();
  const todos = (list) => t.use('TodoWrite', { todos: list.map(([content, status]) => ({ content, status })) }, {});
  todos([['Mirar', 'in_progress'], ['Probar', 'pending']]);
  todos([['Mirar', 'in_progress'], ['Medir', 'pending']]);
  const after = t.plans.detail('t1');
  assert.deepEqual([after.steps.map((x) => [x.text, x.added]), after.removed.names], [[['Mirar', false], ['Medir', true]], ['Probar']]);
});

test('lo que cambia una orden es de su punto aunque la siguiente herramienta, de otro, se anuncie antes de mirarlo', async () => {
  const d = fakeDisk({ 'f.js': 'a\n' });
  const s = setup({ look: d.look });
  s.add('1', 'Uno'); s.add('2', 'Dos');
  s.set('1', 'in_progress');
  await s.seen();
  await s.run('node a.js', () => d.disk.set('f.js', 'a\nb\n')); // aún sin mirar
  s.set('1', 'completed'); s.set('2', 'in_progress');
  const file = { file_path: path.join(FOLDER, 'f.js') };
  await s.pre('e', 'Edit', file); // espera a la foto: lo de antes no es suyo
  s.ev('PostToolUseFailure', { tool_name: 'Edit', tool_input: file, tool_use_id: 'e', error: 'no coincide' });
  await s.seen();
  assert.deepEqual([shown(s.step('1')), shown(s.step('2'))], [[['f.js', 1, 0, 1, '', true]], []]);
});

test('lo que sigue en segundo plano en una pestaña no lo da por terminado el Stop de otra', async () => {
  const d = fakeDisk({});
  const s = setup({ look: d.look });
  s.add('1', 'Uno'); s.add('2', 'Dos');
  s.set('1', 'in_progress');
  await s.run('npm run vigila', () => {}, { response: { backgroundTaskId: 'bg1' } });
  s.set('1', 'completed'); s.set('2', 'in_progress');
  s.plans.event('t2', { event: 'Stop', sessionId: 'otra', narr: narration('Stop', { background_tasks: [] }) });
  await s.run('node x.js', () => d.disk.set('x.js', 'x\n'));
  await s.seen();
  assert.deepEqual([names(s.step('2')), s.plans.detail('t1').loose.names], [[], ['x.js']]);
});

test('unas pruebas en otra carpeta, con cambios sin mirar o sin verlo todo no salen en verde', async () => {
  const d = fakeDisk({ 'a.js': 'a\n', 'sub/s.js': 's\n' });
  const s = setup({ look: d.look });
  const tests = (dir) => ({ response: { stdout: 'ℹ pass 3\nℹ fail 0\n' }, extra: { testRuns: [{ command: 'npm test', result: 'passed', clear: true, dir }] } });
  const fresh = () => s.step('1').tests.fresh;
  s.add('1', 'Uno');
  s.set('1', 'in_progress');
  await s.run('cd ../otro && npm test', () => {}, tests(path.resolve(FOLDER, '../otro')));
  await s.seen();
  assert.equal(fresh(), 'unknown');
  await s.run('cd build && npm test', () => {}, tests(path.join(FOLDER, 'build'))); // dentro, pero no se mira
  await s.seen();
  assert.equal(fresh(), 'unknown');
  await s.run('cd sub && npm test', () => {}, tests(path.join(FOLDER, 'sub')));
  await s.seen();
  assert.equal(fresh(), 'yes');
  // Mientras corre una orden que puede cambiar algo, tampoco.
  await s.pre('largo', 'Bash', { command: 'node largo.js' });
  assert.equal(fresh(), 'unknown');
  s.post('largo', 'Bash', { command: 'node largo.js' }, {});
  await s.seen();
  assert.equal(fresh(), 'yes');
  // Una orden ha terminado y aún no se ha mirado: hasta verlo, sin confirmar.
  await s.run('node arregla.js', () => d.disk.set('a.js', 'b\n'));
  assert.equal(fresh(), 'unknown');
  await s.seen();
  assert.equal(fresh(), 'no');
  // Si en algún momento algo de dentro deja de mirarse, tampoco.
  await s.run('npm test', () => {}, tests(FOLDER));
  await s.seen();
  assert.equal(fresh(), 'yes');
  d.part(true);
  await s.run('ls');
  await s.seen();
  d.part(false);
  await s.run('ls');
  await s.seen();
  assert.equal(fresh(), 'unknown');
});

test('con un plan en una carpeta y otro en una de dentro, cada cambio se cuenta una vez', async () => {
  const d = fakeDisk({ 'sub/x.js': 'x\n' });
  const sub = path.join(FOLDER, 'sub');
  const s = setup({ look: d.look, folderOf: (tab) => (tab === 't2' ? sub : FOLDER) });
  let n = 0;
  const ev2 = (event, payload = {}, extra = {}) => s.plans.event('t2', {
    event, sessionId: 's9', toolName: payload.tool_name || null, toolUseId: payload.tool_use_id || null,
    toolInput: toolInputSummary(payload.tool_name, payload.tool_input), cwd: sub, narr: narration(event, payload), ...extra,
  });
  const use2 = async (tool, input, response, change = () => {}) => {
    n += 1;
    ev2('PreToolUse', { tool_name: tool, tool_input: input, tool_use_id: `q${n}` });
    await s.plans.ready('t2', { event: 'PreToolUse', toolName: tool, toolUseId: `q${n}`, cwd: sub });
    change();
    ev2('PostToolUse', { tool_name: tool, tool_input: input, tool_use_id: `q${n}`, tool_response: response });
  };
  s.add('1', 'Fuera');
  await use2('TaskCreate', { subject: 'Dentro' }, { task: { id: '1', subject: 'Dentro' } });
  await use2('TaskUpdate', { taskId: '1', status: 'in_progress' }, { success: true });
  await s.seen();
  await s.plans.ready('t2', { event: 'PreToolUse', toolName: 'Bash', cwd: sub });
  await use2('Bash', { command: 'node y.js' }, {}, () => d.disk.set('sub/x.js', 'x\ny\n'));
  await s.plans.ready('t2', { event: 'PreToolUse', toolName: 'Bash', cwd: sub });
  await s.seen();
  const inner = s.plans.detail('t2').steps[0];
  assert.deepEqual(inner.files.map((f) => [f.name, f.add, f.times, f.mixed]), [['x.js', 1, 1, false]]);
  assert.deepEqual(s.plans.detail('t1').loose.names, []); // es de un punto, aunque de otra pestaña
});


test('lo que se cambia a mano entre una orden y otra no es de la siguiente', async () => {
  const d = fakeDisk({ 'a.js': 'a\n' });
  const s = setup({ look: d.look });
  const tests = { response: { stdout: 'ℹ pass 3\nℹ fail 0\n' }, extra: { testRuns: [{ command: 'npm test', result: 'passed', clear: true, dir: FOLDER }] } };
  s.add('1', 'Uno');
  s.set('1', 'in_progress');
  await s.seen();
  s.tick(5);
  d.disk.set('a.js', 'a mano\n'); // sin ningún aviso
  await s.run('npm test', () => {}, tests); // antes de la orden se vuelve a mirar
  await s.seen();
  assert.deepEqual([names(s.step('1')), s.plans.detail('t1').loose.names, s.step('1').tests.fresh], [[], ['a.js'], 'yes']);
});

test('una llamada MCP que pasa a segundo plano sigue contando, y lo de una pestaña cerrada deja de contar', async () => {
  const d = fakeDisk({});
  const s = setup({ look: d.look });
  s.add('1', 'Uno'); s.add('2', 'Dos');
  s.set('1', 'in_progress');
  await s.pre('img', 'mcp__claudhome-codex__generar_imagen', {});
  s.post('img', 'mcp__claudhome-codex__generar_imagen', {}, {}, {}, { backgroundTask: 'k1' });
  s.set('1', 'completed'); s.set('2', 'in_progress');
  await s.run('node a.js', () => d.disk.set('dibujo.png', 'png'));
  await s.seen();
  assert.deepEqual([names(s.step('2')), s.plans.detail('t1').loose.names], [[], ['dibujo.png']]);
  // Otra pestaña de la misma carpeta deja algo en segundo plano y se cierra: ya no cuenta.
  s.plans.event('t2', { event: 'PreToolUse', sessionId: 'x', toolName: 'Bash', toolUseId: 'b2', narr: {} });
  await s.plans.ready('t2', { event: 'PreToolUse', toolName: 'Bash', toolUseId: 'b2', cwd: FOLDER });
  s.plans.event('t2', { event: 'PostToolUse', sessionId: 'x', toolName: 'Bash', toolUseId: 'b2', narr: narration('PostToolUse', { tool_name: 'Bash', tool_response: { backgroundTaskId: 'bg2' } }) });
  s.plans.forget('t2');
  const notice = '<task-notification><task-id>k1</task-id></task-notification>';
  s.ev('UserPromptSubmit', { prompt: notice }, { request: notice, finishedTasks: ['k1'], agentReport: true });
  await s.seen();
  await s.run('node b.js', () => d.disk.set('b.js', 'b\n'));
  await s.seen();
  assert.deepEqual(names(s.step('2')), ['b.js']);
});

test('si se rehace el plan en el mismo encargo, lo quitado se conserva; sin plan, no se mira la carpeta', async () => {
  const d = fakeDisk({});
  const s = setup({ look: d.look });
  s.ev('UserPromptSubmit', { prompt: 'x' }, { request: 'Lo pedido' });
  s.add('1', 'Uno');
  s.set('1', 'in_progress');
  s.edit('a.js');
  s.set('1', 'deleted');
  s.add('2', 'Otro enfoque');
  const plan = s.plans.detail('t1');
  assert.deepEqual([plan.removed.names, plan.loose.names, plan.steps[0].added, plan.request], [['Uno'], ['a.js'], true, 'Lo pedido']);
  // Un encargo nuevo sí empieza de cero.
  s.set('2', 'completed');
  s.ev('UserPromptSubmit', { prompt: 'y' }, { request: 'Otra cosa' });
  s.add('3', 'Nuevo');
  assert.deepEqual([s.plans.detail('t1').removed.total, s.plans.detail('t1').loose.total, s.step('3').added], [0, 0, false]);
});

test('si la TaskCreate se deniega y no hay plan, no se queda mirando la carpeta', async () => {
  const d = fakeDisk({});
  const s = setup({ look: d.look });
  const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
  const ev = (event, toolName, toolUseId) => s.plans.event('t1', { event, sessionId: 's1', toolName, toolUseId, narr: {} });
  ev('PreToolUse', 'TaskCreate', 'c');
  await wait(20);
  const opened = d.photos();
  ev('PostToolUseFailure', 'TaskCreate', 'c');
  ev('PreToolUse', 'Bash', 'q');
  await s.plans.ready('t1', { event: 'PreToolUse', toolName: 'Bash', toolUseId: 'q', cwd: FOLDER });
  ev('PostToolUse', 'Bash', 'q');
  await wait(600); // más que lo que espera tras una orden
  assert.deepEqual([opened, d.photos(), s.plans.detail('t1')], [1, 1, null]);
});

test('lo que no se recuerda de un punto se cuenta por archivos, no por lecturas', () => {
  const s = setup();
  s.add('1', 'Uno');
  s.set('1', 'in_progress');
  for (let n = 0; n < 200; n += 1) s.read(`f${n}.js`);
  for (let n = 0; n < 5; n += 1) s.read('otro.js');
  s.read('y-otro.js');
  assert.deepEqual([s.step('1').reads.length, s.step('1').moreReads], [200, 2]);
});

test('el medidor cuenta lo que tarda mirar la carpeta y lo que espera Claude', async () => {
  const d = fakeDisk({ 'a.js': 'a\n' });
  const s = setup({ look: d.look });
  s.add('1', 'Uno');
  assert.equal(s.plans.detail('t1').meter, null); // aún sin ninguna foto
  s.set('1', 'in_progress');
  await s.run('node a.js', () => d.disk.set('a.js', 'b\n'));
  await s.seen();
  const m = s.plans.detail('t1').meter;
  assert.ok(m.looks >= 2 && m.waits >= 1 && m.timeouts === 0, JSON.stringify(m));
  for (const k of ['avg', 'max', 'last', 'waited']) assert.ok(Number.isInteger(m[k]) && m[k] >= 0, k);
  assert.ok(m.max >= m.avg && m.max >= m.last, JSON.stringify(m));
});

test('si mirar la carpeta tarda más de 1,5 s, Claude deja de esperar y el medidor lo cuenta', async () => {
  const d = fakeDisk({});
  let slow = false;
  const look = async (...args) => { if (slow) await new Promise((resolve) => { setTimeout(resolve, 2000); }); return d.look(...args); };
  const s = setup({ look });
  s.add('1', 'Uno');
  s.set('1', 'in_progress');
  await s.seen();
  slow = true;
  await s.run('node lento.js', () => d.disk.set('x.js', 'x\n'));
  const began = Date.now();
  await s.seen();
  assert.ok(Date.now() - began < 1900, 'no espera más de 1,5 s');
  assert.equal(s.plans.detail('t1').meter.timeouts, 1);
});
test('lo que se cambia a mano entre dos ediciones de Claude tampoco es del punto en curso', async () => {
  const d = fakeDisk({ 'a.js': 'a\n', 'b.js': 'b\n', 'c.js': 'c\n' });
  const s = setup({ look: d.look });
  s.add('1', 'Uno');
  s.set('1', 'in_progress');
  await s.seen();
  // Como main.js: el aviso de una edición lleva su archivo (y la respuesta espera a que se mire lo anterior).
  const edit = async (file) => {
    const id = `e-${file}`;
    const input = { file_path: path.join(FOLDER, file) };
    s.ev('PreToolUse', { tool_name: 'Edit', tool_input: input, tool_use_id: id });
    await s.plans.ready('t1', { event: 'PreToolUse', toolName: 'Edit', toolUseId: id, cwd: FOLDER, toolInput: toolInputSummary('Edit', input) });
    d.disk.set(file, 'cambiado por Claude\n');
    s.post(id, 'Edit', input, PATCH(1, 0));
  };
  await edit('a.js');
  s.tick(5);
  d.disk.set('b.js', 'a mano\n'); // el usuario, en su editor, mientras Claude piensa
  await edit('c.js');
  await s.seen();
  assert.deepEqual([names(s.step('1')).sort(), s.plans.detail('t1').loose.names], [['a.js', 'c.js'], ['b.js']]);
});

// «Pendiente de antes» (plan.js): lo que queda sin terminar cuando otro encargo empieza un plan nuevo.
test('un punto a medias que se queda atrás deja de contar tiempo y no recibe lo del encargo nuevo', () => {
  const s = setup();
  s.ev('UserPromptSubmit', { prompt: 'uno' }, { request: 'El primero' });
  s.add('1', 'A medias');
  s.add('2', 'Sin empezar');
  s.set('1', 'in_progress');
  s.tick(5);
  s.ev('Stop');
  s.ev('UserPromptSubmit', { prompt: 'dos' }, { request: 'El segundo' });
  s.tick(30); // lo que tarda en apuntar el plan nuevo no es del punto que dejó «en curso»
  s.add('3', 'Nuevo');
  s.tick(4);
  s.edit('nuevo.js');
  const d = s.plans.detail('t1');
  assert.deepEqual([d.steps.map((x) => x.text), d.request, d.steps[0].added], [['Nuevo'], 'El segundo', false]);
  assert.deepEqual(d.parked, { names: ['Sin empezar', 'A medias'], total: 2 });
  assert.deepEqual([d.loose.names, d.removed.total], [['nuevo.js'], 0]); // nadie en curso: sin punto claro; aparcar no es quitar
  // Claude lo retoma en ese mismo encargo: era el mismo plan. Vuelve entero, con su primer encargo,
  // lo que llevaba (5 s) y sigue contando; lo que cambie ya es suyo, y lo apuntado después queda como añadido.
  s.set('1', 'in_progress');
  s.tick(2);
  s.edit('viejo.js');
  const back = s.plans.detail('t1');
  assert.deepEqual([back.steps.map((x) => [x.text, x.added]), back.request, back.parked.total, back.loose.names], [[['A medias', false], ['Sin empezar', false], ['Nuevo', true]], 'El primero', 0, ['nuevo.js']]);
  assert.deepEqual([s.step('1').ms, names(s.step('1'))], [7000, ['viejo.js']]);
  s.set('1', 'completed');
  s.tick(9);
  assert.deepEqual([s.step('1').ms, s.step('1').status], [7000, 'done']);
});

test('un punto suelto de otro encargo, al retomarlo, sigue contando desde lo que llevaba', () => {
  const s = setup();
  s.ev('UserPromptSubmit', { prompt: 'uno' }, { request: 'El primero' });
  s.add('1', 'A medias');
  s.add('2', 'Terminado');
  s.set('1', 'in_progress');
  s.tick(5);
  s.set('2', 'completed'); // detrás queda uno terminado: «A medias» es un paso suelto, no un plan a medias
  s.ev('Stop');
  s.ev('UserPromptSubmit', { prompt: 'dos' }, { request: 'El segundo' });
  s.tick(30);
  s.add('3', 'Nuevo');
  s.tick(4);
  s.set('1', 'in_progress'); // lo retoma: se añade al plan de ahora, sin traer lo terminado de antes
  s.tick(2);
  const d = s.plans.detail('t1');
  assert.deepEqual([d.steps.map((x) => x.text), d.request, d.parked.total, s.step('1').ms], [['Nuevo', 'A medias'], 'El segundo', 0, 7000]);
});

test('lo que cambia en segundo plano el punto que se quedó atrás no acaba en el plan nuevo', async () => {
  const d = fakeDisk({ 'a.js': 'a\n' });
  const s = setup({ look: d.look });
  s.ev('UserPromptSubmit', { prompt: 'uno' });
  s.add('1', 'Lento');
  s.set('1', 'in_progress');
  await s.seen();
  await s.run('node genera.js', () => {}, { response: { backgroundTaskId: 'bg1' } }); // se queda trabajando
  s.ev('Stop', { background_tasks: [{ id: 'bg1', command: 'node genera.js', status: 'running' }] });
  await s.seen();
  s.ev('UserPromptSubmit', { prompt: 'dos' });
  s.add('2', 'Nuevo'); // otro plan: «Lento» queda aparte
  await s.seen();
  d.disk.set('generado.js', 'x\n'); // lo escribe la orden que seguía en marcha
  s.tick(60);
  await s.seen();
  assert.deepEqual([s.plans.detail('t1').steps.map((x) => x.text), s.plans.detail('t1').loose.total], [['Nuevo'], 0]);
  s.set('1', 'completed'); // al volver al plan, lo trae consigo
  assert.deepEqual(names(s.step('1')), ['generado.js']);
});

test('un punto que deja de estar «en curso» mientras está aparte no vuelve contando tiempo', () => {
  const s = setup();
  s.ev('UserPromptSubmit', { prompt: 'uno' }, { request: 'El primero' });
  s.add('1', 'Uno');
  s.add('2', 'Dos');
  s.set('1', 'in_progress');
  s.tick(5);
  s.ev('Stop');
  s.ev('UserPromptSubmit', { prompt: 'dos' }, { request: 'El segundo' });
  s.add('3', 'Nuevo'); // el plan se aparta, con «Uno» en curso
  s.set('1', 'pending'); // Claude lo deja para después…
  s.set('2', 'in_progress'); // …y sigue con el otro: el plan vuelve entero, con uno solo en curso
  s.tick(3);
  s.edit('dos.js');
  assert.deepEqual(s.plans.detail('t1').steps.map((x) => [x.text, x.status, x.ms, names(x)]),
    [['Uno', 'todo', 5000, []], ['Dos', 'work', 3000, ['dos.js']], ['Nuevo', 'todo', null, []]]);
});

test('lo que se corrige de un punto terminado mientras su plan está aparte vuelve con él', () => {
  const s = setup();
  s.ev('UserPromptSubmit', { prompt: 'uno' });
  s.add('1', 'Uno');
  s.add('2', 'Dos');
  s.set('1', 'completed', { metadata: { resultado: 'Primera versión' } });
  s.set('2', 'in_progress');
  s.ev('Stop');
  s.ev('UserPromptSubmit', { prompt: 'dos' });
  s.add('3', 'Nuevo');
  s.set('1', 'completed', { metadata: { resultado: 'Corregido' } }); // sigue terminado: solo cambia lo que dice
  assert.deepEqual(s.plans.detail('t1').steps.map((x) => x.text), ['Nuevo']);
  s.set('2', 'completed');
  assert.deepEqual([s.plans.detail('t1').steps.map((x) => x.text), s.step('1').result], [['Uno', 'Dos', 'Nuevo'], 'Corregido']);
});

test('lo que cambia en segundo plano un punto ya terminado del plan apartado vuelve con él', async () => {
  const d = fakeDisk({ 'a.js': 'a\n' });
  const s = setup({ look: d.look });
  s.ev('UserPromptSubmit', { prompt: 'uno' });
  s.add('1', 'Lanza');
  s.add('2', 'Sigue');
  s.set('1', 'in_progress');
  await s.seen();
  await s.run('node genera.js', () => {}, { response: { backgroundTaskId: 'bg1' } }); // se queda trabajando
  s.set('1', 'completed');
  s.set('2', 'in_progress');
  s.ev('Stop', { background_tasks: [{ id: 'bg1', command: 'node genera.js', status: 'running' }] });
  await s.seen();
  s.ev('UserPromptSubmit', { prompt: 'dos' });
  s.add('3', 'Nuevo'); // el plan se aparta; «Lanza», ya terminado, solo queda guardado por si vuelve
  await s.seen();
  d.disk.set('generado.js', 'x\n');
  s.tick(60);
  await s.seen();
  assert.equal(s.plans.detail('t1').loose.total, 0);
  s.set('2', 'completed'); // sigue con el plan: vuelve entero, y «Lanza» con lo suyo
  assert.deepEqual([s.plans.detail('t1').steps.map((x) => x.text), names(s.step('1'))], [['Lanza', 'Sigue', 'Nuevo'], ['generado.js']]);
});
