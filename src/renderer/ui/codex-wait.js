// ── Claude espera a Codex con el turno terminado ─────────────────
// (la lógica, sin nada de la pantalla: se prueba en test/codex-espera.test.js; session-events.js la
// conecta con las pestañas)
// Una segunda opinión o una imagen pueden tardar muchos minutos. A los 2, Claude Code las pasa a
// segundo plano como una tarea: el turno acaba y, cuando Codex contesta, la respuesta le llega a
// Claude unos segundos después, en otro turno. Hasta entonces la pestaña ni ha terminado ni está
// libre: reiniciarla (otro modelo, SuperPowers…), dormirla o cerrarla sin preguntar cortaría a
// Codex o perdería su respuesta.
import { isCall } from './flight-queue.js';

export const ANSWER_LIMIT = 15000; // para que le llegue la respuesta (suele tardar unos 3 s)
const RUNNING = ['UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure'];

// after(ms, fn) programa algo y devuelve cómo cancelarlo. over(pestaña): Codex ha acabado, pero a
// Claude no le ha llegado nada (p. ej. has parado esa tarea en su terminal): ya no espera.
export function createCodexWait({ after, over }) {
  let jobs = []; // lo que hace Codex
  const tasks = new Map(); // pestaña → sus tareas en segundo plano sin respuesta
  const waiting = new Map(); // las pestañas que esperan: cómo cancelar su cuenta (null si Codex sigue)
  const written = new Set(); // las que han recibido un mensaje tuyo con Codex trabajando

  // ¿Sigue Codex con algo que le ha pedido Claude en esa pestaña?
  const busy = (id) => jobs.some((job) => job.tabId === id && isCall(job));

  function stopCount(id) {
    const cancel = waiting.get(id);
    if (cancel) cancel();
  }

  // Si Codex sigue, no hay nada que contar. Si ha acabado, lo que tarda en llegar su respuesta.
  function wait(id) {
    if (busy(id)) {
      stopCount(id);
      waiting.set(id, null);
    } else if (!waiting.get(id)) {
      waiting.set(id, after(ANSWER_LIMIT, () => { waiting.delete(id); tasks.delete(id); over(id); }));
    }
  }

  function working(id) { // Claude sigue
    stopCount(id);
    waiting.delete(id);
  }

  // Con cada aviso de Claude Code (hooks.js, main.js). Devuelve true si es de un agente en segundo
  // plano mientras Claude espera: entonces la pestaña sigue igual.
  function hook(id, ev) {
    if (!RUNNING.includes(ev.event)) return false;
    if (ev.fromAgent && waiting.has(id)) return true;
    working(id);
    // Un mensaje tuyo, no el informe de un agente ni el aviso de una tarea.
    if (ev.event === 'UserPromptSubmit' && !ev.agentReport) {
      if (busy(id)) written.add(id); else written.delete(id);
    }
    const mine = tasks.get(id) || new Set();
    if (ev.backgroundTask) mine.add(ev.backgroundTask); // una llamada a Codex pasa a segundo plano
    // A Claude le llegan sus respuestas, o ha parado la tarea.
    for (const task of [...(ev.finishedTasks || []), ev.stoppedTask]) mine.delete(task);
    if (mine.size) tasks.set(id, mine); else tasks.delete(id);
    return false;
  }

  // El turno acaba. null: termina como siempre; 'waiting': Claude espera a Codex; 'answered': también,
  // pero antes ha contestado a un mensaje tuyo.
  function turnOver(id) {
    working(id);
    const answered = written.delete(id);
    if (!busy(id) && !tasks.has(id)) return null;
    wait(id);
    return answered && busy(id) ? 'answered' : 'waiting';
  }

  // ¿Queda algo de Codex para esa pestaña, sea cual sea su estado? (Claude puede haber dado un error
  // en otro mensaje, o puedes haberlo parado, mientras Codex sigue.) Entonces no se reinicia ni se
  // cierra sin preguntar.
  const pending = (id) => busy(id) || tasks.has(id) || waiting.has(id);

  // Su sesión se cierra o se reinicia: lo que le quedara de la anterior ya no le va a llegar.
  function forget(id) {
    working(id);
    tasks.delete(id);
    written.delete(id);
  }

  // Con cada cambio de lo que hace Codex.
  function update(list) {
    jobs = list;
    for (const id of waiting.keys()) wait(id);
  }

  return { waits: (id) => waiting.has(id), pending, hook, working, turnOver, forget, update };
}
