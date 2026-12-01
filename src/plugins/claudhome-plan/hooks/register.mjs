// El plan, sin desplegar la lista de tareas en la conversación (por qué y cómo, en README.md).
//
// Con TaskCreate y TaskUpdate, en vez de dejar pasar la llamada de Claude (next), la hace esta
// extensión ($.tool.call). Es la misma herramienta: Claude Code guarda la tarea igual. Lo único
// que se pierde es su orden de desplegar la lista.
//
// Lo que no puede pasar es que una tarea se apunte dos veces. Por eso, una vez hecha la llamada,
// no se deja pasar la original, ni aunque después falle algo.
//
// Claude Code lee este archivo antes de cargarlo: las funciones que atienden los avisos tienen que
// estar declaradas aquí arriba, y `$` solo se puede usar así: $.tool.call(…). Se revisa con
// `claude plugin validate <carpeta>`.

const UNSURE = 'ClaudHome no ha podido confirmar si el cambio se ha guardado en la lista de tareas. Antes de repetirlo, compruébalo con TaskList o TaskGet.';
const MAX_SENT = 100;

let off = false; // algo no ha ido como se esperaba: desde entonces, todo como sin la extensión
const sent = new Set(); // las últimas llamadas que ya ha hecho la extensión (tool_use_id)

function unsure() {
  off = true;
  return { deny: UNSURE };
}

async function relay($, e, next) {
  // Lo de un agente no se toca: $.tool.call lo haría como si fuera del hilo principal.
  if (off || e.agentId !== undefined) return next(e);
  if (sent.size >= MAX_SENT) sent.delete(sent.values().next().value);
  sent.add(e.tool_use_id);
  const answer = await $.tool.call(e);
  if (!answer || typeof answer !== 'object') return unsure();
  if (answer.deny !== undefined) return { deny: answer.deny };
  if (answer.isError) return { deny: answer.text || UNSURE };
  if (!answer.result || typeof answer.result !== 'object') return unsure();
  // Sin `context`: lo que añadan los hooks ya llega con la llamada de Claude.
  return { result: answer.result };
}

// Si la extensión falla: sin llamada hecha, la de Claude sigue su camino; si ya se había hecho, no se repite.
function failed($, e, next) {
  if (next.called || !sent.has(e.tool_use_id)) return next(e);
  return unsure();
}

export function register(on) {
  on('tool.run', { tool: 'TaskCreate' }, relay).catch(failed);
  on('tool.run', { tool: 'TaskUpdate' }, relay).catch(failed);
}
