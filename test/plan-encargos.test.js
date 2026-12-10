// El plan de cada encargo (src/main/plan.js): un paso sin terminar no pega los planes siguientes.
// Cada encargo nuevo empieza un plan numerado desde 1; lo que quedó sin terminar pasa a «Pendiente
// de antes» y vuelve al plan si Claude lo retoma.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { createPlanTracker, savedTasks, planMemory } = require('../src/main/plan');
const { narration } = require('../src/main/hooks');
const { tempDir } = require('./helpers');

const read = (rel) => fs.readFileSync(path.join(__dirname, '..', 'src', rel), 'utf8').replace(/\r\n/g, '\n');
// Un aviso como el que manda hooks.js (con lo del panel en `narr`); extra: lo que añade main.js.
const hook = (event, payload = {}, extra = {}) => ({
  event, sessionId: payload.session_id || 's1', toolName: payload.tool_name || null, narr: narration(event, payload), ...extra,
});
const created = (id, subject, session) => hook('PostToolUse', { tool_name: 'TaskCreate', tool_input: { subject }, tool_response: { task: { id, subject } }, ...(session ? { session_id: session } : {}) });
const updated = (taskId, status, input = {}) => hook('PostToolUse', { tool_name: 'TaskUpdate', tool_input: { taskId, status, ...input }, tool_response: { success: true } });
const texts = (plan) => plan.steps.map((s) => s.text);
const before = (plan) => plan.parked.map((s) => s.text);

// Un Claude de mentira: en cada encargo apunta `count` pasos y los termina todos menos `skip`.
function worker(plans) {
  let next = 1;
  return (name, count, skip = 0) => {
    plans.event('t1', hook('UserPromptSubmit'));
    const ids = [];
    for (let i = 1; i <= count; i += 1) { ids.push(String(next)); plans.event('t1', created(String(next), `${name}${i}`)); next += 1; }
    ids.forEach((id, i) => {
      if (i + 1 === skip) return;
      plans.event('t1', updated(id, 'in_progress'));
      plans.event('t1', updated(id, 'completed'));
    });
    plans.event('t1', hook('Stop'));
    return plans.get('t1');
  };
}

test('un paso sin terminar no pega los planes siguientes: cada encargo empieza en 1', () => {
  const plans = createPlanTracker();
  const request = worker(plans);
  assert.deepEqual(texts(request('A', 4, 2)), ['A1', 'A2', 'A3', 'A4']); // A2 se queda para más adelante
  const second = request('B', 3);
  assert.deepEqual([texts(second), second.done, second.total], [['B1', 'B2', 'B3'], 3, 3]);
  assert.deepEqual(before(second), ['A2']);
  // Quince encargos más, como en la captura del fallo («59 de 60»): el panel sigue al día.
  let plan = null;
  for (const name of 'CDEFGHIJKLMNOPQ') plan = request(name, 4);
  assert.deepEqual([texts(plan), plan.done, plan.total, before(plan)], [['Q1', 'Q2', 'Q3', 'Q4'], 4, 4, ['A2']]);
});

test('un mensaje a mitad de turno sigue en el mismo plan; con el turno cerrado, abre otro', () => {
  const plans = createPlanTracker();
  plans.event('t1', hook('UserPromptSubmit'));
  plans.event('t1', created('1', 'Uno'));
  plans.event('t1', created('2', 'Dos'));
  plans.event('t1', updated('1', 'in_progress'));
  // El usuario escribe mientras Claude trabaja, o llega el informe de un agente: es el mismo plan.
  plans.event('t1', hook('UserPromptSubmit'));
  plans.event('t1', created('3', 'También esto'));
  plans.event('t1', hook('Stop', {}, { superAsk: true })); // ClaudHome le pide algo más: el turno sigue
  plans.event('t1', hook('UserPromptSubmit'));
  plans.event('t1', created('4', 'Y esto'));
  plans.event('t1', hook('Stop'));
  plans.event('t1', hook('UserPromptSubmit', {}, { agentReport: true }));
  plans.event('t1', created('5', 'Por el informe'));
  assert.deepEqual(texts(plans.get('t1')), ['Uno', 'Dos', 'También esto', 'Y esto', 'Por el informe']);
  // Con el turno cerrado, otro encargo: plan nuevo. Lo que estaba en curso o pendiente, aparte.
  plans.event('t1', hook('Stop'));
  plans.event('t1', hook('UserPromptSubmit'));
  plans.event('t1', created('6', 'Otra cosa'));
  const plan = plans.get('t1');
  assert.deepEqual([texts(plan), plan.done, plan.total], [['Otra cosa'], 0, 1]);
  assert.deepEqual(plan.parked.map((s) => [s.text, s.status]), [['Uno', 'work'], ['Dos', 'todo'], ['También esto', 'todo'], ['Y esto', 'todo'], ['Por el informe', 'todo']]);
});

test('lo que dice main.js del turno manda sobre lo que el plan ha visto', () => {
  // Turno retenido (la revisión de Codex no deja terminar): para el plan hubo Stop, pero sigue abierto.
  const held = createPlanTracker();
  held.event('t1', hook('UserPromptSubmit', {}, { midTurn: false }));
  held.event('t1', created('1', 'Uno'));
  held.event('t1', created('2', 'Dos'));
  held.event('t1', hook('Stop'));
  held.event('t1', hook('UserPromptSubmit', {}, { midTurn: true }));
  held.event('t1', created('3', 'Tres'));
  assert.deepEqual(texts(held.get('t1')), ['Uno', 'Dos', 'Tres']);
  // Y al revés: el Stop no llegó, pero el turno ya había terminado.
  const lost = createPlanTracker();
  lost.event('t1', hook('UserPromptSubmit', {}, { midTurn: false }));
  lost.event('t1', created('1', 'Uno'));
  lost.event('t1', hook('UserPromptSubmit', {}, { midTurn: false }));
  lost.event('t1', created('2', 'Dos'));
  assert.deepEqual([texts(lost.get('t1')), before(lost.get('t1'))], [['Dos'], ['Uno']]);
  // main.js lo apunta en el aviso antes de dar el turno por abierto.
  assert.match(read('main/main.js'), /if \(newTurn\) \{\s*event\.midTurn = turnsOpen\.has\(tabId\);[^\n]*\n\s*turnsOpen\.add\(tabId\);/);
});

test('si Claude avanza el plan tras el mensaje, lo que añada después es del mismo plan', () => {
  const plans = createPlanTracker();
  plans.event('t1', hook('UserPromptSubmit'));
  for (const [id, text] of [['1', 'Uno'], ['2', 'Dos'], ['3', 'Tres']]) plans.event('t1', created(id, text));
  plans.event('t1', updated('1', 'completed'));
  plans.event('t1', hook('Stop')); // se para a preguntar algo
  plans.event('t1', hook('UserPromptSubmit')); // «sigue»
  plans.event('t1', updated('2', 'in_progress'));
  plans.event('t1', created('4', 'Un paso más'));
  assert.deepEqual([texts(plans.get('t1')), before(plans.get('t1'))], [['Uno', 'Dos', 'Tres', 'Un paso más'], []]);

  // Repetir el estado que ya tenía (o borrar un paso) no es avanzar: lo siguiente es otro plan.
  const other = createPlanTracker();
  other.event('t1', hook('UserPromptSubmit'));
  for (const [id, text] of [['1', 'Uno'], ['2', 'Dos'], ['3', 'Tres']]) other.event('t1', created(id, text));
  other.event('t1', updated('1', 'in_progress'));
  other.event('t1', hook('Stop'));
  other.event('t1', hook('UserPromptSubmit'));
  other.event('t1', updated('1', 'in_progress'));
  other.event('t1', updated('3', 'deleted'));
  other.event('t1', created('4', 'Cuatro'));
  assert.deepEqual([texts(other.get('t1')), before(other.get('t1'))], [['Cuatro'], ['Uno', 'Dos']]);
});

test('lo pendiente de antes vuelve al plan si Claude lo retoma, y se va si lo borra', () => {
  const start = () => {
    const plans = createPlanTracker();
    const request = worker(plans);
    request('A', 3, 2);
    request('B', 2, 1); // quedan aparte A2 (id 2) y, al siguiente encargo, B1 (id 4)
    return { plans, request };
  };
  // Lo retoma dentro del encargo: entra al final del plan, con su estado.
  const first = start();
  let { plans } = first;
  first.request('C', 1, 1);
  assert.deepEqual([texts(plans.get('t1')), before(plans.get('t1'))], [['C1'], ['A2', 'B1']]);
  plans.event('t1', hook('UserPromptSubmit', {}, { midTurn: true }));
  plans.event('t1', updated('2', 'in_progress'));
  let plan = plans.get('t1');
  assert.deepEqual([plan.steps.map((s) => [s.text, s.status]), before(plan), plan.total], [[['C1', 'todo'], ['A2', 'work']], ['B1'], 2]);
  // Le cambia el título o lo borra sin retomarlo: sigue aparte, o deja de estar.
  plans.event('t1', updated('4', undefined, { subject: 'B1, con otro nombre' }));
  assert.deepEqual(before(plans.get('t1')), ['B1, con otro nombre']);
  plans.event('t1', updated('4', 'deleted'));
  assert.deepEqual([before(plans.get('t1')), plans.get('t1').total], [[], 2]);

  // Lo retoma nada más llegar otro encargo: el plan nuevo empieza con él.
  ({ plans } = start());
  plans.event('t1', hook('UserPromptSubmit'));
  plans.event('t1', updated('2', 'completed'));
  plans.event('t1', created('6', 'Y esto'));
  plan = plans.get('t1');
  assert.deepEqual([plan.steps.map((s) => [s.text, s.status]), before(plan)], [[['A2', 'done'], ['Y esto', 'todo']], ['B1']]);

  // Una tarea nueva con el número de una aparcada: Claude Code ha empezado otra lista.
  ({ plans } = start());
  plans.event('t1', hook('UserPromptSubmit'));
  plans.event('t1', created('2', 'Otra con el mismo número'));
  assert.deepEqual([texts(plans.get('t1')), before(plans.get('t1'))], [['Otra con el mismo número'], ['B1']]);
  // Y con el número del que se aparca en ese mismo momento (B1, el 4): no sale dos veces.
  ({ plans } = start());
  plans.event('t1', hook('UserPromptSubmit'));
  plans.event('t1', created('4', 'Otra vez el cuatro'));
  assert.deepEqual([texts(plans.get('t1')), before(plans.get('t1'))], [['Otra vez el cuatro'], ['A2']]);
  // Otra conversación en la pestaña (/clear): nada de lo anterior.
  plans.event('t1', hook('UserPromptSubmit', { session_id: 's2' }));
  plans.event('t1', created('1', 'De la nueva', 's2'));
  assert.deepEqual([texts(plans.get('t1')), before(plans.get('t1'))], [['De la nueva'], []]);
});

test('con muchos pendientes de antes no se pierde ninguno', () => {
  const plans = createPlanTracker();
  plans.event('t1', hook('UserPromptSubmit'));
  for (let id = 1; id <= 45; id += 1) plans.event('t1', created(String(id), `Paso ${id}`));
  plans.event('t1', hook('Stop'));
  plans.event('t1', hook('UserPromptSubmit'));
  plans.event('t1', created('46', 'Otra cosa'));
  assert.deepEqual([texts(plans.get('t1')), plans.get('t1').parked.length], [['Otra cosa'], 45]);
  plans.event('t1', updated('1', 'in_progress')); // el más antiguo: sigue ahí y vuelve al plan
  assert.deepEqual([texts(plans.get('t1')), plans.get('t1').parked.length], [['Otra cosa', 'Paso 1'], 44]);
});

test('con los avisos repetidos de la extensión, el plan nuevo y lo aparcado quedan igual', () => {
  const plans = createPlanTracker();
  const twice = (ev) => { plans.event('t1', { ...ev, relayed: true }); plans.event('t1', ev); };
  plans.event('t1', hook('UserPromptSubmit'));
  twice(created('1', 'Uno'));
  twice(created('2', 'Dos'));
  twice(updated('1', 'completed'));
  plans.event('t1', hook('Stop'));
  plans.event('t1', hook('UserPromptSubmit'));
  twice(created('3', 'Tres'));
  twice(created('4', 'Cuatro'));
  assert.deepEqual([texts(plans.get('t1')), before(plans.get('t1'))], [['Tres', 'Cuatro'], ['Dos']]);
  twice(updated('2', 'in_progress'));
  twice(updated('2', 'completed'));
  assert.deepEqual([plans.get('t1').steps.map((s) => [s.text, s.status]), before(plans.get('t1'))], [[['Tres', 'todo'], ['Cuatro', 'todo'], ['Dos', 'done']], []]);

  // Varias a la vez: primero llegan las copias de la extensión y después las de Claude, cruzadas.
  const mixed = createPlanTracker();
  const copy = (ev) => mixed.event('t1', { ...ev, relayed: true });
  const own = (ev) => mixed.event('t1', ev);
  own(hook('UserPromptSubmit'));
  for (const send of [copy, own]) { send(created('1', 'Uno')); send(created('2', 'Dos')); }
  own(hook('Stop'));
  own(hook('UserPromptSubmit'));
  copy(created('3', 'Tres')); copy(updated('1', 'in_progress')); copy(created('4', 'Cuatro'));
  own(created('3', 'Tres')); own(updated('1', 'in_progress')); own(created('4', 'Cuatro'));
  assert.deepEqual([mixed.get('t1').steps.map((s) => [s.text, s.status]), before(mixed.get('t1'))], [[['Tres', 'todo'], ['Uno', 'work'], ['Cuatro', 'todo']], ['Dos']]);
});

test('un plan de más de 60 pasos sigue enseñando los nuevos', () => {
  const plans = createPlanTracker();
  plans.event('t1', hook('UserPromptSubmit'));
  for (let id = 1; id <= 75; id += 1) plans.event('t1', created(String(id), `Paso ${id}`));
  const plan = plans.get('t1');
  assert.deepEqual([plan.total, plan.steps.at(-1).text], [75, 'Paso 75']);
});

// Un estado de la app de mentira (store.js): lo que se guarda pasa por JSON, como en el disco.
function fakeStore() {
  const data = {};
  return { data, get: (key, fallback) => (key in data ? data[key] : fallback), set: (key, value) => { data[key] = JSON.parse(JSON.stringify(value)); } };
}

test('lo que se guarda de cada conversación: los números de su plan y de lo pendiente de antes', () => {
  const store = fakeStore();
  const memory = planMemory(store, { max: 3 });
  assert.equal(memory.get('s1'), null);
  memory.set('s1', { steps: ['5', '6'], parked: ['2'] });
  assert.deepEqual(memory.get('s1'), { steps: ['5', '6'], parked: ['2'], top: 6 });
  assert.deepEqual(planMemory(store).get('s1'), { steps: ['5', '6'], parked: ['2'], top: 6 }); // al volver a abrir la app
  // El número más alto visto puede ser de una tarea que ya no está en el plan.
  memory.set('s1', { steps: ['1'], parked: [], top: 3 });
  assert.deepEqual(memory.get('s1'), { steps: ['1'], parked: [], top: 3 });
  // Solo números de tarea, y de una conversación con nombre normal.
  memory.set('s2', { steps: ['7', 't1', '../x', 8, ''], parked: 'no', top: 'mucho' });
  assert.deepEqual(memory.get('s2'), { steps: ['7'], parked: [], top: 7 });
  memory.set('../fuera', { steps: ['1'], parked: [] });
  assert.equal(memory.get('../fuera'), null);
  for (const bad of ['__proto__', 'constructor', '', null]) assert.equal(memory.get(bad), null, String(bad));
  // Sin nada que recordar, se olvida; y solo se guardan las últimas conversaciones.
  memory.set('s2', { steps: [], parked: [] });
  assert.equal(memory.get('s2'), null);
  for (const s of ['a', 'b', 'c']) memory.set(s, { steps: ['1'], parked: [] });
  assert.deepEqual([memory.get('s1'), memory.get('a'), memory.get('c')], [null, { steps: ['1'], parked: [], top: 1 }, { steps: ['1'], parked: [], top: 1 }]);
  // Un estado guardado que no se entiende no rompe nada.
  store.data.planMemory = 'roto';
  assert.equal(planMemory(store).get('a'), null);
});

test('al reabrir la app no vuelven los pasos terminados de otros encargos', () => {
  const memory = planMemory(fakeStore());
  const plans = createPlanTracker({ memory });
  const request = worker(plans);
  request('A', 2, 1); // A1 (1) pendiente, A2 (2) terminado
  request('B', 1); // B1 (3) terminado
  plans.event('t1', hook('UserPromptSubmit'));
  plans.event('t1', updated('1', 'in_progress')); // el tercer encargo solo retoma A1
  assert.deepEqual([texts(plans.get('t1')), memory.get('s1')], [['A1'], { steps: ['1'], parked: [], top: 3 }]);
  const saved = [{ id: '1', subject: 'A1', status: 'in_progress' }, { id: '2', subject: 'A2', status: 'completed' }, { id: '3', subject: 'B1', status: 'completed' }];
  const again = createPlanTracker({ memory });
  again.restore('t1', 's1', saved);
  assert.deepEqual([texts(again.get('t1')), before(again.get('t1'))], [['A1'], []]);
  // Una tarea que apuntó un agente (comparten la lista) tampoco pasa por nueva al reabrir.
  again.event('t1', created('4', 'Mía'));
  again.event('t1', { ...created('5', 'De un agente'), narr: { ...created('5', 'De un agente').narr, agentId: 'a1' } });
  assert.deepEqual([texts(again.get('t1')), memory.get('s1')], [['A1', 'Mía'], { steps: ['1', '4'], parked: [], top: 5 }]);
  const third = createPlanTracker({ memory });
  third.restore('t1', 's1', [...saved, { id: '4', subject: 'Mía', status: 'pending' }, { id: '5', subject: 'De un agente', status: 'pending' }]);
  assert.deepEqual(texts(third.get('t1')), ['A1', 'Mía']);
});

test('una conversación que vuelve a la pestaña no pierde lo que tenía apuntado', () => {
  const memory = planMemory(fakeStore());
  memory.set('s9', { steps: ['4', '5'], parked: ['2'], top: 5 });
  const plans = createPlanTracker({ memory });
  plans.event('t1', hook('UserPromptSubmit'));
  plans.event('t1', created('1', 'De la primera'));
  // Se retoma la otra dentro de la sesión (/resume): sus tareas no se leen, pero lo guardado sigue.
  plans.event('t1', hook('UserPromptSubmit', { session_id: 's9' }));
  assert.deepEqual([plans.get('t1'), memory.get('s9')], [null, { steps: ['4', '5'], parked: ['2'], top: 5 }]);
  // Y con su primera tarea nueva, lo que tenía sin cerrar queda como pendiente de antes para la próxima vez.
  plans.event('t1', created('6', 'Nueva', 's9'));
  assert.deepEqual([texts(plans.get('t1')), memory.get('s9')], [['Nueva'], { steps: ['6'], parked: ['2', '4', '5'], top: 6 }]);
  assert.deepEqual(memory.get('s1'), { steps: ['1'], parked: [], top: 1 }); // la primera conserva lo suyo
});

test('al reabrir la app, el plan es el del último encargo y lo de antes sigue aparte', async (t) => {
  const memory = planMemory(fakeStore());
  const plans = createPlanTracker({ memory });
  const request = worker(plans);
  request('A', 4, 2);
  request('B', 3);
  assert.deepEqual(memory.get('s1'), { steps: ['5', '6', '7'], parked: ['2'], top: 7 });
  assert.deepEqual(plans.known('s1'), ['5', '6', '7', '2']);
  // Claude Code no borra sus tareas mientras quede una pendiente: al retomar están todas.
  const saved = [
    ...['A1', 'A2', 'A3', 'A4', 'B1', 'B2', 'B3'].map((subject, n) => ({ id: String(n + 1), subject, status: subject === 'A2' ? 'pending' : 'completed' })),
    { id: '8', subject: 'Apuntada al final', status: 'in_progress' }, // justo antes de cerrar, sin llegar a guardarse
  ];
  const again = createPlanTracker({ memory });
  again.restore('t1', 's1', saved);
  let plan = again.get('t1');
  assert.deepEqual([texts(plan), plan.done, plan.total, before(plan)], [['B1', 'B2', 'B3', 'Apuntada al final'], 3, 4, ['A2']]);
  // Un aparcado que se terminó fuera ya no está pendiente; uno retomado conserva su sitio en el plan.
  memory.set('s1', { steps: ['5', '2', '7'], parked: ['1', '3'], top: 7 });
  const third = createPlanTracker({ memory });
  third.restore('t1', 's1', saved.map((task) => (task.id === '3' ? { ...task, status: 'pending' } : task)));
  plan = third.get('t1');
  assert.deepEqual([texts(plan), before(plan)], [['B1', 'A2', 'B3', 'Apuntada al final'], ['A3']]);
  // Y lo sigue: el siguiente encargo empieza otro plan.
  third.event('t1', hook('UserPromptSubmit'));
  third.event('t1', created('9', 'Nuevo'));
  assert.deepEqual([texts(third.get('t1')), before(third.get('t1'))], [['Nuevo'], ['A3', 'A2', 'Apuntada al final']]);

  // Sin nada guardado (la primera vez tras actualizar): la lista entera, como antes; el siguiente
  // encargo ya empieza en 1.
  const first = createPlanTracker();
  assert.deepEqual(first.known('s1'), []);
  first.restore('t1', 's1', saved);
  assert.equal(first.get('t1').total, 8);
  first.event('t1', hook('UserPromptSubmit'));
  first.event('t1', created('9', 'Nuevo'));
  assert.deepEqual([texts(first.get('t1')), before(first.get('t1'))], [['Nuevo'], ['A2', 'Apuntada al final']]);

  // Del disco se leen las 60 últimas y, además, las que el plan tenga apuntadas aunque sean anteriores.
  const config = tempDir(t);
  const dir = path.join(config, 'tasks', 's-1');
  fs.mkdirSync(dir, { recursive: true });
  for (let id = 1; id <= 80; id += 1) fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify({ subject: `Paso ${id}`, status: id === 2 ? 'pending' : 'completed' }));
  const env = { CLAUDE_CONFIG_DIR: config };
  const tasks = await savedTasks('s-1', env, ['2', '5', '999', '../3', 'x']);
  assert.deepEqual([tasks.length, tasks.slice(0, 3).map((task) => task.id), tasks.at(-1).id], [62, ['2', '5', '21'], '80']);
  assert.equal((await savedTasks('s-1', env)).length, 60);
  // main.js guarda esos números en el estado de la app, y al retomar se le piden al plan.
  assert.match(read('main/main.js'), /createPlanTracker\(\{.*memory: planMemory\(store\)/);
  assert.match(read('main/launch.js'), /savedTasks\(chosen\.sessionId, process\.env, planTracker\.known\(chosen\.sessionId\)\)/);
});

test('la ficha dice lo que quedó pendiente de antes', async () => {
  const { planNotes } = await import(pathToFileURL(path.join(__dirname, '..', 'src', 'renderer', 'ui', 'plan-sheet-data.js')).href);
  const on = { state: 'on', why: '', partial: false };
  assert.equal(planNotes({ watch: on, parked: { names: [], total: 0 } }), '');
  assert.equal(planNotes({ watch: on, parked: { names: ['Probar el pago'], total: 1 } }), 'Pendiente de antes: «Probar el pago».');
  assert.equal(planNotes({ watch: on, loose: { names: ['a.js'], total: 1 }, parked: { names: ['Uno', 'Dos'], total: 5 } }), 'Sin punto claro: a.js. Pendiente de antes: «Uno», «Dos» y 3 más.');
});
