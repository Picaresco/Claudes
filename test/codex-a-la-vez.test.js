// Varias peticiones a Codex en el mismo mensaje salen a la vez (src/main/mcp.js, AT_ONCE): Claude Code
// solo lanza juntas las herramientas que dicen que no cambian nada, y lo lee en la lista que le da la app.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createMcp } = require('../src/main/mcp');
const { createCodexState } = require('../src/main/codex-state');
const { Tabs } = require('../src/main/tabs');
const codex = require('../src/main/codex');

// Las herramientas que recibe una sesión con Codex listo y las imágenes encendidas.
async function codexTools() {
  const fake = { ...codex, detect: async () => ({ installed: true, loggedIn: true, mode: 'chatgpt', advisor: true }), authStamp: () => 'c', readLimits: async () => null };
  const state = createCodexState({ codex: fake, tabs: new Tabs() });
  await state.setEnabled(true);
  return state.tools();
}

test('todas las herramientas de Codex llegan a Claude Code con la marca que evita la cola', async () => {
  const tools = await codexTools();
  const handle = createMcp({ name: 's', version: '1', tools, callTool: async () => '' });
  const { json } = await handle('t1', { jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.deepEqual(json.result.tools.map((tool) => tool.name).sort(), ['entender_medio', 'generar_imagen', 'segunda_opinion']);
  for (const tool of json.result.tools) assert.equal(tool.annotations && tool.annotations.readOnlyHint, true, tool.name);
});

test('el servidor atiende a la vez las llamadas de una misma pestaña, y cada una recibe lo suyo', async () => {
  let inside = 0;
  let open;
  const all = new Promise((resolve) => { open = resolve; });
  const handle = createMcp({
    name: 's', version: '1', tools: await codexTools(),
    // Ninguna contesta hasta que han entrado las cuatro: con una cola, no acabaría nunca.
    callTool: async (_tab, _name, args) => { inside += 1; if (inside === 4) open(); await all; return args.descripcion; },
  });
  const answers = await Promise.all(['a', 'b', 'c', 'd'].map((descripcion, i) => handle('t1', { jsonrpc: '2.0', id: i + 1, method: 'tools/call', params: { name: 'generar_imagen', arguments: { descripcion } } })));
  assert.deepEqual(answers.map(({ json }) => json.result.content[0].text), ['a', 'b', 'c', 'd']);
});
