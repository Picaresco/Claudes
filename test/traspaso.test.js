// El traspaso al servicio de segundo plano de Claude Code (la tecla ← con el cuadro vacío y
// /background): en ClaudHome la pestaña es la sesión, así que se apaga; y una conversación que ya
// esté allí no se puede retomar hasta cerrarla allí: se pregunta y se trae (src/main/handoff.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { handoffEnv, parseAgents, createHandoff, OFF } = require('../src/main/handoff');
const { tempDir, waitFor } = require('./helpers');

const read = (rel) => fs.readFileSync(path.join(__dirname, '..', 'src', rel), 'utf8').replace(/\r\n/g, '\n');
const load = () => import(pathToFileURL(path.join(__dirname, '..', 'src', 'renderer', 'ui', 'lifecycle.js')).href);

const SESSION = 'a1b2c3d4-1111-4222-8333-444455556666';
// Lo que contesta `claude agents --json` (Claude Code 2.1.339, visto el 2026-12-10).
const LISTED = JSON.stringify([
  { pid: 4321, id: 'a1b2c3d4', cwd: 'C:\\proyecto', kind: 'background', startedAt: 1, sessionId: SESSION, name: 'Vídeo', status: 'idle', state: 'done' },
  { pid: 8765, cwd: 'C:\\proyecto', kind: 'interactive', startedAt: 2, sessionId: 'b2c3d4e5-2222-4333-8444-555566667777', name: 'otra', status: 'busy' },
]);
const ONLY_OPEN = JSON.stringify([{ pid: 8765, cwd: 'C:\\proyecto', kind: 'interactive', sessionId: 'b2c3d4e5-2222-4333-8444-555566667777', status: 'busy' }]);

// Un Claude Code de mentira con dos cuentas: la conversación está en segundo plano en la segunda.
// stop(job) → lo que contesta `claude stop`; si sale bien, deja de estar en la lista.
// state.listed: lo que lista la cuenta que la tiene (se puede cambiar a mitad); afterStop(): lo que
// contesta la lista una vez intentado el cierre (p. ej. que ya no contesta).
function scene({ stop = () => ({ code: 0, stdout: 'stopped a1b2c3d4\n' }), listed = LISTED, base = {}, afterStop = null } = {}) {
  const calls = [];
  const state = { away: true, listed, stopTried: false };
  const run = async (file, args, opts) => {
    const dir = opts.env.CLAUDE_CONFIG_DIR || 'principal';
    calls.push({ args: args.join(' '), dir, off: Object.keys(opts.env).find((name) => name.toUpperCase() === OFF), cwd: opts.cwd });
    if (args[0] === 'agents') {
      if (state.stopTried && afterStop && dir === 'C:\\cuentas\\dos') return afterStop();
      return { code: 0, stdout: dir === 'C:\\cuentas\\dos' && state.away ? state.listed : ONLY_OPEN };
    }
    if (args[0] === 'stop') {
      if (dir !== 'C:\\cuentas\\dos') return { code: 1, stderr: `No session matching '${args[1]}'.` };
      state.stopTried = true;
      const r = stop(args[1]);
      if (r.code === 0) state.away = false;
      return r;
    }
    return { code: 1 };
  };
  const logs = [];
  const handoff = createHandoff({
    findClaude: () => 'claude.exe',
    accounts: () => [{ id: 'principal', env: {} }, { id: 'dos', env: { CLAUDE_CONFIG_DIR: 'C:\\cuentas\\dos' } }],
    env: () => ({ PATH: 'x', ...base }),
    run,
    log: (text) => logs.push(text),
    settle: { every: 1, tries: 3 },
    cwd: 'C:\\casa',
  });
  return { handoff, calls, logs, state };
}

test('las sesiones de las pestañas arrancan con el traspaso a segundo plano apagado', () => {
  assert.deepEqual(handoffEnv({}), { CLAUDE_CODE_DISABLE_AGENT_VIEW: '1' });
  // Si el usuario tiene la variable puesta (la quiera encendida o apagada), manda la suya.
  assert.deepEqual(handoffEnv({ CLAUDE_CODE_DISABLE_AGENT_VIEW: '0' }), {});
  assert.deepEqual(handoffEnv({ CLAUDE_CODE_DISABLE_AGENT_VIEW: '1' }), {});
  const launch = read('main/launch.js');
  assert.match(launch, /const extraEnv = \{[^\n]*\.\.\.handoffEnv\(\)[^\n]*\};/);
});

test('de la lista de Claude Code solo cuentan las que están en segundo plano', () => {
  assert.deepEqual(parseAgents(LISTED), [{ job: 'a1b2c3d4', session: SESSION, busy: false }]);
  assert.deepEqual(parseAgents(ONLY_OPEN), []);
  const busy = JSON.stringify([{ id: 'abcdef12', kind: 'background', sessionId: SESSION, status: 'busy' }]);
  assert.deepEqual(parseAgents(busy), [{ job: 'abcdef12', session: SESSION, busy: true }]);
  // Lo que no se entiende no vale: ni un número que no sea el suyo (iría a una orden), ni otra cosa.
  const odd = JSON.stringify([{ id: 'x & calc', kind: 'background', sessionId: SESSION }, { id: 'abcdef12', kind: 'background' }, null, 7]);
  assert.deepEqual(parseAgents(odd), []);
  for (const bad of ['', 'no es json', '{"a":1}', null, undefined]) assert.equal(parseAgents(bad), null);
});

test('una conversación abierta en segundo plano no se retoma sin preguntar, y no se cierra nada', async () => {
  const { handoff, calls, logs } = scene();
  const res = await handoff.gate({ session: SESSION, label: '«Claudes»' });
  assert.deepEqual(res, { ok: false, away: { session: SESSION, job: 'a1b2c3d4', busy: false } });
  assert.equal(calls.some((c) => c.args.startsWith('stop')), false);
  // Se pregunta a cada cuenta, desde la carpeta de la app (nunca la del proyecto).
  assert.deepEqual(calls.map((c) => `${c.dir}: ${c.args}`).sort(), ['C:\\cuentas\\dos: agents --json', 'principal: agents --json']);
  assert.equal(calls.every((c) => c.cwd === 'C:\\casa'), true);
  assert.match(logs.join('\n'), /segundo plano/);
});

test('con el sí del usuario se cierra allí, solo en la cuenta que la tiene, y ya se puede retomar', async () => {
  const { handoff, calls, state } = scene();
  const res = await handoff.gate({ session: SESSION, agreed: { session: SESSION, job: 'a1b2c3d4' }, label: '«Claudes»' });
  assert.deepEqual(res, { ok: true, brought: true });
  assert.equal(state.away, false);
  assert.deepEqual(calls.filter((c) => c.args.startsWith('stop')).map((c) => `${c.dir}: ${c.args}`), ['C:\\cuentas\\dos: stop a1b2c3d4']);
  // Ya no está: la siguiente vez arranca sin más.
  assert.deepEqual(await handoff.gate({ session: SESSION }), { ok: true });
});

test('el sí vale solo para lo que se ofreció: otra conversación u otro número se vuelven a preguntar', async () => {
  for (const agreed of [{ session: 'otra', job: 'a1b2c3d4' }, { session: SESSION, job: 'ffffffff' }, true, 'si', {}]) {
    const { handoff, calls } = scene();
    const res = await handoff.gate({ session: SESSION, agreed });
    assert.equal(res.ok, false);
    assert.equal(res.away.job, 'a1b2c3d4');
    assert.equal(calls.some((c) => c.args.startsWith('stop')), false);
  }
});

test('si no se consigue cerrar allí, se dice y no se lanza Claude Code para que se niegue', async () => {
  const { handoff } = scene({ stop: () => ({ code: 1, stderr: 'The background service did not respond.\n' }) });
  const res = await handoff.gate({ session: SESSION, agreed: { session: SESSION, job: 'a1b2c3d4' } });
  assert.equal(res.ok, false);
  assert.deepEqual(res.away, { session: SESSION, job: 'a1b2c3d4', busy: false });
  assert.match(res.error, /No se ha podido cerrar/);
  assert.match(res.error, /did not respond/);
});

test('las órdenes para mirar y cerrar van sin la variable que apaga el segundo plano', async () => {
  // Con ella, Claude Code contesta «'stop' is disabled by CLAUDE_CODE_DISABLE_AGENT_VIEW». En Windows
  // el nombre vale con cualquier mayúscula.
  for (const name of ['CLAUDE_CODE_DISABLE_AGENT_VIEW', 'claude_code_disable_agent_view', 'Claude_Code_Disable_Agent_View']) {
    const { handoff, calls } = scene({ base: { [name]: '1' } });
    await handoff.gate({ session: SESSION, agreed: { session: SESSION, job: 'a1b2c3d4' } });
    assert.equal(calls.length > 2, true);
    assert.equal(calls.every((c) => c.off === undefined), true, name);
  }
});

test('si tras intentar cerrarla la lista deja de contestar, no se da por cerrada sin más', async () => {
  const silent = () => ({ code: 1, stderr: 'no ha contestado a tiempo' });
  // «stop» falló y ya no se puede saber si sigue allí: no se lanza Claude encima.
  const failed = scene({ stop: () => ({ code: 1, stderr: 'The background service did not respond.\n' }), afterStop: silent });
  const res = await failed.handoff.gate({ session: SESSION, agreed: { session: SESSION, job: 'a1b2c3d4' } });
  assert.equal(res.ok, false);
  assert.match(res.error, /No se ha podido cerrar/);
  // «stop» dijo que la cerró y la lista no contesta: vale lo que dijo.
  const stopped = scene({ afterStop: silent });
  assert.deepEqual(await stopped.handoff.gate({ session: SESSION, agreed: { session: SESSION, job: 'a1b2c3d4' } }), { ok: true, brought: true });
  // …y no se queda esperando a una lista que no contesta: unas pocas consultas y ya.
  assert.equal(stopped.calls.filter((c) => c.args === 'agents --json').length <= 6, true);
});

test('si se ha puesto a trabajar desde que se preguntó, se vuelve a preguntar avisando de que se corta', async () => {
  const BUSY = LISTED.replace('"status":"idle"', '"status":"busy"');
  const { handoff, calls, state } = scene();
  const offer = await handoff.gate({ session: SESSION });
  assert.equal(offer.away.busy, false);
  state.listed = BUSY; // empieza a trabajar con la pregunta en pantalla
  // El sí era para una que estaba parada (y se contesta enseguida: no vale la lista de hace un momento).
  const again = await handoff.gate({ session: SESSION, agreed: offer.away });
  assert.deepEqual(again, { ok: false, away: { session: SESSION, job: 'a1b2c3d4', busy: true } });
  assert.equal(calls.some((c) => c.args.startsWith('stop')), false);
  // Con el aviso a la vista, el sí vale.
  assert.deepEqual(await handoff.gate({ session: SESSION, agreed: again.away }), { ok: true, brought: true });
});

test('una orden que no contesta se corta con todo lo que haya lanzado', { skip: process.platform !== 'win32' }, async (t) => {
  // Instalado con npm, Claude Code va por cmd.exe: cortar solo cmd.exe lo dejaría en marcha.
  const dir = tempDir(t);
  fs.writeFileSync(path.join(dir, 'cuelga.js'), "require('fs').writeFileSync(require('path').join(__dirname, 'pid.txt'), String(process.pid)); setTimeout(() => {}, 60000);");
  fs.writeFileSync(path.join(dir, 'claude.cmd'), `@echo off\r\n"${process.execPath}" "%~dp0cuelga.js"\r\n`);
  const handoff = createHandoff({ findClaude: () => path.join(dir, 'claude.cmd'), accounts: () => [{ id: 'principal', env: {} }], env: () => ({ ...process.env }), timeouts: { list: 3000, stop: 3000 }, cwd: dir });
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; } };
  let pid = 0;
  try {
    assert.deepEqual(await handoff.gate({ session: SESSION }), { ok: true }); // no se sabe: no estorba
    pid = Number(fs.readFileSync(path.join(dir, 'pid.txt'), 'utf8'));
    assert.equal(pid > 0, true);
    await waitFor(() => !alive(pid), 6000);
  } finally {
    if (pid && alive(pid)) { try { process.kill(pid); } catch { /* ya ha salido */ } }
  }
});

test('la pestaña se queda con la conversación que se le ofreció traer', async () => {
  const { afterRefusal } = await load();
  // Una pestaña nueva que iba a continuar «la última de la carpeta» aún no tenía ninguna: Intro tiene
  // que traer la ofrecida aunque entretanto cambie cuál es la última, y al reabrir la app, ofrecerla.
  const view = { exited: true, mode: 'continue', tab: { sessionId: null } };
  const said = afterRefusal(view, { ok: false, away: { session: SESSION, job: 'a1b2c3d4', busy: false } });
  assert.equal(view.tab.sessionId, SESSION);
  assert.equal(view.mode, 'resume');
  assert.equal(said.changed, true);
  // La que ya era la suya: nada que guardar. (El sí no se guarda: es solo de esa pulsación.)
  const own = { exited: true, mode: 'resume', tab: { sessionId: SESSION } };
  assert.equal(afterRefusal(own, { ok: false, away: { session: SESSION, job: 'a1b2c3d4', busy: false } }).changed, false);
  assert.equal('away' in own.tab || 'takeBack' in own.tab, false);
  const ui = read('renderer/ui/sessions.js');
  assert.match(ui, /if \(said\.changed\) save\(\);/);
});

test('si la conversación que aceptaste traer ya no se puede retomar, se dice y no se abre otra en su lugar', () => {
  // (La han borrado, o la ha abierto otra pestaña, con la pregunta en pantalla: el arranque elegiría otra.)
  const launch = read('main/launch.js');
  assert.match(launch, /if \(o\.takeBack && typeof o\.takeBack === 'object' && o\.takeBack\.session !== chosen\.sessionId\) \{\s+appLog\([^\n]+\n\s+return \{ ok: false, error: '[^']*ya no se puede retomar[^']*' \};/);
  // …antes de reservarla, de mirar el segundo plano y de lanzar nada.
  assert.equal(launch.indexOf('o.takeBack.session !== chosen.sessionId') < launch.indexOf('ptys.claim(chosen.sessionId'), true);
  assert.equal(launch.indexOf('o.takeBack.session !== chosen.sessionId') < launch.indexOf('handoff.gate('), true);
});

test('«no ha podido retomar» se mide desde que se lanza Claude, no desde los preparativos', () => {
  // Mirar el segundo plano (y lo demás que se prepara) puede tardar: si después Claude Code se niega,
  // tiene que seguir saliendo «N para empezar una nueva».
  const ui = read('renderer/ui/sessions.js');
  assert.match(ui, /return;\n\s*\}\n(?:\s*\/\/[^\n]*\n)*\s*view\.startedAt = Date\.now\(\);[^\n]*\n\s*view\.resumed = Boolean\(res\.resumed\);/);
});

test('lo que no está en segundo plano, o no se puede saber, arranca como siempre', async () => {
  const none = scene({ listed: ONLY_OPEN });
  assert.deepEqual(await none.handoff.gate({ session: SESSION }), { ok: true });
  // Claude Code anterior a las sesiones en segundo plano, o que no contesta: no estorba.
  for (const run of [async () => ({ code: 1, stderr: "unknown command 'agents'" }), async () => { throw new Error('no arranca'); }, async () => ({ code: 0, stdout: 'ruido' })]) {
    const handoff = createHandoff({ findClaude: () => 'claude.exe', accounts: () => [{ id: 'principal', env: {} }], env: () => ({}), run, settle: { every: 1, tries: 2 } });
    assert.deepEqual(await handoff.gate({ session: SESSION }), { ok: true });
  }
  const missing = createHandoff({ findClaude: () => null, accounts: () => [{ id: 'principal', env: {} }], env: () => ({}), run: async () => { throw new Error('no debería'); } });
  assert.deepEqual(await missing.gate({ session: SESSION }), { ok: true });
  assert.deepEqual(await none.handoff.gate({ session: '' }), { ok: true });
});

test('varias pestañas que arrancan a la vez comparten la consulta, pero tras cerrar se mira de nuevo', async () => {
  const { handoff, calls } = scene();
  await Promise.all([handoff.gate({ session: SESSION }), handoff.gate({ session: 'otra-conversacion' }), handoff.gate({ session: SESSION })]);
  assert.equal(calls.filter((c) => c.args === 'agents --json').length, 2); // una por cuenta
});

test('antes de retomar, el arranque pasa por esa comprobación', () => {
  const launch = read('main/launch.js');
  assert.match(launch, /if \(chosen\.resumed && handoff\) \{\s+const gate = await handoff\.gate\(\{ session: chosen\.sessionId, agreed: o\.takeBack, label: tabLabel\(o\.id\) \}\);\s+if \(!gate\.ok\) return gate;/);
  // …y antes de lanzar nada: después de mirar quién más tiene la conversación.
  assert.equal(launch.indexOf('handoff.gate(') > launch.indexOf('ptys.release('), true);
  assert.equal(launch.indexOf('handoff.gate(') < launch.indexOf('ptys.spawn(o.id, cmd.file'), true);
  const main = read('main/main.js');
  assert.match(main, /createHandoff\(\{/);
  assert.match(main, /get handoff\(\) \{ return handoff; \}/);
});

test('la pestaña lo explica en español: Intro la trae y N empieza otra', async () => {
  const { afterRefusal, keyAfterExit } = await load();
  const view = { exited: true };
  const said = afterRefusal(view, { ok: false, away: { session: SESSION, job: 'a1b2c3d4', busy: false } });
  assert.deepEqual(view.away, { session: SESSION, job: 'a1b2c3d4', busy: false });
  assert.equal(said.error, null);
  assert.match(said.note, /segundo plano/);
  assert.match(said.hint, /Intro para (cerrarla allí y )?traerla/);
  assert.match(said.hint, /N para empezar/);
  assert.doesNotMatch(`${said.note} ${said.hint}`, /interrump/);
  assert.equal(keyAfterExit(view, '\r'), 'back');
  assert.equal(keyAfterExit(view, 'n'), 'new');
  assert.equal(keyAfterExit(view, 'x'), null);
  // Si está trabajando, se avisa de que traerla corta lo que esté haciendo.
  const busy = afterRefusal({ exited: true }, { ok: false, away: { session: SESSION, job: 'a1b2c3d4', busy: true } });
  assert.match(`${busy.note} ${busy.hint}`, /interrump/);
  // Si no se pudo cerrar, el motivo va delante y se puede volver a intentar.
  const failed = afterRefusal({ exited: true }, { ok: false, away: { session: SESSION, job: 'a1b2c3d4', busy: false }, error: 'No se ha podido cerrar allí.' });
  assert.equal(failed.error, 'No se ha podido cerrar allí.');
  assert.match(failed.hint, /Intro/);
});

test('el aviso se parte por palabras al ancho de la terminal, no a mitad de una', async () => {
  const { wrapText } = await load();
  assert.deepEqual(wrapText('uno dos tres cuatro cinco seis siete', 20), ['uno dos tres cuatro', 'cinco seis siete']);
  assert.deepEqual(wrapText('corto', 80), ['corto']);
  // Una palabra más larga que la línea (una ruta) va sola: no se pierde nada.
  assert.deepEqual(wrapText(`La carpeta no existe: ${'x'.repeat(30)} fin`, 20), ['La carpeta no', 'existe:', 'x'.repeat(30), 'fin']);
  for (const line of wrapText('palabra '.repeat(60).trim(), 41)) assert.equal(line.length <= 41, true);
});

test('si cambias el tamaño de la ventana mientras se pregunta, Claude arranca con el ancho de ahora', () => {
  const { createPtys } = require('../src/main/ptys');
  const sizes = [];
  const pty = { spawn(_file, _args, opts) { sizes.push([opts.cols, opts.rows]); return { pid: 1, onData() {}, onExit() {}, write() {}, resize() {}, kill() {} }; } };
  const ptys = createPtys({ pty, send: () => {}, log: () => {}, label: (id) => id });
  // La terminal se ajusta mientras la pestaña arranca (aún sin proceso): se apunta para ese arranque…
  ptys.resize('t1', 90, 30);
  // …que no llega a lanzar nada (se pregunta antes). Agrandas la ventana (sin proceso, la interfaz ya
  // no lo dice) y pulsas Intro: vale el tamaño con el que se pide ahora, no el apuntado.
  ptys.dropSize('t1');
  ptys.spawn('t1', 'claude.exe', [], { cols: 155, rows: 40, cwd: 'C:\\x', env: {} });
  assert.deepEqual(sizes, [[155, 40]]);
  // Lo de siempre sigue igual: el tamaño que llega mientras arranca manda sobre el de la petición.
  ptys.resize('t2', 120, 35);
  ptys.spawn('t2', 'claude.exe', [], { cols: 80, rows: 24, cwd: 'C:\\x', env: {} });
  assert.deepEqual(sizes[1], [120, 35]);
  const launch = read('main/launch.js');
  assert.match(launch, /finally \{[^}]*if \(!\(res && res\.ok\)[^\n]*\) deps\.ptys\.dropSize\(o\.id\);/s);
});

test('un arranque que falla por otra cosa se dice como siempre y no ofrece traer nada', async () => {
  const { afterRefusal, keyAfterExit } = await load();
  const view = { exited: true, away: { session: SESSION, job: 'a1b2c3d4' } };
  const said = afterRefusal(view, { ok: false, error: 'La carpeta no existe: C:\\x' });
  assert.equal(view.away, null);
  assert.deepEqual(said, { error: 'La carpeta no existe: C:\\x', note: null, hint: 'Pulsa Intro para reintentar.' });
  assert.equal(keyAfterExit(view, '\r'), 'again');
  assert.equal(keyAfterExit(view, 'n'), null);
});

test('el sí solo sale de pulsar Intro tras la pregunta: otro arranque de la pestaña no lo lleva', () => {
  const ui = read('renderer/ui/sessions.js');
  // Intro tras la pregunta → se arranca con lo que se ofreció; N o cualquier otro arranque, sin ello.
  assert.match(ui, /startClaude\(view, what === 'back' \? \{ takeBack: view\.away \} : \{\}\)/);
  assert.match(ui, /export async function startClaude\(view, \{ takeBack = null \} = \{\}\) \{/);
  assert.match(ui, /view\.away = null;/);
  assert.match(ui, /takeBack,/);
});
