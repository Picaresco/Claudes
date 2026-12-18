// Límites de uso del plan de Claude (el semanal y, si lo hay, el de 5 horas), tokens
// gastados en cada periodo y tokens de la conversación de cada pestaña, para la
// barra inferior.
//
// - El porcentaje usado y cuándo se renueva cada límite los da Claude Code a la línea
//   de estado (rate_limits.seven_day y rate_limits.five_hour) tras cada respuesta. Son
//   de la cuenta: incluyen lo usado en claude.ai o en otros equipos. Con una clave de
//   API no hay límites del plan y no llegan.
// - Los tokens se cuentan en las conversaciones que Claude Code guarda en este equipo
//   (~/.claude/projects/**/*.jsonl), dentro o fuera de ClaudHome. Cada respuesta del
//   modelo se apunta en varias líneas con el mismo uso, así que se cuenta una vez. Las
//   respuestas de los subagentes llevan el identificador de su conversación y suman en ella.
// - Los archivos se leen solo por donde iban la vez anterior: lo nuevo desde entonces.
// - Tras cada respuesta se miran solo las conversaciones de las pestañas abiertas; la
//   carpeta entera (lo de fuera de ClaudHome, las conversaciones nuevas) se recorre cada minuto.
const fs = require('fs');
const path = require('path');
const { configDir } = require('./claude-config');

const HOUR = 60 * 60 * 1000;
const WINDOWS = { five_hour: 5 * HOUR, seven_day: 7 * 24 * HOUR };
const KEEP = 8 * 24 * HOUR; // respuestas que se guardan una a una (algo más de una semana)
const CHUNK = 4 * 1024 * 1024;
const NEWLINE = 0x0a;
const USAGE = Buffer.from('"usage"');
const SAME_WINDOW = 10 * 60 * 1000; // dos renovaciones tan cercanas son el mismo periodo
const CONFIRM_EVERY = 60 * 1000; // la hora de un dato que no cambia se pone al día como mucho cada minuto
const SETTLE = 60 * 1000; // un aviso que llega tarde lo hace por segundos: pasado esto, una lectura nueva es posterior
const MAX_SOURCES = 200; // pestañas de las que se recuerda lo último que dijeron
const FIELDS = ['input', 'output', 'cacheWrite', 'cacheRead'];

const projectsDir = () => path.join(configDir(), 'projects');

// Conversación a la que pertenece un archivo: <id>.jsonl o <id>\subagents\agent-….jsonl.
function sessionOfFile(file) {
  const dir = path.dirname(file);
  if (path.basename(dir) === 'subagents') return path.basename(path.dirname(dir));
  return path.basename(file, '.jsonl');
}

const emptyTotals = () => ({ input: 0, output: 0, cacheWrite: 0, cacheRead: 0, total: 0 });

// Instante de renovación en milisegundos: Claude Code lo da en segundos desde 1970.
function toMs(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value < 1e12 ? value * 1000 : value;
  if (typeof value === 'string') { const t = Date.parse(value); return Number.isNaN(t) ? null : t; }
  return null;
}

// De lo que recibe la línea de estado, los límites del plan (o null si no los trae).
function limitsFromStatus(data) {
  const raw = data && data.rate_limits;
  if (!raw || typeof raw !== 'object') return null;
  const out = {};
  for (const key of Object.keys(WINDOWS)) {
    const w = raw[key];
    const resetsAt = w && toMs(w.resets_at);
    if (!resetsAt || typeof w.used_percentage !== 'number') continue;
    out[key] = { pct: Math.max(0, Math.min(100, w.used_percentage)), resetsAt };
  }
  return Object.keys(out).length ? out : null;
}

// Lo que cambia en los datos de la línea de estado cada vez que Claude Code recibe una respuesta
// (el tiempo esperando a la API, el coste y los tokens de la última): si es igual que la vez
// anterior, no ha habido respuesta nueva y los límites son los de antes. null: no viene nada de eso.
function stampOf(data) {
  const cost = (data && data.cost) || {};
  const ctx = (data && data.context_window) || {};
  const parts = [cost.total_api_duration_ms, cost.total_cost_usd, ctx.total_input_tokens, ctx.total_output_tokens];
  return parts.some((v) => typeof v === 'number') ? parts.join('|') : null;
}

// Archivos .jsonl de las conversaciones (incluidas las de los subagentes).
async function listTranscripts(dir, depth = 0, out = []) {
  let entries;
  try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return out; }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) { if (depth < 3) await listTranscripts(full, depth + 1, out); }
    else if (entry.name.endsWith('.jsonl')) out.push(full);
  }
  return out;
}

class Limits {
  // openSessions: función que devuelve un Map pestaña → conversación de las pestañas abiertas.
  constructor({ store, send, log, openSessions }) {
    this.store = store;
    this.send = send;
    this.log = log;
    this.openSessions = openSessions || (() => new Map());
    // Los límites son de cada cuenta (profiles.js): los de cada perfil, y en la barra los del activo.
    this.byProfile = store.get('planLimitsByProfile', null) || {};
    const old = store.get('planLimits', null); // de antes de los perfiles: del principal
    if (old && !this.byProfile.principal) this.byProfile.principal = old;
    this.profile = 'principal';
    this.account = null; // { email, count }: con qué cuenta se trabaja y cuántas hay
    this.plan = this.byProfile[this.profile] || null; // { five_hour: { pct, resetsAt, at }, seven_day: {…} }; at: cuándo se leyó
    this.sources = new Map(); // pestaña → { stamp, values }: lo último que dijo (fromStatus)
    this.owners = new Map(); // «perfil:límite» → la pestaña que dio el dato guardado
    this.readAt = new Map(); // «perfil:límite» → cuándo se dio o se confirmó por última vez
    this.doubts = new Set(); // «perfil:límite» con una lectura más baja de otra pestaña, a falta de confirmar
    this.now = Date.now;
    this.files = new Map(); // archivo → bytes ya leídos
    this.skipped = new Set(); // archivos antiguos que no se han leído
    this.sessionFiles = new Map(); // conversación → sus archivos (el suyo y los de sus subagentes)
    this.answers = new Map(); // id de la respuesta → { t, session, input, output, cacheWrite, cacheRead }
    this.sessions = new Map(); // conversación → tokens de todas sus respuestas
    this.lastSent = '';
    this.running = null;
    this.fullPending = false;
    this.lastRun = 0;
    this.timer = null;
    this.ticker = null;
  }

  start() {
    // Cada minuto, el recorrido completo: lo gastado fuera de ClaudHome, las
    // conversaciones nuevas y el paso de la hora de renovación.
    this.ticker = setInterval(() => this.refresh({ full: true }), 60 * 1000);
    this.refresh({ full: true });
  }

  stop() {
    clearInterval(this.ticker);
    clearTimeout(this.timer);
  }

  // El perfil con el que trabajan las sesiones (al arrancar y al cambiar de cuenta).
  /** @param {string} id @param {object | null} [account] { email, count, index } de la cuenta en uso */
  setProfile(id, account = null) {
    this.profile = id || 'principal';
    this.account = account;
    this.plan = this.byProfile[this.profile] || null;
    this.publish();
  }

  // Los últimos límites conocidos de un perfil (para la lista de cuentas).
  planOf(id) {
    return this.byProfile[id] || null;
  }

  // El dato guardado de un límite lo acaba de dar (o de confirmar) esa pestaña.
  vouch(slot, source, now) {
    if (source) this.owners.set(slot, source); else this.owners.delete(slot);
    this.readAt.set(slot, now);
    this.doubts.delete(slot);
  }

  // ¿Vale una lectura nueva más baja que el dato guardado? De la pestaña que lo dio, sí: sus
  // respuestas llegan en orden. De otra, solo si a ella le ha cambiado el dato y además no puede
  // ser un aviso que llega tarde (con dos pestañas trabajando a la vez, la respuesta anterior puede
  // avisar después): o el guardado ya no es de ahora mismo, o es la segunda lectura seguida por debajo.
  lowers(slot, source, moved, now, savedAt) {
    if (this.owners.get(slot) === source) return true;
    const doubted = this.doubts.has(slot);
    if (!moved && !doubted) return false;
    if (doubted || now - (this.readAt.get(slot) || savedAt || 0) >= SETTLE) return true;
    this.doubts.add(slot);
    return false;
  }

  // Datos de la línea de estado de una pestaña: los límites son de la cuenta con la que arrancó
  // (profile; si no se sabe, la activa).
  //
  // source: la pestaña que lo manda. Claude Code repite su último dato sin que haya respuesta nueva
  // (al cambiar de modo, al caducar la caché…), y una sesión parada lo repite durante horas. Por
  // eso de cada pestaña se recuerda lo último que dijo: solo cuenta como lectura nueva (`live`) si
  // ha cambiado su contador de respuestas o el propio dato. Una lectura nueva puede
  // también bajar el porcentaje o acercar la renovación (cambio de plan, otra cuenta en el mismo
  // perfil); una repetida, nunca. Sin `source` no se sabe: solo sube.
  fromStatus(data, profile = this.profile, source = null) {
    const fresh = limitsFromStatus(data);
    if (!fresh) return;
    const id = profile || this.profile;
    const now = this.now();
    const merged = { ...(this.byProfile[id] || {}) };
    const said = source ? this.sources.get(source) : null; // { stamp, values } de su vez anterior
    const stamp = stampOf(data);
    const answered = !said || (stamp !== null && stamp !== said.stamp);
    let changed = false;
    for (const [key, w] of Object.entries(fresh)) {
      const slot = `${id}:${key}`;
      const old = merged[key];
      const before = said && said.values[key];
      const moved = !before || before.pct !== w.pct || Math.abs(before.resetsAt - w.resetsAt) >= SAME_WINDOW;
      // (Que cambie el dato también es una lectura nueva: al reiniciar la sesión, la primera del
      // proceso nuevo llega con los contadores otra vez a cero, igual que la del anterior.)
      const live = source ? answered || moved : false;
      const same = old && Math.abs(old.resetsAt - w.resetsAt) < SAME_WINDOW;
      let next = old;
      if (!old) next = { ...w, at: now };
      else if (source && !live) next = old; // repetido
      else if (!same && w.resetsAt > old.resetsAt) next = { ...w, at: now };
      // Una renovación más cercana: solo de una lectura nueva y de un periodo que sigue en curso.
      else if (!same) next = live && moved && w.resetsAt > now ? { ...w, at: now } : old;
      else if (w.pct > old.pct) next = { pct: w.pct, resetsAt: old.resetsAt, at: now };
      else if (w.pct < old.pct) next = live && this.lowers(slot, source, moved, now, old.at) ? { pct: w.pct, resetsAt: old.resetsAt, at: now } : old;
      else if (live) {
        // El mismo dato, confirmado por una respuesta nueva: sigue siendo de ahora.
        this.vouch(slot, source, now);
        if (!(now - old.at < CONFIRM_EVERY)) next = { ...old, at: now };
      }
      if (next !== old) {
        merged[key] = next;
        changed = true;
        this.vouch(slot, source, now);
      }
    }
    if (source) {
      this.sources.delete(source); // la más reciente, al final
      this.sources.set(source, { stamp, values: { ...(said ? said.values : {}), ...fresh } });
      if (this.sources.size > MAX_SOURCES) this.sources.delete(this.sources.keys().next().value);
    }
    if (!changed) return;
    this.byProfile = { ...this.byProfile, [id]: merged };
    this.store.set('planLimitsByProfile', this.byProfile);
    if (id !== this.profile) return;
    this.plan = merged;
    this.publish();
  }

  // Tras una respuesta llegan muchos avisos seguidos: se recuenta como mucho cada 10 s,
  // y solo las conversaciones de las pestañas abiertas.
  refreshSoon() {
    if (this.timer) return;
    const wait = Math.max(0, 10 * 1000 - (Date.now() - this.lastRun));
    this.timer = setTimeout(() => { this.timer = null; this.refresh(); }, wait);
  }

  // full: recorre toda la carpeta de conversaciones; si no, solo las de las pestañas abiertas.
  refresh({ full = false } = {}) {
    if (this.running) {
      if (full) this.fullPending = true; // el completo se hace al acabar el que está en marcha
      return this.running;
    }
    this.running = this.scan(full)
      .catch((err) => this.log(`límites de uso: no se han podido contar los tokens (${err.message})`))
      .then(() => this.publish())
      .finally(() => {
        this.running = null;
        this.lastRun = Date.now();
        if (this.fullPending) { this.fullPending = false; this.refresh({ full: true }); }
      });
    return this.running;
  }

  // Archivos de las conversaciones abiertas en una pestaña: los que ya se conocen y los
  // subagentes nuevos de cada una. Devuelve null si alguna todavía no se ha visto (una
  // conversación recién creada): entonces hay que recorrerlo todo para encontrarla.
  async openFiles(open) {
    const files = new Set();
    for (const session of open) {
      const known = this.sessionFiles.get(session);
      if (!known) return null;
      for (const file of known) {
        files.add(file);
        if (path.basename(file) === `${session}.jsonl`) {
          for (const sub of await listTranscripts(path.join(path.dirname(file), session), 2)) files.add(sub);
        }
      }
    }
    return [...files];
  }

  // Lee lo que se ha añadido a las conversaciones desde la vez anterior. Los archivos
  // antiguos se saltan, salvo los de las conversaciones abiertas en una pestaña; si uno
  // saltado vuelve a crecer (se ha retomado), se lee entero.
  async scan(full) {
    const since = Date.now() - KEEP;
    const open = new Set([...this.openSessions().values()].filter(Boolean));
    const files = (!full && await this.openFiles(open)) || await listTranscripts(projectsDir());
    for (const file of files) {
      let st;
      try { st = await fs.promises.stat(file); } catch { continue; }
      const session = sessionOfFile(file);
      if (!this.sessionFiles.has(session)) this.sessionFiles.set(session, new Set());
      this.sessionFiles.get(session).add(file);
      const known = this.files.has(file);
      let offset = this.files.get(file) || 0;
      if (this.skipped.has(file) && (st.size !== offset || open.has(session))) {
        this.skipped.delete(file);
        offset = 0;
      }
      if (st.size < offset) offset = 0; // archivo reescrito: se lee de nuevo
      if (known && st.size === offset) continue;
      if (!known && st.mtimeMs < since && !open.has(session)) {
        this.files.set(file, st.size);
        this.skipped.add(file);
        continue;
      }
      this.files.set(file, await this.readFrom(file, offset, st.size));
    }
    for (const [key, answer] of this.answers) if (answer.t < since) this.answers.delete(key);
  }

  // Devuelve hasta dónde se ha leído: el final de la última línea completa. Al abrir la app
  // son cientos de megas, así que las líneas se buscan en los bytes y solo se convierten a
  // texto las que nombran el uso (takeLines).
  async readFrom(file, start, end) {
    let handle;
    try { handle = await fs.promises.open(file, 'r'); } catch { return start; }
    const session = sessionOfFile(file);
    let pos = start;
    let carry = Buffer.alloc(0); // el principio de una línea que aún no ha acabado
    try {
      while (pos < end) {
        const size = Math.min(CHUNK, end - pos);
        const buffer = Buffer.allocUnsafe(carry.length + size);
        carry.copy(buffer);
        const { bytesRead } = await handle.read(buffer, carry.length, size, pos);
        if (!bytesRead) break;
        pos += bytesRead;
        const data = buffer.subarray(0, carry.length + bytesRead); // lo demás del búfer está sin escribir
        const cut = data.lastIndexOf(NEWLINE);
        if (cut >= 0) this.takeLines(data.subarray(0, cut + 1), session);
        carry = data.subarray(cut + 1);
      }
    } finally {
      await handle.close();
    }
    return pos - carry.length; // una línea a medio escribir se leerá la próxima vez
  }

  // `data`: líneas completas, cada una con su salto.
  takeLines(data, fileSession) {
    let hit = data.indexOf(USAGE);
    while (hit >= 0) {
      const end = data.indexOf(NEWLINE, hit);
      this.take(data.toString('utf8', data.lastIndexOf(NEWLINE, hit) + 1, end), fileSession);
      hit = data.indexOf(USAGE, end);
    }
  }

  take(line, fileSession) {
    if (!line.includes('"usage"') || !line.includes('"assistant"')) return;
    let entry;
    try { entry = JSON.parse(line); } catch { return; }
    const message = entry && entry.type === 'assistant' && entry.message;
    const u = message && message.usage;
    const t = Date.parse(entry.timestamp);
    if (!u || Number.isNaN(t) || message.model === '<synthetic>') return;
    const key = message.id ? `${message.id}:${entry.requestId || ''}` : entry.uuid;
    if (!key) return;
    const n = (v) => (Number.isFinite(v) && v > 0 ? v : 0);
    const session = typeof entry.sessionId === 'string' ? entry.sessionId : fileSession;
    const next = {
      t,
      session,
      input: n(u.input_tokens),
      output: n(u.output_tokens),
      cacheWrite: n(u.cache_creation_input_tokens),
      cacheRead: n(u.cache_read_input_tokens),
    };
    const old = this.answers.get(key);
    if (old) {
      // Las líneas de una misma respuesta repiten el uso; la última puede traer más salida.
      for (const f of FIELDS) next[f] = Math.max(next[f], old[f]);
      next.t = Math.min(t, old.t);
      next.session = old.session;
    }
    this.answers.set(key, next);
    // Tokens de la conversación: lo que aporta esta línea respecto a lo ya contado.
    if (!this.sessions.has(next.session)) this.sessions.set(next.session, emptyTotals());
    const totals = this.sessions.get(next.session);
    for (const f of FIELDS) {
      const delta = next[f] - (old ? old[f] : 0);
      totals[f] += delta;
      totals.total += delta;
    }
  }

  tokensBetween(from, to) {
    const sum = emptyTotals();
    for (const a of this.answers.values()) {
      if (a.t < from || a.t >= to) continue;
      for (const f of FIELDS) { sum[f] += a[f]; sum.total += a[f]; }
    }
    return sum;
  }

  // Lo que muestra la barra inferior. Pasada la hora de renovación, el periodo nuevo
  // empieza con el siguiente mensaje: hasta que llegue su porcentaje, solo hay tokens.
  snapshot() {
    const now = Date.now();
    let plan = null;
    if (this.plan) {
      plan = {};
      for (const [key, length] of Object.entries(WINDOWS)) {
        const w = this.plan[key];
        if (!w) continue;
        const expired = now >= w.resetsAt;
        plan[key] = {
          pct: expired ? null : Math.round(w.pct),
          resetsAt: w.resetsAt,
          at: typeof w.at === 'number' ? w.at : null, // cuándo se leyó (null: guardado por una versión anterior)
          expired,
          tokens: expired ? this.tokensBetween(w.resetsAt, now + HOUR) : this.tokensBetween(w.resetsAt - length, w.resetsAt),
        };
      }
      if (!Object.keys(plan).length) plan = null;
    }
    const conversations = {};
    for (const [tabId, session] of this.openSessions()) {
      const totals = session && this.sessions.get(session);
      if (totals) conversations[tabId] = { ...totals };
    }
    return { plan, conversations, account: this.account };
  }

  publish() {
    const snap = this.snapshot();
    const text = JSON.stringify(snap);
    if (text === this.lastSent) return;
    this.lastSent = text;
    this.send('limits:update', snap);
  }
}

module.exports = { Limits, limitsFromStatus };
