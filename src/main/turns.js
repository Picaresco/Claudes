// ── ¿Empieza un turno nuevo? ─────────────────────────────────────
// Claude Code le pasa a Claude como un mensaje (UserPromptSubmit) el informe de un agente que
// trabajaba en segundo plano o el aviso de una tarea que ha terminado. No lo ha escrito el usuario
// y no empieza un turno nuevo: lo que el turno lleva hecho (código cambiado, pruebas pendientes,
// revisión de Codex, pasada final de SuperPowers) sigue contando.
const REPORT = /^\s*<(agent-message|task-notification)[\s>]/i;

// 'agent-message' | 'task-notification' | null, según lo que diga el mensaje.
function reportKind(event) {
  const said = String((event && (event.request || event.prompt)) || '');
  const match = REPORT.exec(said);
  return match ? match[1].toLowerCase() : null;
}

const isAgentReport = (event) => Boolean(reportKind(event));

// Las tareas en segundo plano que han terminado, según ese aviso. Así llega también la respuesta de
// una herramienta MCP que tarda más de 2 minutos.
const finishedTasks = (event) => (reportKind(event) === 'task-notification'
  ? [...String(event.request || event.prompt).matchAll(/<task-id>([\w-]+)<\/task-id>/g)].map((match) => match[1])
  : []);

module.exports = { REPORT, reportKind, isAgentReport, finishedTasks };
