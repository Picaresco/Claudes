// ── Lo que trabaja en segundo plano y el Ctrl+B por ti (la lógica, sin pantalla) ──
// Se prueba en test/segundo-plano.test.js; ui/background.js lo conecta con las pestañas.
//
// 1. Las tareas en segundo plano de cada pestaña, para el chip de la cabecera («En segundo plano ·
//    2 · 4 min»). Empiezan con el PostToolUse que trae su número (backgroundStart, hooks.js) y
//    acaban con el aviso de que han terminado (finishedTasks), con TaskStop (stoppedTask) o al pararse
//    Claude si ya no están en su lista (backgroundList). Una lista que no ha llegado no quita nada.
// 2. Con una orden larga en marcha, lo que escribes espera a que termine, salvo que pulses Ctrl+B. Si
//    has pulsado Intro tú en esa pestaña, llega tu mensaje (UserPromptSubmit) y en la pantalla sale
//    «ctrl+b to run in background», se pide el Ctrl+B al proceso principal, que comprueba que esa
//    orden sigue en marcha antes de escribirlo (src/main/auto-background.js).

const SHELLS = new Set(['Bash', 'PowerShell']);
const ENDS = new Set(['Stop', 'StopFailure', 'Interrupted', 'SessionEnd']);
export const ENTER_MS = 4000; // de tu Intro a que llega tu mensaje (suele ser menos de un segundo)
export const WATCH_MS = 1500; // lo que se espera a que el aviso de Ctrl+B se vea en la pantalla
const HINT = /ctrl\+b to run in background/i;

// ¿Sale el aviso de Claude Code en estas filas (las de la pantalla viva, unidas las partidas)?
export const hintVisible = (lines) => (lines || []).some((line) => HINT.test(line));

// Qué hace cada una, si Claude lo ha dicho (hooks.js: la descripción de la orden).
const withWhat = (task, what) => (typeof what === 'string' && what ? { ...task, what } : task);

export function createBackgroundTasks(now = () => Date.now()) {
  const tabs = new Map(); // pestaña → Map(id → { label, what?, since })
  const begun = new Map(); // toolUseId → cuándo empezó (el tiempo cuenta desde ahí, no desde Ctrl+B)

  // → true si ha cambiado algo.
  function hook(tabId, ev) {
    if (!ev || ev.fromAgent) return false;
    if (ev.event === 'PreToolUse' && ev.toolUseId) {
      begun.set(ev.toolUseId, now());
      if (begun.size > 50) begun.delete(begun.keys().next().value);
    }
    const mine = tabs.get(tabId) || new Map();
    const before = [...mine.keys()].join('|');
    const start = ev.backgroundStart;
    if (start && typeof start.id === 'string' && !mine.has(start.id)) mine.set(start.id, withWhat({ label: String(start.label || 'Una tarea'), since: begun.get(ev.toolUseId) || now() }, start.what));
    if (ev.event === 'PostToolUse' || ev.event === 'PostToolUseFailure') begun.delete(ev.toolUseId);
    for (const id of [...(ev.finishedTasks || []), ev.stoppedTask]) if (id) mine.delete(id);
    if (ev.event === 'Stop' && Array.isArray(ev.backgroundList)) {
      const running = new Set(ev.backgroundList.map((t) => t && t.id).filter(Boolean));
      for (const id of [...mine.keys()]) if (!running.has(id)) mine.delete(id);
      for (const t of ev.backgroundList) {
        if (!t || !t.id) continue;
        if (!mine.has(t.id)) mine.set(t.id, withWhat({ label: String(t.label || 'Una tarea'), since: now() }, t.what));
        else if (t.what && !mine.get(t.id).what) mine.set(t.id, withWhat(mine.get(t.id), t.what)); // la lista trae la descripción
      }
    }
    if (mine.size) tabs.set(tabId, mine); else tabs.delete(tabId);
    return [...mine.keys()].join('|') !== before;
  }

  // De la más antigua a la más nueva: [{ id, label, since }].
  const list = (tabId) => [...(tabs.get(tabId) || new Map())].map(([id, t]) => ({ id, ...t })).sort((a, b) => a.since - b.since);
  const count = (tabId) => (tabs.get(tabId) || new Map()).size;
  const any = () => tabs.size > 0;
  const forget = (tabId) => tabs.delete(tabId);
  return { hook, list, count, any, forget };
}

// Lo que dice el chip, corto: cuántas tareas y los minutos que lleva la más antigua. Las órdenes, que
// pueden ser larguísimas, en la lista que sale al pulsarlo (head y rows, cada una con su tiempo). null
// si no hay ninguna.
const minutes = (ms) => {
  const m = Math.floor(Math.max(0, ms) / 60000);
  if (m < 1) return '<1 min';
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
};
export function chipSummary(list, now) {
  if (!list || !list.length) return null;
  const since = Math.min(...list.map((t) => t.since));
  const head = `${list.length === 1 ? '1 tarea' : `${list.length} tareas`} en segundo plano`;
  const sorted = [...list].sort((a, b) => a.since - b.since);
  return {
    count: String(list.length),
    time: minutes(now - since),
    head,
    // Cada una con lo que hace; si Claude no lo ha dicho, su orden. La orden, para el ratón.
    rows: sorted.map((t) => (t.what ? { label: t.what, time: minutes(now - t.since), command: t.label } : { label: t.label, time: minutes(now - t.since) })),
  };
}

// Dónde va la lista: debajo del chip pulsado (el de la barra o el de un lado de la vista dividida),
// corrida a la izquierda lo que haga falta para no salirse de la ventana (8 px de margen).
export function placeMenu(chip, width, viewport) {
  const left = Math.max(8, Math.min(Math.round(chip.left), Math.floor(viewport - 8 - width)));
  return { left, top: Math.round(chip.bottom) + 6 };
}

// Al cerrar con «Guardar estado y cerrar» (lo único que corta lo que sigue en segundo plano): lo que se
// añade a la petición de resumen para que Claude pare lo que tiene en segundo plano y deje anotado cómo
// seguir. Un texto fijo, sin los nombres de las órdenes (salen de lo que se ejecutó y no deben llegar
// como instrucción) y para todas, no solo las que sepa ClaudHome: Claude conoce sus tareas.
export function wrapUpNote(list) {
  if (!list || !list.length) return '';
  return ' Además, tienes órdenes o tareas en segundo plano que se cortarán al cerrar: páralas todas y apunta en el resumen qué era cada una, en qué punto iba y cómo volver a lanzarla para seguir cuando vuelva.';
}

// screenOf(tabId) → filas de la pantalla viva · onWrite(tabId, fn) → cómo dejar de escuchar lo que
// pinta la terminal · request(tabId, toolUseId) → pide el Ctrl+B · after(ms, fn) → cómo cancelarlo.
export function createAutoBackground({ now = () => Date.now(), screenOf, onWrite, request, after }) {
  const state = new Map(); // pestaña → { shell (toolUseId de la orden en marcha), enterAt, asked }
  const st = (tabId) => {
    if (!state.has(tabId)) state.set(tabId, { shell: null, enterAt: null, asked: null });
    return state.get(tabId);
  };

  // Lo que tecleas en la terminal de esa pestaña (no lo que escribe la app por su cuenta).
  function key(tabId, data) {
    const s = st(tabId);
    if (data === '\r') s.enterAt = now(); // Intro, sin Mayúsculas (eso es otra línea)
    else if (['\x1b', '\x03', '\x02'].includes(data)) s.enterAt = null; // Esc, Ctrl+C o tu propio Ctrl+B
  }

  function watch(tabId, shell) {
    const s = st(tabId);
    s.asked = shell; // una vez por orden
    let done = false;
    let stopWatching = () => {};
    let stopTimer = () => {};
    const finish = () => { done = true; stopWatching(); stopTimer(); };
    const look = () => {
      if (done) return;
      if (s.shell !== shell) { finish(); return; } // ya ha terminado (o es otra)
      if (hintVisible(screenOf(tabId))) { finish(); request(tabId, shell); }
    };
    stopWatching = onWrite(tabId, look) || (() => {});
    stopTimer = after(WATCH_MS, finish) || (() => {});
    look();
  }

  function hook(tabId, ev) {
    if (!ev || ev.fromAgent) return;
    const s = st(tabId);
    if (ev.event === 'PreToolUse') {
      s.shell = SHELLS.has(ev.toolName) && ev.toolUseId && !ev.background ? ev.toolUseId : null;
    } else if (ev.event === 'PostToolUse' || ev.event === 'PostToolUseFailure') {
      if (!ev.toolUseId || ev.toolUseId === s.shell) s.shell = null;
    } else if (ENDS.has(ev.event)) {
      s.shell = null;
    } else if (ev.event === 'UserPromptSubmit' && !ev.agentReport) {
      const yours = s.enterAt !== null && now() - s.enterAt <= ENTER_MS;
      s.enterAt = null;
      if (yours && s.shell && s.asked !== s.shell) watch(tabId, s.shell);
    }
  }

  const forget = (tabId) => state.delete(tabId);
  return { key, hook, forget };
}
