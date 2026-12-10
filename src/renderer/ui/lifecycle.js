// ── Arrancar y reiniciar la sesión de una pestaña: la lógica, sin nada de la pantalla ──
// (se prueba en test/arranque.test.js; sessions.js, views.js y session-events.js la usan)

const RESUME_FAIL_MS = 8000; // si se cierra con error antes de esto, es que no la ha podido retomar

// ¿Se puede arrancar? No, si ya lo está, si se ha cerrado sola (espera a Intro) o mientras se
// cierra para dormirse o reiniciarse: entonces la arranca quien la ha cerrado.
export const canStart = (view) => !view.started && !view.exited && !view.stopping;

// Cierra la sesión y la vuelve a arrancar. Si se cruzan dos (p. ej. cambiar el modelo y empezar
// una conversación nueva), solo la arranca el último en terminar, con lo que haya preparado
// cada uno. view.run dice qué arranque es el actual: lo que conteste otro ya no cuenta.
// kill() la cierra; exists(): ¿sigue la pestaña?; prepare(): lo que cambia para el próximo
// arranque; reset() limpia la terminal; start() la arranca (o la deja dormida).
export async function restart(view, { kill, exists, prepare = () => {}, reset, start }) {
  view.started = false;
  view.exited = false;
  view.run = (view.run || 0) + 1;
  view.stopping = (view.stopping || 0) + 1;
  try { await kill(); } finally { view.stopping -= 1; }
  if (!exists()) return;
  prepare();
  if (view.stopping) return;
  reset();
  start();
}

// Tras arrancar: la conversación que guarda la pestaña y cómo arrancará la próxima vez. Una
// conversación nueva no existe hasta su primer mensaje (seen): hasta entonces, la pestaña sigue
// unida a la que tenía. Si la nueva la has pedido tú, al reiniciarla vuelve a ser una nueva.
export function afterStart(current, res, mode) {
  if (res.resumed || !current) return { sessionId: res.sessionId, mode: 'resume' };
  return { sessionId: current, mode: mode === 'new' ? 'new' : 'resume' };
}

// Un mensaje o una respuesta en la sesión: su conversación es ya la de la pestaña (también la que
// abre /clear, o la copia que hace Claude Code al pasarla a otra cuenta). Devuelve si ha cambiado.
export function seen(view, ev) {
  if (!ev.sessionId || !['UserPromptSubmit', 'Stop'].includes(ev.event)) return false;
  view.mode = 'resume';
  if (view.tab.sessionId === ev.sessionId) return false;
  view.tab.sessionId = ev.sessionId;
  delete view.tab.fresh; // la marca de «empezar otra» (account-switch.js) era para la conversación anterior
  return true;
}

// Cuando Claude se cierra solo: si no ha podido retomar la conversación, y lo que se dice.
export function afterExit(view, code, now) {
  const failed = Boolean(view.resumed) && code !== 0 && now - view.startedAt < RESUME_FAIL_MS;
  return {
    failed,
    text: failed
      ? 'No se ha podido retomar la conversación, pero no se pierde. Pulsa Intro para volver a intentarlo, o N para empezar una nueva.'
      : 'La sesión de Claude se ha cerrado. Pulsa Intro para retomarla.',
  };
}

// Un arranque que no llega a lanzar Claude (res.ok es false): lo que se escribe en la terminal.
// Si es porque la conversación sigue abierta en el servicio de segundo plano de Claude Code (res.away,
// src/main/handoff.js), se explica y se apunta lo que se ofrece traer: Intro la trae, con ese mismo
// ofrecimiento como sí, y N empieza otra. → { error (en rojo), note, hint (lo que se puede pulsar) }
// y, si se ofrece traerla, changed (la pestaña ha pasado a tener esa conversación).
export function afterRefusal(view, res) {
  view.away = res.away || null;
  if (!view.away) return { error: res.error, note: null, hint: 'Pulsa Intro para reintentar.' };
  view.resumeFailed = true; // N empieza una nueva
  // La pestaña se queda con la conversación ofrecida (changed: hay que guardarlo). Una pestaña nueva
  // que iba a continuar «la última de la carpeta» aún no tenía ninguna: así Intro trae esa misma aunque
  // entretanto cambie cuál es la última, y al reabrir la app se vuelve a ofrecer. El sí no se guarda.
  let changed = false;
  if (view.tab && view.away.session) {
    changed = view.tab.sessionId !== view.away.session;
    view.tab.sessionId = view.away.session;
    view.mode = 'resume';
  }
  const busy = view.away.busy ? ' Ahora mismo está trabajando: al traerla, lo que esté haciendo se interrumpe.' : '';
  return {
    changed,
    error: res.error || null,
    note: `Esta conversación sigue abierta en segundo plano en Claude Code, fuera de ClaudHome, y mientras esté allí no se puede retomar aquí.${busy}`,
    hint: `Pulsa Intro para cerrarla allí y traerla a esta pestaña con todo su historial${res.error ? ' (otro intento)' : ''}, o N para empezar una conversación nueva y dejar aquella como está.`,
  };
}

// Un texto en líneas de `cols` columnas como mucho, sin partir palabras (la terminal parte por letras).
export function wrapText(text, cols) {
  const width = Math.max(20, cols | 0);
  const lines = [];
  let line = '';
  for (const word of String(text).split(' ')) {
    if (line && line.length + 1 + word.length > width) { lines.push(line); line = word; } else line = line ? `${line} ${word}` : word;
  }
  if (line) lines.push(line);
  return lines;
}

// Lo que se teclea en una sesión cerrada: 'again' (otra vez igual), 'back' (traer la conversación que
// está en segundo plano: afterRefusal), 'new' (conversación nueva) o null.
export function keyAfterExit(view, data) {
  if (!view.exited) return null;
  if (data === '\r') return view.away ? 'back' : 'again';
  return view.resumeFailed && (data === 'n' || data === 'N') ? 'new' : null;
}
