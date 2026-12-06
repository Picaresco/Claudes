// ── Estado de las sesiones y avisos ──────────────────────────────
import { askSummary, failedQuestion, statusBefore } from './closing.js';
import { WRAPUP_PROMPT } from './constants.js';
import { api } from './dom.js';
import { renderTabs, renderHeads, renderStatusbar } from './render.js';
import { codexWait, settle } from './session-events.js';
import { renderPowerButton } from './superpowers.js';
import { showPendingIdea } from './ideas.js';
import { showOptimizeCard } from './optimize.js';
import { sleep } from './state.js';
import { backgroundWrapUp } from './background.js';

export function setStatus(view, status) {
  // Mientras guarda su estado para cerrar, la pestaña se queda en ese estado.
  if (view.closing && status !== 'closing') return;
  view.lastActive = Date.now();
  if (view.status === status) return;
  api.log(`estado de «${view.tab.name}»: ${view.status} → ${status}`);
  view.status = status;
  renderTabs();
  renderHeads();
  renderStatusbar();
  renderPowerButton(); // con SuperPowers, el borde gira mientras trabaja
  showPendingIdea(view); // una idea que esperaba a que Claude terminase
  showOptimizeCard(view); // y el permiso de «Optimiza», si hay que pedirlo
}

// Cierre ordenado: pide a Claude que deje anotado su estado (closing.js). Devuelve la promesa
// con el resultado; si el intento anterior falló, es uno nuevo. Mientras dura, el proceso
// principal no le pide las pruebas ni la revisión de Codex.
export function wrapUp(view) {
  if (!view.started) return Promise.resolve('gone');
  if (view.closing && view.closing.result !== 'failed') return view.closing.promise;
  api.sessionClosing(view.tab.id, true);
  const before = codexWait.waits(view.tab.id) ? 'idle' : statusBefore(view.status); // si espera a Codex, ya ha terminado el turno
  codexWait.working(view.tab.id);
  view.closing = askSummary({
    status: view.closing ? view.closing.status : before,
    interrupt: () => {
      api.ptyWrite(view.tab.id, '\x1b'); // Esc interrumpe el turno en curso (o rechaza el permiso pendiente)
      api.maybeInterrupted(view.tab.id); // y eso no manda ningún aviso
    },
    // Con algo en segundo plano, también que lo pare y apunte cómo seguir (background.js).
    paste: () => view.term.paste(WRAPUP_PROMPT + backgroundWrapUp(view.tab.id)),
    enter: () => api.ptyWrite(view.tab.id, '\r'),
    after: (ms, fn) => { const timer = setTimeout(fn, ms); return () => clearTimeout(timer); },
  });
  setStatus(view, 'closing');
  view.closing.promise.then((result) => api.log(`resumen para cerrar «${view.tab.name}»: ${result}${view.closing && view.closing.why ? ` (${view.closing.why})` : ''}`));
  return view.closing.promise;
}

// Qué hacer con las sesiones que no han podido: 'retry', 'close' o 'cancel'.
export async function askFailed(failed) {
  const { answers, ...question } = failedQuestion(failed.map((view) => ({ name: view.tab.name, why: view.closing && view.closing.why })));
  return answers[await api.choose(question)] || 'cancel';
}

// Al final no se cierra: la sesión vuelve al estado en el que esté.
export function cancelWrapUp(view) {
  const { closing } = view;
  if (!closing) return;
  closing.finish('forced');
  view.closing = null;
  api.sessionClosing(view.tab.id, false);
  setStatus(view, view.started ? closing.status : 'exited');
  settle(view);
}

// Deja que Claude salga por sí mismo, como al pulsar Ctrl+C hasta salir: la
// primera pulsación vacía el cuadro si tenía texto, las siguientes cierran.
// Quien llama termina después el proceso si en unos segundos no ha salido.
export async function gracefulExit(view) {
  if (!view.started) return;
  view.expectExit = true;
  let exited = false;
  const gone = new Promise((resolve) => { view.onExit = () => { exited = true; resolve(); }; });
  for (let press = 0; press < 4 && !exited; press += 1) {
    api.ptyWrite(view.tab.id, '\x03');
    await Promise.race([gone, sleep(600)]);
  }
  await Promise.race([gone, sleep(5000)]); // Claude tarda unos 3 s en cerrarse
  console.log(`[cierre] ${view.tab.name}: salida ${exited ? 'ordenada' : 'forzada'}`);
  api.log(`cierre ordenado de «${view.tab.name}»: salida ${exited ? 'por sí mismo' : 'forzada por la app'}`);
}
