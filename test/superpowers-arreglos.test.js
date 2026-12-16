// Arreglos de la 0.55.2 en SuperPowers, tras la revisión de Codex del 2026-12-14: el contraste de
// Haiku no sale con «Actividad» apagada, lo de fuera del proyecto no pide pasada y una orden que
// cambia muchos archivos no deja ninguno sin clasificar.
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const path = require('path');
const { createSuperpowers } = require('../src/main/superpowers');
const { createNarrator } = require('../src/main/narrator');
const { Tabs } = require('../src/main/tabs');
const { tempDir, waitFor } = require('./helpers');

const DIR = path.resolve('proyecto-de-prueba');
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const ok = (text) => ({ code: 0, stdout: JSON.stringify({ type: 'result', is_error: false, result: text }) });
const FOUND = JSON.stringify({ sin_respaldo: [{ dice: 'lo he probado', visto: 'ninguna prueba' }] });
const PASS = { tests: 'none', captures: 'skip', captured: 0, lacking: [], visual: [], codex: false, seconds: 3 };

// Un narrador con Haiku de mentira: el contraste («Lo que ClaudHome ha visto») contesta con `deep`.
function narratorFor(t, deep) {
  const dir = tempDir(t);
  const tabs = new Map([['t1', { name: 'Prueba', folder: dir }]]);
  const asked = [];
  const narrator = createNarrator({
    tabs, gather: 30, gap: 0, claimsDelay: 40, findClaude: () => 'claude.exe', workDir: () => dir, send: () => {},
    run: async (_cmd, input) => {
      if (/Lo que ClaudHome ha visto/.test(input)) { asked.push(input); return deep(); }
      return ok(JSON.stringify({ lineas: [{ tipo: 'otro', texto: 'Sigo' }] }));
    },
  });
  t.after(() => narrator.stop());
  const ev = (event, extra = {}) => narrator.event('t1', { event, cwd: dir, ...extra, narr: { input: {}, ...(extra.narr || {}) } });
  const card = () => narrator.get('t1').entries.filter((e) => e.kind === 'pass').at(-1);
  return { narrator, ev, card, asked };
}
const task = (ev, request) => {
  ev('UserPromptSubmit', { request });
  ev('PreToolUse', { toolName: 'Edit', toolUseId: `e-${request}`, narr: { input: { file_path: 'src/a.js' } } });
  ev('Stop', { superPass: PASS, narr: { last: 'Lo he probado y funciona.' } });
};

test('al apagar «Actividad» justo al acabar la tarea, a Haiku no le llega el contraste pendiente', async (t) => {
  const { narrator, ev, card, asked } = narratorFor(t, async () => ok(FOUND));
  task(ev, 'Arregla el IVA');
  assert.equal(card().pass.claims, 'running'); // espera unos instantes por si Claude sigue
  narrator.setEnabled(false);
  await sleep(150);
  assert.equal(asked.length, 0); // no ha salido nada
  assert.equal(card().pass.claims, 'off');
  assert.doesNotMatch(card().text, /contrastando lo que dice/);
  // Al volver a activarla, la tarea siguiente sí se contrasta.
  narrator.setEnabled(true);
  task(ev, 'Arregla el total');
  await waitFor(() => card().pass.claims === 'found');
  assert.equal(asked.length, 1);
});

test('si se apaga «Actividad» mientras Haiku contrasta, su respuesta no se usa y el siguiente contraste no se queda esperando', async (t) => {
  let reply;
  const replies = [];
  const { narrator, ev, card, asked } = narratorFor(t, () => new Promise((resolve) => { replies.push(resolve); reply = resolve; }));
  task(ev, 'Arregla el IVA');
  await waitFor(() => asked.length === 1);
  narrator.setEnabled(false);
  reply(ok(FOUND)); // contesta tarde
  await sleep(50);
  assert.equal(card().pass.claims, 'off');
  assert.deepEqual(card().pass.claimItems, []);
  narrator.setEnabled(true);
  task(ev, 'Arregla el total');
  await waitFor(() => asked.length === 2); // no se ha quedado «preguntando»
  replies[1](ok(FOUND));
  await waitFor(() => card().pass.claims === 'found');
});

test('lo que Claude escribe fuera del proyecto no pide pasada ni revisión visual', () => {
  const tabs = new Tabs();
  const sp = createSuperpowers({ tabs });
  Object.assign(tabs.ensure('t1'), { superpowers: true, folder: DIR });
  sp.turnStarted('t1', 'Explícame el cálculo');
  sp.toolUsed('t1', 'Write', path.join(os.tmpdir(), 'claudhome-vista', 'borrador.html'));
  sp.toolUsed('t1', 'Write', path.join(DIR, '..', 'otro-proyecto', 'a.js'));
  assert.equal(sp.willAsk('t1'), false);
  assert.deepEqual(tabs.get('t1').spVisual, []);
  // Dentro del proyecto, sí (también un nombre que empieza por dos puntos).
  sp.toolUsed('t1', 'Edit', path.join(DIR, '..config.js'));
  assert.deepEqual(tabs.get('t1').spFiles, ['..config.js']);
  assert.equal(tabs.get('t1').spLogic, true);
  assert.equal(sp.willAsk('t1'), true);
});

test('una orden que cambia más de 50 archivos los clasifica todos: el que va detrás también cuenta', () => {
  const tabs = new Tabs();
  const sp = createSuperpowers({ tabs });
  Object.assign(tabs.ensure('t1'), { superpowers: true, folder: DIR });
  sp.turnStarted('t1', 'Genera los módulos');
  const many = Array.from({ length: 50 }, (_, i) => `src/m${i}.js`);
  const mine = sp.shellChanged('t1', [...many, 'src/estilos.css']);
  assert.equal(mine.length, 51); // a la revisión de Codex y a las pruebas les llegan todos
  assert.deepEqual(tabs.get('t1').spVisual, ['estilos.css']); // y lo que se ve pide capturas
});

test('la ventanita de SuperPowers no promete más de lo que hace', () => {
  const html = require('fs').readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'index.html'), 'utf8');
  const list = html.slice(html.indexOf('<ul class="sp-pop-list">'), html.indexOf('</ul>', html.indexOf('<ul class="sp-pop-list">')));
  const item = (title) => (list.match(new RegExp(`<b>${title}</b> <span>([^<]*)</span>`)) || [])[1] || '';
  assert.match(item('Pasada final'), /tarea que cambia algo/); // una pregunta sin cambios no la tiene
  assert.match(item('Pasada final'), /cambio pequeño, más ligera/);
  assert.doesNotMatch(item('Pasada final'), /cada tarea:/);
  assert.match(item('Revisión por capturas'), /si cambia algo que se ve/);
  assert.match(item('Pruebas nuevas'), /lógica cambiada/);
  assert.match(item('Pruebas nuevas'), /no en un cambio pequeño ni en lo que solo cambia cómo se ve/);
  assert.match(item('Codex revisa al final'), /cuando Claude termina la pasada/);
  assert.match(item('Codex revisa al final'), /otra vez tras corregirlo/);
});
