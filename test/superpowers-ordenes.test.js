// Lo que encontró la revisión de Codex en la detección de cambios hechos con órdenes de la terminal
// (shell-changes.js, 2026-12-10) y en lo que se le cuenta a Haiku para contrastar lo que dice Claude:
//   - editar un archivo y pasar las pruebas contaba la edición dos veces (y la segunda, «después»);
//   - si Claude se paraba nada más acabar la orden, el cambio llegaba tarde: turno sin pasada final;
//   - la primera orden podía adelantarse a la foto de partida;
//   - con fotos lentas se acumulaba una por orden;
//   - lo que cambia una orden no llegaba al recordatorio de pruebas ni a los «archivos cambiados»;
//   - lo que cambia otro a la vez se daba por escrito por Claude (y se le pedía quitar una clave);
//   - una orden con la marca de una clave privada borraba el resto de lo que se le manda a Haiku.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { createShellChanges } = require('../src/main/shell-changes');
const { createSuperpowers } = require('../src/main/superpowers');
const { createTestReminder } = require('../src/main/testcheck');
const { createNarrator } = require('../src/main/narrator');
const { deepPrompt } = require('../src/main/claims');
const { Tabs } = require('../src/main/tabs');
const { tempDir, waitFor } = require('./helpers');
const { makeReview, gitRepo } = require('./revision-helpers');

const DIR = path.resolve('proyecto-de-prueba');
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

// Una foto de mentira: dice que ha cambiado lo que se le apunte antes de empezarla, y puede quedarse
// a medias (hold) hasta que se la suelte.
function fakeLook() {
  const calls = [];
  const gates = [];
  let next = [];
  const f = {
    calls, hold: false,
    change: (...rels) => { next = rels; },
    release: () => { f.hold = false; for (const open of gates.splice(0)) open(); },
    look: async (folder, last) => {
      const changes = next.map((rel) => (typeof rel === 'string' ? { rel, add: null, del: null } : rel));
      next = [];
      calls.push({ hadLast: Boolean(last) });
      if (f.hold) await new Promise((resolve) => { gates.push(resolve); });
      return { files: new Map(), skip: [], memo: {}, changes, partial: false };
    },
  };
  return f;
}
function make(options = {}) {
  const f = fakeLook();
  const found = [];
  const shell = createShellChanges({ look: f.look, folderOf: () => DIR, found: (tabId, files, diffs, info) => found.push({ files, diffs, info }), wait: 1, ...options });
  const done = async () => { await sleep(15); await shell.settled('t1'); };
  return { f, found, shell, done, files: () => found.map((x) => x.files) };
}

// ── Lo que Claude edita con su herramienta no es de ninguna orden ──
test('editar un archivo y pasar las pruebas no cuenta la edición dos veces', async () => {
  const { f, shell, done, files } = make();
  shell.turnStarted('t1');
  await done();
  shell.edited('t1', path.join(DIR, 'src', 'Calc.js'), DIR); // con su herramienta de edición
  f.change('src/calc.js'); // la foto lo ve cambiado, claro
  shell.toolDone('t1', 'Bash'); // npm test: no ha cambiado nada
  await done();
  assert.deepEqual(files(), []);
  // Si en esa misma tanda una orden cambia otra cosa, eso sí.
  shell.edited('t1', 'web\\estilo.css', DIR);
  f.change('web/estilo.css', 'src/generado.js');
  shell.toolDone('t1', 'PowerShell');
  await done();
  assert.deepEqual(files(), [['src/generado.js']]);
  // Y una vez dentro de una foto, lo que una orden le haga después a ese archivo es de la orden.
  f.change('src/calc.js');
  shell.toolDone('t1', 'Bash');
  await done();
  assert.deepEqual(files().at(-1), ['src/calc.js']);
});

test('antes de otra orden, lo editado queda dentro de la foto: el formateador que viene después sí cuenta', async () => {
  const { f, shell, done, files } = make();
  shell.turnStarted('t1');
  await done();
  assert.equal(shell.beforeCommand('t1', 'Bash'), null); // nada pendiente: no se espera nada
  shell.edited('t1', 'src/a.js', DIR);
  assert.equal(shell.beforeCommand('t1', 'Read'), null); // solo antes de una orden de la terminal
  assert.equal(shell.beforeCommand('t1', null), null);
  f.change('src/a.js');
  const before = f.calls.length;
  const wait = shell.beforeCommand('t1', 'Bash');
  assert.equal(typeof wait.then, 'function');
  await wait;
  assert.equal(f.calls.length, before + 1);
  assert.deepEqual(files(), []); // era la edición de Claude
  f.change('src/a.js'); // …y ahora lo cambia la orden (prettier --write)
  shell.toolDone('t1', 'Bash');
  await done();
  assert.deepEqual(files(), [['src/a.js']]);
  assert.equal(shell.beforeCommand('t1', 'PowerShell'), null); // ya está al día
});

test('lo que edita mientras se hace una foto se recuerda hasta la siguiente', async () => {
  const { f, shell, done, files } = make();
  shell.turnStarted('t1');
  await done();
  f.hold = true;
  shell.toolDone('t1', 'Bash');
  await sleep(10); // la foto está a medias…
  shell.edited('t1', 'src/tarde.js', DIR); // …y puede no haberlo visto
  f.release();
  await done();
  f.change('src/tarde.js');
  shell.toolDone('t1', 'Bash');
  await done();
  assert.deepEqual(files(), []); // sigue siendo la edición de Claude
  f.change('src/tarde.js');
  shell.toolDone('t1', 'Bash');
  await done();
  assert.deepEqual(files(), [['src/tarde.js']]);
});

test('lo editado fuera de la carpeta, o lo que no se entiende, no cambia nada', async () => {
  const { f, shell, done, files } = make();
  shell.edited('sin-turno', 'a.js', DIR);
  shell.turnStarted('t1');
  await done();
  for (const bad of [null, undefined, '', 7, {}]) shell.edited('t1', bad, DIR);
  shell.edited('t1', path.resolve(DIR, '..', 'otro', 'a.js'), DIR);
  shell.edited('t1', 'a.js', path.resolve(DIR, '..', 'otro'));
  f.change('a.js', '..config.js');
  shell.edited('t1', '..config.js', DIR); // este sí es de la carpeta
  shell.toolDone('t1', 'Bash');
  await done();
  assert.deepEqual(files(), [['a.js']]);
});

// ── La foto, al día antes de decidir ──
test('si Claude se para nada más acabar la orden, el cambio cuenta antes de dar el turno por terminado', async () => {
  const { f, shell, done, files } = make({ wait: 60_000 }); // el momento de espera tras la orden no llega nunca
  shell.turnStarted('t1');
  await done();
  assert.equal(shell.beforeStop('t1'), null); // sin órdenes: nada que esperar
  f.change('src/iva.js');
  shell.toolDone('t1', 'Bash');
  const wait = shell.beforeStop('t1');
  assert.equal(typeof wait.then, 'function');
  await wait;
  assert.deepEqual(files(), [['src/iva.js']]);
  assert.equal(shell.beforeStop('t1'), null);
  assert.equal(shell.beforeStop('otra'), null);
  // Con la foto ya en marcha, también se espera a esa.
  f.hold = true;
  f.change('src/pvp.js');
  shell.toolDone('t1', 'Bash');
  const first = shell.beforeStop('t1');
  const second = shell.beforeStop('t1');
  assert.equal(typeof second.then, 'function');
  f.release();
  await Promise.all([first, second]);
  assert.deepEqual(files().at(-1), ['src/pvp.js']);
});

test('la primera orden espera a la foto de partida', async () => {
  const { f, shell, files } = make();
  f.hold = true;
  shell.turnStarted('t1');
  await sleep(10);
  const wait = shell.beforeCommand('t1', 'PowerShell');
  assert.equal(typeof wait.then, 'function');
  let ready = false;
  wait.then(() => { ready = true; });
  await sleep(20);
  assert.equal(ready, false); // sigue haciéndose
  f.release();
  await wait;
  assert.equal(f.calls.length, 1);
  assert.deepEqual(files(), []);
});

test('con fotos lentas no se acumula una por orden, y lo de un turno anterior no se cuenta', async () => {
  const { f, shell, done, files } = make();
  f.hold = true;
  shell.turnStarted('t1');
  await sleep(10); // la de partida, a medias
  for (let i = 0; i < 5; i += 1) { shell.toolDone('t1', 'Bash'); await sleep(8); } // cinco órdenes, cada una con su momento cumplido
  f.change('src/x.js');
  f.release();
  await done();
  assert.equal(f.calls.length, 2); // la de partida y una para las cinco
  assert.deepEqual(files(), [['src/x.js']]);

  // Una foto en marcha y otra pedida, y empieza otro turno: ninguna de las dos cuenta ya.
  f.hold = true;
  shell.toolDone('t1', 'Bash');
  await sleep(8);
  shell.toolDone('t1', 'Bash');
  await sleep(8);
  shell.turnStarted('t1');
  f.change('src/y.js');
  f.release();
  await done();
  assert.equal(f.calls.length, 4);
  assert.deepEqual(files(), [['src/x.js']]);
});

test('con cada cambio se dice si entre esas órdenes había unas pruebas, y sus líneas', async () => {
  const { f, shell, done, found } = make();
  shell.turnStarted('t1');
  await done();
  f.change({ rel: 'dist/app.js', add: 40, del: 38 });
  shell.toolDone('t1', 'Bash', { tests: true });
  shell.toolDone('t1', 'Bash');
  await done();
  assert.deepEqual(found, [{ files: ['dist/app.js'], diffs: [{ add: 40, del: 38 }], info: { tests: true } }]);
  f.change('src/a.js');
  shell.toolDone('t1', 'Bash');
  await done();
  assert.deepEqual(found[1].info, { tests: false }); // cada tanda, lo suyo
});

test('al cerrar la pestaña se suelta su foto', async () => {
  const { shell, done } = make();
  shell.turnStarted('t1');
  await done();
  assert.equal(shell.size(), 1);
  shell.forget('t1');
  assert.equal(shell.size(), 0);
  // También cuando la cierra la app (entonces no llega el aviso de que su proceso ha salido).
  const read = (rel) => fs.readFileSync(path.join(__dirname, '..', 'src', 'main', rel), 'utf8');
  const ipc = read('ipc.js');
  const kill = ipc.slice(ipc.indexOf("ipcMain.handle('pty:kill'"), ipc.indexOf("ipcMain.handle('debug:get'"));
  assert.match(kill, /if \(shellChanges\) shellChanges\.forget\(id\);/);
  const main = read('main.js');
  assert.match(main, /registerIpc\(\{[\s\S]{0,900}\bshellChanges,\s*\}\);/);
});

// ── Lo que se hace con cada cambio (main.js) ──
test('la app pone la foto al día antes de decidir y avisa con los archivos que cuentan', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'main.js'), 'utf8');
  assert.match(main, /hookServer\.prepare = \(tabId, eventName, event\) => \{\s+if \(eventName === 'Stop'\) return isClosing\(tabId\) \? null : shellChanges\.beforeStop\(tabId\);\s+if \(eventName === 'PreToolUse'\) return shellChanges\.beforeCommand\(tabId, event\.toolName\);/);
  // Solo una edición que ha salido bien, y la orden, con si llevaba pruebas.
  assert.match(main, /if \(event\.event === 'PostToolUse'\) \{[\s\S]{0,700}if \(EDIT_TOOLS\.has\(event\.toolName\)\) shellChanges\.edited\(tabId, event\.toolInput && event\.toolInput\.file, event\.cwd\);/);
  assert.match(main, /shellChanges\.toolDone\(tabId, event\.toolName, \{ tests: event\.testRuns\.length > 0 \}\);/);
  // A Codex, sin darlo por escrito por Claude; al recordatorio de pruebas, salvo con unas pruebas por medio; y al panel.
  const found = main.slice(main.indexOf('found: (tabId, files, diffs'), main.indexOf('powerStats = createPowerStats'));
  assert.match(found, /const mine = superpowers\.shellChanged\(tabId, files, diffs\);/);
  assert.match(found, /for \(const \{ file \} of mine\) \{[\s\S]*review\.toolUsed\(tabId, 'Edit', file, folder, \{ inferred: true \}\);[\s\S]*if \(!tests\) testcheck\.toolUsed\(tabId, 'Edit', \{ file \}, \{ cwd: folder \}\);[\s\S]*\}\s+[^\n]*\n\s+if \(narrator\) narrator\.shellChanged\(tabId, mine\);/);
  assert.doesNotMatch(found, /files\.slice\(0, 50\)/); // el tope, después de quitar lo que no cuenta
});

test('el tope de 50 archivos se cuenta después de quitar lo que no es código', () => {
  const tabs = new Tabs();
  const sp = createSuperpowers({ tabs });
  Object.assign(tabs.ensure('t1'), { superpowers: true, folder: DIR });
  sp.turnStarted('t1', 'Genera los datos');
  const data = Array.from({ length: 60 }, (_, i) => `datos/fila-${i}.json`);
  assert.deepEqual(sp.shellChanged('t1', [...data, 'src/cargar.js']).map((x) => x.file), ['src/cargar.js']);
  const many = Array.from({ length: 70 }, (_, i) => `src/m${i}.js`);
  assert.equal(sp.shellChanged('t1', many).length, 50);
});

test('los tipos de código son los mismos que en el resto de la app', () => {
  const tabs = new Tabs();
  const sp = createSuperpowers({ tabs });
  Object.assign(tabs.ensure('t1'), { superpowers: true, folder: DIR });
  for (const file of ['modulo.psm1', 'arranca.bat', 'instala.cmd', 'Calc.scala', 'analisis.ipynb', 'informe.r', 'guion.pl']) {
    sp.turnStarted('t1', 'Cambia el guion');
    assert.equal(sp.shellChanged('t1', [file]).length, 1, file);
    assert.equal(sp.willAsk('t1'), true, file); // tiene su pasada final…
    assert.match(sp.answer('t1').reason, /Pasa las pruebas que tenga el proyecto/, file); // …y pide pruebas
    assert.equal(sp.editedAfterPass('t1'), false);
    sp.toolUsed('t1', 'Edit', file, DIR); // y si lo vuelve a tocar tras la pasada, se le recuerdan
    assert.equal(sp.editedAfterPass('t1'), true, file);
  }
});

test('lo que cambia una orden cuenta para el recordatorio de pruebas, después de las que ya pasaron', async (t) => {
  const tabs = new Tabs();
  const dir = tempDir(t);
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }));
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'src', 'iva.js'), 'module.exports = 21;\n');
  tabs.ensure('t1').folder = dir;
  const tc = createTestReminder({ tabs });
  tc.turnStarted('t1', 'Ajusta el IVA');
  tc.toolUsed('t1', 'Edit', { file: path.join(dir, 'src', 'iva.js') }, { cwd: dir });
  tc.toolStarting('t1', 'Bash', 'u1');
  tc.toolUsed('t1', 'Bash', { command: 'npm test' }, { cwd: dir, toolUseId: 'u1', shell: { command: 'npm test', output: 'ℹ pass 3\nℹ fail 0' } });
  await tc.settled('t1');
  assert.equal(tc.willAsk('t1'), false); // probado
  // Un formateador lo cambia después: como lo avisa main.js (found), una edición más.
  tc.toolUsed('t1', 'Edit', { file: 'src/iva.js' }, { cwd: dir });
  await tc.settled('t1');
  assert.equal(tc.willAsk('t1'), true);
  assert.match((await tc.answer('t1')).reason, /prueba/i);
});

test('lo que se ve cambiado tras una orden se revisa, pero no se da por escrito por Claude', async (t) => {
  const dir = gitRepo(t);
  const secret = { ok: true, files: ['config.js'] };
  // Lo ha escrito Claude con su herramienta: se le pide que no deje la clave.
  const own = makeReview(t, { enabled: false, extraFor: () => true, checkSecrets: async () => secret });
  own.tabs.ensure('t1').folder = dir;
  own.review.turnStarted('t1', 'Configura el acceso');
  own.review.toolUsed('t1', 'Write', path.join(dir, 'config.js'));
  own.review.startEarly('t1');
  own.tabs.get('t1').superAsked = true;
  own.review.willReview('t1', { event: 'Stop', stopHookActive: true });
  assert.equal((await own.review.onStop('t1', { event: 'Stop', cwd: dir })).decision, 'block');

  // Solo se ha visto cambiado tras una orden (puede haberlo guardado otro a la vez): se intenta
  // revisar igual, pero a Claude no se le pide reescribir una clave que quizá no es suya.
  const seen = makeReview(t, { enabled: false, extraFor: () => true, checkSecrets: async () => secret });
  seen.tabs.ensure('t1').folder = dir;
  seen.review.turnStarted('t1', 'Pasa el formateador');
  seen.review.toolUsed('t1', 'Edit', 'config.js', dir, { inferred: true });
  assert.equal(seen.tabs.get('t1').edited, true); // cuenta como un cambio que revisar
  assert.equal(seen.review.startEarly('t1'), true);
  seen.tabs.get('t1').superAsked = true;
  seen.review.willReview('t1', { event: 'Stop', stopHookActive: true });
  const answer = await seen.review.onStop('t1', { event: 'Stop', cwd: dir });
  assert.ok(!answer || answer.decision !== 'block');
  assert.ok(!seen.logs.some((l) => /no deje escrita la clave/.test(l)));
});

// ── Lo que se le cuenta a Haiku ──
test('lo que cambia una orden consta entre los archivos cambiados de la tarea', async (t) => {
  const dir = tempDir(t);
  const tabs = new Map([['t1', { name: 'Prueba', folder: dir }]]);
  const deep = [];
  const ok = (text) => ({ code: 0, stdout: JSON.stringify({ type: 'result', is_error: false, result: text }) });
  const narrator = createNarrator({
    tabs, gather: 30, gap: 0, claimsDelay: 20, findClaude: () => 'claude.exe', workDir: () => dir, send: () => {},
    run: async (_cmd, input) => {
      if (/Lo que ClaudHome ha visto/.test(input)) { deep.push(input); return ok(JSON.stringify({ sin_respaldo: [] })); }
      return ok(JSON.stringify({ lineas: [{ tipo: 'otro', texto: 'Sigo' }] }));
    },
  });
  t.after(() => narrator.stop());
  const ev = (event, extra = {}) => narrator.event('t1', { event, cwd: dir, ...extra, narr: { input: {}, ...(extra.narr || {}) } });
  narrator.shellChanged('t1', [{ file: 'antes.js', diff: null }]); // sin tarea en marcha: nada
  ev('UserPromptSubmit', { request: 'Renombra la función con sed' });
  ev('PostToolUse', { toolName: 'Bash', toolUseId: 'a1', toolInput: { command: "sed -i 's/viejo/nuevo/' src/calc.js" } });
  narrator.shellChanged('t1', [{ file: 'src/calc.js', diff: { add: 3, del: 3 } }, { file: 'src/sin-datos.js', diff: null }, null, { file: 5 }]);
  narrator.shellChanged('t1', [{ file: 'src/calc.js', diff: { add: 1, del: 0 } }]); // otra orden, el mismo archivo: se suma
  for (const bad of [null, 'texto', undefined]) narrator.shellChanged('t1', bad);
  narrator.shellChanged('sin-pestaña', [{ file: 'a.js', diff: null }]);
  // Y las herramientas que no son órdenes, con las veces que acabaron con error.
  ev('PostToolUseFailure', { toolName: 'mcp__navegador__abrir', toolUseId: 'b1', toolInput: { summary: 'localhost' }, narr: { error: 'timeout' } });
  ev('PostToolUse', { toolName: 'mcp__lector__mirar', toolUseId: 'b2', toolInput: { summary: 'x' } });
  ev('PostToolUseFailure', { toolName: 'mcp__lector__mirar', toolUseId: 'b3', toolInput: { summary: 'x' }, narr: { error: 'no' } });
  ev('PostToolUse', { toolName: 'mcp__lector__mirar', toolUseId: 'b4', toolInput: { summary: 'x' } });
  ev('Stop', { superPass: { tests: 'none', captures: 'skip', captured: 0, lacking: [], visual: [], codex: false, seconds: 3 }, narr: { last: 'He renombrado la función en src/calc.js y lo he abierto en el navegador.' } });
  await waitFor(() => deep.length === 1);
  assert.match(deep[0], /Archivos cambiados: src\/calc\.js \(\+4 −3, por una orden de la terminal\), src\/sin-datos\.js \(\+0 −0, por una orden de la terminal\)\./);
  assert.match(deep[0], /Otras herramientas usadas: mcp__navegador__abrir \(terminó con error\), mcp__lector__mirar ×3 \(1 con error\)\./);
  // En la tarjeta «Hecho» de la tarea también salen.
  const task = narrator.get('t1').tasks.at(-1);
  assert.deepEqual(task.files.map((x) => x.name), ['src/calc.js', 'src/sin-datos.js']);
});

test('una orden con la marca de una clave privada no borra lo demás de lo que se le manda a Haiku', () => {
  // (La marca y el cuerpo, de mentira y montados aquí: así no queda nada con pinta de clave escrito en el archivo.)
  const mark = (kind) => ['-----BEGIN', `${kind}PRIVATE KEY-----`].join(' ');
  const body = 'Zm9v'.repeat(13);
  for (const command of [`grep -rn "${mark('')}" src`, `echo ${mark('RSA ')} ${body}`]) {
    const prompt = deepPrompt('He buscado claves y he pasado las pruebas.', {
      verdict: 'ok', files: [{ name: 'src/a.js', add: 1, del: 1 }], captures: 0, images: 0,
      commands: [{ command, failed: false }, { command: 'npm test', failed: false }], tools: [['mcp__navegador__abrir', 1, 0]],
    });
    assert.match(prompt, /`npm test`/, command); // la orden siguiente sigue ahí…
    assert.match(prompt, /Otras herramientas usadas: mcp__navegador__abrir\./, command);
    assert.match(prompt, /Responde solo con este JSON: \{"sin_respaldo"/, command); // …y cómo tiene que responder
    assert.ok(!prompt.includes(body)); // la clave sigue tapada
  }
  // Y cada trozo sigue yendo tapado: la respuesta, un nombre de archivo, una orden.
  const token = `Bearer ${'abcdefghijklmnopqrstuvwxyz'}123456`;
  const prompt = deepPrompt(`Hecho con Authorization: ${token}.`, {
    verdict: 'ok', files: [{ name: `notas ${token}.txt`, add: 1, del: 0 }],
    commands: [{ command: `curl -H "Authorization: ${token}" https://ejemplo.test`, failed: false }], tools: [['mcp__x__y', 1, 0]],
  });
  assert.doesNotMatch(prompt, /abcdefghijklmnopqrstuvwxyz123456/);
  assert.equal(prompt.match(/Bearer \*{4}/g).length, 3);
});

test('si la lista de herramientas va recortada, se dice', () => {
  const tools = Array.from({ length: 18 }, (_, i) => [`mcp__s__t${i}`, 1, 0]);
  const cut = deepPrompt('x', { tools });
  assert.match(cut, /mcp__s__t14 y 3 más \(la lista no está completa: no deduzcas que una herramienta no nombrada no se usó\)\./);
  assert.doesNotMatch(cut, /mcp__s__t15/);
  const whole = deepPrompt('x', { tools: tools.slice(0, 15) });
  assert.doesNotMatch(whole, /la lista no está completa/);
  // Todas con error, una sola con error, y los datos de antes (sin la cuenta de errores).
  const mixed = deepPrompt('x', { tools: [['a', 2, 2], ['b', 1, 1], ['c', 4, 1], ['d', 3], ['e', 1, 0]] });
  assert.match(mixed, /Otras herramientas usadas: a ×2 \(todas con error\), b \(terminó con error\), c ×4 \(1 con error\), d ×3, e\./);
  assert.match(deepPrompt('x', {}), /Si la única que puede haberla hecho terminó con error, no la respalda\./);
});
