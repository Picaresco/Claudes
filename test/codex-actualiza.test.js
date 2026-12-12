// Codex al día (src/main/codex-update.js): al arrancar, ClaudHome mira si hay una versión nueva de
// Codex y la instala cuando nadie lo está usando, para que sus modelos nuevos aparezcan solos.
const test = require('node:test');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { createGate } = require('../src/main/codex-gate');
const { createCodexUpdate, appCodexUpdate, locate, kitFor, answers, inUse, newer, runNpm, RETRY, SOON, INSTALL_TIMEOUT } = require('../src/main/codex-update');

const DIR = 'C:\\Usuarios\\prueba\\npm';
const PKG = `${DIR}\\node_modules\\@openai\\codex`;
const KIT = { dir: DIR, pkgDir: PKG, node: 'C:\\node\\node.exe', npmCli: 'C:\\node\\node_modules\\npm\\bin\\npm-cli.js' };
// how: '--offline' (solo con lo ya bajado: así se instala la nueva) o '--prefer-offline' (y, si falta algo, la red).
const INSTALL = (version, how = '--offline') => ['install', '-g', `@openai/codex@${version}`, '--prefix', DIR, '--ignore-scripts', '--include=optional', '--bin-links=true', '--no-audit', '--no-fund', how, '--loglevel=error'];
// --bin-links=true: con «bin-links=false» en el .npmrc del usuario, npm quitaría codex.cmd y no lo volvería a crear.
const WINDOWS = '@openai/codex-win32-x64'; // el programa de Windows: una dependencia opcional del paquete
const tick = () => new Promise((resolve) => setImmediate(resolve));

// Un equipo de mentira: lo que hay en disco (`disk`), lo que contesta «codex --version» (`runs`) y
// lo que hace cada instalación, por orden (`installs`): 'ok', 'fail' (no cambia nada), 'ebusy' (npm
// no puede porque el programa está ocupado), 'broken' (queda la nueva en disco pero no arranca) o
// 'gone' (no queda nada). `journal`: la nota de «instalando» que se guarda mientras dura.
function setup({ installed = '0.172.0', latest = '0.177.1', installs = [], used = false, enabled = true, skip = null, journal = null, kit = true } = {}) {
  const gate = createGate();
  const pc = { disk: installed, runs: installed, latest, used, enabled, skip, hold: null, journal, offline: false, onWarm: null, shim: true, platform: true, theirs: true, saves: true, keeps: true };
  const calls = [];
  const logs = [];
  const done = [];
  const asked = []; // a qué Codex se le ha preguntado la versión
  const pending = new Set();
  const update = createCodexUpdate({
    gate,
    where: () => (pc.skip ? { skip: pc.skip } : pc.disk === null ? { skip: 'no se encuentra el paquete de Codex' } : { ...KIT, version: pc.disk }),
    npm: async (at, args, timeout) => {
      calls.push({ args, timeout, changing: gate.changing(), node: at.node, journal: pc.journal });
      if (args[0] === 'view' && args[2] === 'optionalDependencies') {
        const version = /@openai\/codex@(.+)$/.exec(args[1])[1];
        const all = { '@openai/codex-linux-x64': `npm:@openai/codex@${version}-linux-x64`, [WINDOWS]: `npm:@openai/codex@${version}-win32-x64` };
        if (pc.theirs !== true) { if (pc.theirs === null) delete all[WINDOWS]; else all[WINDOWS] = pc.theirs; }
        return { ok: true, text: JSON.stringify(all) };
      }
      if (args[0] === 'view') return typeof pc.latest === 'string' ? { ok: true, text: `${pc.latest}\n` } : { ok: false, text: 'npm error network ETIMEDOUT' };
      if (args[0] === 'cache') {
        if (pc.onWarm) pc.onWarm();
        if (args.includes('--prefer-offline')) return pc.keeps ? { ok: true, text: '' } : { ok: false, text: 'npm error 404 No match found for version' };
        return pc.offline ? { ok: false, text: 'npm error network ENOTFOUND registry.npmjs.org' } : { ok: true, text: '' };
      }
      if (pc.hold) await pc.hold;
      const step = installs.shift() || 'ok';
      const version = /@openai\/codex@(.+)$/.exec(args[2])[1];
      if (step === 'ok') { pc.disk = version; pc.runs = version; pc.shim = true; return { ok: true, text: '' }; }
      if (step === 'noshim') { pc.disk = version; pc.runs = version; pc.shim = false; return { ok: false, text: 'npm error EPERM: no se pudo crear codex.cmd' }; }
      if (step === 'broken') { pc.disk = version; pc.runs = null; return { ok: false, text: 'npm error ENOENT: no such file' }; }
      if (step === 'gone') { pc.disk = null; pc.runs = null; return { ok: false, text: 'npm error EPERM: operation not permitted' }; }
      if (step === 'ebusy') return { ok: false, text: 'npm error code EBUSY\nnpm error syscall rename\nnpm error EBUSY: resource busy or locked' };
      return { ok: false, text: 'npm error code E503\nnpm error 503 Service Unavailable' };
    },
    inUse: () => pc.used,
    runs: async (at) => { asked.push(at.pkgDir); return typeof pc.runs === 'function' ? pc.runs() : pc.runs; },
    onDisk: () => pc.disk,
    shim: () => pc.shim,
    platform: () => (pc.platform ? { key: WINDOWS, spec: `@openai/codex@${pc.disk}-win32-x64` } : null),
    tools: (dir) => (kit && dir === DIR ? { ...KIT } : null),
    journal: { get: () => pc.journal, set: (note) => { if (pc.saves) pc.journal = note; return pc.saves; } },
    enabled: () => pc.enabled,
    log: (text) => logs.push(text),
    done: (what) => done.push({ ...what, changing: gate.changing() }),
    timers: { set: (fn, ms) => { const t = { fn, ms }; pending.add(t); return t; }, clear: (t) => pending.delete(t) },
  });
  return {
    update, gate, pc, calls, logs, done, pending, asked,
    kinds: () => calls.map((c) => c.args[0]),
    installed: () => calls.filter((c) => c.args[0] === 'install').map((c) => c.args[2]),
    // Pasa el tiempo: salta lo que hubiera programado.
    pass: async () => { for (const t of [...pending]) { pending.delete(t); t.fn(); } await tick(); await tick(); },
  };
}

test('con una versión nueva: la baja, la instala (la exacta, en su carpeta y sin scripts) y avisa', async () => {
  const s = setup();
  const result = await s.update.check();
  assert.deepEqual(result, { status: 'updated', from: '0.172.0', to: '0.177.1' });
  assert.deepEqual(s.calls[0].args, ['view', '@openai/codex@latest', 'version']);
  // Qué programa de Windows lleva la versión nueva lo dice ella, no se supone.
  assert.deepEqual(s.calls[1].args, ['view', '@openai/codex@0.177.1', 'optionalDependencies', '--json']);
  // La descarga va antes y sin cerrojo: nadie espera a que baje. El paquete nuevo y su programa…
  assert.deepEqual(s.calls[2].args, ['cache', 'add', '@openai/codex@0.177.1', '@openai/codex@0.177.1-win32-x64']);
  // …y la versión de ahora, por si hay que volver a ella sin red (lo ya bajado no se pide otra vez).
  assert.deepEqual(s.calls[3].args, ['cache', 'add', '@openai/codex@0.172.0', '@openai/codex@0.172.0-win32-x64', '--prefer-offline']);
  assert.ok(s.calls.slice(0, 4).every((c) => c.changing === false));
  // La instalación, con el cerrojo echado, con su límite de tiempo, solo con lo ya bajado (sin red)
  // y con el programa de Windows aunque el usuario tenga dicho a npm que no instale lo opcional.
  assert.deepEqual(s.calls[4].args, INSTALL('0.177.1'));
  assert.equal(s.calls[4].changing, true);
  assert.equal(s.calls[4].timeout, INSTALL_TIMEOUT);
  assert.equal(s.calls.length, 5);
  // Mientras dura queda anotado que se está instalando (por si la app se cierra); al acabar, se borra.
  assert.deepEqual(s.calls[4].journal, { dir: DIR, from: '0.172.0', to: '0.177.1', tries: 0 });
  assert.equal(s.pc.journal, null);
  // Que arranca se le pregunta al Codex de esa carpeta, no al primero que se encuentre.
  assert.deepEqual(s.asked, [PKG]);
  // El aviso llega con el cerrojo ya suelto: lo que venga después vuelve a lanzar Codex.
  assert.deepEqual(s.done, [{ from: '0.172.0', to: '0.177.1', changing: false }]);
  assert.match(s.logs.join('\n'), /Codex actualizado: de la 0\.172\.0 a la 0\.177\.1/);
  assert.equal(s.update.info().version, '0.177.1');
});

test('si no se puede bajar la versión nueva, no se toca nada y se intenta la próxima vez', async () => {
  const s = setup();
  s.pc.offline = true;
  assert.equal((await s.update.check()).status, 'unknown');
  assert.deepEqual(s.installed(), []);
  assert.equal(s.gate.changing(), false);
  assert.match(s.logs.join('\n'), /no se ha podido descargar la versión 0\.177\.1/);
  s.pc.offline = false;
  assert.equal((await s.update.check()).status, 'updated');
});

test('si Codex cambia mientras se baja la versión nueva, no se instala encima', async () => {
  for (const change of [(pc) => { pc.disk = '0.176.1'; pc.runs = '0.176.1'; }, (pc) => { pc.disk = null; }, (pc) => { pc.skip = 'Codex no está instalado'; }]) {
    const s = setup();
    s.pc.onWarm = () => change(s.pc); // el usuario lo cambia, o lo quita, a mitad de la descarga
    assert.equal((await s.update.check()).status, 'changed');
    assert.deepEqual(s.installed(), []);
    assert.equal(s.pc.journal, null);
    assert.deepEqual(s.done, []);
  }
});

test('si npm no puede porque el programa está ocupado y lo de antes sigue bien, se aplaza sin contarlo como fallo', async () => {
  const s = setup({ installs: ['ebusy', 'ebusy', 'ebusy', 'ebusy'] });
  for (let i = 0; i < 4; i += 1) {
    assert.equal((await s.update.check()).status, 'in-use');
    assert.deepEqual([...s.pending].map((t) => t.ms), [RETRY]);
  }
  assert.equal(s.installed().length, 4); // un fallo de verdad se deja a los tres intentos; esto no lo es
  assert.equal((await s.update.check()).status, 'updated');
  assert.doesNotMatch(s.logs.join('\n'), /ERROR/);
});

test('una instalación que quedó a medias (se cerró la app) se repara al arrancar', async () => {
  const note = { dir: DIR, from: '0.172.0', to: '0.177.1' };
  // Quedó rota: ni el paquete ni el programa. Se instala la nueva sin preguntar otra vez a npm.
  const broken = setup({ journal: { ...note } });
  Object.assign(broken.pc, { disk: null, runs: null });
  assert.deepEqual(await broken.update.check(), { status: 'updated', from: '0.172.0', to: '0.177.1' });
  assert.deepEqual(broken.installed(), ['@openai/codex@0.177.1']);
  assert.deepEqual(broken.calls[0].args, INSTALL('0.177.1', '--prefer-offline')); // reparando puede faltar algo: con la red si hace falta
  assert.equal(broken.calls[0].changing, true);
  assert.equal(broken.pc.journal, null);
  assert.deepEqual(broken.done, [{ from: '0.172.0', to: '0.177.1', changing: false }]);
  assert.match(broken.logs.join('\n'), /quedó a medias.*se repara/);
  // Quedó la nueva en disco pero no arranca, y reinstalarla tampoco sirve: se vuelve a la de antes.
  const stuck = setup({ journal: { ...note }, installs: ['broken', 'broken', 'ok'] });
  Object.assign(stuck.pc, { disk: '0.177.1', runs: null });
  assert.equal((await stuck.update.check()).status, 'failed');
  assert.equal(stuck.installed().at(-1), '@openai/codex@0.172.0');
  assert.equal(stuck.pc.runs, '0.172.0');
  assert.equal(stuck.pc.journal, null);
  // npm terminó bien por su cuenta con la app cerrada: no se instala nada, se avisa y se sigue.
  const fine = setup({ journal: { ...note }, installed: '0.177.1' });
  assert.equal((await fine.update.check()).status, 'current');
  assert.deepEqual(fine.installed(), []);
  assert.deepEqual(fine.done, [{ from: '0.172.0', to: '0.177.1', changing: false }]);
  assert.equal(fine.pc.journal, null);
  // No llegó a cambiar nada: se borra la nota y se actualiza como siempre.
  const same = setup({ journal: { ...note } });
  assert.equal((await same.update.check()).status, 'updated');
  assert.equal(same.done.length, 1);
  assert.equal(same.pc.journal, null);
});

test('una nota de «instalando» rara, o de una carpeta que ya no vale, no hace nada', async () => {
  for (const journal of ['x', 7, [], {}, { dir: DIR, from: '0.172.0' }, { dir: DIR, from: '0.172.0', to: '0.177.1 && calc' }, { dir: 9, from: '0.172.0', to: '0.177.1' }]) {
    const s = setup({ journal, installed: '0.177.1' });
    assert.equal((await s.update.check()).status, 'current', JSON.stringify(journal));
    assert.equal(s.pc.journal, null);
    assert.deepEqual(s.installed(), []);
    assert.deepEqual(s.done, []);
  }
  // Con Codex roto, una nota con algo que no es una versión tampoco instala nada.
  const odd = setup({ journal: { dir: DIR, from: '0.172.0', to: '0.177.1 && calc' } });
  Object.assign(odd.pc, { disk: null, runs: null });
  assert.equal((await odd.update.check()).status, 'skipped');
  assert.deepEqual(odd.calls, []);
  // Roto, y la carpeta de la nota ya no es una del PATH con su npm: no se instala nada en ella.
  const s = setup({ journal: { dir: DIR, from: '0.172.0', to: '0.177.1' }, kit: false });
  Object.assign(s.pc, { disk: null, runs: null });
  assert.equal((await s.update.check()).status, 'skipped');
  assert.deepEqual(s.calls, []);
  assert.equal(s.pc.journal, null);
  assert.match(s.logs.join('\n'), /ERROR.*quedó a medio instalar/s);
});

test('si ya está al día, o lo instalado es más nuevo, no toca nada', async () => {
  for (const latest of ['0.172.0', '0.171.9', '0.99.0']) {
    const s = setup({ latest });
    assert.equal((await s.update.check()).status, 'current');
    assert.deepEqual(s.kinds(), ['view']);
    assert.deepEqual(s.done, []);
  }
  assert.equal(newer('0.177.1', '0.172.0'), true);
  assert.equal(newer('0.100.0', '0.99.9'), true); // por números, no por letras
  assert.equal(newer('1.0.0', '0.999.999'), true);
  assert.equal(newer('0.172.0', '0.172.0'), false);
  assert.equal(newer('0.172.0', '0.172.1'), false);
});

test('una «última versión» con forma rara no se instala nunca', async () => {
  const weird = ['0.177.1 && calc', '0.177.1\n--prefix C:\\', '1.0.0-alpha.3', '0.177.1-win32-x64', '', 'latest', '../../x', '99999.1.1', '0.177', 'v0.177.1', null];
  for (const latest of weird) {
    const s = setup({ latest });
    assert.equal((await s.update.check()).status, 'unknown', String(latest));
    assert.deepEqual(s.kinds(), ['view'], String(latest));
    assert.deepEqual(s.done, []);
  }
  // npm la puede dar entre comillas: esa sí vale.
  const quoted = setup({ latest: '"0.177.1"' });
  assert.equal((await quoted.update.check()).status, 'updated');
});

test('si Codex está trabajando para ClaudHome, espera a que termine', async () => {
  const s = setup();
  const working = s.gate.track(Object.assign(new EventEmitter(), { pid: 77 }));
  assert.equal((await s.update.check()).status, 'busy');
  assert.deepEqual(s.installed(), []);
  assert.equal(s.pending.size, 0); // no hay reloj: se entera cuando Codex queda libre
  working.emit('close', 0);
  assert.deepEqual([...s.pending].map((t) => t.ms), [SOON]);
  await s.pass();
  assert.deepEqual(s.installed(), ['@openai/codex@0.177.1']);
  assert.equal(s.done.length, 1);
  assert.deepEqual(s.kinds().filter((k) => k === 'cache'), ['cache', 'cache']); // lo ya bajado no se vuelve a bajar
});

test('si otro programa está usando ese Codex, lo deja para más tarde', async () => {
  const s = setup({ used: true });
  assert.equal((await s.update.check()).status, 'in-use');
  assert.deepEqual(s.installed(), []);
  assert.equal(s.gate.changing(), false);
  assert.deepEqual([...s.pending].map((t) => t.ms), [RETRY]);
  await s.pass(); // sigue en uso: otra vez más tarde, y sin llenar el registro de lo mismo
  assert.deepEqual([...s.pending].map((t) => t.ms), [RETRY]);
  assert.equal(s.logs.filter((l) => /otro programa/.test(l)).length, 1);
  s.pc.used = false;
  await s.pass();
  assert.deepEqual(s.installed(), ['@openai/codex@0.177.1']);
  assert.equal(s.pending.size, 0);
});

test('si no se puede escribir en la carpeta de Codex (instalado para todo el equipo), no lo intenta ni insiste', async () => {
  const s = setup({ used: 'denied' });
  assert.equal((await s.update.check()).status, 'denied');
  assert.deepEqual(s.installed(), []);
  assert.equal(s.gate.changing(), false);
  assert.equal(s.pending.size, 0); // no es cosa de esperar un rato: hasta la próxima vez que toque mirar
  await s.update.check();
  assert.equal(s.logs.filter((l) => /no se puede escribir en su carpeta/.test(l)).length, 1);
  assert.deepEqual(s.done, []);
});

test('si la instalación falla y lo de antes sigue funcionando, se sigue con ello', async () => {
  const s = setup({ installs: ['fail', 'fail', 'fail'] });
  const result = await s.update.check();
  assert.equal(result.status, 'failed');
  assert.deepEqual(s.done, []);
  assert.equal(s.gate.changing(), false);
  assert.match(s.logs.join('\n'), /ERROR.*no se ha podido actualizar Codex a la 0\.177\.1.*503 Service Unavailable/s);
  assert.equal(s.update.info().version, '0.172.0');
  // Tres intentos con la misma versión y no se insiste más…
  await s.update.check();
  await s.update.check();
  assert.equal(s.installed().length, 3);
  assert.equal((await s.update.check()).status, 'failed');
  assert.equal(s.installed().length, 3);
  // …hasta que salga otra.
  s.pc.latest = '0.177.2';
  assert.equal((await s.update.check()).status, 'updated');
  assert.equal(s.installed().at(-1), '@openai/codex@0.177.2');
});

test('si la instalación deja Codex sin arrancar, lo vuelve a instalar', async () => {
  const s = setup({ installs: ['broken', 'ok'] });
  assert.deepEqual(await s.update.check(), { status: 'updated', from: '0.172.0', to: '0.177.1' });
  assert.deepEqual(s.installed(), ['@openai/codex@0.177.1', '@openai/codex@0.177.1']);
  assert.ok(s.calls.filter((c) => c.args[0] === 'install').every((c) => c.changing)); // todo con el cerrojo echado
  assert.equal(s.done.length, 1);
});

test('si la nueva no arranca ni reinstalada, vuelve a la de antes', async () => {
  const s = setup({ installs: ['broken', 'broken', 'ok'] });
  const result = await s.update.check();
  assert.equal(result.status, 'failed');
  assert.deepEqual(s.installed(), ['@openai/codex@0.177.1', '@openai/codex@0.177.1', '@openai/codex@0.172.0']);
  // La primera, solo con lo bajado; reinstalar y volver atrás, con la red si falta algo.
  assert.deepEqual(s.calls.filter((c) => c.args[0] === 'install').map((c) => c.args), [INSTALL('0.177.1'), INSTALL('0.177.1', '--prefer-offline'), INSTALL('0.172.0', '--prefer-offline')]);
  assert.equal(s.pc.runs, '0.172.0');
  assert.equal(s.pc.journal, null);
  assert.deepEqual(s.done, []); // nada ha cambiado para quien lo usa
  assert.match(s.logs.join('\n'), /se ha vuelto a la 0\.172\.0/);
});

test('si Codex queda roto del todo, se dice bien claro', async () => {
  const s = setup({ installs: Array(12).fill('gone') });
  const result = await s.update.check();
  assert.equal(result.status, 'broken');
  assert.deepEqual(s.done, [{ broken: true, from: '0.172.0', to: '0.177.1', changing: false }]);
  assert.match(s.logs.join('\n'), /ERROR.*Codex ha quedado sin instalar/s);
  assert.equal(s.installed().length, 3);
  // La nota se queda: la próxima vez (al abrir, o a las horas) se intenta reparar. Dos veces más, y ya.
  assert.deepEqual(s.pc.journal, { dir: DIR, from: '0.172.0', to: '0.177.1', tries: 0 });
  assert.equal((await s.update.check()).status, 'broken');
  assert.equal(s.pc.journal.tries, 1);
  assert.equal((await s.update.check()).status, 'broken');
  assert.equal(s.pc.journal.tries, 2);
  assert.equal(s.installed().length, 9);
  assert.equal((await s.update.check()).status, 'skipped'); // ya no hay Codex que mirar
  assert.equal(s.pc.journal, null);
  assert.match(s.logs.join('\n'), /ERROR: Codex sigue sin instalar tras intentar repararlo 2 veces/);
  await s.update.check();
  assert.equal(s.installed().length, 9); // y no se queda intentándolo sin fin
  // Si a la segunda se arregla, se avisa y se acabó.
  const heals = setup({ installs: ['gone', 'gone', 'gone', 'ok'] });
  assert.equal((await heals.update.check()).status, 'broken');
  assert.deepEqual(await heals.update.check(), { status: 'updated', from: '0.172.0', to: '0.177.1' });
  assert.equal(heals.pc.journal, null);
});

test('si la versión nueva no trae programa de Windows para este equipo, o no se reconoce el instalado, no se instala', async () => {
  for (const theirs of [null, 'npm:otro-paquete@1.0.0', 'npm:otro/@openai/codex@0.177.1-win32-x64', 'npm:@openai/codex@0.177.1-win32-x64 && calc', '@openai/codex@0.177.1-win32-x64', 7]) {
    const s = setup();
    s.pc.theirs = theirs;
    assert.equal((await s.update.check()).status, 'unknown', String(theirs));
    assert.deepEqual(s.kinds(), ['view', 'view'], String(theirs)); // ni se baja ni se instala nada
    assert.match(s.logs.join('\n'), /no dice cuál es su programa de Windows/);
  }
  const odd = setup();
  odd.pc.platform = false;
  assert.deepEqual(await odd.update.check(), { status: 'skipped', why: 'no se reconoce su programa de Windows' });
  assert.deepEqual(odd.calls, []);
});

test('si no se puede guardar en el equipo la versión de ahora, se actualiza igual y se dice', async () => {
  const s = setup();
  s.pc.keeps = false; // ya no está publicada, por ejemplo
  assert.equal((await s.update.check()).status, 'updated');
  assert.match(s.logs.join('\n'), /no se ha podido guardar en el equipo la versión de ahora \(0\.172\.0\)/);
});

test('si queda sin su lanzador (codex.cmd), no se da por instalado', async () => {
  const s = setup({ installs: ['noshim', 'ok'] });
  assert.equal((await s.update.check()).status, 'updated');
  assert.equal(s.installed().length, 2); // la primera no valía aunque el programa arrancase
  const never = setup({ installs: ['noshim', 'noshim', 'noshim'] });
  assert.equal((await never.update.check()).status, 'broken');
});

test('sin poder apuntar que se está instalando, no se toca nada', async () => {
  const s = setup();
  s.pc.saves = false; // los datos de la app no se pueden guardar
  assert.equal((await s.update.check()).status, 'unsaved');
  assert.deepEqual(s.installed(), []);
  assert.equal(s.gate.changing(), false);
  await s.update.check();
  assert.equal(s.logs.filter((l) => /no se pueden guardar los datos de ClaudHome/.test(l)).length, 1);
});

test('con una nota pendiente, un Codex que arranca no se pisa, sea la versión que sea', async () => {
  const note = { dir: DIR, from: '0.172.0', to: '0.177.1' };
  // El usuario puso después una de pruebas (que no se actualiza sola): se deja como está.
  const beta = setup({ journal: { ...note }, installed: '0.178.0-alpha.3', skip: 'la versión instalada es de pruebas' });
  assert.equal((await beta.update.check()).status, 'skipped');
  assert.deepEqual(beta.calls, []);
  assert.equal(beta.pc.journal, null);
  assert.deepEqual(beta.done, []);
  // Arranca, pero le falta el lanzador: eso no es funcionar, se repara.
  const bare = setup({ journal: { ...note }, installed: '0.177.1' });
  bare.pc.shim = false;
  assert.equal((await bare.update.check()).status, 'updated');
  assert.equal(bare.installed().length, 1);
  // npm lo termina por su cuenta justo mientras se espera el turno: dentro del cerrojo se mira otra vez.
  const late = setup({ journal: { ...note }, installed: '0.177.1' });
  let asked = 0;
  late.pc.runs = () => { asked += 1; return asked === 1 ? null : '0.177.1'; };
  assert.equal((await late.update.check()).status, 'healed');
  assert.deepEqual(late.installed(), []);
  assert.equal(late.pc.journal, null);
});

test('apagado (las pruebas automáticas) no lanza nada', async () => {
  const s = setup({ enabled: false });
  assert.deepEqual(await s.update.check(), { status: 'off' });
  s.update.start();
  await tick();
  assert.deepEqual(s.calls, []);
  assert.equal(s.pending.size, 0);
});

test('una instalación que no es de npm no se toca, y se dice una sola vez', async () => {
  const s = setup({ skip: 'no está instalado con npm' });
  assert.deepEqual(await s.update.check(), { status: 'skipped', why: 'no está instalado con npm' });
  await s.update.check();
  assert.deepEqual(s.calls, []);
  assert.equal(s.logs.filter((l) => /no está instalado con npm/.test(l)).length, 1);
});

test('dos comprobaciones a la vez son una sola', async () => {
  const s = setup();
  const [a, b] = await Promise.all([s.update.check(), s.update.check()]);
  assert.deepEqual(a, b);
  assert.equal(s.calls.filter((c) => c.args[0] === 'view' && c.args[2] === 'version').length, 1);
  assert.equal(s.installed().length, 1);
});

test('mientras se instala, una consulta a Codex espera y después pasa', async () => {
  const s = setup();
  let release;
  s.pc.hold = new Promise((resolve) => { release = resolve; });
  const checking = s.update.check();
  while (!s.gate.changing()) await tick();
  assert.equal(s.update.info().status, 'updating');
  assert.equal(s.update.info().to, '0.177.1');
  let asked = false;
  const answer = s.gate.pass(() => { asked = true; return s.pc.runs; });
  await tick();
  assert.equal(asked, false);
  release();
  assert.equal((await checking).status, 'updated');
  assert.equal(await answer, '0.177.1'); // y ya con la nueva
  assert.equal(s.update.info().status, 'idle');
});

test('al parar la app, no queda nada programado', async () => {
  const s = setup({ used: true });
  s.update.start();
  await tick(); await tick(); await tick();
  assert.equal(s.pending.size, 1);
  s.update.stop();
  assert.equal(s.pending.size, 0);
});

test('en la app: al cambiar Codex se avisa y se pregunta todo otra vez; y cada pocas horas se vuelve a mirar', async (t) => {
  const seen = [];
  const pc = { disk: '0.172.0', runs: '0.172.0', latest: '0.177.1', gone: false };
  const saved = []; // lo que se apunta en los datos de la app
  let flushed = 0;
  const store = { get: (key, fallback) => (saved.length ? saved.at(-1)[1] : fallback), set: (key, value) => { saved.push([key, value]); }, flush: () => { flushed += 1; } };
  const make = (extra = {}) => appCodexUpdate({
    app: { getPath: () => os.tmpdir() },
    codex: { findCodex: () => null },
    codexState: { updated: (what) => seen.push(['aviso', what]), refresh: async () => { seen.push(['codex']); } },
    models: () => ({ refresh: (what) => { seen.push(['modelos', what]); } }),
    enabled: () => true, gate: createGate(), log: () => {}, store,
    // El equipo, de mentira (lo de verdad se prueba abajo, cada parte por su lado).
    where: () => (pc.disk === null ? { skip: 'roto' } : { dir: DIR, pkgDir: DIR, node: 'n', npmCli: 'c', version: pc.disk }),
    npm: async (_at, args) => {
      if (args[0] === 'view' && args[2] === 'optionalDependencies') return { ok: true, text: JSON.stringify({ [WINDOWS]: `npm:@openai/codex@${pc.latest}-win32-x64` }) };
      if (args[0] === 'view') return { ok: true, text: pc.latest };
      if (args[0] === 'install') { pc.disk = pc.gone ? null : /@([^@]+)$/.exec(args[2])[1]; pc.runs = pc.disk; return { ok: !pc.gone, text: '' }; }
      return { ok: true, text: '' };
    },
    inUse: () => false,
    runs: async () => pc.runs,
    onDisk: () => pc.disk,
    shim: () => true,
    platform: () => ({ key: WINDOWS, spec: `@openai/codex@${pc.disk}-win32-x64` }),
    ...extra,
  });
  const update = make();
  assert.equal((await update.check()).status, 'updated');
  assert.deepEqual(seen, [['aviso', { from: '0.172.0', to: '0.177.1' }], ['codex'], ['modelos', { claude: false }]]);
  // Que se está instalando queda apuntado en los datos de la app, y en disco al momento (por si se
  // cierra o se va la luz justo entonces); al acabar se borra.
  assert.deepEqual(saved, [['codexUpdating', { dir: DIR, from: '0.172.0', to: '0.177.1', tries: 0 }], ['codexUpdating', null]]);
  assert.equal(flushed, 2);
  saved.length = 0;
  // Roto del todo: se avisa y se mira cómo ha quedado Codex, pero no hay modelos que preguntar.
  seen.length = 0;
  Object.assign(pc, { disk: '0.172.0', runs: '0.172.0', gone: true });
  assert.equal((await make().check()).status, 'broken');
  assert.deepEqual(seen, [['aviso', { broken: true, from: '0.172.0', to: '0.177.1' }], ['codex']]);
  // Si los datos de la app no llegan al disco, no hay nota que valga: no se instala.
  seen.length = 0;
  saved.length = 0;
  Object.assign(pc, { disk: '0.172.0', runs: '0.172.0', gone: false });
  store.flush = () => false;
  assert.equal((await make().check()).status, 'unsaved');
  assert.equal(pc.disk, '0.172.0');
  assert.deepEqual(seen, []);
  store.flush = () => true;
  saved.length = 0;
  // Cada cierto tiempo se vuelve a mirar: sin versión nueva, se preguntan los modelos (los dos).
  seen.length = 0;
  Object.assign(pc, { disk: '0.177.1', runs: '0.177.1', gone: false });
  const timed = make({ every: 25 });
  t.after(() => timed.stop());
  timed.start();
  timed.start(); // dos veces no pone dos relojes
  await new Promise((resolve) => setTimeout(resolve, 140));
  timed.stop();
  const asked = seen.filter(([what]) => what === 'modelos');
  assert.ok(asked.length >= 2 && asked.length <= 6, `${asked.length} veces`);
  assert.deepEqual(asked[0], ['modelos', undefined]);
  const count = seen.length;
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(seen.length, count); // parado, ya no mira más
});

test('la app lo enlaza: mira al abrir la ventana y, desde el código, solo si se pide', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'main.js'), 'utf8');
  assert.match(main, /codexUpdate = appCodexUpdate\(\{/);
  // El ejecutable se actualiza salvo que se apague; desde el código (las pruebas), solo si se pide.
  assert.match(main, /enabled: \(\) => \(app\.isPackaged \? !process\.env\.CLAUDES_NO_CODEX_UPDATE : process\.env\.CLAUDES_CODEX_UPDATE === '1'\)/);
  assert.match(main, /await wm\.create\(\);[\s\S]{0,400}codexUpdate\.start\(\);/);
  assert.match(main, /if \(codexUpdate\) codexUpdate\.stop\(\);/);
  assert.match(main, /appCodexUpdate\(\{\s*app, codex, codexState, store,/); // con los datos de la app, para la nota de «instalando»
});

test('una carpeta es del PATH si está escrita en él con su ruta completa', { skip: process.platform !== 'win32' }, (t) => {
  const { inPath } = require('../src/main/programs');
  const before = process.env.PATH;
  t.after(() => { process.env.PATH = before; });
  const dir = path.join(os.tmpdir(), 'Carpeta Del Path');
  process.env.PATH = [`${dir}\\ `, 'relativa', path.join(os.tmpdir(), 'otra')].join(path.delimiter);
  assert.equal(inPath(dir), true); // aunque en el PATH lleve una barra o un espacio de más
  assert.equal(inPath(dir.toUpperCase()), true); // Windows no distingue mayúsculas
  assert.equal(inPath(path.join(dir, 'sub')), false);
  assert.equal(inPath('relativa'), false); // una relativa del PATH no cuenta: sería la carpeta de trabajo
});

test('para cortar a npm se usa el taskkill de Windows por su ruta completa, nunca por el nombre', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'codex-update.js'), 'utf8');
  assert.match(source, /const TASKKILL = path\.join\(process\.env\.SystemRoot \|\| 'C:\\\\Windows', 'System32', 'taskkill\.exe'\);/);
  assert.match(source, /cp\.execFile\(TASKKILL, \['\/PID', String\(child\.pid\), '\/T', '\/F'\]/);
  assert.doesNotMatch(source, /['"`]taskkill['"`]/); // por el nombre, Windows miraría antes en la carpeta de trabajo
});

test('para reparar solo vale una carpeta del PATH con su node y su npm', (t) => {
  const i = fakeInstall();
  t.after(i.remove);
  const inPath = (dir) => dir === i.dir;
  assert.deepEqual(kitFor(i.dir, { onPath: i.onPath, inPath }), {
    dir: i.dir, pkgDir: i.pkgDir, node: path.join(i.dir, 'node.exe'), npmCli: path.join(i.dir, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  });
  assert.equal(kitFor(i.dir, { onPath: i.onPath, inPath: () => false }), null); // ya no está en el PATH
  assert.equal(kitFor('npm', { onPath: i.onPath, inPath: () => true }), null); // sin ruta completa
  for (const bad of [null, 7, {}]) assert.equal(kitFor(bad, { onPath: i.onPath, inPath: () => true }), null);
  const bare = fakeInstall({ npm: false });
  t.after(bare.remove);
  assert.equal(kitFor(bare.dir, { onPath: bare.onPath, inPath: () => true }), null); // sin npm no hay con qué
});

test('la versión se le pregunta al Codex de esa carpeta, con su node y sin intérprete', async (t) => {
  const i = fakeInstall();
  t.after(i.remove);
  const bin = path.join(i.pkgDir, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  const script = path.join(bin, 'codex.js');
  const at = { dir: i.dir, pkgDir: i.pkgDir, node: process.execPath };
  const tracked = [];
  fs.writeFileSync(script, "console.log(process.argv.slice(2).join(' ') === '--version' ? 'codex-cli 0.177.1' : 'otra cosa');");
  assert.equal(await answers({ at, onChild: (child) => tracked.push(child.pid) }), '0.177.1');
  assert.equal(tracked.length, 1); // contado, como todo lo que lanza Codex
  fs.writeFileSync(script, "console.log('codex-cli de-pruebas');");
  assert.equal(await answers({ at }), null);
  fs.writeFileSync(script, "console.log('codex-cli 0.178.0-alpha.3');"); // una de pruebas también arranca
  assert.equal(await answers({ at }), '0.178.0-alpha.3');
  fs.writeFileSync(script, 'process.exit(3);');
  assert.equal(await answers({ at }), null);
  fs.writeFileSync(script, 'setInterval(() => {}, 1000);');
  assert.equal(await answers({ at, timeout: 600 }), null); // colgado: no se espera sin fin
  // Sin su codex.js (una instalación a medias) no se pregunta a ningún otro Codex del equipo.
  fs.rmSync(script);
  assert.equal(await answers({ at }), null);
  assert.equal(await answers({ at: { ...at, node: path.join(i.dir, 'no-existe.exe') } }), null);
  assert.equal(await answers({ at: null }), null);
});

test('del paquete instalado se sabe cuál es su programa de Windows, para bajar el de la versión nueva', (t) => {
  const { platformOf } = require('../src/main/codex-update');
  const i = fakeInstall();
  t.after(i.remove);
  const write = (optionalDependencies) => fs.writeFileSync(path.join(i.pkgDir, 'package.json'), JSON.stringify({ name: '@openai/codex', version: '0.172.0', optionalDependencies }));
  const all = { '@openai/codex-linux-x64': 'npm:@openai/codex@0.172.0-linux-x64', '@openai/codex-win32-x64': 'npm:@openai/codex@0.172.0-win32-x64', '@openai/codex-win32-arm64': 'npm:@openai/codex@0.172.0-win32-arm64' };
  write(all);
  assert.equal(platformOf(i.pkgDir), null); // sin el programa instalado no se sabe cuál toca
  // El que está instalado (el de la arquitectura de su node), no el de este proceso.
  fs.mkdirSync(path.join(i.pkgDir, 'node_modules', '@openai', 'codex-win32-arm64'), { recursive: true });
  assert.deepEqual(platformOf(i.pkgDir), { key: '@openai/codex-win32-arm64', spec: '@openai/codex@0.172.0-win32-arm64' });
  // Lo que no tiene forma de paquete de Codex no vale.
  for (const odd of ['npm:otro@1.0.0', 'npm:otro/@openai/codex@0.172.0-win32-arm64', '0.172.0', 'npm:@openai/codex@0.172.0-win32-arm64 --registry=http://malo.example', null]) {
    write({ ...all, '@openai/codex-win32-arm64': odd });
    assert.equal(platformOf(i.pkgDir), null, String(odd));
  }
  write(undefined);
  assert.equal(platformOf(i.pkgDir), null);
  assert.equal(platformOf(path.join(i.dir, 'no-existe')), null);
});

test('si npm da un error estando vivo (no se le pudo cortar), se le sigue esperando hasta que se cierra', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-npm-error-'));
  const cli = path.join(dir, 'npm-cli.js');
  fs.writeFileSync(cli, 'setInterval(() => {}, 1000);');
  let child = null;
  t.after(async () => {
    if (child && child.exitCode === null && child.signalCode === null) { const closed = new Promise((resolve) => child.once('close', resolve)); child.kill(); await closed; }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  let answered = null;
  const running = runNpm({
    at: { node: process.execPath, npmCli: cli }, args: ['install'], timeout: 60000, cwd: path.join(dir, 'trabajo'), env: process.env,
    onChild: (c) => { child = c; },
  }).then((r) => { answered = r; return r; });
  await new Promise((resolve) => setTimeout(resolve, 300));
  child.emit('error', new Error('kill EPERM')); // como cuando Node no consigue cortarlo
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(answered, null); // sigue vivo: podría estar escribiendo
  child.kill();
  const result = await running;
  assert.equal(result.ok, false);
  assert.match(result.text, /kill EPERM/);
});

test('si npm no se deja cortar, se insiste; y no se da por terminado hasta que se cierra', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-npm-cuelga-'));
  const cli = path.join(dir, 'npm-cli.js');
  fs.writeFileSync(cli, 'setInterval(() => {}, 1000);');
  let child = null;
  t.after(async () => {
    if (child && child.exitCode === null && child.signalCode === null) { const closed = new Promise((resolve) => child.once('close', resolve)); child.kill(); await closed; }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  const started = Date.now();
  const tried = [];
  const result = await runNpm({
    at: { node: process.execPath, npmCli: cli }, args: ['install'], timeout: 300, grace: 400, cwd: path.join(dir, 'trabajo'), env: process.env,
    kill: (c) => { tried.push(c.pid); }, // un corte que no hace nada
    onChild: (c) => { child = c; },
  });
  assert.deepEqual([result.ok, result.timedOut], [false, true]);
  assert.equal(tried.length, 1);
  // Mientras siguiera vivo podía estar escribiendo: se contesta cuando ya se ha cerrado, no al
  // pasarse de tiempo (300 ms) sino tras insistir (400 ms más).
  assert.ok(child.exitCode !== null || child.signalCode !== null);
  assert.ok(Date.now() - started >= 650, `ha contestado a los ${Date.now() - started} ms`);
  assert.ok(Date.now() - started < 10000);
});

// ── Dónde está instalado ────────────────────────────────────────────

// Una instalación de npm de mentira en una carpeta temporal.
function fakeInstall({ version = '0.172.0', name = '@openai/codex', node = true, npm = true } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'codex-npm-')));
  const pkgDir = path.join(dir, 'node_modules', '@openai', 'codex');
  fs.mkdirSync(pkgDir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'codex.cmd'), '@echo off\r\n');
  if (name !== null) fs.writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify({ name, version }));
  if (node) fs.writeFileSync(path.join(dir, 'node.exe'), '');
  if (npm) {
    fs.mkdirSync(path.join(dir, 'node_modules', 'npm', 'bin'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js'), '');
  }
  const onPath = (file) => (fs.existsSync(path.join(dir, file)) ? path.join(dir, file) : null);
  return { dir, pkgDir, exe: path.join(dir, 'codex.cmd'), onPath, remove: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('sabe dónde está el Codex de npm, su versión y con qué npm se actualiza', (t) => {
  const i = fakeInstall();
  t.after(i.remove);
  assert.deepEqual(locate({ exe: i.exe, onPath: i.onPath, platform: 'win32' }), {
    dir: i.dir, pkgDir: i.pkgDir, node: path.join(i.dir, 'node.exe'),
    npmCli: path.join(i.dir, 'node_modules', 'npm', 'bin', 'npm-cli.js'), version: '0.172.0',
  });
  // Sin node junto a codex.cmd, el del PATH y su npm.
  const other = fakeInstall();
  t.after(other.remove);
  fs.rmSync(path.join(i.dir, 'node.exe'));
  const found = locate({ exe: i.exe, onPath: (file) => (file === 'node.exe' ? path.join(other.dir, 'node.exe') : i.onPath(file)), platform: 'win32' });
  assert.equal(found.node, path.join(other.dir, 'node.exe'));
  assert.equal(found.npmCli, path.join(other.dir, 'node_modules', 'npm', 'bin', 'npm-cli.js'));
  assert.equal(found.dir, i.dir); // se instala donde está Codex, no donde está node
});

test('lo que no es una instalación de npm corriente, no se toca', (t) => {
  const make = (opts) => { const i = fakeInstall(opts); t.after(i.remove); return i; };
  const ok = make();
  const skip = (args, why) => { const r = locate({ platform: 'win32', onPath: ok.onPath, exe: ok.exe, ...args }); assert.match(r.skip || '', why); assert.equal(r.dir, undefined); };
  skip({ exe: null }, /no está instalado/);
  skip({ platform: 'darwin' }, /Windows/);
  skip({ exe: path.join(ok.dir, 'codex.exe') }, /npm/); // un programa suelto (otro instalador)
  skip({ exe: 'codex.cmd' }, /npm/); // sin ruta completa: sería el de la carpeta de trabajo
  skip({ onPath: () => null }, /PATH/); // el que se encontró no es el del PATH (p. ej. uno de la carpeta de trabajo)
  skip({ onPath: (file) => (file === 'codex.cmd' ? path.join(os.tmpdir(), 'otro', 'codex.cmd') : ok.onPath(file)) }, /PATH/);
  for (const [opts, why] of [
    [{ name: null }, /paquete/], // sin package.json
    [{ name: 'codex-de-otro' }, /paquete/],
    [{ version: '0.178.0-alpha.3' }, /de pruebas/], // quien usa una de pruebas la ha elegido
    [{ version: '0.172.0 && calc' }, /de pruebas|paquete/],
    [{ npm: false }, /npm/],
  ]) {
    const i = make(opts);
    const r = locate({ exe: i.exe, onPath: i.onPath, platform: 'win32' });
    assert.match(r.skip || '', why, JSON.stringify(opts));
  }
  // Un package.json que no es JSON tampoco rompe nada.
  const bad = make();
  fs.writeFileSync(path.join(bad.pkgDir, 'package.json'), '{ roto');
  assert.match(locate({ exe: bad.exe, onPath: bad.onPath, platform: 'win32' }).skip, /paquete/);
});

test('sabe si alguien está usando los programas de Codex ahora mismo', { skip: process.platform !== 'win32' }, async (t) => {
  const i = fakeInstall();
  t.after(i.remove);
  const bin = path.join(i.pkgDir, 'node_modules', '@openai', 'codex-win32-x64', 'vendor', 'x86_64-pc-windows-msvc', 'bin');
  fs.mkdirSync(bin, { recursive: true });
  const exe = path.join(bin, 'codex.exe');
  fs.copyFileSync(path.join(process.env.SystemRoot, 'System32', 'PING.EXE'), exe); // un programa cualquiera, con su nombre
  fs.writeFileSync(path.join(bin, 'notas.txt'), 'x');
  assert.equal(inUse(i.pkgDir), false);
  const child = cp.spawn(exe, ['-n', '30', '127.0.0.1'], { stdio: 'ignore', windowsHide: true });
  const closed = new Promise((resolve) => child.once('close', resolve));
  t.after(() => { child.kill(); return closed; });
  await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
  assert.equal(inUse(i.pkgDir), 'in-use');
  child.kill();
  await closed;
  assert.equal(inUse(i.pkgDir), false);
  assert.equal(inUse(path.join(i.dir, 'no-existe')), false); // sin carpeta, nadie la usa
  // Un programa que no se puede cambiar (solo lectura, o una carpeta del equipo sin permiso) no es
  // «en uso»: esperar un rato no lo arregla.
  fs.chmodSync(exe, 0o444);
  try { assert.equal(inUse(i.pkgDir), 'denied'); } finally { fs.chmodSync(exe, 0o666); }
});

test('npm se lanza con el node indicado y con el registro del usuario, sin lo que cambiaría dónde instala, y se corta si tarda', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-npm-run-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cli = path.join(dir, 'npm-cli.js');
  fs.writeFileSync(cli, `
    const args = process.argv.slice(2);
    if (args[0] === 'cuelga') setInterval(() => {}, 1000);
    else {
      console.log(JSON.stringify({ args, cwd: process.cwd(), npm: Object.keys(process.env).filter((k) => /^npm_config_/i.test(k)).map((k) => k.toLowerCase()).sort(), path: Boolean(process.env.PATH || process.env.Path) }));
      console.error('aviso de npm');
      process.exitCode = args[0] === 'falla' ? 3 : 0;
    }
  `);
  const cwd = path.join(dir, 'trabajo', 'npm');
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^npm_/i.test(k)));
  const env = {
    ...base, npm_config_prefix: 'C:\\otra', NPM_CONFIG_GLOBAL: 'false', npm_config_local_prefix: 'C:\\proyecto', npm_config_dry_run: 'true',
    // El registro y la configuración del usuario o de su empresa: de ahí tiene que salir Codex.
    NPM_CONFIG_REGISTRY: 'https://registro.empresa.example/', npm_config_userconfig: 'C:\\empresa\\.npmrc', npm_config_https_proxy: 'http://proxy.empresa.example:8080',
  };
  const at = { node: process.execPath, npmCli: cli };
  const ok = await runNpm({ at, args: ['install', '-g', 'un paquete con espacios'], timeout: 20000, cwd, env });
  assert.equal(ok.ok, true);
  const said = JSON.parse(ok.text.split('\n').find((line) => line.startsWith('{')));
  assert.deepEqual(said.args, ['install', '-g', 'un paquete con espacios']);
  assert.equal(fs.realpathSync(said.cwd), fs.realpathSync(cwd)); // una carpeta neutra, que se crea si falta
  assert.deepEqual(said.npm, ['npm_config_https_proxy', 'npm_config_registry', 'npm_config_userconfig']);
  assert.equal(said.path, true);
  assert.match(ok.text, /aviso de npm/); // lo que dice por los dos lados, para el registro
  const bad = await runNpm({ at, args: ['falla'], timeout: 20000, cwd, env });
  assert.equal(bad.ok, false);
  const started = Date.now();
  const slow = await runNpm({ at, args: ['cuelga'], timeout: 700, cwd, env });
  assert.deepEqual([slow.ok, slow.timedOut], [false, true]);
  assert.ok(Date.now() - started < 15000);
  // Sin node o sin npm, no se lanza nada.
  assert.equal((await runNpm({ at: { node: path.join(dir, 'no.exe'), npmCli: cli }, args: ['view'], timeout: 5000, cwd, env })).ok, false);
});
