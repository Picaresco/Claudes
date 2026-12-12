// Lo que la app sabe de Codex y lo que está haciendo (src/main/codex-state.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const { createCodexState } = require('../src/main/codex-state');
const { Tabs } = require('../src/main/tabs');

// Un Codex de mentira: qué detecta, qué uso devuelve y cómo responde al pedirle una imagen.
function setup({ found = { installed: true, loggedIn: true, mode: 'chatgpt', advisor: true }, limits = { pct: 40, windowMins: 10080 }, image = null } = {}) {
  const sent = [];
  const logs = [];
  const saved = [];
  const records = [];
  const fake = {
    detect: async () => ({ ...found }),
    authStamp: () => 'cuenta-1',
    readLimits: async () => limits,
    generateImage: async (o) => { if (image instanceof Error) throw image; return { path: `${o.cwd}/imagen.png` }; },
    OPINION_TOOL: { name: 'segunda_opinion' },
    IMAGE_TOOL: { name: 'generar_imagen' },
  };
  const tabs = new Tabs();
  Object.assign(tabs.ensure('t1'), { name: 'Web', folder: 'C:/proyectos/web' });
  const state = createCodexState({
    codex: fake, tabs, send: (channel, info) => sent.push([channel, info]), log: (t) => logs.push(t), persist: (on) => saved.push(on),
    workDir: () => 'C:/tmp/codex', netlog: () => ({ record: (r) => records.push(r) }),
  });
  return { state, sent, logs, saved, records, fake };
}

test('sabe si Codex se puede usar y solo enciende las imágenes si se puede', async () => {
  const ok = setup();
  assert.equal(ok.state.usable(), false); // aún sin comprobar
  const info = await ok.state.refresh();
  assert.equal(info.usable, true);
  assert.equal(ok.state.advisorUsable(), true);
  assert.equal((await ok.state.setEnabled(true)).active, true);
  assert.deepEqual(ok.saved, [true]);
  assert.deepEqual(ok.state.tools().map((t) => t.name), ['segunda_opinion', 'entender_medio', 'generar_imagen']);
  // Con una clave de API, ni asesora ni dibuja; la segunda opinión se ofrece igual (se niega ella).
  const api = setup({ found: { installed: true, loggedIn: true, mode: 'api', advisor: true } });
  await api.state.refresh();
  assert.equal(api.state.usable(), false);
  assert.equal((await api.state.setEnabled(true)).enabled, false);
  assert.deepEqual(api.saved, [false]);
  assert.deepEqual(api.state.tools().map((t) => t.name), ['segunda_opinion', 'entender_medio']); // se niegan ellas
  // Con un Codex antiguo no hay segunda opinión; sin Codex, ninguna herramienta.
  const old = setup({ found: { installed: true, loggedIn: true, mode: 'chatgpt', advisor: false } });
  await old.state.refresh();
  assert.equal(old.state.advisorUsable(), false);
  assert.deepEqual(old.state.tools(), []);
  const none = setup({ found: { installed: false, loggedIn: false, mode: null } });
  await none.state.refresh();
  assert.deepEqual(none.state.tools(), []);
  // Lo guardado se recupera al arrancar, sin comprobar aún nada.
  const back = setup();
  back.state.restore({ enabled: true });
  assert.equal(back.state.state.enabled, true);
  back.state.restore({ enabled: 'sí' });
  assert.equal(back.state.state.enabled, false);
});

test('la versión de Codex se sabe, y que se ha actualizado solo se dice una sola vez', async () => {
  const s = setup({ found: { installed: true, loggedIn: true, mode: 'chatgpt', advisor: true, version: '0.172.0' } });
  assert.equal((await s.state.refresh()).version, '0.172.0');
  assert.equal(s.state.info().notice, null);
  s.sent.length = 0;
  s.state.updated({ from: '0.172.0', to: '0.177.1' });
  // El aviso va en un envío a la ventana, y solo en ese.
  assert.deepEqual(s.sent.map(([channel, info]) => [channel, info.notice]), [['codex:changed', { kind: 'updated', from: '0.172.0', to: '0.177.1' }]]);
  assert.equal(s.state.info().notice, null);
  // Roto del todo: también se dice.
  s.sent.length = 0;
  s.state.updated({ broken: true, from: '0.172.0', to: '0.177.1' });
  assert.deepEqual(s.sent[0][1].notice, { kind: 'broken', from: '0.172.0', to: '0.177.1' });
  // Algo que no es una versión no llega a la pantalla.
  s.sent.length = 0;
  for (const bad of [null, {}, { from: '<b>', to: '0.177.1' }, { from: '0.172.0', to: '0.177.1 && calc' }]) s.state.updated(bad);
  assert.equal(s.sent.length, 0);
  // Un Codex que no es de npm: sin versión, y no pasa nada.
  const other = setup();
  assert.equal((await other.state.refresh()).version, null);
});

test('el uso del plan es de la cuenta: si cambia la sesión, se olvida', async () => {
  const s = setup();
  await s.state.refresh();
  await s.state.refreshLimits();
  assert.equal(s.state.info().limits.pct, 40);
  // Otra cuenta, y su uso aún no se puede leer: el de la anterior no se enseña.
  s.fake.authStamp = () => 'cuenta-2';
  s.fake.readLimits = async () => null;
  await s.state.refresh();
  await s.state.refreshLimits();
  assert.equal(s.state.info().limits, null);
  // Con la nueva leída, si una lectura posterior falla, se queda ese dato marcado como viejo.
  s.fake.readLimits = async () => ({ pct: 5, windowMins: 10080 });
  await s.state.refreshLimits();
  assert.equal(s.state.info().limits.authStamp, 'cuenta-2');
  s.fake.readLimits = async () => null;
  await s.state.refreshLimits();
  assert.equal(s.state.info().limits.stale, true);
  assert.equal(s.state.info().limits.pct, 5);
  assert.ok(s.sent.every(([channel]) => channel === 'codex:changed'));
});

test('cada trabajo de Codex se ve con su pestaña, su icono y desde cuándo, y desaparece al terminar', async () => {
  const s = setup();
  await s.state.refresh();
  s.state.adviseBusy(1, 't1', 'revisión del código', 'review');
  s.state.adviseBusy(1, 'otra', 'segunda opinión', 'opinion');
  const info = s.state.info();
  assert.equal(info.busy, 2);
  assert.equal(info.advising, 2);
  assert.deepEqual(info.jobs.map((j) => [j.tab, j.what, j.icon]), [['Web', 'revisión del código', 'review'], [null, 'segunda opinión', 'opinion']]);
  assert.ok(info.jobs.every((j) => Number.isFinite(j.startedAt)));
  s.state.adviseBusy(-1, 't1', 'revisión del código', 'review');
  assert.deepEqual(s.state.info().jobs.map((j) => j.what), ['segunda opinión']);
  s.state.adviseBusy(-1, 't1', 'algo que no estaba', 'review'); // no rompe nada
  s.state.adviseBusy(-1, 'otra', 'segunda opinión', 'opinion');
  assert.equal(s.state.info().busy, 0);
  s.state.stop();
});

test('lo que Codex hace para la app por su cuenta también se ve, y se quita aunque falle', async () => {
  const s = await setup();
  await s.state.refresh();
  const ends = [];
  const map = (name) => s.state.during({ kind: 'map', name, what: 'el mapa del proyecto', icon: 'map' }, () => new Promise((resolve) => { ends.push(resolve); }));
  const first = map('web');
  const second = map('tienda');
  s.state.adviseBusy(1, 't1', 'segunda opinión', 'opinion');
  assert.deepEqual(s.state.info().jobs.map((j) => [j.kind, j.tab, j.icon, j.background]), [['map', 'web', 'map', true], ['map', 'tienda', 'map', true], ['advise', 'Web', 'opinion', false]]);
  assert.equal(s.sent.at(-1)[1].busy, 3); // la interfaz lo sabe
  ends[1]('listo'); // acaba el segundo: se quita ese y no el primero
  assert.equal(await second, 'listo');
  assert.deepEqual(s.state.info().jobs.map((j) => j.tab), ['web', 'Web']);
  ends[0]();
  await first;
  await assert.rejects(s.state.during({ kind: 'advise', tabId: 't1', what: 'visto bueno a una idea', icon: 'opinion' }, () => { throw new Error('sin respuesta'); }), /sin respuesta/);
  assert.equal(s.sent.at(-1)[1].busy, 1);
  s.state.adviseBusy(-1, 't1', 'segunda opinión', 'opinion');
  s.state.stop();
});

test('una imagen: se niega si no toca y, pase lo que pase, el pincel se quita al terminar', async () => {
  const s = setup();
  await s.state.refresh();
  await assert.rejects(s.state.drawImage('t1', { descripcion: 'un gato' }), /desactivadas/);
  await assert.rejects(s.state.drawImage('cerrada', { descripcion: 'un gato' }), /ya no está abierta/);
  await s.state.setEnabled(true);
  const done = await s.state.drawImage('t1', { descripcion: 'un gato', formato: 'raro' });
  assert.match(done, /guardada en: C:\/proyectos\/web\/imagen\.png/);
  assert.equal(s.state.info().drawing, 0);
  assert.equal(s.records.length, 1); // queda en el «Log»
  assert.equal(s.records[0].detail, '7 caracteres');
  assert.ok(s.sent.some(([, info]) => info.drawing === 1)); // se vio el pincel mientras dibujaba
  const bad = setup({ image: new Error('Codex no responde') });
  await bad.state.refresh();
  await bad.state.setEnabled(true);
  await assert.rejects(bad.state.drawImage('t1', { descripcion: 'x' }), /Codex no responde/);
  assert.equal(bad.state.info().drawing, 0);
  assert.match(bad.logs.join('\n'), /fallo tras/);
  s.state.stop();
  bad.state.stop();
});
