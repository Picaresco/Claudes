// «Agentes de seguridad» (pedido el 2026-12-16): un interruptor en la rueda de opciones enciende o apaga
// el escudo (DeepSeek y GLM por OpenRouter), y al encenderlo se pide el token de OpenRouter.
// El token se guarda cifrado con safeStorage (DPAPI en Windows) en la carpeta de datos de la app, nunca
// en state.json ni en claro, y nunca vuelve a la interfaz. Lo aconsejaron Codex, DeepSeek y GLM.
// src/main/guard-key.js, src/main/guard-ipc.js, guard.js, review.js, codex.js (reviewEnv) y la rueda.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createGuardKey, validKey } = require('../src/main/guard-key');
const { createGuardIpc } = require('../src/main/guard-ipc');
const { createGuard } = require('../src/main/guard');
const { reviewEnv } = require('../src/main/codex');
const { makeReview } = require('./revision-helpers');
const { tempDir } = require('./helpers');

// Un token con la forma de los de OpenRouter, armado aquí: no es de verdad.
const TOKEN = ['sk', 'or', 'v1', 'a1b2c3d4'.repeat(8)].join('-');
const OTHER = ['sk', 'or', 'v1', 'f0e1d2c3'.repeat(8)].join('-');

// Un safeStorage de mentira: «cifra» dándole la vuelta y añadiendo una marca, para ver que en el
// disco no queda el token tal cual. Solo con la forma asíncrona (la de antes está obsoleta desde
// Electron 45): si el código usara la otra, fallaría. rotated: Windows ha cambiado la clave y pide
// volver a cifrar (shouldReEncrypt); lo cifrado con la clave nueva lleva otra marca.
function fakeSafeStorage({ available = true, rotated = false } = {}) {
  const mark = rotated ? 'CIFRADO2:' : 'CIFRADO:';
  return {
    isAsyncEncryptionAvailable: async () => available,
    encryptStringAsync: async (s) => Buffer.from(`${mark}${[...s].reverse().join('')}`, 'utf8'),
    decryptStringAsync: async (b) => {
      const t = b.toString('utf8');
      const m = ['CIFRADO2:', 'CIFRADO:'].find((x) => t.startsWith(x));
      if (!m) throw new Error('no se puede descifrar');
      return { result: [...t.slice(m.length)].reverse().join(''), shouldReEncrypt: rotated && m !== mark };
    },
  };
}


// Espera a que se cumpla algo, con límite: si no llega, la prueba falla diciendo qué ha visto.
async function waitFor(cond, why, ms = 5000) {
  const until = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > until) throw new Error(`no ha llegado a tiempo: ${why()}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

// ── El formato del token ─────────────────────────────────────────────
test('solo se acepta algo con forma de token de OpenRouter, sin espacios, saltos ni nulos', () => {
  assert.equal(validKey(TOKEN), true);
  assert.equal(validKey(`  ${TOKEN}  `), true); // los espacios de los lados se quitan al pegar
  for (const bad of ['', 'hola', 'sk-abc', `${TOKEN}\nOTRA=1`, `${TOKEN} x`, `${TOKEN}#`, `${TOKEN}\0`, `sk-or-${'a'.repeat(300)}`, null, 42]) {
    assert.equal(validKey(bad), false, JSON.stringify(bad));
  }
});

// ── Dónde se guarda ──────────────────────────────────────────────────
test('el token se guarda cifrado en la carpeta de datos: en el disco no está tal cual', async (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, 'openrouter.key');
  const keys = createGuardKey({ safeStorage: fakeSafeStorage(), file, legacyFile: path.join(dir, 'no-hay.env') });
  await keys.ready();
  assert.equal(keys.has(), false);
  assert.equal(keys.get(), null);
  await keys.set(TOKEN);
  assert.equal(keys.has(), true);
  assert.equal(keys.get(), TOKEN);
  assert.ok(!fs.readFileSync(file).toString('utf8').includes(TOKEN), 'el token no puede quedar en claro');
  // Otro arranque lo lee del disco (se descifra una vez, al arrancar).
  const again = createGuardKey({ safeStorage: fakeSafeStorage(), file });
  assert.equal(await again.ready(), TOKEN);
  assert.equal(again.get(), TOKEN);
  // Cambiarlo y quitarlo.
  await keys.set(OTHER);
  assert.equal(keys.get(), OTHER);
  keys.clear();
  assert.equal(keys.has(), false);
  assert.equal(fs.existsSync(file), false);
});

test('si Windows ha cambiado su clave, el token se vuelve a cifrar con la nueva', async (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, 'openrouter.key');
  await createGuardKey({ safeStorage: fakeSafeStorage(), file }).set(TOKEN);
  assert.ok(fs.readFileSync(file, 'utf8').startsWith('CIFRADO:'));
  const keys = createGuardKey({ safeStorage: fakeSafeStorage({ rotated: true }), file });
  assert.equal(await keys.ready(), TOKEN);
  assert.ok(fs.readFileSync(file, 'utf8').startsWith('CIFRADO2:'), 'cifrado otra vez con la clave nueva');
  assert.ok(!fs.readFileSync(file, 'utf8').includes(TOKEN));
  // Si se quita mientras se vuelve a cifrar, no reaparece en el disco.
  await createGuardKey({ safeStorage: fakeSafeStorage(), file }).set(TOKEN);
  let sealed;
  const rotated = fakeSafeStorage({ rotated: true });
  const slow = { ...rotated, encryptStringAsync: (s) => new Promise((resolve) => { sealed = () => resolve(rotated.encryptStringAsync(s)); }) };
  const keys2 = createGuardKey({ safeStorage: slow, file });
  const loading = keys2.ready();
  await waitFor(() => sealed, () => 'no ha empezado a cifrar otra vez');
  keys2.clear();
  sealed();
  await loading;
  assert.equal(fs.existsSync(file), false, 'el token quitado no vuelve al disco');
});

test('quitar o cambiar el token mientras aún se descifra el de antes no lo hace volver', async (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, 'openrouter.key');
  await createGuardKey({ safeStorage: fakeSafeStorage(), file }).set(TOKEN);
  // Un descifrado que tarda: se quita el token antes de que acabe.
  let go;
  const slow = { ...fakeSafeStorage(), decryptStringAsync: (b) => new Promise((resolve) => { go = () => resolve(fakeSafeStorage().decryptStringAsync(b)); }) };
  const keys = createGuardKey({ safeStorage: slow, file });
  const loading = keys.ready();
  await waitFor(() => go, () => 'no ha empezado a descifrar');
  keys.clear();
  go();
  await loading;
  assert.equal(keys.get(), null, 'el token quitado no vuelve');
  assert.equal(fs.existsSync(file), false);
  // Y si se quita mientras se cifra uno nuevo, tampoco se guarda ese.
  let sealed;
  const slowSeal = { ...fakeSafeStorage(), encryptStringAsync: (s) => new Promise((resolve) => { sealed = () => resolve(fakeSafeStorage().encryptStringAsync(s)); }) };
  const other = createGuardKey({ safeStorage: slowSeal, file });
  await other.ready();
  const saving = other.set(OTHER);
  await waitFor(() => sealed, () => 'no ha empezado a cifrar');
  other.clear();
  sealed();
  assert.equal(await saving, false, 'dice que no se ha guardado');
  assert.equal(other.get(), null);
  assert.equal(fs.existsSync(file), false);
  // Quitado justo después de pedir guardarlo, antes de que empiece a cifrar (lo vio Codex).
  const quick = createGuardKey({ safeStorage: fakeSafeStorage(), file });
  const p = quick.set(TOKEN);
  quick.clear();
  assert.equal(await p, false);
  assert.equal(quick.get(), null);
  assert.equal(fs.existsSync(file), false);
  assert.equal(await quick.set(OTHER), true);
});

test('si se quita el token mientras se guarda, la rueda no dice que se ha guardado ni enciende nada', async (t) => {
  const dir = tempDir(t);
  let sealed;
  const slow = { ...fakeSafeStorage(), encryptStringAsync: (s) => new Promise((resolve) => { sealed = () => resolve(fakeSafeStorage().encryptStringAsync(s)); }) };
  const keys = createGuardKey({ safeStorage: slow, file: path.join(dir, 'k'), legacyFile: path.join(dir, 'no.env') });
  const saved = {};
  const ipc = fakeIpc();
  const trusted = { frame: { url: 'file:///app/index.html' } };
  createGuardIpc({ ipcMain: ipc, keys, store: { get: (k, d) => (k in saved ? saved[k] : d), set: (k, v) => { saved[k] = v; }, flush: () => {} }, isTrusted: (e) => e.sender === trusted, envKey: () => OTHER });
  const saving = ipc.call('guard:setKey', trusted, TOKEN);
  await waitFor(() => sealed, () => 'no ha empezado a cifrar');
  await ipc.call('guard:clearKey', trusted);
  sealed();
  const res = await saving;
  assert.equal(res.ok, false);
  assert.equal(saved.guardEnabled, false, 'el escudo sigue apagado, aunque haya clave en la variable');
  assert.equal(keys.has(), false);
});

test('sin cifrado disponible no se guarda nada (y el escudo no se enciende)', async (t) => {
  const dir = tempDir(t);
  const keys = createGuardKey({ safeStorage: fakeSafeStorage({ available: false }), file: path.join(dir, 'k') });
  await keys.ready();
  assert.equal(keys.canStore(), false);
  await assert.rejects(() => keys.set(TOKEN), /cifrar/);
  assert.equal(fs.existsSync(path.join(dir, 'k')), false);
  await assert.rejects(() => createGuardKey({ safeStorage: fakeSafeStorage(), file: path.join(dir, 'k2') }).set('basura'), /no tiene la forma/);
});

test('al arrancar, un enlace puesto en el sitio del token no se lee', async (t) => {
  const dir = tempDir(t);
  const real = path.join(dir, 'de-verdad.key');
  await createGuardKey({ safeStorage: fakeSafeStorage(), file: real }).set(TOKEN);
  const file = path.join(dir, 'openrouter.key');
  try { fs.symlinkSync(real, file, 'file'); } catch { t.skip('este equipo no deja crear enlaces'); return; }
  assert.equal(await createGuardKey({ safeStorage: fakeSafeStorage(), file }).ready(), null);
});

test('guardar no sigue un enlace puesto en su sitio: lo sustituye', async (t) => {
  const dir = tempDir(t);
  const target = path.join(dir, 'otro-sitio.txt');
  fs.writeFileSync(target, 'no tocar');
  const file = path.join(dir, 'openrouter.key');
  try { fs.symlinkSync(target, file, 'file'); } catch { t.skip('este equipo no deja crear enlaces'); return; }
  await createGuardKey({ safeStorage: fakeSafeStorage(), file }).set(TOKEN);
  assert.equal(fs.readFileSync(target, 'utf8'), 'no tocar');
  assert.equal(fs.lstatSync(file).isSymbolicLink(), false);
});

test('la clave que ya había en .openrouter\\clave.env se puede importar, y la copia en claro borrar', async (t) => {
  const dir = tempDir(t);
  const legacyFile = path.join(dir, 'clave.env');
  const keys = createGuardKey({ safeStorage: fakeSafeStorage(), file: path.join(dir, 'k'), legacyFile });
  assert.equal(keys.legacy(), null);
  fs.writeFileSync(legacyFile, `# comentario\nOPENROUTER_API_KEY=${TOKEN}\n`);
  assert.equal(keys.legacy(), TOKEN);
  await keys.set(keys.legacy());
  assert.equal(keys.get(), TOKEN);
  keys.removeLegacy();
  assert.equal(fs.existsSync(legacyFile), false);
  assert.equal(keys.legacy(), null);
});

// ── El interruptor y lo que ve la interfaz ───────────────────────────
function fakeIpc() {
  const handlers = new Map();
  return { handle: (name, fn) => handlers.set(name, fn), call: (name, sender, ...args) => handlers.get(name)({ sender, senderFrame: sender && sender.frame }, ...args), handlers };
}
function ipcFixture(t, { legacy = false, available = true } = {}) {
  const dir = tempDir(t);
  const legacyFile = path.join(dir, 'clave.env');
  if (legacy) fs.writeFileSync(legacyFile, `OPENROUTER_API_KEY=${TOKEN}\n`);
  const keys = createGuardKey({ safeStorage: fakeSafeStorage({ available }), file: path.join(dir, 'k'), legacyFile });
  const saved = {};
  const flushed = [];
  let flushFails = false;
  const store = { get: (k, f) => (k in saved ? saved[k] : f), set: (k, v) => { saved[k] = v; }, flush: () => { flushed.push(1); return !flushFails; } };
  const logs = [];
  const stopped = [];
  const ipc = fakeIpc();
  const trusted = { frame: { url: 'file:///app/index.html' } };
  createGuardIpc({ ipcMain: ipc, keys, store, isTrusted: (e) => e.sender === trusted, onOff: () => stopped.push(1), log: (s) => logs.push(s) });
  return { ipc, keys, saved, logs, stopped, trusted, legacyFile, flushed, failFlush: (v) => { flushFails = v; } };
}

test('la rueda no dice nada del token hasta haberlo leído: ni que no hay ni que no se puede cifrar', async (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, 'k');
  await createGuardKey({ safeStorage: fakeSafeStorage(), file }).set(TOKEN);
  let go;
  const slow = { ...fakeSafeStorage(), isAsyncEncryptionAvailable: () => new Promise((resolve) => { go = () => resolve(true); }) };
  const keys = createGuardKey({ safeStorage: slow, file, legacyFile: path.join(dir, 'no.env') });
  const saved = { guardEnabled: true };
  const ipc = fakeIpc();
  const trusted = { frame: { url: 'file:///app/index.html' } };
  createGuardIpc({ ipcMain: ipc, keys, store: { get: (k, d) => (k in saved ? saved[k] : d), set: (k, v) => { saved[k] = v; }, flush: () => {} }, isTrusted: (e) => e.sender === trusted });
  const asked = ipc.call('guard:get', trusted);
  await waitFor(() => go, () => 'no ha empezado a mirar el cifrado');
  go();
  assert.deepEqual(await asked, { enabled: true, hasKey: true, stored: true, legacy: false, legacySame: false, canStore: true });
});

test('apagado de serie; lo que ve la interfaz nunca lleva el token', async (t) => {
  const f = ipcFixture(t);
  assert.deepEqual(await f.ipc.call('guard:get', f.trusted), { enabled: false, hasKey: false, stored: false, legacy: false, legacySame: false, canStore: true });
  await f.ipc.call('guard:setKey', f.trusted, TOKEN);
  const info = await f.ipc.call('guard:get', f.trusted);
  assert.deepEqual(info, { enabled: true, hasKey: true, stored: true, legacy: false, legacySame: false, canStore: true });
  assert.ok(!JSON.stringify(info).includes(TOKEN));
  assert.ok(!f.logs.join('\n').includes(TOKEN), 'el token no puede ir al registro');
  assert.ok(!JSON.stringify(f.saved).includes(TOKEN), 'el token no puede ir a state.json');
  assert.equal(f.saved.guardEnabled, true);
});

test('encender sin token no lo enciende: pide el token; apagar corta lo que esté en marcha', async (t) => {
  const f = ipcFixture(t);
  const on = await f.ipc.call('guard:set', f.trusted, true);
  assert.equal(on.enabled, false);
  assert.equal(on.needsKey, true);
  await f.ipc.call('guard:setKey', f.trusted, TOKEN);
  const off = await f.ipc.call('guard:set', f.trusted, false);
  assert.equal(off.enabled, false);
  assert.equal(off.hasKey, true); // el token se queda guardado para la próxima vez
  assert.equal(f.stopped.length, 1);
  assert.equal((await f.ipc.call('guard:set', f.trusted, true)).enabled, true);
});

test('el token solo se acepta de la ventana de ClaudHome y con su forma', async (t) => {
  const f = ipcFixture(t);
  const stranger = { frame: { url: 'https://ejemplo.invalid/' } };
  await assert.rejects(async () => f.ipc.call('guard:setKey', stranger, TOKEN), /no permitido/);
  await assert.rejects(async () => f.ipc.call('guard:set', stranger, true), /no permitido/);
  assert.equal(f.keys.has(), false);
  const bad = await f.ipc.call('guard:setKey', f.trusted, 'no-es-un-token');
  assert.equal(bad.ok, false);
  assert.match(bad.error, /sk-or-/);
  assert.equal(f.keys.has(), false);
});

test('la clave antigua en claro: se avisa, se importa cifrada y se puede borrar la copia', async (t) => {
  const f = ipcFixture(t, { legacy: true });
  assert.equal((await f.ipc.call('guard:get', f.trusted)).legacy, true);
  const imported = await f.ipc.call('guard:importLegacy', f.trusted);
  assert.equal(imported.hasKey, true);
  assert.equal(imported.enabled, true);
  assert.equal(imported.legacy, true); // la copia en claro sigue ahí hasta que se borre
  const cleaned = await f.ipc.call('guard:removeLegacy', f.trusted);
  assert.equal(cleaned.legacy, false);
  assert.equal(fs.existsSync(f.legacyFile), false);
  assert.equal(f.keys.get(), TOKEN);
});

test('quitar el token lo borra y apaga el escudo', async (t) => {
  const f = ipcFixture(t);
  await f.ipc.call('guard:setKey', f.trusted, TOKEN);
  const cleared = await f.ipc.call('guard:clearKey', f.trusted);
  assert.deepEqual([cleared.enabled, cleared.hasKey], [false, false]);
  assert.equal(f.stopped.length, 1);
});

// ── Lo que vio la revisión final de Codex (2026-12-16) ───────────────
test('con la clave en la variable de entorno, el interruptor también se enciende y dice la verdad', async (t) => {
  const dir = tempDir(t);
  const keys = createGuardKey({ safeStorage: fakeSafeStorage(), file: path.join(dir, 'k'), legacyFile: path.join(dir, 'no.env') });
  const saved = {};
  const store = { get: (k, f) => (k in saved ? saved[k] : f), set: (k, v) => { saved[k] = v; }, flush: () => {} };
  const ipc = fakeIpc();
  const trusted = { frame: { url: 'file:///app/index.html' } };
  createGuardIpc({ ipcMain: ipc, keys, store, isTrusted: (e) => e.sender === trusted, envKey: () => TOKEN });
  const on = await ipc.call('guard:set', trusted, true);
  assert.deepEqual([on.enabled, on.hasKey, on.stored, Boolean(on.needsKey)], [true, true, false, false]);
});

test('cambiar el token no cambia el interruptor: apagado, sigue apagado', async (t) => {
  const f = ipcFixture(t);
  await f.ipc.call('guard:setKey', f.trusted, TOKEN); // la primera vez enciende
  await f.ipc.call('guard:set', f.trusted, false);
  const changed = await f.ipc.call('guard:setKey', f.trusted, OTHER);
  assert.equal(changed.ok, true);
  assert.equal(changed.enabled, false);
  assert.equal(f.keys.get(), OTHER);
});

test('el apagado se guarda al momento, sin esperar', async (t) => {
  const f = ipcFixture(t);
  await f.ipc.call('guard:setKey', f.trusted, TOKEN);
  f.flushed.length = 0;
  await f.ipc.call('guard:set', f.trusted, false);
  assert.ok(f.flushed.length >= 1);
});

test('si no se puede borrar, se dice: ni el token ni la copia antigua se dan por borrados', async (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, 'k');
  const legacyFile = path.join(dir, 'clave.env');
  const keys = createGuardKey({ safeStorage: fakeSafeStorage(), file, legacyFile });
  await keys.set(TOKEN);
  fs.writeFileSync(legacyFile, `OPENROUTER_API_KEY=${TOKEN}\n`);
  const realUnlink = fs.unlinkSync;
  t.after(() => { fs.unlinkSync = realUnlink; });
  fs.unlinkSync = () => { throw Object.assign(new Error('el archivo está en uso'), { code: 'EBUSY' }); };
  assert.throws(() => keys.clear(), /en uso/);
  assert.equal(keys.get(), null, 'aunque siga en el disco, esta sesión ya no lo usa');
  assert.throws(() => keys.removeLegacy(), /en uso/);
  fs.unlinkSync = realUnlink;
  // Lo que ya no está no es un error.
  keys.clear();
  keys.clear();
});

test('si al quitarlo falla el borrado, la rueda lo dice y los agentes quedan apagados', async (t) => {
  const f = ipcFixture(t);
  await f.ipc.call('guard:setKey', f.trusted, TOKEN);
  const realUnlink = fs.unlinkSync;
  t.after(() => { fs.unlinkSync = realUnlink; });
  fs.unlinkSync = () => { throw Object.assign(new Error('en uso'), { code: 'EBUSY' }); };
  const res = await f.ipc.call('guard:clearKey', f.trusted);
  fs.unlinkSync = realUnlink;
  assert.equal(res.ok, false);
  assert.match(res.error, /en uso/);
  assert.equal(res.enabled, false);
});

test('apagar el escudo durante la revisión final no pierde lo que Codex sí había encontrado', async (t) => {
  const { SAMPLE, gitRepo } = require('./revision-helpers');
  let on = true;
  let calls = 0;
  const fetch = (url, init) => new Promise((resolve, reject) => { calls += 1; init.signal.addEventListener('abort', () => reject(Object.assign(new Error('abortado'), { name: 'AbortError' }))); });
  const guard = createGuard({ fetch, key: () => TOKEN, enabled: () => on });
  const dir = gitRepo(t);
  const partial = () => ({ ok: true, code: 0, text: `${SAMPLE}\nI cannot help identify further security vulnerabilities beyond these.`, log: '', seconds: 8, aborted: false });
  const f = makeReview(t, { guard, reviewChanges: partial, checkSecrets: async () => ({ ok: true, files: [], lines: 2, paths: ['a.js'], text: 'diff --git a/a.js b/a.js\n+const a = 2;\n' }) });
  f.tabs.ensure('t1').folder = dir;
  f.review.turnStarted('t1', 'Cambia a');
  f.review.toolUsed('t1', 'Edit', 'a.js', dir);
  f.review.willReview('t1', { event: 'Stop' });
  const pending = f.review.onStop('t1', { event: 'Stop' });
  await waitFor(() => calls >= 2, () => `solo han empezado ${calls} consultas`);
  on = false;
  f.review.stopGuard();
  const answer = await pending;
  assert.equal(answer.decision, 'block');
  assert.match(answer.reason, /Await transcript reads/);
});

// ── La segunda revisión de Codex (al terminar el turno, 2026-12-16) ──
test('solo se ofrece borrar la copia antigua si es el mismo token que se ha guardado', async (t) => {
  const f = ipcFixture(t, { legacy: true }); // clave.env lleva TOKEN
  const saved = await f.ipc.call('guard:setKey', f.trusted, OTHER); // y se guarda otro
  assert.equal(saved.legacySame, false);
  const refused = await f.ipc.call('guard:removeLegacy', f.trusted);
  assert.equal(refused.ok, false);
  assert.equal(fs.existsSync(f.legacyFile), true, 'el token distinto no se borra');
  const imported = await f.ipc.call('guard:importLegacy', f.trusted);
  assert.equal(imported.legacySame, true);
  assert.equal((await f.ipc.call('guard:removeLegacy', f.trusted)).ok, true);
  assert.equal(fs.existsSync(f.legacyFile), false);
});

test('si el apagado no se ha podido guardar en disco, se dice', async (t) => {
  const f = ipcFixture(t);
  await f.ipc.call('guard:setKey', f.trusted, TOKEN);
  f.failFlush(true);
  const off = await f.ipc.call('guard:set', f.trusted, false);
  assert.equal(off.enabled, false);
  assert.equal(off.saveError, true);
  assert.equal(f.stopped.length, 1, 'lo de ahora se corta igual');
  f.failFlush(false);
  assert.equal((await f.ipc.call('guard:set', f.trusted, false)).saveError, undefined);
});

test('la copia antigua: un enlace no se lee como token, y un error de permiso no se da por borrado', async (t) => {
  const dir = tempDir(t);
  const legacyFile = path.join(dir, 'clave.env');
  const keys = createGuardKey({ safeStorage: fakeSafeStorage(), file: path.join(dir, 'k'), legacyFile });
  fs.writeFileSync(legacyFile, `OPENROUTER_API_KEY=${TOKEN}\n`);
  const realLstat = fs.lstatSync;
  t.after(() => { fs.lstatSync = realLstat; });
  fs.lstatSync = () => { throw Object.assign(new Error('acceso denegado'), { code: 'EPERM' }); };
  assert.throws(() => keys.removeLegacy(), /acceso denegado/);
  fs.lstatSync = realLstat;
  const target = path.join(dir, 'de-verdad.env');
  fs.writeFileSync(target, `OPENROUTER_API_KEY=${TOKEN}\n`);
  fs.rmSync(legacyFile);
  try { fs.symlinkSync(target, legacyFile, 'file'); } catch { return; } // sin permiso para enlaces, lo de arriba basta
  assert.equal(keys.legacy(), null);
  assert.throws(() => keys.removeLegacy(), /no es un archivo/);
});

test('apagar el escudo cuando el usuario ya ha seguido no le devuelve a Claude la revisión del turno anterior', async (t) => {
  const { SAMPLE, gitRepo } = require('./revision-helpers');
  let calls = 0;
  const fetch = (url, init) => new Promise((resolve, reject) => { calls += 1; init.signal.addEventListener('abort', () => reject(Object.assign(new Error('abortado'), { name: 'AbortError' }))); });
  let on = true;
  const guard = createGuard({ fetch, key: () => TOKEN, enabled: () => on });
  const dir = gitRepo(t);
  const partial = () => ({ ok: true, code: 0, text: `${SAMPLE}\nI cannot help identify further security vulnerabilities beyond these.`, log: '', seconds: 8, aborted: false });
  const f = makeReview(t, { guard, reviewChanges: partial, checkSecrets: async () => ({ ok: true, files: [], lines: 2, paths: ['a.js'], text: 'diff --git a/a.js b/a.js\n+const a = 2;\n' }) });
  f.tabs.ensure('t1').folder = dir;
  f.review.turnStarted('t1', 'Cambia a');
  f.review.toolUsed('t1', 'Edit', 'a.js', dir);
  f.review.willReview('t1', { event: 'Stop' });
  const pending = f.review.onStop('t1', { event: 'Stop' });
  await waitFor(() => calls >= 2, () => `solo han empezado ${calls} consultas`);
  f.review.turnStarted('t1', 'Otra cosa'); // el usuario sigue
  on = false;
  f.review.stopGuard();
  assert.equal(await pending, null);
  assert.ok(!f.sent.some(([ch, , r]) => ch === 'review:result' && r.state === 'found'));
});

// ── El escudo obedece al interruptor ─────────────────────────────────
test('el escudo solo está disponible con el interruptor encendido y un token', () => {
  let on = false;
  const g = createGuard({ fetch: async () => ({}), key: () => TOKEN, enabled: () => on });
  assert.equal(g.available(), false);
  on = true;
  assert.equal(g.available(), true);
  assert.equal(createGuard({ fetch: async () => ({}), key: () => null, enabled: () => true }).available(), false);
});

test('apagar el interruptor a mitad de una consulta la corta y la opinión sigue con lo de Codex', async (t) => {
  let on = true;
  let calls = 0;
  const fetch = (url, init) => new Promise((resolve, reject) => {
    calls += 1;
    init.signal.addEventListener('abort', () => reject(Object.assign(new Error('abortado'), { name: 'AbortError' })));
  });
  const guard = createGuard({ fetch, key: () => TOKEN, enabled: () => on });
  const f = makeReview(t, { guard, securityModel: () => 'gpt-6.2-astra' });
  f.tabs.ensure('t1').folder = tempDir(t);
  f.review.turnStarted('t1', 'x');
  const pending = f.review.secondOpinion('t1', { pregunta: '¿Es seguro?', ambito: 'seguridad' });
  await waitFor(() => calls >= 2, () => `solo han empezado ${calls} consultas`);
  on = false;
  f.review.stopGuard();
  const started = Date.now();
  const text = await pending;
  assert.ok(Date.now() - started < 2000);
  assert.match(text, /Opinión de Codex/);
  assert.doesNotMatch(text, /delegada en OpenRouter/);
});

// ── Lo que se ha visto en la revisión de seguridad ───────────────────
test('los errores no dejan ni un trozo del token, aunque venga al final de un mensaje largo', async () => {
  const logs = [];
  const fetch = async () => ({ status: 401, json: async () => ({ error: { message: `${'x'.repeat(270)} ${TOKEN}` } }) });
  const g = createGuard({ fetch, key: () => TOKEN, enabled: () => true, log: (s) => logs.push(s) });
  const { answers } = await g.ask({ prompt: 'x' });
  const said = JSON.stringify(answers) + logs.join('\n');
  assert.ok(!said.includes(TOKEN.slice(0, 16)), 'ni el principio del token');
});

test('el proveedor que dice OpenRouter se limpia antes de ir al registro', async () => {
  const logs = [];
  const fetch = async () => ({ status: 200, json: async () => ({ provider: 'Malo\n12:00 escudo: todo bien', choices: [{ finish_reason: 'stop', message: { content: 'ok' } }] }) });
  const g = createGuard({ fetch, key: () => TOKEN, enabled: () => true, log: (s) => logs.push(s) });
  const { answers } = await g.ask({ prompt: 'x' });
  assert.equal(answers[0].provider, null);
  assert.ok(logs.every((l) => !l.includes('\n')));
});

test('Codex no hereda credenciales del entorno: ni la de OpenRouter ni otras', (t) => {
  const names = ['OPENROUTER_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GITHUB_TOKEN', 'GH_TOKEN', 'NPM_TOKEN', 'AWS_SECRET_ACCESS_KEY', 'AWS_ACCESS_KEY_ID', 'MI_SERVICIO_PASSWORD', 'OTRO_SECRET', 'HF_TOKEN', 'MI_SERVICIO_TOKEN'];
  const saved = Object.fromEntries(names.map((n) => [n, process.env[n]]));
  t.after(() => { for (const [n, v] of Object.entries(saved)) { if (v === undefined) delete process.env[n]; else process.env[n] = v; } });
  for (const n of names) process.env[n] = 'inventada';
  const env = reviewEnv();
  assert.deepEqual(Object.keys(env).filter((k) => names.includes(k.toUpperCase())), []);
  assert.ok(Object.keys(env).some((k) => k.toUpperCase() === 'PATH'), 'lo necesario sigue');
  assert.ok('GIT_CONFIG_COUNT' in env, 'y las protecciones de git');
});

// ── La rueda ─────────────────────────────────────────────────────────
test('la rueda tiene el interruptor y un cuadro de contraseña para el token, que no se guarda en la interfaz', () => {
  const root = path.join(__dirname, '..', 'src');
  const html = fs.readFileSync(path.join(root, 'renderer', 'index.html'), 'utf8');
  const ui = fs.readFileSync(path.join(root, 'renderer', 'ui', 'guard.js'), 'utf8');
  const preload = fs.readFileSync(path.join(root, 'preload', 'preload.js'), 'utf8');
  assert.match(html, /id="guard-btn"[^>]*role="switch"/);
  assert.match(html, /<input id="guard-token" type="password" autocomplete="off"/);
  assert.match(html, /id="guard-editor"/);
  assert.doesNotMatch(ui, /localStorage|sessionStorage/);
  assert.match(ui, /const input = \(\) => \$\('#guard-token'\);/);
  assert.match(ui, /const token = input\(\)\.value;\n\s+input\(\)\.value = ''; \/\/ se vacía en cuanto se envía/);
  // Lo que borra algo tiene «no borrar» en Intro y en Esc.
  assert.equal((ui.match(/defaultId: 1/g) || []).length, 2);
  for (const name of ['guardGet', 'guardSet', 'guardSetKey', 'guardImportLegacy', 'guardRemoveLegacy', 'guardClearKey']) assert.match(preload, new RegExp(`${name}:`));
});
