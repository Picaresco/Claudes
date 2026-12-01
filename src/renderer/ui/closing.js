// ── «Guardar estado y cerrar»: la lógica, sin nada de la pantalla ──
// (se prueba en test/cierre.test.js; status.js y tabs.js la conectan con las sesiones)
// Antes de cerrar se le pide a Claude que deje un resumen de por dónde iba. Solo cuenta como
// guardado si termina de responder a esa petición; si da un error, no le llega o tarda demasiado,
// se pregunta al usuario qué hacer. La conversación se guarda siempre: lo que falta es el resumen.

export const ENTER_LIMIT = 15000; // para que Claude reciba la petición
export const SAVE_LIMIT = 3 * 60 * 1000; // y para que termine

// Cómo queda una sesión tras un aviso de Claude Code (null: no cambia).
export function statusAfter(ev) {
  switch (ev.event) {
    case 'UserPromptSubmit':
    case 'PreToolUse':
    case 'PostToolUse':
    case 'PostToolUseFailure':
      return 'working';
    case 'PermissionRequest':
      return 'needs';
    case 'Notification':
      return ['permission_prompt', 'elicitation_dialog', 'agent_needs_input'].includes(ev.notificationType) ? 'needs' : null;
    case 'Stop':
      return ev.superAsk || ev.testsAsk || ev.claimAsk ? 'working' : 'idle'; // ClaudHome le pide algo más: sigue
    case 'Interrupted': // lo ha parado el usuario
      return 'idle';
    case 'StopFailure':
      return 'failed';
    default:
      return null;
  }
}

// Cómo queda una sesión que se empieza a cerrar si no llega ningún aviso más. Mientras Codex
// opina o critica un plan, Claude sigue con su turno; mientras revisa, ya había terminado.
export function statusBefore(status) {
  if (status === 'reviewing') return 'idle';
  return ['planreview', 'consulting'].includes(status) ? 'working' : status;
}

// Interrumpe lo que Claude esté haciendo y le pide el resumen. interrupt(), paste() y enter()
// escriben en su terminal; after(ms, fn) programa algo y devuelve cómo cancelarlo; status es
// cómo está la sesión.
// `promise` se resuelve con:
//   'saved'   Claude ha terminado de escribir su resumen
//   'failed'  no se ha podido (why: 'error', 'unread', 'slow', 'stopped' o 'gone': se ha cerrado)
//   'forced'  el usuario no ha querido esperar
// Cada intento es una petición nueva: lo que llegue tarde del anterior, o la respuesta a otro
// mensaje que estuviera en cola, antes de que Claude reciba esta, no cuenta.
export function askSummary({ interrupt, paste, enter, after, status: current = 'idle' }) {
  const timers = [];
  const closing = { sent: false, submitted: false, result: null, why: null, status: current };
  closing.promise = new Promise((resolve) => {
    closing.finish = (result, why = null) => {
      if (closing.result) return;
      closing.result = result;
      closing.why = why;
      timers.forEach((cancel) => cancel());
      resolve(result);
    };
  });
  closing.event = (ev) => {
    const status = statusAfter(ev);
    if (status) closing.status = status; // por si al final no se cierra
    if (ev.event === 'UserPromptSubmit' && closing.sent && ev.wrapUp) closing.submitted = true; // la reconoce hooks.js
    else if (closing.submitted && ev.event === 'Interrupted') closing.finish('failed', 'stopped');
    else if (closing.submitted && status === 'failed') closing.finish('failed', 'error');
    else if (closing.submitted && status === 'idle') closing.finish('saved');
  };
  const later = (ms, fn) => timers.push(after(ms, fn));
  later(1500, paste);
  later(1900, () => { closing.sent = true; enter(); });
  later(1900 + ENTER_LIMIT, () => { if (!closing.submitted) closing.finish('failed', 'unread'); });
  later(SAVE_LIMIT, () => closing.finish('failed', 'slow'));
  interrupt();
  return closing;
}

// Pide el resumen a varias sesiones a la vez y, si alguna no puede, pregunta una sola vez por
// todas ellas. start(sesión) → su resultado ('gone' si ya estaba cerrada: no hay nada que
// preguntar); ask(sesiones) → 'retry', 'close' o 'cancel'.
// Devuelve 'close' (ya se puede cerrar) o 'cancel' (no se cierra). Las que ya han guardado
// siguen abiertas hasta entonces.
export async function saveAll(views, { start, ask }) {
  let pending = views;
  while (pending.length) {
    const results = await Promise.all(pending.map((view) => start(view)));
    const failed = pending.filter((_view, i) => results[i] === 'failed');
    const decision = failed.length ? await ask(failed) : 'close';
    if (decision !== 'retry') return decision;
    pending = failed;
  }
  return 'close';
}

const WHY = {
  error: 'Claude ha dado un error al escribirlo (por ejemplo, por un límite de uso).',
  unread: 'Claude no ha recibido la petición. Puede que haya una pregunta abierta en su terminal.',
  stopped: 'Lo has parado antes de que terminara de escribirlo.',
  slow: 'Claude no ha terminado de escribirlo en 3 minutos.',
  gone: 'Claude se ha cerrado antes de terminar de escribirlo.',
};
const CHOICES = [['retry', 'Volver a intentarlo'], ['close', 'Cerrar sin el resumen'], ['cancel', 'No cerrar']];

// La pregunta cuando alguna sesión no ha podido dejar su resumen: [{ name, why }]. `answers`
// dice qué es cada botón. Si Claude se ha cerrado en todas, no hay a quién volver a pedírselo.
export function failedQuestion(failed) {
  const one = failed.length === 1;
  const choices = CHOICES.slice(failed.every(({ why }) => why === 'gone') ? 1 : 0);
  const reasons = failed.map(({ name, why }) => `${one ? '' : `«${name}»: `}${WHY[why] || WHY.slow}`).join('\n');
  return {
    message: one ? `«${failed[0].name}» no ha podido dejar anotado por dónde iba` : `${failed.length} sesiones no han podido dejar anotado por dónde iban`,
    detail: `${reasons}\n\n${one ? 'Su conversación está guardada' : 'Sus conversaciones están guardadas'}: solo falta el resumen.`,
    buttons: choices.map(([, label]) => label),
    answers: choices.map(([answer]) => answer),
  };
}
