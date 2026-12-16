// Los modelos que hay ahora. En cada arranque ClaudHome pregunta a Claude Code y a Codex cuáles
// ofrecen (lo dicen ellos, sin gastar nada y sin tocar ninguna credencial) y se ajusta:
//   · Claude: la tarjeta de la pestaña enseña las familias que da Claude Code (opus, sonnet…) con su
//     modelo de ahora. Las pestañas guardan la familia, así que pasan solas al modelo nuevo.
//   · Codex: el revisor y el mapa usan el más nuevo de la familia con la que se probaron.
// Si alguno no contesta, se sigue con lo último que se supo de él; sin nada, con los de siempre.
const cp = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const { command, killTree } = require('./haiku');
const { gate: appGate } = require('./codex-gate');

// Los de siempre: con los que trabaja ClaudHome mientras no sepa otra cosa.
const CLAUDE_FIXED = [
  { alias: 'opus', id: 'claude-opus-5-5', name: 'Opus 5.5' },
  { alias: 'sonnet', id: 'claude-sonnet-5-5', name: 'Sonnet 5.5' },
  { alias: 'haiku', id: 'claude-haiku-5-5', name: 'Haiku 5.5' },
  { alias: 'fable', id: 'claude-fable-5-2', name: 'Fable 5.2' },
];
// review: el revisor y asesor (review.js) · map: el mapa «Workflow» (workflow.js).
const CODEX_FIXED = { review: 'gpt-6.2-astra', map: 'gpt-6.2-sol' };
const ROLE_TEXT = { review: 'para revisar y asesorar', map: 'para el mapa del proyecto' };
// Con cuánto razona Codex en todo lo que le pide ClaudHome: «medium», siempre. Lo ha decidido el
// usuario (antes iba de «low» a «xhigh» según el trabajo). Si un modelo no lo admite, el más cercano.
const CODEX_EFFORT = 'medium';

// Lo que llega de fuera acaba en argumentos (`--model`, `-c model="…"`) y en pantalla: solo pasa lo
// que tiene forma de nombre de modelo.
const ID = /^[A-Za-z0-9][\w.[\]-]{1,59}$/; // un modelo de Claude
const SLUG = /^[A-Za-z0-9][\w.-]{1,59}$/; // un modelo de Codex (sin corchetes ni comillas)
const ALIAS = /^[a-z][a-z0-9-]{1,29}(\[[a-z0-9]{1,6}\])?$/; // una familia: opus, sonnet, sonnet[1m]…
const PROFILE = /^[\w-]{1,40}$/;
const MAX_FAMILIES = 12;
const MAX_CODEX = 60;
const MAX_PROFILES = 12;
const MAX_NEWS = 6;

const clean = (text, max) => (typeof text === 'string' ? text.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '');

// Las familias de Claude, de lo que contesta Claude Code (value, resolvedModel, displayName) o de lo
// ya leído (alias, id, name): [{ alias, id, name }], o null si no hay ninguna que valga.
function claudeFamilies(raw) {
  if (!Array.isArray(raw)) return null;
  const out = [];
  for (const m of raw.slice(0, 400)) {
    if (!m || typeof m !== 'object') continue;
    const alias = typeof m.alias === 'string' ? m.alias : m.value;
    const id = typeof m.resolvedModel === 'string' ? m.resolvedModel : m.id;
    // «default» es lo que elige Claude Code; los que se llaman como su modelo son los antiguos.
    if (typeof alias !== 'string' || typeof id !== 'string' || alias === 'default' || alias === id) continue;
    if (!ALIAS.test(alias) || !ID.test(id) || out.some((f) => f.alias === alias)) continue;
    out.push({ alias, id, name: clean(m.name || m.displayName, 40) || id });
    if (out.length === MAX_FAMILIES) break;
  }
  return out.length ? out : null;
}

// Los modelos de Codex, de su servidor (model, displayName, hidden, isDefault, upgrade), de
// «debug models» (slug, display_name, visibility, upgrade) o de lo ya leído:
// [{ id, name, hidden, isDefault, upgrade, efforts? }], o null. `efforts`: con qué esfuerzos puede
// razonar (solo si lo dice).
const EFFORT = /^[a-z]{2,12}$/;
function effortsOf(m) {
  const raw = [m.efforts, m.supportedReasoningEfforts, m.supported_reasoning_levels].find(Array.isArray);
  if (!raw) return null;
  const list = raw.map((e) => (e && typeof e === 'object' ? e.reasoningEffort || e.effort : e)).filter((e) => typeof e === 'string' && EFFORT.test(e));
  return list.length ? [...new Set(list)].slice(0, 10) : null;
}
const MODALITIES = ['text', 'image', 'audio', 'video'];
// El modelo con el que Codex escucha un audio o ve un vídeo: el de revisar si entiende audio; si no,
// el primero que se ofrezca y lo entienda. null si no hay ninguno (o no se sabe).
function mediaModel(list, preferred) {
  const visible = Array.isArray(list) ? list.filter((m) => !m.hidden && Array.isArray(m.modalities) && m.modalities.includes('audio')) : [];
  return (visible.find((m) => m.id === preferred) || visible[0] || { id: null }).id;
}
function codexCatalog(raw) {
  if (!Array.isArray(raw)) return null;
  const out = [];
  for (const m of raw.slice(0, 400)) {
    if (!m || typeof m !== 'object') continue;
    const id = [m.model, m.id, m.slug].find((x) => typeof x === 'string' && x);
    if (!id || !SLUG.test(id) || out.some((x) => x.id === id)) continue;
    const up = m.upgrade && typeof m.upgrade === 'object' ? m.upgrade.model || m.upgrade.id : m.upgrade;
    const efforts = effortsOf(m);
    const raw = [m.inputModalities, m.input_modalities, m.modalities].find(Array.isArray);
    const modalities = raw ? [...new Set(raw.filter((x) => MODALITIES.includes(x)))] : null;
    out.push({
      id,
      name: clean(m.displayName || m.display_name || m.name, 40) || id,
      hidden: m.hidden === true || (typeof m.visibility === 'string' && m.visibility !== 'list'),
      isDefault: m.isDefault === true,
      upgrade: typeof up === 'string' && SLUG.test(up) ? up : null,
      ...(efforts ? { efforts } : {}),
      ...(modalities ? { modalities } : {}),
    });
    if (out.length === MAX_CODEX) break;
  }
  return out.length ? out : null;
}

// gpt-6.2-astra → { version: [6, 2], family: 'astra' }; lo que no tenga esa forma, null.
function slugParts(id) {
  const m = /^gpt-(\d+(?:\.\d+)*)-([a-z][a-z0-9]*)$/i.exec(id);
  return m ? { version: m[1].split('.').map(Number), family: m[2].toLowerCase() } : null;
}
function newer(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  }
  return false;
}

// Con qué modelo de Codex se trabaja, sabiendo cuál es el de siempre (`fixed`) y lo que hay ahora:
// lo que OpenAI recomiende en su lugar (upgrade) y, de esa familia, la versión más alta que se
// ofrezca. Sin nadie de la familia, el predeterminado de Codex; sin catálogo, el de siempre.
function pickCodex(list, fixed) {
  const visible = Array.isArray(list) ? list.filter((m) => !m.hidden) : [];
  if (!visible.length) return fixed;
  const byId = new Map(list.map((m) => [m.id, m]));
  // La cadena de recomendaciones, hasta el final: se pasa también por los que ya no se ofrecen
  // (ocultos), que valen de enlace pero no para trabajar con ellos.
  let tip = fixed;
  let offered = null; // el último de la cadena que sí se ofrece
  const seen = new Set([tip]);
  for (;;) {
    const here = byId.get(tip);
    if (here && !here.hidden) offered = tip;
    const next = here && here.upgrade ? byId.get(here.upgrade) : null;
    if (!next || seen.has(next.id)) break;
    tip = next.id;
    seen.add(tip);
  }
  // De una familia, la versión más alta que se ofrezca.
  const latest = (id) => {
    const mine = slugParts(id);
    let best = null;
    if (mine) {
      for (const m of visible) {
        const parts = slugParts(m.id);
        if (parts && parts.family === mine.family && (!best || newer(parts.version, best.version))) best = { id: m.id, version: parts.version };
      }
    }
    return best ? best.id : null;
  };
  return latest(tip) || (offered && (latest(offered) || offered)) || latest(fixed) || (visible.find((m) => m.isDefault) || visible[0]).id;
}

// Con qué esfuerzo se le pide razonar a un modelo de Codex: el que se quería si lo admite (o si no se
// sabe qué admite); si no, el más cercano por debajo y, si tampoco, el más cercano por encima.
const EFFORT_ORDER = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
function fitEffort(list, model, wanted) {
  const entry = Array.isArray(list) ? list.find((m) => m.id === model) : null;
  const can = entry && Array.isArray(entry.efforts) ? entry.efforts : null;
  const at = EFFORT_ORDER.indexOf(wanted);
  if (!can || can.includes(wanted) || at < 0) return wanted;
  const ranked = can.map((e) => EFFORT_ORDER.indexOf(e)).filter((n) => n >= 0).sort((a, b) => a - b);
  if (!ranked.length) return wanted;
  const below = ranked.filter((n) => n < at);
  return EFFORT_ORDER[below.length ? below[below.length - 1] : ranked[0]];
}

// ── Las preguntas ───────────────────────────────────────────────────

// Lanza un programa y habla con él por líneas de JSON. `start(write)` manda lo primero; `onLine(msg,
// write)` recibe cada línea y devuelve el resultado en cuanto lo tiene (undefined: seguir leyendo).
// Sin respuesta en `timeout` ms, si escribe más de `maxBytes` o si se cierra antes: null. Al acabar,
// el programa se cierra (y lo que haya lanzado).
function exchange({ file, args, env, cwd, verbatim = false, shell = false, timeout = 15000, maxBytes = 2 * 1024 * 1024, start, onLine, onChild = () => {} }) {
  return new Promise((resolve) => {
    let child;
    try {
      child = cp.spawn(file, args, { cwd, env, windowsHide: true, windowsVerbatimArguments: verbatim, shell });
      onChild(child); // quien lo lanza puede querer saber cuándo se cierra del todo
    } catch { resolve(null); return; }
    let done = false;
    let closed = false;
    let pending = '';
    let bytes = 0;
    const write = (message) => { if (!done) { try { child.stdin.write(`${JSON.stringify(message)}\n`); } catch { /* ya se ha cerrado */ } } };
    const finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { child.stdin.end(); } catch { /* ya se ha cerrado */ }
      // Con la entrada cerrada se va solo; si no, se corta.
      if (!closed) {
        const grace = setTimeout(() => { if (!closed) killTree(child); }, result === null ? 0 : 1500);
        if (grace.unref) grace.unref();
        child.once('close', () => clearTimeout(grace));
      }
      resolve(result);
    };
    const timer = setTimeout(() => finish(null), timeout);
    child.on('error', () => { closed = true; finish(null); });
    child.on('close', () => { closed = true; finish(null); });
    child.stdin.on('error', () => { /* se cerró antes de tiempo */ });
    child.stderr.on('data', () => { /* sin uso */ });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      if (done) return;
      bytes += chunk.length;
      if (bytes > maxBytes) { finish(null); return; }
      pending += chunk;
      let end;
      while (!done && (end = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, end).trim();
        pending = pending.slice(end + 1);
        if (!line) continue;
        let message = null;
        try { message = JSON.parse(line); } catch { /* un aviso suelto */ }
        if (!message || typeof message !== 'object') continue;
        let result;
        try { result = onLine(message, write); } catch { result = null; }
        if (result !== undefined) finish(result);
      }
    });
    try { start(write); } catch { finish(null); }
  });
}

// Claude Code sin nada del usuario: ni sus ajustes (ni sus hooks), ni servidores MCP, ni herramientas,
// ni guardar la sesión. No se le manda ningún mensaje: solo la petición de control «initialize», la
// misma con la que su SDK sabe qué modelos hay (supportedModels). No gasta del plan.
const CLAUDE_ARGS = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--tools', '', '--strict-mcp-config',
  '--no-session-persistence', '--disable-slash-commands', '--setting-sources', ''];

// Lo que Claude Code dice que ofrece (su lista `models`, tal cual), o null. De su respuesta no se
// lee nada más: ni la cuenta ni el correo.
function probeClaude({ exe, env, cwd, timeout = 15000, run = exchange }) {
  if (!exe) return Promise.resolve(null);
  try { fs.mkdirSync(cwd, { recursive: true }); } catch { return Promise.resolve(null); }
  const id = `modelos-${crypto.randomBytes(4).toString('hex')}`;
  return run({
    ...command(exe, CLAUDE_ARGS), env, cwd, timeout,
    start: (write) => write({ type: 'control_request', request_id: id, request: { subtype: 'initialize' } }),
    onLine: (message) => {
      const answer = message.type === 'control_response' ? message.response : null;
      if (!answer || answer.request_id !== id) return undefined;
      const models = answer.subtype === 'success' && answer.response ? answer.response.models : null;
      return Array.isArray(models) ? models : null;
    },
  });
}

// Lo que Codex dice que ofrece, o null: por su servidor (model/list, página a página) y, si esa
// versión no lo tiene, con «debug models». Con el proveedor de OpenAI, como las consultas de verdad.
// gate: el cerrojo de Codex (codex-gate.js): mientras se actualiza no se le pregunta, y lo que se
// lanza queda contado.
async function probeCodex({ exe, launcher, env, cwd, timeout = 15000, run = exchange, version = '0.0.0', custom = () => false, gate = appGate }) {
  if (!exe) return null;
  // Las consultas de verdad van sin la configuración del usuario (--ignore-user-config) y estas dos
  // órdenes no saben ignorarla: con un catálogo propio (model_catalog_json) dirían modelos que luego
  // no valen. En ese caso no se pregunta.
  if (custom()) return null;
  try { fs.mkdirSync(cwd, { recursive: true }); } catch { return null; }
  const l = launcher(exe);
  const provider = ['-c', 'model_provider="openai"'];
  const all = [];
  const page = (write, id, cursor) => write({ id, method: 'model/list', params: { limit: 100, includeHidden: true, ...(cursor === undefined ? {} : { cursor }) } });
  const listed = await gate.pass(() => run({
    file: l.command, args: [...l.prefix, 'app-server', ...provider], shell: l.shell, env, cwd, timeout, onChild: gate.track,
    start: (write) => write({ id: 1, method: 'initialize', params: { clientInfo: { name: 'claudhome', title: 'ClaudHome', version } } }),
    onLine: (message, write) => {
      if (typeof message.id !== 'number') return undefined; // un aviso suyo
      if (message.error || !message.result) return null;
      if (message.id === 1) {
        write({ method: 'initialized' });
        page(write, 2);
        return undefined;
      }
      if (!Array.isArray(message.result.data)) return null;
      all.push(...message.result.data);
      const next = message.result.nextCursor;
      if ((typeof next === 'string' || typeof next === 'number') && next !== '' && message.id < 8 && all.length < 400) {
        page(write, message.id + 1, next);
        return undefined;
      }
      return all;
    },
  }));
  if (Array.isArray(listed) && listed.length) return listed;
  const text = await gate.pass(() => output({ file: l.command, args: [...l.prefix, 'debug', 'models', ...provider], shell: l.shell, env, cwd, timeout, onChild: gate.track }));
  try {
    const parsed = JSON.parse(text);
    return parsed && Array.isArray(parsed.models) ? parsed.models : null;
  } catch { return null; }
}

// Todo lo que escribe un programa hasta que acaba bien, o null (si falla, tarda más de `timeout` o
// escribe más de `maxBytes`). Al pasarse de tiempo se corta también lo que haya lanzado: con la
// instalación de npm, lo que se lanza es node y Codex es su hijo.
function output({ file, args, env, cwd, shell = false, timeout = 15000, maxBytes = 8 * 1024 * 1024, onChild = () => {} }) {
  return new Promise((resolve) => {
    let child;
    try {
      child = cp.spawn(file, args, { cwd, env, windowsHide: true, shell, stdio: ['ignore', 'pipe', 'ignore'] });
      onChild(child);
    } catch { resolve(null); return; }
    let text = '';
    let done = false;
    const finish = (result, cut) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (cut) killTree(child);
      resolve(result);
    };
    const timer = setTimeout(() => finish(null, true), timeout);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { text += chunk; if (text.length > maxBytes) finish(null, true); });
    child.on('error', () => finish(null, false));
    child.on('close', (code) => finish(code === 0 ? text : null, false));
  });
}

// ── Lo que se sabe y lo que se avisa ────────────────────────────────

// Lo guardado en state.json, comprobado otra vez: nada de lo que no valga se usa.
function load(raw) {
  const saved = { claude: [], codex: null, news: [] };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return saved;
  if (Array.isArray(raw.claude)) {
    for (const entry of raw.claude.slice(0, MAX_PROFILES)) {
      const list = entry && typeof entry === 'object' ? claudeFamilies(entry.list) : null;
      if (list && typeof entry.profile === 'string' && PROFILE.test(entry.profile) && !saved.claude.some((c) => c.profile === entry.profile)) {
        saved.claude.push({ profile: entry.profile, at: Number(entry.at) || 0, list });
      }
    }
  }
  const codex = raw.codex && typeof raw.codex === 'object' ? codexCatalog(raw.codex.list) : null;
  if (codex) saved.codex = { at: Number(raw.codex.at) || 0, login: typeof raw.codex.login === 'number' ? raw.codex.login : null, list: codex };
  if (Array.isArray(raw.news)) saved.news = raw.news.map((text) => clean(text, 160)).filter(Boolean).slice(-MAX_NEWS);
  return saved;
}

// Las familias en el orden de siempre (opus, sonnet, haiku, fable) y, detrás, las que aparezcan.
function ordered(list) {
  const rank = (f) => { const at = CLAUDE_FIXED.findIndex((x) => x.alias === f.alias); return at < 0 ? CLAUDE_FIXED.length : at; };
  return [...list].sort((a, b) => rank(a) - rank(b));
}

// store: state.json · askClaude() y askCodex(): lo que contestan (o null) · profile(): la cuenta de
// Claude en uso · codexLogin(): la huella de la sesión de Codex (cambia al entrar con otra cuenta) ·
// remapped(): ¿la configuración del usuario cambia a qué modelo lleva cada familia de Claude? ·
// send: a la ventana · log: al registro de la app.
function createModels({ store, askClaude, askCodex, profile = () => 'principal', codexLogin = () => null, remapped = () => false, send = () => {}, log = () => {}, now = Date.now }) {
  const saved = load(store.get('models', null));
  let queue = Promise.resolve();
  let checkedAt = 0;
  let asking = null; // la huella de Codex por la que ya se ha vuelto a preguntar

  // El catálogo de Codex, si es de la sesión de ahora. Si se ha entrado con otra cuenta, el de la
  // anterior no vale (puede tener modelos que esta no tiene): se trabaja con los de siempre y se
  // pregunta otra vez.
  function codexList() {
    if (!saved.codex) return null;
    const login = codexLogin();
    if (saved.codex.login === login) return saved.codex.list;
    if (asking !== login) {
      asking = login;
      setImmediate(() => { refresh({ claude: false }); });
    }
    return null;
  }

  // Las familias de Claude de una cuenta: [{ alias, id, name }].
  function claude(who = profile()) {
    const mine = saved.claude.find((c) => c.profile === who);
    return ordered(mine ? mine.list : CLAUDE_FIXED).map((f) => ({ ...f }));
  }
  // El modelo de Codex para una tarea: 'review' o 'map'.
  const codexModel = (role) => pickCodex(codexList(), CODEX_FIXED[role] || CODEX_FIXED.review);
  const codexName = (id) => ((codexList() || []).find((m) => m.id === id) || { name: id }).name;
  // El esfuerzo que se le puede pedir a ese modelo, lo más cerca posible del que se quería.
  const codexEffort = (model, wanted = CODEX_EFFORT) => fitEffort(codexList(), model, wanted);
  const codexNow = () => Object.fromEntries(Object.keys(CODEX_FIXED).map((role) => { const id = codexModel(role); return [role, { id, name: codexName(id) }]; }));
  // claudeKnown: ¿se sabe a qué modelo lleva cada familia en las pestañas? Solo con la lista que dio
  // Claude Code para esta cuenta y si la configuración del usuario no las cambia (la pregunta se hace
  // sin su configuración: con ANTHROPIC_DEFAULT_OPUS_MODEL, «opus» sería otro modelo en la pestaña).
  const known = () => { try { return saved.claude.some((c) => c.profile === profile()) && !remapped(); } catch { return false; } };
  // Con el de seguridad (que la barra enseña mientras revisa el código o da una opinión de seguridad).
  const snapshot = () => ({ claude: claude(), claudeKnown: known(), codex: { ...codexNow(), security: { id: codexSecurity(), name: codexName(codexSecurity()) } }, news: [...saved.news], checkedAt });
  // Lo que hay ahora, a la ventana (al cambiar de cuenta, sin esperar a que nadie conteste).
  const publish = () => { const now_ = snapshot(); send('models:update', now_); return now_; };

  function persist() {
    try { store.set('models', saved); } catch (err) { log(`modelos: no se han podido guardar (${err.message})`); }
  }
  const safe = async (ask) => { try { return await ask(); } catch { return null; } };

  async function once({ claude: withClaude = true, codex: withCodex = true } = {}) {
    const who = profile();
    const login = codexLogin(); // de quién será el catálogo de Codex que llegue
    if (withCodex) asking = login; // ya se está preguntando por esta sesión
    const before = { claude: claude(who), codex: codexNow() };
    const [rawClaude, rawCodex] = await Promise.all([withClaude ? safe(askClaude) : null, withCodex ? safe(askCodex) : null]);
    const families = withClaude ? claudeFamilies(rawClaude) : null;
    const catalog = withCodex ? codexCatalog(rawCodex) : null;
    if (withClaude && !families) log('modelos: Claude Code no ha dicho qué modelos ofrece; se sigue con los que ya se sabían');
    if (withCodex && !catalog) log('modelos: Codex no ha dicho qué modelos ofrece; se sigue con los que ya se sabían');
    if (!families && !catalog) return publish(); // la ventana se pone igualmente con lo de esta cuenta
    const news = [];
    if (families && PROFILE.test(who)) {
      const rest = saved.claude.filter((c) => c.profile !== who);
      saved.claude = [...rest.slice(-(MAX_PROFILES - 1)), { profile: who, at: now(), list: families }];
      // Solo se avisa de la cuenta que se está usando.
      if (profile() === who) {
        for (const f of claude(who)) {
          const old = before.claude.find((x) => x.alias === f.alias);
          if (!old) news.push(`${f.name} (nuevo)`);
          else if (old.id !== f.id) news.push(`${f.name} (antes ${old.name})`);
        }
      }
    }
    if (catalog) {
      saved.codex = { at: now(), login, list: catalog };
      const after = codexNow();
      for (const role of Object.keys(CODEX_FIXED)) {
        if (after[role].id !== before.codex[role].id) news.push(`${after[role].name} en Codex, ${ROLE_TEXT[role]} (antes ${before.codex[role].name})`);
      }
    }
    if (news.length) saved.news = [...saved.news, ...news.map((text) => clean(text, 160))].slice(-MAX_NEWS);
    checkedAt = now();
    persist();
    const picks = codexNow();
    log(`modelos: Claude ofrece ${claude(who).map((f) => f.name).join(', ')}${families ? '' : ' (sin comprobar ahora)'} · Codex: ${picks.review.id} para revisar y ${picks.map.id} para el mapa${catalog ? '' : ' (sin comprobar ahora)'}${news.length ? ` · cambios: ${news.join('; ')}` : ''}`);
    return publish();
  }

  // Pregunta otra vez (las dos casas, o solo una). Las comprobaciones van de una en una.
  function refresh(what) {
    const run = queue.then(() => once(what));
    queue = run.catch((err) => { log(`modelos: la comprobación ha fallado (${err.message})`); });
    return run.catch(() => snapshot());
  }
  // El aviso ya se ha enseñado.
  function seen() {
    if (!saved.news.length) return;
    saved.news = [];
    persist();
  }

  // El modelo para audio y vídeo, o null si no hay ninguno que lo entienda.
  const codexMedia = () => mediaModel(codexList(), codexModel('review'));
  // El de la seguridad: la segunda opinión de ese ámbito y la revisión del código al terminar.
  const codexSecurity = () => securityModel(codexList(), codexModel('review'));
  return { refresh, publish, claude, codexModel, codexEffort, codexMedia, codexSecurity, snapshot, seen };
}

// Para lo que toca a seguridad, gpt-6.2-astra mientras Codex lo ofrezca (y no lo esconda); si no, el de
// siempre. Medido el 2026-12-16: en la revisión de los cambios, gpt-6.3-astra no señaló ningún fallo de
// seguridad en 6 de 6 (dos apps con 7 y 8 puestos a propósito; solo los de funcionamiento, sin decir
// nada) y en la auditoría se negaba; gpt-6.2-astra los encontró todos en 5 de 5 (tarda unos 50 s en
// vez de 30). Sin catálogo, el de siempre (que entonces ya es gpt-6.2-astra).
const SECURITY_PIN = 'gpt-6.2-astra';
function securityModel(list, fallback) {
  if (!Array.isArray(list) || !list.length) return fallback;
  return list.some((m) => m && m.id === SECURITY_PIN && !m.hidden) ? SECURITY_PIN : fallback;
}

module.exports = { createModels, claudeFamilies, codexCatalog, mediaModel, pickCodex, fitEffort, securityModel, exchange, probeClaude, probeCodex, CLAUDE_FIXED, CODEX_FIXED, CODEX_EFFORT, SECURITY_PIN };
