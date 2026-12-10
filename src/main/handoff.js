// El traspaso de una conversación al servicio de segundo plano de Claude Code (su «vista de
// agentes»). En una sesión, la tecla ← con el cuadro vacío o /background pasan la conversación a un
// servicio aparte: el proceso de la pestaña queda de simple visor (o sale) y la conversación sigue
// viva allí, con otro número. En ClaudHome la pestaña ES la sesión: al cerrarla, dormirla o cambiar
// de cuenta solo moría el visor, y al retomarla Claude Code se negaba («That session is running in
// the background (…). Run `claude stop …` first to resume it here»), con cualquier cuenta.
//
// Dos cosas (probadas el 2026-12-10 con Claude Code 2.1.339 y conversaciones reales):
//  - Las sesiones de las pestañas arrancan con ese traspaso apagado (handoffEnv): sin la pista
//    «← for agents» ni /background, y ← no hace nada. Lo demás sigue igual (subagentes, tareas
//    programadas, Ctrl+B de las órdenes).
//  - Una conversación que ya esté allí (de antes, o de usar `claude --bg` por fuera) se trae de vuelta
//    con el sí del usuario: `claude stop <número>` la cierra allí (medio segundo; la conversación
//    guardada no se toca) y después se retoma con normalidad. Se pregunta siempre: si está
//    trabajando, cerrarla corta lo que esté haciendo.
// Solo se usan órdenes públicas de Claude Code: `claude agents --json` (la lista) y `claude stop`.
const os = require('os');
const { spawn } = require('child_process');
const { command, killTree } = require('./haiku');

// Con esta variable, Claude Code apaga su vista de agentes… y también `claude agents` y `claude stop`
// («'stop' is disabled by CLAUDE_CODE_DISABLE_AGENT_VIEW»): las órdenes de aquí van sin ella.
const OFF = 'CLAUDE_CODE_DISABLE_AGENT_VIEW';
const JOB = /^[0-9a-f]{6,16}$/i; // el número corto de una sesión en segundo plano (va a una orden)
const LIST_MS = 8000; // lo que se espera a la lista (tarda 0,1 s)
const STOP_MS = 20000; // …y a que la cierre (0,5 s)
const FRESH_MS = 1500; // varias pestañas que arrancan a la vez comparten la misma lista

// Lo que se añade al entorno de la sesión de una pestaña. Si el usuario ya tiene la variable puesta
// (la quiera encendida o apagada), manda la suya.
function handoffEnv(env = process.env) {
  return env[OFF] === undefined ? { [OFF]: '1' } : {};
}

// Lo que contesta `claude agents --json` → las que están en segundo plano: [{ job, session, busy }].
// null si no se entiende (otra versión de Claude Code, o no ha contestado).
function parseAgents(text) {
  let list;
  try { list = JSON.parse(String(text || '').trim()); } catch { return null; }
  if (!Array.isArray(list)) return null;
  const out = [];
  for (const item of list) {
    if (!item || item.kind !== 'background') continue;
    if (typeof item.id !== 'string' || !JOB.test(item.id) || typeof item.sessionId !== 'string' || !item.sessionId) continue;
    out.push({ job: item.id, session: item.sessionId, busy: item.status === 'busy' });
  }
  return out;
}

const firstLine = (text) => String(text || '').split(/\r?\n/).map((line) => line.trim()).find(Boolean) || '';

// findClaude(): el ejecutable · accounts(): [{ id, env }], las cuentas de Claude de ClaudHome con el
// entorno de cada una (cada cuenta tiene su servicio, y solo él sabe de sus sesiones) · env(): el
// entorno base de los procesos · run(file, args, opts) → { code, stdout, stderr } (para las pruebas) ·
// settle: cada cuánto y cuántas veces se mira si ya se ha cerrado · timeouts: lo que se espera a la
// lista y al cierre (ms) · cwd: desde dónde se lanzan (nunca la carpeta de un proyecto).
function createHandoff({ findClaude, accounts, env = () => ({ ...process.env }), run = null, log = () => {}, settle = { every: 300, tries: 20 }, timeouts = { list: LIST_MS, stop: STOP_MS }, cwd = os.homedir() }) {
  const recent = new Map(); // cuenta → { at, promise } (la lista pedida hace un momento)

  // Una orden de Claude Code con esa cuenta → { code, stdout, stderr } (code 1 si no arranca o no contesta).
  function ask(args, account, timeout) {
    const exe = findClaude();
    if (!exe) return Promise.resolve({ code: 1, stdout: '', stderr: 'no se encuentra claude' });
    const full = { ...env(), NoDefaultCurrentDirectoryInExePath: '1', ...(account.env || {}) };
    // Sin la variable (en Windows el nombre vale con cualquier mayúscula: se quitan todas).
    for (const name of Object.keys(full)) if (name.toUpperCase() === OFF) delete full[name];
    const done = (r) => ({ code: r && Number.isInteger(r.code) ? r.code : 1, stdout: String((r && r.stdout) || ''), stderr: String((r && r.stderr) || '') });
    const failed = (err) => ({ code: 1, stdout: '', stderr: String((err && err.message) || err) });
    if (run) return Promise.resolve().then(() => run(exe, args, { env: full, cwd, timeout, windowsHide: true })).then(done, failed);
    const cmd = command(exe, args);
    return new Promise((resolve) => {
      let child;
      // Sin nada que leer (stdin): un Claude Code que no conozca la orden no se queda esperando a que se le escriba.
      try { child = spawn(cmd.file, cmd.args, { env: full, cwd, windowsHide: true, windowsVerbatimArguments: cmd.verbatim, stdio: ['ignore', 'pipe', 'pipe'] }); } catch (err) { resolve(failed(err)); return; }
      let stdout = '';
      let stderr = '';
      let late = false;
      let over = false;
      let grace = null;
      const finish = (code) => {
        if (over) return;
        over = true;
        clearTimeout(timer);
        clearTimeout(grace);
        resolve({ code: late || !Number.isInteger(code) ? 1 : code, stdout, stderr: late ? 'no ha contestado a tiempo' : stderr });
      };
      // Al pasar el tiempo se corta con todo lo que haya lanzado (instalado con npm va por cmd.exe: cortar
      // solo cmd.exe dejaría a Claude Code en marcha); si aun así no se cierra, se da por cortado.
      const timer = setTimeout(() => {
        late = true;
        killTree(child);
        grace = setTimeout(() => finish(1), 3000);
      }, timeout);
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (d) => { if (stdout.length < 2000000) stdout += d; });
      child.stderr.on('data', (d) => { if (stderr.length < 20000) stderr += d; });
      child.on('error', (err) => { stderr = stderr || String((err && err.message) || err); finish(1); });
      child.on('close', (code) => finish(code));
    });
  }

  // Las sesiones en segundo plano de esa cuenta; null si no se sabe (no contesta, o no se entiende).
  function listing(account, fresh = false) {
    const kept = recent.get(account.id);
    if (!fresh && kept && Date.now() - kept.at < FRESH_MS) return kept.promise;
    const promise = ask(['agents', '--json'], account, timeouts.list).then((r) => (r.code === 0 ? parseAgents(r.stdout) : null));
    recent.set(account.id, { at: Date.now(), promise });
    return promise;
  }

  // ¿Está esa conversación en segundo plano? → { hit: { job, busy, account } o null, known: si todas
  // esas cuentas han contestado } (que no salga no es lo mismo que no saberlo).
  async function look(session, among = accounts(), fresh = false) {
    if (typeof session !== 'string' || !session || !findClaude()) return { hit: null, known: false };
    const lists = await Promise.all(among.map((account) => listing(account, fresh)));
    for (let i = 0; i < among.length; i += 1) {
      const item = (lists[i] || []).find((entry) => entry.session === session);
      if (item) return { hit: { job: item.job, busy: item.busy, account: among[i] }, known: true };
    }
    return { hit: null, known: lists.every(Boolean) };
  }
  const find = async (session) => (await look(session)).hit;

  // Antes de retomar `session`: { ok: true } si se puede lanzar (brought: se acaba de traer); si está
  // en segundo plano, { ok: false, away: { session, job, busy } } para que la pestaña pregunte, con
  // `error` si se intentó traer y no se pudo. agreed: lo que el usuario aceptó traer (lo mismo que se
  // le ofreció: { session, job, busy }). El sí vale solo para esa conversación y ese número y, si
  // ahora está trabajando, solo si se le avisó de que traerla lo corta. Si no se puede saber si está
  // en segundo plano (Claude Code no contesta, o no conoce la orden), no estorba: arranca como siempre.
  async function gate({ session, agreed = null, label = '' }) {
    const consent = agreed && typeof agreed === 'object' && agreed.session === session ? agreed : null;
    // Con un sí se mira de nuevo, sin la lista de hace un momento: puede haberse puesto a trabajar.
    const found = (await look(session, accounts(), Boolean(consent))).hit;
    if (!found) return { ok: true };
    const away = { session, job: found.job, busy: found.busy };
    const who = label ? `sesión ${label}` : 'sesión';
    if (!consent || consent.job !== found.job || (found.busy && consent.busy !== true)) {
      log(`${who}: su conversación ${session} está abierta en segundo plano en Claude Code (${found.job}${found.busy ? ', trabajando' : ''}): se pregunta antes de traerla`);
      return { ok: false, away };
    }
    const stopped = await ask(['stop', found.job], found.account, timeouts.stop);
    recent.clear();
    // Cerrada cuando su cuenta contesta y ya no la lista (tarda un momento). Si su cuenta deja de
    // contestar, no se sabe: entonces vale lo que dijo `stop`, y no se insiste más de tres veces.
    let state = { hit: found, known: true };
    let silent = 0;
    for (let i = 0; i < settle.tries; i += 1) {
      if (i) await new Promise((resolve) => { setTimeout(resolve, settle.every); });
      state = await look(session, [found.account], true);
      if (state.known && !state.hit) break;
      if (!state.known && (silent += 1) >= 3) break;
    }
    const gone = state.known ? !state.hit : stopped.code === 0;
    if (!gone) {
      const why = firstLine(stopped.stderr) || (stopped.code === 0 ? '' : firstLine(stopped.stdout)) || 'sigue abierta';
      log(`${who}: no se ha podido cerrar en segundo plano la conversación ${session} (${found.job}): ${why}`);
      return { ok: false, away, error: `No se ha podido cerrar la conversación en segundo plano (${why}).` };
    }
    log(`${who}: la conversación ${session} estaba en segundo plano en Claude Code (${found.job}) y se ha cerrado allí para retomarla aquí`);
    return { ok: true, brought: true };
  }

  return { find, gate };
}

module.exports = { handoffEnv, parseAgents, createHandoff, OFF };
