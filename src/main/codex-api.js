// Codex por su servidor («codex app-server», JSON-RPC por la entrada y la salida estándar), con la
// sesión de ChatGPT del usuario, igual que `codex exec`. Ventajas medidas (Codex 0.177.3):
//   · un solo proceso abierto y compartido: cada consulta se ahorra los 4-5 s de arrancar Codex;
//   · entiende audio de forma nativa (localAudio) e imágenes (localImage) en la misma consulta;
//   · respuestas con esquema (outputSchema), revisión (review/start) y límites de uso;
//   · las imágenes que dibuja llegan enteras en el aviso (Codex 0.180.0), sin buscarlas en el disco.
// Aislado como `exec --ignore-user-config`, que aquí no existe: sin los servidores MCP del usuario,
// sin sus funciones que actúan fuera (navegador, ordenador, apps, plugins, hooks) y sin su «notify».
// Se comprueba con lo que dice el propio servidor (config/read); si no está aislado, o no arranca,
// las consultas contestan { unavailable: true } y codex.js usa el camino de antes.
// El proceso cuenta para el cerrojo (codex-gate.js): se cierra tras un rato sin trabajo, o en cuanto
// no tenga trabajo si una actualización lo está esperando.

const { keepTail } = require('./text');

// Lo que se apaga: las funciones de Codex que actúan fuera de él o traen cosas del usuario.
const OFF = ['computer_use', 'browser_use', 'browser_use_external', 'in_app_browser', 'apps', 'image_generation', 'plugins', 'hooks', 'remote_plugin', 'in_app_local_automation', 'skill_mcp_dependency_install', 'memories', 'goals', 'tool_suggest'];
const SERVER_NAME = /^[\w-]{1,64}$/;
const IDLE = 90 * 1000;
const START_TIMEOUT = 30 * 1000;
const CALL_TIMEOUT = 30 * 1000;
const INTERRUPT_GRACE = 10 * 1000;
const RETRY_AFTER = 10 * 60 * 1000; // si no arranca, no se vuelve a intentar hasta pasado este rato
const MAX_LINE = 64 * 1024 * 1024; // un aviso entero; el de una imagen la lleva dentro (cerca de 1 MB las medidas)
// Para dibujar: su herramienta de imágenes, encendida solo en esa conversación. Con «workspace», Codex no deja
// una copia en su carpeta: la guardaría en la de trabajo, y en solo lectura no puede (comprobado el 2026-12-29).
const DRAW = { 'features.image_generation': true, 'tools.image_generation.storage': 'workspace' };
const DENIED = /blocked by policy|Access to the path [^\n]{0,400}? is denied|Acceso denegado|access is denied/i;

// Los servidores MCP que tiene el usuario en su config.toml ([mcp_servers.<nombre>]). null si alguno
// tiene un nombre que no se puede apagar con «-c» (y entonces no se sabe aislar).
function mcpServers(text) {
  const names = new Set();
  for (const m of String(text || '').matchAll(/^\s*\[\s*mcp_servers\s*\.\s*("([^"]*)"|'([^']*)'|[^\]\s.]+)/gm)) {
    const name = m[2] !== undefined ? m[2] : m[3] !== undefined ? m[3] : m[1];
    if (!SERVER_NAME.test(name)) return null;
    names.add(name);
  }
  return [...names];
}

// Con qué se lanza el servidor, o null si no se puede aislar.
function serverArgs(configText) {
  const servers = mcpServers(configText);
  if (!servers) return null;
  return ['app-server', ...OFF.flatMap((f) => ['--disable', f]), ...servers.flatMap((n) => ['-c', `mcp_servers.${n}.enabled=false`]), '-c', 'notify=[]'];
}

// ¿La configuración efectiva (config/read) está aislada? Ningún servidor MCP encendido, sin
// «notify» y sin ninguna de las funciones apagadas encendida.
function isolatedConfig(config) {
  if (!config || typeof config !== 'object') return false;
  const servers = config.mcp_servers && typeof config.mcp_servers === 'object' ? Object.values(config.mcp_servers) : [];
  if (servers.some((s) => !s || s.enabled !== false)) return false;
  if (Array.isArray(config.notify) && config.notify.length) return false;
  const features = config.features && typeof config.features === 'object' ? config.features : {};
  return !OFF.some((f) => features[f] === true);
}

const NONE = { ok: false, code: null, text: '', log: '', message: '', failure: '', seconds: 0, aborted: false, timedOut: false, blocked: false, partial: false };

// launch(args): lanza Codex con esos argumentos (el proceso) · configText(): su config.toml ·
// authStamp(): huella de su sesión (si cambia, se abre otro proceso) · gate: codex-gate.js.
function createCodexServer({ launch, configText = () => '', authStamp = () => null, gate, log = () => {}, idleMs = IDLE, now = Date.now }) {
  // proc: el proceso al que van las consultas nuevas. Uno «retirado» (otra cuenta, o un turno que no
  // atendió la interrupción) ya no recibe nada y se cierra en cuanto acaben las suyas.
  let proc = null;
  let opening = null; // el arranque en curso: las consultas que llegan a la vez esperan al mismo
  let failedAt = 0;
  let closed = false; // la app se cierra: no se abre ninguno más
  let said = '';
  const say = (text) => { if (text !== said) { said = text; log(text); } };
  const all = new Set();

  function kill(p) {
    if (!p || p.dead) return;
    p.dead = true;
    clearTimeout(p.idle);
    all.delete(p);
    for (const { reject } of p.pending.values()) reject(new Error('Codex se ha cerrado'));
    p.pending.clear();
    for (const t of p.threads.values()) t.gone();
    try { p.child.stdin.end(); } catch { /* ya cerrada */ }
    try {
      if (process.platform === 'win32' && p.child.pid) require('child_process').execFile(require('path').join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'), ['/PID', String(p.child.pid), '/T', '/F'], { windowsHide: true }, () => {});
      else p.child.kill();
    } catch { /* ya había salido */ }
    if (proc === p) proc = null;
  }
  // Ya no recibe consultas nuevas; se cierra cuando acaben las que tiene.
  function retire(p) {
    if (!p || p.dead) return;
    p.retired = true;
    if (proc === p) proc = null;
    if (!p.active) kill(p);
  }
  // Sin trabajo: se cierra al momento si está retirado o lo pide una actualización; si no, pasado un rato.
  function settled(p) {
    clearTimeout(p.idle);
    if (p.dead || p.active) return;
    if (p.retired || closed) { kill(p); return; }
    p.idle = setTimeout(() => { if (!p.active) kill(p); }, idleMs);
    if (p.idle.unref) p.idle.unref();
  }
  if (gate && gate.onDrain) {
    gate.onDrain(() => {
      for (const p of [...all]) { if (!p.active) kill(p); else p.retired = true; }
      proc = null;
    });
  }

  function send(p, message) { try { p.child.stdin.write(`${JSON.stringify(message)}\n`); } catch { kill(p); } }
  function call(p, method, params, timeout = CALL_TIMEOUT) {
    return new Promise((resolve, reject) => {
      if (p.dead) { reject(new Error('Codex se ha cerrado')); return; }
      p.seq += 1;
      const id = p.seq;
      const timer = setTimeout(() => { p.pending.delete(id); reject(new Error(`${method}: sin respuesta`)); }, timeout);
      p.pending.set(id, {
        resolve: (m) => { clearTimeout(timer); if (m.error) reject(Object.assign(new Error(m.error.message || method), { rpc: m.error })); else resolve(m.result); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      send(p, { id, method, params });
    });
  }

  function onMessage(p, m) {
    if (m.id !== undefined && m.method) { // el servidor pide algo (un permiso): no
      send(p, { id: m.id, error: { code: -32601, message: 'ClaudHome no concede permisos a Codex' } });
      return;
    }
    if (m.id !== undefined && p.pending.has(m.id)) { const w = p.pending.get(m.id); p.pending.delete(m.id); w.resolve(m); return; }
    const threadId = m.params && m.params.threadId;
    const t = threadId && p.threads.get(threadId);
    if (t) t.event(m);
  }

  async function open() {
    if (closed) return null;
    const args = serverArgs(configText());
    if (!args) { say('Codex: hay un servidor MCP en su configuración que ClaudHome no sabe apagar; se usa el camino de siempre'); return null; }
    let child;
    try { child = launch(args); } catch { return null; }
    if (!child) return null;
    if (gate) gate.track(child);
    const p = { child, pending: new Map(), threads: new Map(), active: 0, seq: 0, stamp: authStamp(), dead: false, retired: false, idle: null };
    all.add(p);
    let rest = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      rest += chunk;
      if (rest.length > MAX_LINE) { kill(p); return; }
      let i;
      while ((i = rest.indexOf('\n')) >= 0) {
        const line = rest.slice(0, i).trim();
        rest = rest.slice(i + 1);
        if (!line) continue;
        let m;
        try { m = JSON.parse(line); } catch { continue; }
        if (m && typeof m === 'object') onMessage(p, m);
      }
    });
    if (child.stderr) child.stderr.on('data', () => {});
    if (child.stdin) child.stdin.on('error', () => {});
    child.on('error', () => kill(p));
    child.on('close', () => kill(p));
    try {
      await call(p, 'initialize', { clientInfo: { name: 'claudhome', title: 'ClaudHome', version: '1' } }, START_TIMEOUT);
      send(p, { method: 'initialized' });
      const conf = await call(p, 'config/read', { includeLayers: false }, START_TIMEOUT);
      if (!isolatedConfig(conf && conf.config)) {
        say('Codex: su servidor no queda aislado de la configuración del usuario; se usa el camino de siempre');
        kill(p);
        return null;
      }
    } catch {
      kill(p);
      return null;
    }
    return p.dead ? null : p;
  }

  // El proceso para una consulta nueva (o uno nuevo), o null si no se puede usar. Si se cancela
  // mientras se espera, null también (y la consulta no sigue).
  async function ensure(signal) {
    if (closed) return null;
    if (proc && !proc.dead && proc.stamp !== authStamp()) retire(proc); // otra sesión de Codex
    if (proc && !proc.dead && !proc.retired) return proc;
    if (failedAt && now() - failedAt < RETRY_AFTER) return null;
    if (!opening) {
      opening = Promise.resolve(gate ? gate.pass(() => open(), { cancelled: () => null }) : open())
        .then((p) => { if (!p) failedAt = now(); else { failedAt = 0; proc = p; settled(p); } return p; })
        .finally(() => { opening = null; });
    }
    const aborted = signal ? new Promise((resolve) => { if (signal.aborted) resolve(null); else signal.addEventListener('abort', () => resolve(null), { once: true }); }) : null;
    const p = await (aborted ? Promise.race([opening, aborted]) : opening);
    return p && !p.dead && !closed ? p : null;
  }

  // Un turno entero en una conversación efímera. Devuelve lo mismo que runCodex en codex.js, o
  // { unavailable: true } si no ha llegado a empezar (y se puede hacer por el camino de antes).
  async function run({ cwd, model = null, effort = null, input = [], outputSchema = null, review = false, draw = false, signal = null, timeout, interruptGraceMs = INTERRUPT_GRACE, beforeTurn = null }) {
    const start = now();
    const cancelled = () => ({ ...NONE, aborted: true, seconds: Math.round((now() - start) / 1000) });
    if (signal && signal.aborted) return cancelled();
    const p = await ensure(signal);
    if (signal && signal.aborted) return cancelled();
    if (!p) return { ...NONE, unavailable: true };
    p.active += 1;
    clearTimeout(p.idle);
    let threadId = null;
    try {
      const config = review ? { ...(model ? { review_model: model } : {}), ...(effort ? { model_reasoning_effort: effort } : {}) } : draw ? DRAW : {};
      try {
        const th = await call(p, 'thread/start', { ...(model ? { model } : {}), modelProvider: 'openai', cwd, approvalPolicy: 'never', sandbox: 'read-only', ephemeral: true, ...(Object.keys(config).length ? { config } : {}) });
        threadId = th && th.thread && th.thread.id;
      } catch { return { ...NONE, unavailable: true }; }
      if (!threadId) return { ...NONE, unavailable: true };
      if (beforeTurn) beforeTurn();
      if (signal && signal.aborted) return cancelled(); // cancelado mientras se abría: no se manda nada
      // policy: el código del filtro de OpenAI («cyberPolicy»…) si ha bloqueado el turno · rerouted: si
      // lo ha pasado a otro modelo ({ from, to, reason }): codex-refusal.js.
      const state = { message: '', review: '', failure: '', ok: 0, denied: 0, log: '', status: null, policy: null, rerouted: null, image: null };
      const errorCode = (error) => (error && typeof error.codexErrorInfo === 'string' ? error.codexErrorInfo : null);
      let settle;
      const finished = new Promise((resolve) => { settle = resolve; });
      p.threads.set(threadId, {
        event(m) {
          const it = m.params && m.params.item;
          if (m.method === 'item/completed' && it) {
            if (it.type === 'agentMessage' && typeof it.text === 'string') state.message = it.text;
            if (it.type === 'exitedReviewMode' && typeof it.review === 'string') state.review = it.review;
            if (draw && it.type === 'imageGeneration') {
              if (typeof it.result === 'string' && it.result) state.image = it.result; // en base64; si hace varias, la última
              else if (it.failure) state.failure = it.failure.type === 'usageLimitExceeded' ? 'Se ha agotado el límite de imágenes de tu plan de ChatGPT.' : String(it.failure.type || it.failure);
            }
            if (it.type === 'commandExecution') {
              if (it.exitCode === 0) state.ok += 1;
              else if (DENIED.test(String(it.aggregatedOutput || ''))) state.denied += 1;
              state.log = keepTail(`${state.log}$ ${it.command}\n${String(it.aggregatedOutput || '').slice(0, 2000)}\n`, 256 * 1024);
            }
          }
          if (m.method === 'error' && m.params && m.params.error) {
            state.failure = String(m.params.error.message || state.failure);
            state.policy = errorCode(m.params.error) || state.policy;
          }
          if (m.method === 'model/rerouted' && m.params) {
            const p = m.params;
            state.rerouted = { from: String(p.fromModel || ''), to: String(p.toModel || ''), reason: String(p.reason || '') };
          }
          if (m.method === 'turn/completed' && m.params.turn) {
            state.status = m.params.turn.status;
            if (m.params.turn.error && m.params.turn.error.message) state.failure = String(m.params.turn.error.message);
            state.policy = errorCode(m.params.turn.error) || state.policy;
            settle();
          }
        },
        gone() { if (!state.status) { state.status = 'gone'; settle(); } },
      });
      let turnId = null;
      try {
        const started = review
          ? await call(p, 'review/start', { threadId, target: { type: 'uncommittedChanges' } })
          : await call(p, 'turn/start', { threadId, input, ...(effort ? { effort } : {}), ...(outputSchema ? { outputSchema } : {}) });
        turnId = started && started.turn && started.turn.id;
      } catch (err) {
        if (p.dead) return { ...NONE, unavailable: true };
        return { ...NONE, failure: String(err.message || err), seconds: Math.round((now() - start) / 1000) };
      }
      // Hasta que acabe, se cancele o se pase de tiempo.
      let aborted = false;
      let timedOut = false;
      let grace = null;
      const stop = (why) => {
        if (state.status) return;
        if (why === 'abort') aborted = true; else timedOut = true;
        if (turnId) call(p, 'turn/interrupt', { threadId, turnId }).catch(() => {});
        // Si no la atiende, esta consulta termina igual y ese Codex se retira (las de otras pestañas
        // siguen en él hasta acabar).
        grace = setTimeout(() => { if (!state.status) { state.status = 'interrupted'; retire(p); settle(); } }, interruptGraceMs);
        if (grace.unref) grace.unref();
      };
      const onAbort = () => stop('abort');
      if (signal) { if (signal.aborted) onAbort(); else signal.addEventListener('abort', onAbort); }
      const timer = setTimeout(() => stop('time'), Math.max(1000, timeout - (now() - start)));
      await finished;
      clearTimeout(timer);
      clearTimeout(grace);
      if (signal) signal.removeEventListener('abort', onAbort);
      const text = review ? state.review : state.message;
      const ok = state.status === 'completed' && !aborted && !timedOut;
      return {
        ...NONE,
        ok, code: ok ? 0 : 1, text: text.trim(), message: state.message.trim(), failure: state.failure || (state.status === 'gone' ? 'Codex se ha cerrado antes de terminar' : ''),
        log: state.log, seconds: Math.round((now() - start) / 1000), aborted, timedOut,
        blocked: state.denied > 0 && state.ok === 0, partial: state.denied > 0 && state.ok > 0, thread: threadId,
        policy: state.policy, rerouted: state.rerouted, ...(draw ? { image: state.image } : {}),
      };
    } finally {
      if (threadId) { p.threads.delete(threadId); if (!p.dead) call(p, 'thread/unsubscribe', { threadId }).catch(() => {}); }
      p.active -= 1;
      settled(p);
    }
  }

  const text = (t) => ({ type: 'text', text: String(t), text_elements: [] });
  return {
    // Una consulta: el texto, y si se dan, imágenes y audios del equipo (rutas completas).
    ask: ({ prompt, images = [], audios = [], ...rest }) => run({
      ...rest,
      input: [text(prompt), ...images.map((path) => ({ type: 'localImage', path })), ...audios.map((path) => ({ type: 'localAudio', path }))],
    }),
    // Una imagen: lo de siempre y, en `image`, la imagen en base64 (o null).
    draw: ({ prompt, ...rest }) => run({ ...rest, draw: true, input: [text(prompt)] }),
    // La revisión de los cambios sin confirmar de `cwd`.
    review: (options) => run({ ...options, review: true }),
    // Una petición suelta (límites de uso, modelos…): su resultado, o null si no se puede.
    async request(method, params, timeout = CALL_TIMEOUT) {
      const p = await ensure();
      if (!p) return null;
      p.active += 1;
      clearTimeout(p.idle);
      try { return await call(p, method, params, timeout); } catch { return null; } finally { p.active -= 1; settled(p); }
    },
    // La app se cierra: se cierran todos, también el que estuviera arrancando, y no se abre ninguno más.
    close() { closed = true; for (const p of [...all]) kill(p); },
    get open() { return Boolean(proc && !proc.dead); },
  };
}

module.exports = { createCodexServer, serverArgs, isolatedConfig, mcpServers, OFF };
