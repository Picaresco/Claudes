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

  // Decir otra vez que un paso sigue «en curso» también es seguir con el plan.
  const paused = (first) => {
    const other = createPlanTracker();
    other.event('t1', hook('UserPromptSubmit'));
    for (const [id, text] of [['1', 'Uno'], ['2', 'Dos'], ['3', 'Tres']]) other.event('t1', created(id, text));
    other.event('t1', updated('1', first));
    other.event('t1', hook('Stop'));
    other.event('t1', hook('UserPromptSubmit'));
    other.event('t1', updated('1', first)); // el mismo estado que ya tenía
    other.event('t1', updated('3', 'deleted'));
    other.event('t1', created('4', 'Cuatro'));
    return [texts(other.get('t1')), before(other.get('t1'))];
  };
  assert.deepEqual(paused('in_progress'), [['Uno', 'Dos', 'Cuatro'], []]);
  // Repetir que uno está terminado (p. ej. para corregir su resultado) o borrar un paso, no: lo siguiente es otro plan.
  assert.deepEqual(paused('completed'), [['Cuatro'], ['Dos']]);
});

test('da igual que Claude toque antes el plan que tenía o apunte antes la tarea nueva', () => {
  // Un plan abierto («Preparar» terminado, «Publicar» en curso) y otro mensaje. change: lo que hace con el plan que tenía.
  const both = (change) => [true, false].map((createFirst) => {
    const plans = deferred({ left: 'in_progress', create: createFirst });
    plans.event('t1', change);
    if (!createFirst) plans.event('t1', created('3', 'Corregir la factura'));
    return shown(plans);
  });
  const same = (change, expected) => { const [a, b] = both(change); assert.deepEqual(a, expected); assert.deepEqual(b, expected); };
  same(updated('2', 'in_progress'), [[['Preparar', 'done'], ['Publicar', 'work'], ['Corregir la factura', 'todo']], [], 'El primero']); // repite «en curso»
  same(updated('2', 'completed'), [[['Preparar', 'done'], ['Publicar', 'done'], ['Corregir la factura', 'todo']], [], 'El primero']);
  same(updated('2', 'pending'), [[['Preparar', 'done'], ['Publicar', 'todo'], ['Corregir la factura', 'todo']], [], 'El primero']);
  same(updated('1', 'pending'), [[['Preparar', 'todo'], ['Publicar', 'work'], ['Corregir la factura', 'todo']], [], 'El primero']); // reabre el terminado
  same(updated('1', 'in_progress'), [[['Preparar', 'work'], ['Publicar', 'work'], ['Corregir la factura', 'todo']], [], 'El primero']);
  // Lo que no es trabajar en él (repetir que está terminado, cambiarle el título) deja el plan aparte en los dos órdenes.
  for (const change of [updated('1', 'completed'), updated('1', undefined, { subject: 'Preparar (bis)' })]) {
    const [a, b] = both(change);
    assert.deepEqual([a[0], a[2], b[0], b[2]], [[['Corregir la factura', 'todo']], 'El segundo', [['Corregir la factura', 'todo']], 'El segundo']);
  }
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

test('si Claude apunta una tarea y después sigue con el plan que tenía, el plan vuelve entero', () => {
  const plans = createPlanTracker();
  plans.event('t1', hook('UserPromptSubmit'));
  for (const [id, text] of [['1', 'Uno'], ['2', 'Dos'], ['3', 'Tres'], ['4', 'Cuatro']]) plans.event('t1', created(id, text));
  plans.event('t1', updated('1', 'completed'));
  plans.event('t1', updated('2', 'in_progress'));
  plans.event('t1', hook('Stop')); // se para a preguntar algo, con el plan a medias
  plans.event('t1', hook('UserPromptSubmit')); // «sí, y añade esto»
  plans.event('t1', created('5', 'Lo añadido'));
  // Hasta aquí puede ser otro encargo: plan nuevo, y lo de antes aparte.
  assert.deepEqual([texts(plans.get('t1')), before(plans.get('t1'))], [['Lo añadido'], ['Dos', 'Tres', 'Cuatro']]);
  // Sigue con un paso del plan que tenía: era el mismo plan. Vuelve entero, con lo ya terminado, y lo añadido al final.
  plans.event('t1', updated('2', 'completed'));
  let plan = plans.get('t1');
  assert.deepEqual([plan.steps.map((s) => [s.text, s.status]), before(plan), plan.done, plan.total],
    [[['Uno', 'done'], ['Dos', 'done'], ['Tres', 'todo'], ['Cuatro', 'todo'], ['Lo añadido', 'todo']], [], 2, 5]);
  plans.event('t1', updated('3', 'in_progress'));
  plans.event('t1', created('6', 'Otro más'));
  plan = plans.get('t1');
  assert.deepEqual([texts(plan), plan.steps[2].status, before(plan)], [['Uno', 'Dos', 'Tres', 'Cuatro', 'Lo añadido', 'Otro más'], 'work', []]);

  // Un paso que se borró mientras estaba aparte no vuelve con el plan.
  const cut = createPlanTracker();
  cut.event('t1', hook('UserPromptSubmit'));
  for (const [id, text] of [['1', 'Uno'], ['2', 'Dos'], ['3', 'Tres']]) cut.event('t1', created(id, text));
  cut.event('t1', updated('1', 'completed'));
  cut.event('t1', hook('Stop', { last_assistant_message: 'Hecho el primero.\n\n**¿Sigo con los otros dos?**' }));
  cut.event('t1', hook('UserPromptSubmit'));
  cut.event('t1', created('4', 'Lo añadido'));
  cut.event('t1', updated('3', 'deleted'));
  cut.event('t1', updated('2', 'in_progress'));
  assert.deepEqual([texts(cut.get('t1')), before(cut.get('t1'))], [['Uno', 'Dos', 'Lo añadido'], []]);
});

// Un plan con «Preparar» terminado y «Publicar» sin hacer; después, otro mensaje y una tarea nueva.
// end: cómo acaba el primer turno · left: en qué estado queda «Publicar».
// create: si Claude apunta ya la tarea nueva (false: aún no ha hecho nada con el segundo mensaje).
function deferred({ end = hook('Stop'), left = null, create = true } = {}) {
  const plans = createPlanTracker();
  plans.event('t1', hook('UserPromptSubmit', {}, { request: 'El primero' }));
  plans.event('t1', created('1', 'Preparar'));
  plans.event('t1', created('2', 'Publicar'));
  plans.event('t1', updated('1', 'completed'));
  if (left) plans.event('t1', updated('2', left));
  plans.event('t1', end);
  plans.event('t1', hook('UserPromptSubmit', {}, { request: 'El segundo' }));
  if (create) plans.event('t1', created('3', 'Corregir la factura'));
  return plans;
}
const shown = (plans) => [plans.get('t1').steps.map((s) => [s.text, s.status]), before(plans.get('t1')), plans.detail('t1').request];

test('un último paso que se dejó para otro día no trae de vuelta su plan', () => {
  // Claude acabó sin más («queda Publicar para cuando quieras»): lo de ahora es otro encargo, aunque
  // en él se haga también aquel paso, antes o después de lo nuevo.
  const end = hook('Stop', { last_assistant_message: 'Hecho. Queda «Publicar» para cuando quieras.' });
  let plans = deferred({ end });
  plans.event('t1', updated('3', 'in_progress'));
  plans.event('t1', updated('2', 'completed'));
  assert.deepEqual(shown(plans), [[['Corregir la factura', 'work'], ['Publicar', 'done']], [], 'El segundo']);
  plans = deferred({ end });
  plans.event('t1', updated('2', 'in_progress'));
  assert.deepEqual(shown(plans), [[['Corregir la factura', 'todo'], ['Publicar', 'work']], [], 'El segundo']);
  // Da igual el orden: si primero termina aquel paso, el plan se ve entero mientras no haya nada
  // nuevo; al apuntar la tarea nueva es otro plan, que empieza con lo retomado.
  plans = deferred({ end, create: false });
  plans.event('t1', updated('2', 'completed'));
  assert.deepEqual(shown(plans), [[['Preparar', 'done'], ['Publicar', 'done']], [], 'El primero']);
  plans.event('t1', created('3', 'Corregir la factura'));
  assert.deepEqual(shown(plans), [[['Publicar', 'done'], ['Corregir la factura', 'todo']], [], 'El segundo']);
  // Lo retomado en un encargo no pasa al siguiente: ahí ya es un paso terminado más.
  plans = deferred({ end, create: false });
  plans.event('t1', updated('2', 'completed'));
  plans.event('t1', hook('Stop'));
  plans.event('t1', hook('UserPromptSubmit', {}, { request: 'El tercero' }));
  plans.event('t1', created('3', 'Corregir la factura'));
  assert.deepEqual(shown(plans), [[['Corregir la factura', 'todo']], [], 'El tercero']);
  // Una consulta entre medias (sin tareas) que acaba en pregunta, o que se corta, no abre aquel plan.
  for (const between of [hook('Stop', { last_assistant_message: '¿Te lo explico con más detalle?' }), { event: 'Interrupted' }]) {
    plans = deferred({ end, create: false });
    plans.event('t1', between);
    plans.event('t1', hook('UserPromptSubmit', {}, { request: 'El tercero' }));
    plans.event('t1', created('3', 'Corregir la factura'));
    plans.event('t1', updated('2', 'completed'));
    assert.deepEqual(shown(plans), [[['Corregir la factura', 'todo'], ['Publicar', 'done']], [], 'El tercero']);
  }
});

test('si el proceso se cierra con el turno abierto, el plan quedó a medias', () => {
  // Lo dice main.js: el plan ha podido ver un Stop que en realidad se retuvo (la revisión de Codex).
  const after = (open) => {
    const plans = createPlanTracker();
    plans.event('t1', hook('UserPromptSubmit'));
    plans.event('t1', created('1', 'Preparar'));
    plans.event('t1', created('2', 'Publicar'));
    plans.event('t1', updated('1', 'completed'));
    plans.event('t1', hook('Stop')); // para el plan, cerrado
    plans.exited('t1', open);
    plans.event('t1', hook('UserPromptSubmit'));
    plans.event('t1', created('3', 'Corregir la factura'));
    plans.event('t1', updated('2', 'in_progress'));
    return texts(plans.get('t1'));
  };
  assert.deepEqual(after(true), ['Preparar', 'Publicar', 'Corregir la factura']); // retenido: se cortó a medias
  assert.deepEqual(after(false), ['Corregir la factura', 'Publicar']); // ya había terminado
  assert.deepEqual(after(undefined), ['Corregir la factura', 'Publicar']); // sin el dato, lo que el plan ha visto
  assert.match(read('main/main.js'), /planTracker\.exited\(args\[0\], turnsOpen\.has\(args\[0\]\)\)/);
});

test('un plan que quedó abierto vuelve entero, haga Claude antes lo nuevo o lo que tenía', () => {
  // Acabó preguntando: lo que diga el usuario es la respuesta.
  let plans = deferred({ end: hook('Stop', { last_assistant_message: 'Preparado.\n\n¿Publico ya?' }) });
  plans.event('t1', updated('3', 'in_progress')); // primero lo nuevo…
  plans.event('t1', updated('3', 'completed'));
  assert.deepEqual(shown(plans)[1], ['Publicar']);
  plans.event('t1', updated('2', 'in_progress')); // …y después sigue con lo que tenía
  assert.deepEqual(shown(plans), [[['Preparar', 'done'], ['Publicar', 'work'], ['Corregir la factura', 'done']], [], 'El primero']);
  // Se le cortó (Esc, un error): también estaba a medias.
  for (const end of [{ event: 'Interrupted' }, hook('StopFailure')]) {
    plans = deferred({ end });
    plans.event('t1', updated('2', 'completed'));
    assert.deepEqual(shown(plans), [[['Preparar', 'done'], ['Publicar', 'done'], ['Corregir la factura', 'todo']], [], 'El primero']);
  }
  // Dejó un paso «en curso».
  plans = deferred({ left: 'in_progress' });
  plans.event('t1', updated('2', 'completed'));
  assert.deepEqual(shown(plans)[0].map(([text]) => text), ['Preparar', 'Publicar', 'Corregir la factura']);

  // Mientras está apartado: lo que se borra no vuelve, y lo que deja de estar «en curso» vuelve sin estarlo.
  plans = deferred({ left: 'in_progress' });
  plans.event('t1', updated('1', 'deleted')); // «Preparar», ya terminado
  plans.event('t1', updated('2', 'pending'));
  assert.deepEqual(shown(plans), [[['Publicar', 'todo'], ['Corregir la factura', 'todo']], [], 'El primero']);
  plans.event('t1', updated('2', 'in_progress'));
  assert.deepEqual(shown(plans), [[['Publicar', 'work'], ['Corregir la factura', 'todo']], [], 'El primero']);
  // Reabrir uno de sus pasos terminados también es seguir con él.
  plans = deferred({ left: 'in_progress' });
  plans.event('t1', updated('1', 'in_progress'));
  assert.deepEqual(shown(plans), [[['Preparar', 'work'], ['Publicar', 'work'], ['Corregir la factura', 'todo']], [], 'El primero']);
  // Con otro mensaje (turno cerrado) ya es otro encargo: retomarlo empieza plan con él.
  plans = deferred({ left: 'in_progress' });
  plans.event('t1', updated('3', 'completed'));
  plans.event('t1', hook('Stop'));
  plans.event('t1', hook('UserPromptSubmit', {}, { request: 'El tercero' }));
  plans.event('t1', updated('2', 'completed'));
  assert.deepEqual(shown(plans), [[['Publicar', 'done']], [], 'El tercero']);
});

test('se nota si un mensaje termina preguntando algo', () => {
  const asks = (text) => narration('Stop', { last_assistant_message: text }).asks;
  for (const text of ['¿Publico ya?', 'Listo.\n\n**¿Lo subo a GitHub?**', 'Hecho.\n¿Sigo?\n', 'Dos opciones:\n- una\n- otra\n\n¿Cuál prefieres?  ', 'Is it ok?\n\nQuedo a la espera.', 'Dime: «¿sigo?»',
    'Which environment?\n- dev\n- staging\n- prod', '¿Cuál hago?\n\n1. La primera\n2) La segunda', 'Elige:\n- ¿Lo publico ya?\n- ¿Lo dejo para mañana?']) assert.equal(asks(text), true, text);
  // Ni una cita, ni el código, ni una pregunta que ya quedó atrás.
  for (const text of ['Hecho.', '¿Hacía falta? No. Ya está hecho.\n\nTodo publicado.\n\nSin pendientes.\n\nFin.', '> Should we publish?\n\nAlready resolved.', 'Ejecuta:\n\n```\necho Ready?\n```\n\nHecho.', 'Ejemplo:\n~~~sh\necho Ready?\n~~~', 'Queda a medias:\n```js\nconst ok = a ? b : c;', 'Usa `git status?` y listo.',
    'Lo hecho:\n- una cosa\n- otra', '', null, 42]) assert.equal(asks(text), false, String(text));
  // Aunque sea muy largo, cuenta el final; y solo al pararse.
  assert.equal(asks(`${'x'.repeat(9000)}\n¿Sigo?`), true);
  assert.equal(narration('PostToolUse', { last_assistant_message: '¿Sigo?' }).asks, null);
});

test('retomar un paso suelto de otro encargo no vuelve a pegar los planes', () => {
  // Como en la captura del fallo: el pendiente quedó en medio, con pasos terminados detrás. Si en el
  // encargo siguiente Claude lo retoma, se añade al plan de ahora; lo terminado de antes no vuelve.
  const plans = createPlanTracker();
  const request = worker(plans);
  request('A', 4, 2); // A2 pendiente; A3 y A4, terminados
  plans.event('t1', hook('UserPromptSubmit'));
  plans.event('t1', created('5', 'B1'));
  plans.event('t1', updated('2', 'in_progress'));
  assert.deepEqual([texts(plans.get('t1')), before(plans.get('t1'))], [['B1', 'A2'], []]);

  // Y un plan a medias que se retoma ya en otro encargo (no en el que se apartó) empieza plan con él.
  const later = createPlanTracker();
  later.event('t1', hook('UserPromptSubmit'));
  for (const [id, text] of [['1', 'Uno'], ['2', 'Dos'], ['3', 'Publicar']]) later.event('t1', created(id, text));
  later.event('t1', updated('1', 'completed'));
  later.event('t1', updated('2', 'completed'));
  later.event('t1', hook('Stop')); // «Publicar» se queda para más adelante
  later.event('t1', hook('UserPromptSubmit'));
  later.event('t1', created('4', 'Otra cosa'));
  later.event('t1', updated('4', 'completed'));
  later.event('t1', hook('Stop'));
  later.event('t1', hook('UserPromptSubmit')); // «ahora publica»
  later.event('t1', updated('3', 'in_progress'));
  assert.deepEqual([texts(later.get('t1')), before(later.get('t1'))], [['Publicar'], []]);

  // Uno suelto que quedó «en curso» y que Claude deja para después sigue aparte, ya sin estar a medias.
  const loose = createPlanTracker();
  loose.event('t1', hook('UserPromptSubmit'));
  loose.event('t1', created('1', 'A medias'));
  loose.event('t1', created('2', 'Hecho'));
  loose.event('t1', updated('1', 'in_progress'));
  loose.event('t1', updated('2', 'completed'));
  loose.event('t1', hook('Stop'));
  loose.event('t1', hook('UserPromptSubmit'));
  loose.event('t1', created('3', 'Otra cosa'));
  assert.deepEqual(loose.get('t1').parked.map((s) => [s.text, s.status]), [['A medias', 'work']]);
  loose.event('t1', updated('1', 'pending'));
  assert.deepEqual([texts(loose.get('t1')), loose.get('t1').parked.map((s) => [s.text, s.status])], [['Otra cosa'], [['A medias', 'todo']]]);
});

test('sin plan en curso, lo pendiente de antes se sigue viendo', () => {
  const start = (memory = null) => {
    const plans = createPlanTracker({ memory });
    worker(plans)('A', 3, 2); // A2 pendiente, en medio
    plans.event('t1', hook('UserPromptSubmit'));
    plans.event('t1', created('4', 'Otra cosa'));
    plans.event('t1', updated('4', 'deleted')); // Claude la quita: el plan se queda sin pasos
    return plans;
  };
  let plans = start();
  let plan = plans.get('t1');
  assert.deepEqual([plan.steps, plan.done, plan.total, before(plan)], [[], 0, 0, ['A2']]);
  assert.equal(plans.detail('t1'), null); // sin plan no hay ficha
  // Con la siguiente tarea vuelve a haber plan; y si se borra también lo pendiente, el panel se va.
  plans.event('t1', created('5', 'Nueva'));
  assert.deepEqual([texts(plans.get('t1')), before(plans.get('t1'))], [['Nueva'], ['A2']]);
  plans.event('t1', updated('5', 'deleted'));
  plans.event('t1', updated('2', 'deleted'));
  assert.equal(plans.get('t1'), null);
  // Retomarlo desde ahí lo convierte en el plan.
  plans = start();
  plans.event('t1', updated('2', 'in_progress'));
  plan = plans.get('t1');
  assert.deepEqual([plan.steps.map((s) => [s.text, s.status]), before(plan)], [[['A2', 'work']], []]);
  // Y al volver a abrir la app sale igual: solo lo pendiente de antes.
  const memory = planMemory(fakeStore());
  start(memory);
  assert.deepEqual(memory.get('s1'), { steps: [], parked: ['2'], top: 4 });
  const sent = [];
  const again = createPlanTracker({ memory, send: (...args) => sent.push(args) });
  again.restore('t1', 's1', [{ id: '1', subject: 'A1', status: 'completed' }, { id: '2', subject: 'A2', status: 'pending' }, { id: '3', subject: 'A3', status: 'completed' }]);
  plan = again.get('t1');
  assert.deepEqual([plan.steps, plan.total, before(plan)], [[], 0, ['A2']]);
  // Otra conversación en la pestaña (/clear): el panel se entera de que eso ya no está.
  again.event('t1', hook('UserPromptSubmit', { session_id: 's2' }));
  assert.deepEqual([again.get('t1'), sent.filter(([channel]) => channel === 'plan:update').at(-1).slice(1)], [null, ['t1', null]]);
});

test('el panel vuelve a plegarse o desplegarse solo al cambiar de plan, también desde «sin plan»', async () => {
  const { planKind, planMoved } = await import(pathToFileURL(path.join(__dirname, '..', 'src', 'renderer', 'ui', 'plan-sheet-data.js')).href);
  assert.deepEqual([null, undefined, { total: 0, done: 0 }, { total: 3, done: 1 }, { total: 3, done: 3 }].map(planKind), ['none', 'none', 'empty', 'open', 'done']);
  // Lo que se plegó a mano no pasa de un plan al siguiente, ni de un estado a otro (ui/plan.js).
  const open = { total: 3, done: 1, gen: 4 };
  assert.deepEqual([planMoved(null, open), planMoved(open, { ...open, done: 2 }), planMoved(open, { ...open, done: 3 }), planMoved(open, { ...open, gen: 5 }), planMoved(open, { total: 0, done: 0, gen: 4 }), planMoved(open, null)],
    [true, false, true, true, true, true]);
  assert.match(read('renderer/ui/plan.js'), /if \(planMoved\(before, plans\.get\(tabId\)\)\) folded\.delete\(tabId\);/);
  // plan.js da otro número a cada plan, y el que vuelve entero recupera el suyo.
  const plans = deferred({ left: 'in_progress', create: false });
  const first = plans.get('t1').gen;
  plans.event('t1', created('3', 'Corregir la factura'));
  assert.notEqual(plans.get('t1').gen, first);
  plans.event('t1', updated('2', 'completed'));
  assert.equal(plans.get('t1').gen, first);
});

test('al reabrir vuelve el plan entero aunque sea muy largo', () => {
  const memory = planMemory(fakeStore());
  const ids = Array.from({ length: 230 }, (_, n) => String(n + 1));
  memory.set('s1', { steps: ids, parked: [], top: 230 });
  const plans = createPlanTracker({ memory });
  plans.restore('t1', 's1', ids.map((id) => ({ id, subject: `Paso ${id}`, status: 'completed' })));
  assert.deepEqual([plans.get('t1').total, plans.get('t1').steps[0].text], [230, 'Paso 1']);
});

test('con muchos pendientes de antes no se pierde ninguno', () => {
  const plans = createPlanTracker();
  plans.event('t1', hook('UserPromptSubmit'));
  for (let id = 1; id <= 45; id += 1) plans.event('t1', created(String(id), `Paso ${id}`));
  plans.event('t1', updated('45', 'completed')); // los demás quedan sueltos, con uno terminado detrás
  plans.event('t1', hook('Stop'));
  plans.event('t1', hook('UserPromptSubmit'));
  plans.event('t1', created('46', 'Otra cosa'));
  assert.deepEqual([texts(plans.get('t1')), plans.get('t1').parked.length], [['Otra cosa'], 44]);
  plans.event('t1', updated('1', 'in_progress')); // el más antiguo: sigue ahí y vuelve al plan
  assert.deepEqual([texts(plans.get('t1')), plans.get('t1').parked.length], [['Otra cosa', 'Paso 1'], 43]);
});

test('con los avisos repetidos de la extensión, el plan nuevo y lo aparcado quedan igual', () => {
  const plans = createPlanTracker();
  const twice = (ev) => { plans.event('t1', { ...ev, relayed: true }); plans.event('t1', ev); };
  plans.event('t1', hook('UserPromptSubmit'));
  twice(created('1', 'Uno'));
  twice(created('2', 'Dos'));
  twice(updated('1', 'completed'));
  plans.event('t1', hook('Stop', { last_assistant_message: '¿Sigo con el dos?' }));
  plans.event('t1', hook('UserPromptSubmit'));
  twice(created('3', 'Tres'));
  twice(created('4', 'Cuatro'));
  assert.deepEqual([texts(plans.get('t1')), before(plans.get('t1'))], [['Tres', 'Cuatro'], ['Dos']]);
  // Sigue con el paso que le quedaba al plan apartado (había acabado preguntando): vuelve entero, una sola vez.
  twice(updated('2', 'in_progress'));
  twice(updated('2', 'completed'));
  assert.deepEqual([plans.get('t1').steps.map((s) => [s.text, s.status]), before(plans.get('t1'))], [[['Uno', 'done'], ['Dos', 'done'], ['Tres', 'todo'], ['Cuatro', 'todo']], []]);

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
  // (Le quedaban dos pasos: el plan estaba a medias, y al retomar uno vuelve entero.)
  assert.deepEqual([mixed.get('t1').steps.map((s) => [s.text, s.status]), before(mixed.get('t1'))], [[['Uno', 'work'], ['Dos', 'todo'], ['Tres', 'todo'], ['Cuatro', 'todo']], []]);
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
