// ── Tareas programadas y temporizadores de cada pestaña (la lógica, sin pantalla) ──
// Se prueba en test/tareas-programadas.test.js; ui/crons.js la conecta con las pestañas (el reloj con
// número y su tarjeta). Lo que llega (ev.crons) lo prepara src/main/cron-events.js.
//
// La cuenta sale de lo que dice Claude Code, no de adivinar: crear y borrar se apuntan al momento, y
// cada vez que Claude se para llega la lista entera de la sesión (op 'sync'), que manda: se conserva lo
// que ya se sabía de cada tarea (su próxima hora), se añade lo que no se conocía y se quita lo que
// falta. Si esa lista no llega (un Claude Code antiguo), no se toca nada.
// Son de la conversación, no del proceso: al retomarla, Claude Code las recupera. Por eso no se
// olvidan al reiniciar la sesión, sino al cambiar de conversación (otro session_id) o cerrar la pestaña.

const MINUTE = 60 * 1000;
const DAYS = ['domingos', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábados']; // «los lunes», «los sábados»
const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const LOOPS = new Set(['<<autonomous-loop-dynamic>>', '<<autonomous-loop>>']);

// Un campo de cron («*/5», «1-5», «0,30», «7») → sus valores, o null si no se entiende.
function field(text, min, max) {
  const values = new Set();
  for (const part of String(text).split(',')) {
    const m = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(part);
    if (!m) return null;
    const step = m[2] ? Number(m[2]) : 1;
    let from = min;
    let to = max;
    if (m[1] !== '*') {
      const [a, b] = m[1].split('-').map(Number);
      from = a;
      to = b === undefined ? (m[2] ? max : a) : b;
    }
    if (!step || from < min || to > max || from > to) return null;
    for (let v = from; v <= to; v += step) values.add(v);
  }
  return values.size ? values : null;
}

// «M H día mes día-de-la-semana» → sus cinco campos (el domingo vale 0 y 7), o null.
export function parseCron(expr) {
  const parts = String(expr || '').trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const minute = field(parts[0], 0, 59);
  const hour = field(parts[1], 0, 23);
  const dom = field(parts[2], 1, 31);
  const month = field(parts[3], 1, 12);
  const dow = field(parts[4], 0, 7);
  if (!minute || !hour || !dom || !month || !dow) return null;
  if (dow.has(7)) { dow.add(0); dow.delete(7); }
  return { minute, hour, dom, month, dow, anyDom: parts[2] === '*', anyDow: parts[4] === '*', parts };
}

// La siguiente coincidencia del horario después de `from` (hora local), o null. Sin el desfase que
// le añade Claude Code a cada tarea: es una hora aproximada.
export function nextRun(expr, from) {
  const c = typeof expr === 'string' ? parseCron(expr) : expr;
  if (!c) return null;
  const start = new Date(from + MINUTE);
  start.setSeconds(0, 0);
  const day = new Date(start.getFullYear(), start.getMonth(), start.getDate());
  for (let i = 0; i < 366 * 5; i += 1, day.setDate(day.getDate() + 1)) {
    if (!c.month.has(day.getMonth() + 1)) continue;
    const inDom = c.dom.has(day.getDate());
    const inDow = c.dow.has(day.getDay());
    // Como en cron: con los dos puestos, vale cualquiera de ellos.
    if (c.anyDom || c.anyDow ? !(inDom && inDow) : !(inDom || inDow)) continue;
    const first = i === 0;
    for (const h of [...c.hour].sort((a, b) => a - b)) {
      if (first && h < start.getHours()) continue;
      for (const m of [...c.minute].sort((a, b) => a - b)) {
        if (first && h === start.getHours() && m < start.getMinutes()) continue;
        return new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m).getTime();
      }
    }
  }
  return null;
}

const clock = (ms) => { const d = new Date(ms); return `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`; };
const sameDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
// «hoy», «mañana» o «el 12 dic», visto desde `now`.
export function dayText(ms, now) {
  const d = new Date(ms);
  const today = new Date(now);
  if (sameDay(d, today)) return 'hoy';
  if (sameDay(d, new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1))) return 'mañana';
  return `el ${d.getDate()} ${MONTHS[d.getMonth()]}`;
}
const list = (items) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} y ${items[items.length - 1]}`);
const one = (set) => (set.size === 1 ? [...set][0] : null);

// El horario de una tarea que se repite, con palabras de todos los días; si no es de los corrientes,
// la expresión tal cual.
export function repeatText(expr) {
  const c = parseCron(expr);
  if (!c) return expr ? `Horario: ${expr}` : 'Se repite';
  const [m, h, dom, mon, dow] = c.parts;
  const every = (text, unit, units) => { const n = /^\*\/(\d+)$/.exec(text); return n ? (n[1] === '1' ? `Cada ${unit}` : `Cada ${n[1]} ${units}`) : null; };
  const allDays = dom === '*' && mon === '*' && dow === '*';
  if (allDays && h === '*') {
    if (m === '*') return 'Cada minuto';
    const mins = every(m, 'minuto', 'minutos');
    if (mins) return mins;
    if (one(c.minute) !== null) return 'Cada hora';
  }
  const minute = one(c.minute);
  if (allDays && minute !== null) {
    const hours = every(h, 'hora', 'horas');
    if (hours) return hours;
  }
  const hour = one(c.hour);
  if (minute === null || hour === null || mon !== '*') return `Horario: ${expr}`;
  const at = `a las ${hour}:${String(minute).padStart(2, '0')}`;
  if (dom === '*' && dow === '*') return `Cada día ${at}`;
  if (dom === '*') {
    if (dow === '1-5') return `De lunes a viernes ${at}`;
    if (/^\d(,\d)*$/.test(dow)) return `Los ${list([...c.dow].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map((d) => DAYS[d]))} ${at}`;
  } else if (dow === '*' && one(c.dom) !== null) {
    return `El día ${one(c.dom)} de cada mes ${at}`;
  }
  return `Horario: ${expr}`;
}

// Lo que falta, para la derecha de cada fila: «en 3 min», «en 1 h 21 min», «mañana»…
export function untilText(at, now) {
  const left = at - now;
  if (left <= 0) return 'le toca ya';
  if (left < MINUTE) return 'en menos de 1 min';
  const mins = Math.round(left / MINUTE);
  if (mins < 60) return `en ${mins} min`;
  if (mins < 24 * 60 && sameDay(new Date(at), new Date(now))) return `en ${Math.floor(mins / 60)} h${mins % 60 ? ` ${mins % 60} min` : ''}`;
  return dayText(at, now);
}

// ¿Es esa tarea de una vez el temporizador que se acaba de poner? Por su hora exacta o, si no la
// trae (la lista de una parada), por el minuto y la hora de su horario. Y con la misma orden.
function isWake(job, wake) {
  if (job.recurring || job.prompt !== wake.prompt) return false;
  if (job.nextAt !== null) return Math.abs(job.nextAt - wake.at) < MINUTE;
  const c = parseCron(job.cron);
  const d = new Date(wake.at);
  return Boolean(c) && one(c.minute) === d.getMinutes() && one(c.hour) === d.getHours();
}

export function createCronJobs(now = () => Date.now()) {
  const tabs = new Map(); // pestaña → { session, jobs: Map(id → tarea), wake: temporizador aún sin número }
  const signature = (st) => (st ? JSON.stringify([[...st.jobs.values()], st.wake]) : '');

  // La lista entera manda: se conserva lo sabido de cada número y se casa el temporizador pendiente.
  function replace(st, incoming) {
    const old = st.jobs;
    st.jobs = new Map();
    let wake = st.wake;
    for (const raw of incoming) {
      const prev = old.get(raw.id);
      const job = { ...raw, nextAt: raw.nextAt !== null ? raw.nextAt : prev ? prev.nextAt : null, kind: prev ? prev.kind : null, reason: prev ? prev.reason : '' };
      if (wake && !prev && isWake(job, wake)) {
        Object.assign(job, { kind: 'wake', reason: wake.reason, nextAt: wake.at });
        wake = null;
      }
      st.jobs.set(job.id, job);
    }
    st.wake = null; // si no ha casado con ninguna, ya no existe (saltó o se canceló)
  }

  // → true si ha cambiado lo que hay que enseñar.
  function hook(tabId, ev) {
    if (!ev) return false;
    let st = tabs.get(tabId) || null;
    const before = signature(st);
    // Otra conversación en la pestaña (/clear, una nueva): sus tareas no son las de antes.
    if (st && st.session && ev.sessionId && ev.sessionId !== st.session && (ev.event === 'UserPromptSubmit' || ev.event === 'Stop')) st = null;
    const change = ev.crons;
    if (change && typeof change === 'object') {
      if (!st) st = { session: null, jobs: new Map(), wake: null };
      if (ev.sessionId && (ev.event === 'UserPromptSubmit' || ev.event === 'Stop' || !st.session)) st.session = ev.sessionId;
      if (change.op === 'add' && change.job) st.jobs.set(change.job.id, { ...change.job, kind: null, reason: '' });
      else if (change.op === 'remove') st.jobs.delete(change.id);
      else if ((change.op === 'list' || change.op === 'sync') && Array.isArray(change.jobs)) replace(st, change.jobs);
      else if (change.op === 'wake' || change.op === 'wakeStop') {
        // Solo hay un temporizador: el nuevo sustituye al anterior, y parar lo quita.
        for (const [id, job] of st.jobs) if (job.kind === 'wake') st.jobs.delete(id);
        st.wake = change.op === 'wake' ? { at: change.at, prompt: change.prompt || '', reason: change.reason || '' } : null;
      }
    }
    if (st && (st.jobs.size || st.wake)) tabs.set(tabId, st); else tabs.delete(tabId);
    return signature(tabs.get(tabId) || null) !== before;
  }

  // Para la tarjeta, de la que antes toca a la que más tarde: [{ id, kind ('repeat', 'once' o 'wake'),
  // what, when, at (ms o null), approx (la hora es calculada, sin el desfase de Claude Code), due }].
  function listOf(tabId) {
    const st = tabs.get(tabId);
    if (!st) return [];
    const t = now();
    const rows = [...st.jobs.values()].map((job) => {
      const kind = job.kind === 'wake' ? 'wake' : job.recurring ? 'repeat' : 'once';
      let at = job.nextAt;
      let approx = false;
      // Una que se repite y cuya hora ya pasó, o de la que no llegó la hora: la siguiente del horario.
      if (at === null || (job.recurring && at <= t)) { at = nextRun(job.cron, t); approx = at !== null; }
      return { id: job.id, kind, what: whatOf(job.prompt, job.reason), when: whenOf(kind, job.cron, at, t), at, approx, due: at !== null && at <= t };
    });
    if (st.wake) rows.push({ id: 'wake', kind: 'wake', what: whatOf(st.wake.prompt, st.wake.reason), when: whenOf('wake', '', st.wake.at, t), at: st.wake.at, approx: false, due: st.wake.at <= t });
    return rows.sort((a, b) => (a.at === null) - (b.at === null) || a.at - b.at);
  }

  const count = (tabId) => { const st = tabs.get(tabId); return st ? st.jobs.size + (st.wake ? 1 : 0) : 0; };
  const forget = (tabId) => tabs.delete(tabId);
  return { hook, list: listOf, count, forget };
}

// Qué hace: su orden, o por qué se despierta (el motivo que apunta Claude al poner el temporizador).
function whatOf(prompt, reason) {
  if (reason) return reason;
  if (LOOPS.has(prompt)) return 'Claude sigue por su cuenta con lo que estaba haciendo';
  return prompt || 'Sin descripción';
}

function whenOf(kind, cron, at, now) {
  if (kind === 'repeat') return repeatText(cron);
  const day = at !== null ? `${dayText(at, now)} a las ${clock(at)}` : cron ? `horario ${cron}` : '';
  const text = kind === 'wake' ? `Temporizador${day ? `: ${day}` : ''}` : `${day ? `${day}, ` : ''}una sola vez`;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// El resumen para quien no ve la tarjeta (lectores de pantalla y el texto de la pestaña).
export function summary(rows, now) {
  if (!rows.length) return '';
  const head = rows.length === 1 ? '1 tarea programada' : `${rows.length} tareas programadas`;
  return `${head}: ${rows.slice(0, 5).map((r) => `${r.what} (${r.when.toLowerCase()}${r.at !== null ? `, ${untilText(r.at, now)}` : ''})`).join('; ')}${rows.length > 5 ? '…' : ''}`;
}

export const timeOf = clock;
