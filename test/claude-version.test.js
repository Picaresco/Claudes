// La versión de Claude Code (src/main/claude-version.js) y el hook Interrupt, que solo se pide a las
// versiones que lo conocen: en las anteriores, un evento desconocido bloquea el arranque de la sesión.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { INTERRUPT_HOOK, parseVersion, atLeast, claudeVersion } = require('../src/main/claude-version');
const { HookServer } = require('../src/main/hooks');
const { tempDir } = require('./helpers');

test('la versión: se lee de «claude --version» y se compara por partes', async () => {
  assert.deepEqual(parseVersion('2.1.337 (Claude Code)'), [2, 1, 337]);
  assert.equal(parseVersion('no es una versión'), null);
  assert.equal(atLeast([2, 1, 335], INTERRUPT_HOOK), true);
  assert.equal(atLeast([2, 1, 337], INTERRUPT_HOOK), true);
  assert.equal(atLeast([2, 2, 0], INTERRUPT_HOOK), true);
  assert.equal(atLeast([2, 1, 334], INTERRUPT_HOOK), false);
  assert.equal(atLeast([2, 0, 999], INTERRUPT_HOOK), false);
  assert.equal(atLeast(null, INTERRUPT_HOOK), false);
  let seen = null;
  const run = (exe, args, opts) => { seen = opts; return { stdout: '2.1.336 (Claude Code)\n' }; };
  assert.deepEqual(await claudeVersion('claude.exe', {}, { cwd: 'C:/datos', run }), [2, 1, 336]);
  assert.equal(seen.cwd, 'C:/datos', 'se lanza desde la carpeta que se le da, nunca la de un proyecto');
  assert.equal(await claudeVersion('claude.exe', {}, { run: () => ({ stdout: '' }) }), null);
  assert.equal(await claudeVersion(null), null);
});

test('las pestañas piden el hook Interrupt solo si la versión lo conoce', async (t) => {
  const server = new HookServer(path.join(tempDir(t), 'hooks'), () => {});
  await server.start();
  t.after(() => server.stop());
  const hooksOf = () => JSON.parse(fs.readFileSync(server.settingsFile('t1', {}), 'utf8')).hooks;
  assert.equal(hooksOf().Interrupt, undefined, 'mientras no se sabe la versión, sin él');
  server.interruptHook = true;
  assert.match(hooksOf().Interrupt[0].hooks[0].url, /\/t1\/Interrupt$/);
});

test('el aviso Interrupt llega a la app con quién lo ha parado y por qué', async (t) => {
  const events = [];
  const server = new HookServer(path.join(tempDir(t), 'hooks'), (tabId, event) => events.push(event));
  await server.start();
  t.after(() => server.stop());
  server.interruptHook = true;
  const url = JSON.parse(fs.readFileSync(server.settingsFile('t1', {}), 'utf8')).hooks.Interrupt[0].hooks[0].url;
  // Como llegó en la prueba real (2.1.337, al rechazar un permiso con Esc).
  await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ hook_event_name: 'Interrupt', source: 'user', reason: 'permission_denied', via: 'terminal', session_id: 's1' }) });
  assert.equal(events.length, 1);
  assert.deepEqual([events[0].event, events[0].source, events[0].reason], ['Interrupt', 'user', 'permission_denied']);
});
