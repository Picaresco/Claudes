// Las tareas programadas y los temporizadores de cada sesión, para el reloj con número de su pestaña:
// src/main/cron-events.js (lo que cuenta Claude Code), hooks.js (que llegue también en una parada
// grande) y src/renderer/ui/cron-jobs.js (la cuenta de cada pestaña, un módulo ESM).
// Los avisos son los de sesiones reales con Claude Code 2.1.339 (2026-12-09).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { cronChange, cronsInTail } = require('../src/main/cron-events');
const { HookServer, jsonField } = require('../src/main/hooks');
const { tempDir, waitFor } = require('./helpers');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'src', 'renderer', 'ui', 'cron-jobs.js')));

// Lo que llegó de verdad.
const CREATE = {
  tool_name: 'CronCreate',
  tool_input: { cron: '*/5 * * * *', prompt: 'di hola', recurring: true },
  tool_response: { id: '780bed0d', humanSchedule: 'Every 5 minutes', recurring: true, durable: false, nextFireAt: 1796845543349, maxAgeMs: 2592000000 },
};
const CREATE_ONCE = {
  tool_name: 'CronCreate',
  tool_input: { cron: '43 20 9 12 *', prompt: 'di adios', recurring: false },
  tool_response: { id: 'c611e166', humanSchedule: '43 20 9 12 *', recurring: false, durable: false, nextFireAt: 1796845380000 },
};
const LIST = {
  tool_name: 'CronList',
  tool_input: {},
  tool_response: { jobs: [
    { id: '942b8ff2', cron: '*/10 * * * *', humanSchedule: 'Every 10 minutes', prompt: 'di hola', recurring: true, durable: false, nextFireAt: 1796845973636.9124 },
    { id: '4c0a84f4', cron: '3 21 * * *', humanSchedule: 'Every day at 9:03 PM', prompt: 'sigue dos', durable: false, nextFireAt: 1796846580000 },
  ] },
};
const WAKE = { tool_name: 'ScheduleWakeup', tool_input: { delaySeconds: 900, reason: 'segunda', prompt: 'sigue dos', noop: false }, tool_response: { scheduledFor: 1796846580000, clampedDelaySeconds: 900, wasClamped: false } };
const WAKE_STOP = { tool_name: 'ScheduleWakeup', tool_input: { stop: true }, tool_response: { scheduledFor: 0, clampedDelaySeconds: 0, wasClamped: false, stopped: true, cancelledWakeups: 1 } };
const STOP = { stop_hook_active: false, background_tasks: [], session_crons: [{ id: 'c611e166', schedule: '43 20 9 12 *', recurring: false, prompt: 'di adios' }] };

test('de cada aviso de Claude Code sale lo que cambia en sus tareas programadas', () => {
  assert.deepEqual(cronChange('PostToolUse', CREATE), { op: 'add', job: { id: '780bed0d', cron: '*/5 * * * *', prompt: 'di hola', recurring: true, nextAt: 1796845543349 } });
  assert.deepEqual(cronChange('PostToolUse', CREATE_ONCE).job, { id: 'c611e166', cron: '43 20 9 12 *', prompt: 'di adios', recurring: false, nextAt: 1796845380000 });
  assert.deepEqual(cronChange('PostToolUse', { tool_name: 'CronDelete', tool_input: { id: '780bed0d' }, tool_response: { id: '780bed0d' } }), { op: 'remove', id: '780bed0d' });
  // En la lista, la que no se repite llega sin «recurring», y la hora puede traer decimales.
  assert.deepEqual(cronChange('PostToolUse', LIST), { op: 'list', jobs: [
    { id: '942b8ff2', cron: '*/10 * * * *', prompt: 'di hola', recurring: true, nextAt: 1796845973637 },
    { id: '4c0a84f4', cron: '3 21 * * *', prompt: 'sigue dos', recurring: false, nextAt: 1796846580000 },
  ] });
  assert.deepEqual(cronChange('PostToolUse', WAKE), { op: 'wake', at: 1796846580000, prompt: 'sigue dos', reason: 'segunda' });
  assert.deepEqual(cronChange('PostToolUse', WAKE_STOP), { op: 'wakeStop' });
  assert.deepEqual(cronChange('Stop', STOP), { op: 'sync', jobs: [{ id: 'c611e166', cron: '43 20 9 12 *', prompt: 'di adios', recurring: false, nextAt: null }] });
  assert.deepEqual(cronChange('Stop', { session_crons: [] }), { op: 'sync', jobs: [] }); // ninguna: también es una respuesta
});

test('lo que no se entiende no cambia nada, y una orden larga se recorta', () => {
  assert.equal(cronChange('Stop', { background_tasks: [] }), null); // un Claude Code sin session_crons: no se sabe
  assert.equal(cronChange('Stop', { session_crons: 'x' }), null);
  assert.equal(cronChange('PreToolUse', CREATE), null); // aún no existe
  assert.equal(cronChange('PostToolUseFailure', CREATE), null);
  assert.equal(cronChange('PostToolUse', { tool_name: 'CronCreate', tool_input: { cron: '* * * * *' }, tool_response: 'no se pudo' }), null); // sin número
  assert.equal(cronChange('PostToolUse', { tool_name: 'CronList', tool_response: {} }), null);
  assert.equal(cronChange('PostToolUse', { tool_name: 'ScheduleWakeup', tool_input: { delaySeconds: 60 }, tool_response: {} }), null);
  assert.equal(cronChange('PostToolUse', { tool_name: 'Bash', tool_input: { command: 'crontab -l' }, tool_response: {} }), null);
  for (const bad of [null, undefined, 'x', 5, []]) assert.equal(cronChange('Stop', bad), null);
  // La respuesta puede venir como texto JSON; las entradas sin número se descartan.
  assert.deepEqual(cronChange('PostToolUse', { ...CREATE, tool_response: JSON.stringify(CREATE.tool_response) }).job.id, '780bed0d');
  assert.deepEqual(cronChange('Stop', { session_crons: [null, 5, { schedule: '* * * * *' }, { id: 'a1', schedule: '7 * * * *', recurring: true, prompt: 'x'.repeat(5000) }] }).jobs.map((j) => [j.id, j.prompt.length]), [['a1', 300]]);
  assert.equal(cronChange('Stop', { session_crons: Array.from({ length: 80 }, (_, i) => ({ id: `j${i}`, schedule: '7 * * * *' })) }).jobs.length, 50);
});

test('en una parada grande, la lista de tareas se busca al final del aviso', () => {
  const tail = `me pediste \\"session_crons\\": [1] en el texto","background_tasks":[],"session_crons":${JSON.stringify(STOP.session_crons)}}`;
  assert.deepEqual(cronsInTail(tail, jsonField), STOP.session_crons); // la de verdad, no la que cita la respuesta
  assert.equal(cronsInTail('"last_assistant_message":"nada"}', jsonField), undefined);
  assert.equal(cronsInTail('"session_crons":[{"id":"a1","sched', jsonField), undefined); // cortada: no se sabe
});

async function startServer(t) {
  const events = [];
  const server = new HookServer(path.join(tempDir(t), 'hooks'), (tabId, event) => events.push({ tabId, ...event }));
  await server.start();
  t.after(() => server.stop());
  const settings = JSON.parse(fs.readFileSync(server.settingsFile('t1', {}), 'utf8'));
  const urlOf = (event) => settings.hooks[event][0].hooks[0].url;
  const post = (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { events, urlOf, post };
}

test('las tareas llegan a la app con cada aviso, también tras una respuesta muy larga', async (t) => {
  const { events, urlOf, post } = await startServer(t);
  await post(urlOf('PostToolUse'), { session_id: 's1', ...CREATE });
  // Claude Code manda la respuesta antes que la lista: con una de 300 KB, la lista queda fuera del principio.
  const long = 'Una respuesta larga, con "comillas" y \\ barras. '.repeat(6500);
  await post(urlOf('Stop'), { session_id: 's1', stop_hook_active: false, last_assistant_message: long, background_tasks: [], session_crons: STOP.session_crons });
  await post(urlOf('Stop'), { session_id: 's1', stop_hook_active: false, last_assistant_message: long, background_tasks: [], session_crons: [] });
  await post(urlOf('Stop'), { session_id: 's1', stop_hook_active: false, last_assistant_message: long, background_tasks: [] }); // sin la lista
  await post(urlOf('Stop'), { session_id: 's1', last_assistant_message: 'corta', session_crons: STOP.session_crons });
  await waitFor(() => events.length === 5);
  assert.equal(events[0].crons.op, 'add');
  assert.deepEqual(events[1].crons, { op: 'sync', jobs: [{ id: 'c611e166', cron: '43 20 9 12 *', prompt: 'di adios', recurring: false, nextAt: null }] });
  assert.equal(events[1].sessionId, 's1');
  assert.deepEqual(events[2].crons, { op: 'sync', jobs: [] }); // «ninguna» también se lee: si no, el reloj no se apagaría
  assert.equal(events[3].crons, null);
  assert.equal(events[4].crons.jobs.length, 1);
});

// ── La cuenta de cada pestaña ──
const at = (y, mo, d, h, mi) => new Date(y, mo - 1, d, h, mi).getTime();
const NOW = at(2026, 12, 9, 20, 9);
const ev = (event, crons, sessionId = 's1') => ({ event, sessionId, crons });
const job = (id, cron, prompt, recurring, nextAt = null) => ({ id, cron, prompt, recurring, nextAt });

test('la pestaña cuenta lo que se crea y se borra, y la lista de cada parada manda', async () => {
  const { createCronJobs } = await load();
  let now = NOW;
  const jobs = createCronJobs(() => now);
  assert.equal(jobs.hook('t1', ev('PreToolUse', null)), false);
  assert.equal(jobs.count('t1'), 0);
  assert.equal(jobs.hook('t1', ev('PostToolUse', { op: 'add', job: job('a', '*/5 * * * *', 'Comprueba el despliegue', true, at(2026, 12, 9, 20, 12)) })), true);
  assert.equal(jobs.hook('t1', ev('PostToolUse', { op: 'add', job: job('b', '30 21 9 12 *', 'Recuérdame las pruebas', false, at(2026, 12, 9, 21, 30)) })), true);
  assert.equal(jobs.count('t1'), 2);
  assert.equal(jobs.count('t2'), 0); // cada pestaña, las suyas
  assert.deepEqual(jobs.list('t1').map((r) => [r.id, r.kind, r.what, r.when, r.approx, r.due]), [
    ['a', 'repeat', 'Comprueba el despliegue', 'Cada 5 minutos', false, false],
    ['b', 'once', 'Recuérdame las pruebas', 'Hoy a las 21:30, una sola vez', false, false],
  ]);
  // Al pararse llega la lista entera, sin horas: se conservan las que se sabían y entra la que no se conocía.
  assert.equal(jobs.hook('t1', ev('Stop', { op: 'sync', jobs: [job('a', '*/5 * * * *', 'Comprueba el despliegue', true), job('b', '30 21 9 12 *', 'Recuérdame las pruebas', false), job('c', '3 9 * * 1-5', 'Resume los pedidos', true)] })), true);
  assert.deepEqual(jobs.list('t1').map((r) => [r.id, r.at, r.approx]), [['a', at(2026, 12, 9, 20, 12), false], ['b', at(2026, 12, 9, 21, 30), false], ['c', at(2026, 12, 10, 9, 3), true]]);
  assert.equal(jobs.hook('t1', ev('Stop', { op: 'sync', jobs: [job('a', '*/5 * * * *', 'Comprueba el despliegue', true), job('b', '30 21 9 12 *', 'Recuérdame las pruebas', false), job('c', '3 9 * * 1-5', 'Resume los pedidos', true)] })), false); // lo mismo: no cambia
  assert.equal(jobs.hook('t1', ev('PostToolUse', { op: 'remove', id: 'a' })), true);
  assert.equal(jobs.hook('t1', ev('PostToolUse', { op: 'remove', id: 'no-esta' })), false);
  // La de una vez salta y, en la siguiente parada, ya no está.
  now = at(2026, 12, 9, 21, 31);
  assert.deepEqual(jobs.list('t1').map((r) => [r.id, r.due]), [['b', true], ['c', false]]);
  assert.equal(jobs.hook('t1', ev('Stop', { op: 'sync', jobs: [job('c', '3 9 * * 1-5', 'Resume los pedidos', true)] })), true);
  assert.equal(jobs.count('t1'), 1);
  // Un aviso sin la lista (Claude Code antiguo, o una parada cuya lista no se pudo leer) no quita nada.
  assert.equal(jobs.hook('t1', ev('Stop', null)), false);
  assert.equal(jobs.count('t1'), 1);
  assert.equal(jobs.hook('t1', ev('Stop', { op: 'sync', jobs: [] })), true);
  assert.equal(jobs.count('t1'), 0);
});

test('una tarea que se repite, pasada su hora, enseña la siguiente del horario como aproximada', async () => {
  const { createCronJobs } = await load();
  let now = NOW;
  const jobs = createCronJobs(() => now);
  jobs.hook('t1', ev('PostToolUse', { op: 'add', job: job('a', '*/5 * * * *', 'x', true, at(2026, 12, 9, 20, 12)) }));
  now = at(2026, 12, 9, 20, 13);
  assert.deepEqual(jobs.list('t1').map((r) => [r.at, r.approx, r.due]), [[at(2026, 12, 9, 20, 15), true, false]]);
  // Con un horario que no se entiende, se enseña tal cual y sin hora.
  jobs.hook('t1', ev('Stop', { op: 'sync', jobs: [job('z', 'cada rato', 'y', true)] }));
  assert.deepEqual(jobs.list('t1').map((r) => [r.when, r.at]), [['Horario: cada rato', null]]);
});

test('el temporizador: uno solo, con su motivo, y casa con su tarea al llegar la lista', async () => {
  const { createCronJobs } = await load();
  const wakeAt = at(2026, 12, 9, 21, 3);
  const jobs = createCronJobs(() => NOW);
  jobs.hook('t1', ev('PostToolUse', { op: 'add', job: job('942b8ff2', '*/10 * * * *', 'di hola', true, at(2026, 12, 9, 20, 12)) }));
  jobs.hook('t1', ev('PostToolUse', { op: 'wake', at: at(2026, 12, 9, 20, 58), prompt: 'sigue uno', reason: 'primera' }));
  assert.equal(jobs.hook('t1', ev('PostToolUse', { op: 'wake', at: wakeAt, prompt: 'sigue dos', reason: 'segunda' })), true); // el segundo sustituye al primero
  assert.equal(jobs.count('t1'), 2);
  assert.deepEqual(jobs.list('t1').map((r) => [r.kind, r.what, r.when]), [['repeat', 'di hola', 'Cada 10 minutos'], ['wake', 'segunda', 'Temporizador: hoy a las 21:03']]);
  // La lista lo trae como una tarea de una vez con su número: es el mismo, no otro más.
  jobs.hook('t1', ev('PostToolUse', { op: 'list', jobs: [job('942b8ff2', '*/10 * * * *', 'di hola', true, at(2026, 12, 9, 20, 12)), job('4c0a84f4', '3 21 * * *', 'sigue dos', false, wakeAt)] }));
  assert.equal(jobs.count('t1'), 2);
  assert.deepEqual(jobs.list('t1').map((r) => [r.id, r.kind, r.what]), [['942b8ff2', 'repeat', 'di hola'], ['4c0a84f4', 'wake', 'segunda']]);
  // Otro temporizador quita el anterior, aunque ya tuviera número; pararlo, también.
  jobs.hook('t1', ev('PostToolUse', { op: 'wake', at: at(2026, 12, 9, 21, 20), prompt: 'sigue tres', reason: '' }));
  assert.deepEqual(jobs.list('t1').map((r) => [r.id, r.what]), [['942b8ff2', 'di hola'], ['wake', 'sigue tres']]);
  // Y en una parada (sin horas) casa por el minuto y la hora de su horario.
  jobs.hook('t1', ev('Stop', { op: 'sync', jobs: [job('942b8ff2', '*/10 * * * *', 'di hola', true), job('77aa', '20 21 * * *', 'sigue tres', false)] }));
  assert.deepEqual(jobs.list('t1').map((r) => [r.id, r.kind, r.at]), [['942b8ff2', 'repeat', at(2026, 12, 9, 20, 12)], ['77aa', 'wake', at(2026, 12, 9, 21, 20)]]);
  assert.equal(jobs.hook('t1', ev('PostToolUse', { op: 'wakeStop' })), true);
  assert.deepEqual(jobs.list('t1').map((r) => r.id), ['942b8ff2']);
  // Uno que no aparece en la lista siguiente ya no existe (saltó o se canceló).
  jobs.hook('t1', ev('PostToolUse', { op: 'wake', at: wakeAt, prompt: 'sigue', reason: 'esperando el despliegue' }));
  jobs.hook('t1', ev('Stop', { op: 'sync', jobs: [job('942b8ff2', '*/10 * * * *', 'di hola', true)] }));
  assert.equal(jobs.count('t1'), 1);
  // El bucle autónomo no enseña su marca interna.
  jobs.hook('t1', ev('PostToolUse', { op: 'wake', at: wakeAt, prompt: '<<autonomous-loop-dynamic>>', reason: '' }));
  assert.equal(jobs.list('t1')[1].what, 'Claude sigue por su cuenta con lo que estaba haciendo');
});

test('las tareas son de la conversación: se conservan al retomarla y se olvidan con otra', async () => {
  const { createCronJobs } = await load();
  const jobs = createCronJobs(() => NOW);
  jobs.hook('t1', ev('PostToolUse', { op: 'add', job: job('a', '7 * * * *', 'x', true, at(2026, 12, 9, 21, 7)) }));
  jobs.hook('t1', ev('Stop', { op: 'sync', jobs: [job('a', '7 * * * *', 'x', true)] }));
  // La misma conversación, retomada en otro proceso: Claude Code las recupera, y aquí siguen.
  assert.equal(jobs.hook('t1', ev('UserPromptSubmit', null)), false);
  assert.equal(jobs.count('t1'), 1);
  // Avisos sin conversación, o de herramientas, no las quitan.
  assert.equal(jobs.hook('t1', { event: 'Interrupted' }), false);
  assert.equal(jobs.hook('t1', ev('PostToolUse', null, 'otra')), false);
  assert.equal(jobs.count('t1'), 1);
  // Otra conversación (/clear): con su primer mensaje dejan de ser las suyas…
  assert.equal(jobs.hook('t1', ev('UserPromptSubmit', null, 's2')), true);
  assert.equal(jobs.count('t1'), 0);
  // …y si Claude Code las conserva, la parada las vuelve a traer.
  assert.equal(jobs.hook('t1', ev('Stop', { op: 'sync', jobs: [job('a', '7 * * * *', 'x', true)] }, 's2')), true);
  assert.equal(jobs.count('t1'), 1);
  assert.equal(jobs.forget('t1'), true);
  assert.equal(jobs.count('t1'), 0);
  assert.equal(jobs.forget('t1'), false);
  assert.equal(jobs.hook('t1', null), false);
});

test('el horario se dice con palabras de todos los días', async () => {
  const { repeatText, nextRun, parseCron, untilText, dayText, summary } = await load();
  const cases = {
    '* * * * *': 'Cada minuto',
    '*/1 * * * *': 'Cada minuto',
    '*/5 * * * *': 'Cada 5 minutos',
    '7 * * * *': 'Cada hora',
    '0 */2 * * *': 'Cada 2 horas',
    '57 8 * * *': 'Cada día a las 8:57',
    '3 9 * * 1-5': 'De lunes a viernes a las 9:03',
    '0 9 * * 1': 'Los lunes a las 9:00',
    '0 9 * * 1,4': 'Los lunes y jueves a las 9:00',
    '30 18 * * 6,0': 'Los sábados y domingos a las 18:30',
    '0 8 1 * *': 'El día 1 de cada mes a las 8:00',
    '0 8 1 6 *': 'Horario: 0 8 1 6 *', // poco corriente: tal cual
    '0,30 9-17 * * *': 'Horario: 0,30 9-17 * * *',
    'cada rato': 'Horario: cada rato',
  };
  for (const [expr, text] of Object.entries(cases)) assert.equal(repeatText(expr), text, expr);
  assert.equal(repeatText(''), 'Se repite');
  for (const bad of ['', '* * * *', '60 * * * *', '* 24 * * *', '* * 0 * *', '* * * 13 *', '5-1 * * * *', '*/0 * * * *', 'a b c d e', null]) assert.equal(parseCron(bad), null, String(bad));

  // La siguiente vez (el 9 de diciembre de 2026 es miércoles).
  const from = at(2026, 12, 9, 20, 9);
  assert.equal(nextRun('*/5 * * * *', from), at(2026, 12, 9, 20, 10));
  assert.equal(nextRun('*/5 * * * *', at(2026, 12, 9, 20, 10)), at(2026, 12, 9, 20, 15)); // después, no a esa misma hora
  assert.equal(nextRun('7 * * * *', from), at(2026, 12, 9, 21, 7));
  assert.equal(nextRun('3 9 * * 1-5', from), at(2026, 12, 10, 9, 3));
  assert.equal(nextRun('3 9 * * 1-5', at(2026, 12, 11, 12, 0)), at(2026, 12, 14, 9, 3)); // del viernes al lunes
  assert.equal(nextRun('0 9 * * 7', from), at(2026, 12, 13, 9, 0)); // el domingo también es 7
  assert.equal(nextRun('43 20 9 12 *', at(2026, 12, 9, 20, 40)), at(2026, 12, 9, 20, 43));
  assert.equal(nextRun('43 20 9 12 *', at(2026, 12, 9, 20, 44)), at(2027, 12, 9, 20, 43));
  assert.equal(nextRun('0 8 1 * *', from), at(2027, 1, 1, 8, 0)); // cambia de año
  assert.equal(nextRun('0 8 13 * 5', from), at(2026, 12, 11, 8, 0)); // día del mes o de la semana: el que antes llegue
  assert.equal(nextRun('0 8 30 2 *', from), null); // no existe
  assert.equal(nextRun('no', from), null);

  assert.equal(untilText(from - 1, from), 'le toca ya');
  assert.equal(untilText(from + 20000, from), 'en menos de 1 min');
  assert.equal(untilText(from + 3 * 60000, from), 'en 3 min');
  assert.equal(untilText(at(2026, 12, 9, 21, 30), from), 'en 1 h 21 min');
  assert.equal(untilText(at(2026, 12, 9, 22, 9), from), 'en 2 h');
  assert.equal(untilText(at(2026, 12, 10, 9, 3), from), 'mañana');
  assert.equal(untilText(at(2026, 12, 14, 9, 3), from), 'el 14 dic');
  assert.equal(dayText(at(2027, 1, 1, 0, 0), at(2026, 12, 31, 23, 0)), 'mañana'); // también en fin de año
  assert.equal(summary([], from), '');
  assert.equal(summary([{ what: 'Comprueba el despliegue', when: 'Cada 5 minutos', at: from + 3 * 60000 }], from), '1 tarea programada: Comprueba el despliegue (cada 5 minutos, en 3 min)');
  assert.match(summary(Array.from({ length: 7 }, (_, i) => ({ what: `t${i}`, when: 'Cada hora', at: null })), from), /^7 tareas programadas: t0 \(cada hora\); .*t4 \(cada hora\)…$/);
});
