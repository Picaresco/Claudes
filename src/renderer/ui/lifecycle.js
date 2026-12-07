// ── Arrancar y reiniciar la sesión de una pestaña: la lógica, sin nada de la pantalla ──
// (se prueba en test/arranque.test.js; sessions.js, views.js y session-events.js la usan)

import { wrote } from './account-switch.js';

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
// abre /clear), y es de la cuenta con la que trabaja esa sesión (view.profile; account-switch.js).
// Devuelve si ha cambiado algo que guardar.
export function seen(view, ev) {
  if (!ev.sessionId || !['UserPromptSubmit', 'Stop'].includes(ev.event)) return false;
  view.mode = 'resume';
  const owned = wrote(view.tab, ev.sessionId, view.profile);
  if (view.tab.sessionId === ev.sessionId) return owned;
  view.tab.sessionId = ev.sessionId;
  delete view.tab.fresh; // la marca de «empezar otra» era para la conversación anterior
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

// Lo que se teclea en una sesión cerrada: 'again' (otra vez igual), 'new' (conversación nueva) o null.
export function keyAfterExit(view, data) {
  if (!view.exited) return null;
  if (data === '\r') return 'again';
  return view.resumeFailed && (data === 'n' || data === 'N') ? 'new' : null;
}
