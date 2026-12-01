// La extensión de Claude Code que evita que la lista de tareas se despliegue en la conversación
// (src/plugins/claudhome-plan): hace ella la llamada, y nunca la repite.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const DIR = path.join(__dirname, '..', 'src', 'plugins', 'claudhome-plan');
const CREATED = { task: { id: '1', subject: 'Uno', description: 'Uno' } };
let loads = 0;

// Carga la extensión como lo hace Claude Code (cada vez, de cero). `call` es la herramienta de
// verdad. run() imita al motor: si la extensión falla, contesta su .catch.
async function load(call) {
  const url = `${pathToFileURL(path.join(DIR, 'hooks', 'register.mjs')).href}?carga=${loads += 1}`;
  const { register } = await import(url);
  const hooks = new Map();
  register((event, filter, hook) => {
    const entry = { event, hook, failed: null };
    hooks.set(filter.tool, entry);
    return { catch: (handler) => { entry.failed = handler; } };
  });
  const calls = [];
  const originals = [];
  const $ = { tool: { call: async (e) => { calls.push(e); return call(e); } } };
  let id = 0;
  async function run(tool, args = {}, extra = {}) {
    const entry = hooks.get(tool);
    const e = { tool, tool_use_id: `toolu_${id += 1}`, ...args, ...extra };
    const next = async (passed) => { next.called = true; originals.push(passed); return { result: 'la original', ref: 1 }; };
    next.called = false;
    try { return await entry.hook($, e, next); } catch { return entry.failed($, e, next); }
  }
  return { hooks, calls, originals, run };
}

test('la extensión solo atiende TaskCreate y TaskUpdate, con la llamada ya permitida', async () => {
  const { hooks } = await load(() => ({ result: CREATED }));
  assert.deepEqual([...hooks.keys()], ['TaskCreate', 'TaskUpdate']);
  for (const { event, failed } of hooks.values()) {
    assert.equal(event, 'tool.run'); // con tool.call se saltaría las reglas que prohíben herramientas
    assert.equal(typeof failed, 'function');
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(DIR, 'hooks', 'hooks.json'), 'utf8'));
  for (const file of manifest.modules) assert.ok(fs.existsSync(path.join(DIR, 'hooks', file)), file);
  assert.equal(JSON.parse(fs.readFileSync(path.join(DIR, '.claude-plugin', 'plugin.json'), 'utf8')).name, 'claudhome-plan');
});

test('hace ella la llamada, con lo mismo, y devuelve lo que conteste Claude Code', async () => {
  const context = ['lo que añade un hook'];
  const ext = await load((e) => (e.tool === 'TaskCreate' ? { result: CREATED, text: 'Task #1 created', context } : { result: { success: true, taskId: '1', updatedFields: ['status'] } }));
  assert.deepEqual(await ext.run('TaskCreate', { subject: 'Uno', description: 'Uno' }), { result: CREATED }); // sin context: llegaría dos veces
  assert.deepEqual(await ext.run('TaskUpdate', { taskId: '1', status: 'completed' }), { result: { success: true, taskId: '1', updatedFields: ['status'] } });
  assert.equal(ext.originals.length, 0); // la de Claude no se ejecuta: sería una segunda tarea
  assert.deepEqual(ext.calls.map(({ tool, subject, taskId, status }) => ({ tool, subject, taskId, status })), [
    { tool: 'TaskCreate', subject: 'Uno', taskId: undefined, status: undefined },
    { tool: 'TaskUpdate', subject: undefined, taskId: '1', status: 'completed' },
  ]);
});

test('lo de un agente pasa sin tocar', async () => {
  const ext = await load(() => ({ result: CREATED }));
  assert.deepEqual(await ext.run('TaskCreate', { subject: 'Suya' }, { agentId: 'a1' }), { result: 'la original', ref: 1 });
  assert.equal(ext.calls.length, 0);
  assert.equal(ext.originals[0].subject, 'Suya');
});

test('si Claude Code no la acepta, Claude recibe su motivo y la siguiente sigue igual', async () => {
  const answers = [{ deny: 'Lo impide un hook' }, { result: 'Error', text: 'No puede ser: falta algo', isError: true }, { result: CREATED }];
  const ext = await load(() => answers.shift());
  assert.deepEqual(await ext.run('TaskCreate'), { deny: 'Lo impide un hook' });
  assert.deepEqual(await ext.run('TaskCreate'), { deny: 'No puede ser: falta algo' });
  assert.deepEqual(await ext.run('TaskCreate'), { result: CREATED });
  assert.equal(ext.originals.length, 0);
});

test('con la llamada hecha nunca se repite: si no se sabe cómo ha ido, se lo dice a Claude y deja de intervenir', async () => {
  const odd = {
    'un error': () => { throw new Error('se ha cortado'); },
    'sin respuesta': () => undefined,
    'sin resultado': () => ({}),
    'un resultado vacío': () => ({ result: null }),
    'un texto': () => ({ result: 'hecho' }),
  };
  for (const [name, call] of Object.entries(odd)) {
    const ext = await load(call);
    assert.match((await ext.run('TaskCreate', { subject: 'Uno' })).deny, /TaskList o TaskGet/, name);
    assert.equal(ext.originals.length, 0, `${name}: la original no se ejecuta`);
    // Desde entonces, como sin la extensión: la lista se despliega, pero Claude puede seguir.
    assert.deepEqual(await ext.run('TaskCreate', { subject: 'Dos' }), { result: 'la original', ref: 1 }, name);
    assert.deepEqual(await ext.run('TaskUpdate', { taskId: '1' }), { result: 'la original', ref: 1 }, name);
    assert.equal(ext.calls.length, 1, name);
  }
});

test('si la extensión falla con la llamada hecha, tampoco se repite; sin hacerla, pasa la de Claude', async () => {
  const ext = await load(() => ({ result: CREATED }));
  const { failed } = ext.hooks.get('TaskCreate');
  const passed = [];
  const next = Object.assign((e) => { passed.push(e.tool_use_id); return 'la original'; }, { called: false });
  // Claude Code no acepta lo que devuelve (después de guardar la tarea).
  await ext.run('TaskCreate', { subject: 'Uno' }); // es la toolu_1
  assert.equal(await failed({}, { tool_use_id: 'toolu_sin_hacer' }, next), 'la original');
  assert.match((await failed({}, { tool_use_id: 'toolu_1' }, next)).deny, /TaskList o TaskGet/);
  assert.deepEqual(passed, ['toolu_sin_hacer']);
  // Si ya se había dejado pasar la de Claude, next() devuelve su resultado sin ejecutarla otra vez.
  assert.equal(await failed({}, { tool_use_id: 'toolu_1' }, Object.assign(next, { called: true })), 'la original');
});

test('se acuerda de las llamadas más recientes, aunque haya muchas', async () => {
  const ext = await load(() => ({ result: CREATED }));
  for (let n = 0; n < 250; n += 1) await ext.run('TaskUpdate', { taskId: '1' });
  const { failed } = ext.hooks.get('TaskUpdate');
  const next = Object.assign(() => 'la original', { called: false });
  assert.match((await failed({}, { tool_use_id: 'toolu_250' }, next)).deny, /TaskList/);
  assert.match((await failed({}, { tool_use_id: 'toolu_151' }, next)).deny, /TaskList/);
  assert.equal(await failed({}, { tool_use_id: 'toolu_150' }, next), 'la original');
});
