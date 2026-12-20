// Claude Code avisa a la app de lo que pasa en cada sesión mediante hooks HTTP:
// cada pestaña arranca `claude --settings <archivo>` y ese archivo apunta los
// hooks a este servidor local. Los hooks del usuario y de sus mods no se tocan.
const fs = require('fs');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const { WRAPUP_START, OPINION_TIMEOUT } = require('./review');
const { finishedTasks } = require('./turns');
const { redact } = require('./redact');
const { cronChange, cronsInTail } = require('./cron-events');

// SessionStart no admite hooks HTTP, así que el identificador de la conversación se toma de los
// demás eventos, que también lo llevan (para el contexto del proyecto, ver settingsFile).
const EVENTS = [
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'PermissionRequest',
  'Notification',
  'Stop',
  'StopFailure',
  // Cuándo empieza y acaba cada agente (panel «Actividad», narrator.js).
  'SubagentStart',
  'SubagentStop',
  // La conversación se resume (/compact o al llenarse): hay que volver a decirle lo que
  // ClaudHome le dijo una vez (cuándo pedir a Codex la segunda opinión, review.js).
  'PreCompact',
  'PostCompact',
];
// Al parar a Claude (Esc o un permiso rechazado). Solo si la versión de Claude Code lo conoce
// (claude-version.js): un evento desconocido bloquea el arranque. Ver `interruptHook`.

const HEAD_LIMIT = 64 * 1024; // de cada aviso solo interesa el principio
const STOP_TAIL = 64 * 1024; // y de una parada grande, también el final: ahí van sus tareas programadas (cron-events.js)
const PLAN_HEAD_LIMIT = 1024 * 1024; // salvo del plan que presenta Claude (PlanReview), que se lee entero
const PLAN_MAX = 60000; // caracteres de un plan que se le pasan a Codex; uno mayor no se critica
const RESPOND_LIMIT = 2000; // ms que se espera como mucho a quien decide la respuesta (el hook caduca a los 5 s)
const PREPARE_LIMIT = 1500; // ms que se espera como mucho, antes de avisar a la app, a lo que esta necesite tener al día
// El hook Stop puede esperar a la revisión de Codex (review.js): Claude Code espera hasta
// STOP_TIMEOUT y la app, un poco menos, para contestar siempre antes de que caduque.
// Lo mismo vale para la crítica del plan (PlanReview: un PreToolUse solo de ExitPlanMode).
const STOP_TIMEOUT = 900; // s
const STOP_RESPOND_LIMIT = (STOP_TIMEOUT - 30) * 1000;
const LONG_EVENTS = new Set(['Stop', 'PlanReview']);
// Avisos que llegan además del suyo de siempre, o solo para contestarlos: no se pasan a la app
// (onEvent). Los cambios del contexto del proyecto van aparte de lo demás que se le dice a Claude
// con un mensaje (ContextUpdate) porque Claude Code corta cada respuesta a partir de 10 000
// caracteres; ContextStart es SessionStart.
const ONLY_ANSWER = new Set(['PlanReview', 'ContextUpdate', 'ContextStart']);
const EDIT_TOOL_NAMES = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'];
// Solape entre trozos al buscar la ruta del archivo editado: rutas de hasta 32 767
// caracteres, aunque cada uno llegue escrito como \uXXXX (6 bytes).
const PATH_OVERLAP = 6 * 32768 + 64;

// De la entrada de una herramienta, solo lo que necesita el registro («Log»,
// netlog.js): el archivo, la dirección, la búsqueda, el comando o un resumen del MCP. Con
// margen de sobra: netlog.js tapa las claves y después recorta (de una clave cortada ya no se
// sabe que lo era).
const RAW_INPUT = 8000;
function toolInputSummary(tool, input) {
  if (typeof tool !== 'string' || !input || typeof input !== 'object') return null;
  const text = (v, max) => String(v === undefined || v === null ? '' : v).slice(0, max);
  if (tool === 'Read') return { file: text(input.file_path, 600), pages: text(input.pages, 40), offset: input.offset || null, limit: input.limit || null };
  // De lo que edita Claude solo interesa qué archivo es (aviso de archivos que crecen,
  // growth.js). La ruta va entera: se usa para leer el archivo, no solo para mostrarla.
  if (EDIT_TOOL_NAMES.includes(tool)) return { file: text(input.file_path || input.notebook_path, 32768) };
  if (tool === 'Grep') return { pattern: text(input.pattern, RAW_INPUT), path: text(input.path, 600) };
  if (tool === 'WebFetch') return { url: text(input.url, RAW_INPUT), prompt: text(input.prompt, RAW_INPUT) };
  if (tool === 'WebSearch') return { query: text(input.query, RAW_INPUT) };
  if (tool === 'Bash' || tool === 'PowerShell') return { command: text(input.command, RAW_INPUT) };
  if (tool.startsWith('mcp__')) {
    let summary = '';
    try { summary = JSON.stringify(input); } catch { /* sin resumen */ }
    return { summary: summary.slice(0, RAW_INPUT) };
  }
  return null;
}

// Lo que necesita el panel «Actividad» (narrator.js) de la entrada de una herramienta: el
// archivo, el patrón, la dirección, el comando y la descripción que le pone Claude, el agente
// y su tarea, la lista de tareas… Recortado.
function narrInput(tool, input) {
  if (typeof tool !== 'string' || !input || typeof input !== 'object') return {};
  const s = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
  switch (tool) {
    case 'Read': return { file: s(input.file_path, 2000) };
    // De un cambio, el principio de lo que había y de lo que queda (para decir qué cambia).
    case 'Edit': return { file: s(input.file_path, 2000), old: s(input.old_string, 300), new: s(input.new_string, 300) };
    case 'MultiEdit': return { file: s(input.file_path, 2000), edits: Array.isArray(input.edits) ? input.edits.length : 0 };
    case 'Write': return { file: s(input.file_path, 2000), lines: typeof input.content === 'string' ? input.content.split('\n').length : 0 };
    case 'NotebookEdit': return { file: s(input.notebook_path, 2000) };
    case 'Glob': return { pattern: s(input.pattern, 200), path: s(input.path, 2000) };
    case 'Grep': return { pattern: s(input.pattern, 200), path: s(input.path, 2000) };
    case 'WebFetch': return { url: s(input.url, 500) };
    case 'WebSearch': return { query: s(input.query, 200) };
    case 'Bash': case 'PowerShell': return { command: s(input.command, 600), description: s(input.description, 200) };
    case 'Agent': case 'Task': return { agent: s(input.subagent_type, 80), task: s(input.description, 200), background: input.run_in_background === true };
    // La lista entera (el plan del panel «Actividad», plan.js), hasta 60 pasos.
    case 'TodoWrite': return { todos: Array.isArray(input.todos) ? input.todos.slice(0, 60).map((t) => ({ content: s(t && (t.content || t.activeForm), 120), status: s(t && t.status, 20) })) : [] };
    case 'TaskCreate': return { subject: s(input.subject || input.description, 150) };
    case 'TaskUpdate': return { id: s(input.taskId, 40), status: s(input.status, 20), subject: s(input.subject, 150) };
    case 'Skill': return { skill: s(input.skill || input.command || input.name, 80) };
    case 'AskUserQuestion': return { question: s(Array.isArray(input.questions) && input.questions[0] ? input.questions[0].question : input.question, 200) };
    default: break;
  }
  if (!tool.startsWith('mcp__')) return {};
  let summary = '';
  try { summary = JSON.stringify(input).slice(0, 200); } catch { /* sin resumen */ }
  return { summary };
}

// Las preguntas que Claude le hace al usuario con sus opciones (AskUserQuestion), para que el compañero de
// voz se las cuente (hook-routes.js): hasta 4 preguntas y 6 opciones de cada una, recortadas.
function askOptions(payload) {
  if (!payload || payload.tool_name !== 'AskUserQuestion' || !payload.tool_input || typeof payload.tool_input !== 'object') return null;
  const s = (v, max) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
  const list = Array.isArray(payload.tool_input.questions) ? payload.tool_input.questions : [payload.tool_input];
  const questions = list.slice(0, 4).map((q) => ({
    question: s(q && q.question, 200),
    options: Array.isArray(q && q.options) ? q.options.slice(0, 6).map((o) => s(o && typeof o === 'object' ? o.label : o, 80)).filter(Boolean) : [],
    multi: Boolean(q && q.multiSelect),
  })).filter((q) => q.question);
  return questions.length ? questions : null;
}

// Una tarea de la lista de Claude ya apuntada o cambiada (el plan del panel «Actividad»,
// plan.js): su número (en TaskCreate, el que devuelve Claude Code), el texto y el estado. Si
// vienen, también la descripción y el resultado que escribe Claude (ficha «Ver detalle»).
function taskInfo(eventName, payload) {
  if (eventName !== 'PostToolUse') return null;
  const input = payload.tool_input && typeof payload.tool_input === 'object' ? payload.tool_input : {};
  const response = payload.tool_response && typeof payload.tool_response === 'object' ? payload.tool_response : {};
  const id = (v) => (typeof v === 'string' || typeof v === 'number') && /^[\w-]{1,40}$/.test(String(v)) ? String(v) : null;
  const text = (v) => (typeof v === 'string' ? v.slice(0, 200) : '');
  const meta = input.metadata && typeof input.metadata === 'object' ? input.metadata.resultado : undefined;
  const said = {
    ...(typeof input.description === 'string' ? { description: input.description.slice(0, 1600) } : {}),
    ...(typeof meta === 'string' ? { result: meta.slice(0, 500) } : meta === null ? { result: '' } : {}), // null lo borra
  };
  if (payload.tool_name === 'TaskCreate') {
    const task = response.task && typeof response.task === 'object' ? response.task : {};
    const taskId = id(task.id);
    return taskId ? { id: taskId, subject: text(task.subject || input.subject || input.description), status: 'pending', ...said } : null;
  }
  if (payload.tool_name === 'TaskUpdate') {
    if (response.success === false) return null; // no se ha cambiado
    const taskId = id(input.taskId);
    return taskId ? { id: taskId, subject: text(input.subject), status: text(input.status).slice(0, 20), ...said } : null;
  }
  return null;
}

// ¿Es la llamada que hace la extensión del plan (src/plugins/claudhome-plan) en lugar de la de
// Claude? La de Claude también avisa, así que cada cambio llega dos veces. Claude Code pone este
// principio al número de lo que llama una extensión.
const relayedTask = (payload) => (payload.tool_name === 'TaskCreate' || payload.tool_name === 'TaskUpdate')
  && typeof payload.tool_use_id === 'string' && payload.tool_use_id.startsWith('toolu_plugin_');

// Las líneas añadidas y quitadas por un cambio ya hecho, del parche que devuelve Claude Code
// (structuredPatch); de un archivo nuevo, sus líneas. Sin parche, no se sabe (null).
function patchCounts(response) {
  const r = response && typeof response === 'object' ? response : {};
  if (r.type === 'create' && typeof r.content === 'string') return { add: r.content ? r.content.split('\n').length : 0, del: 0 };
  if (!Array.isArray(r.structuredPatch)) return null;
  let add = 0;
  let del = 0;
  for (const hunk of r.structuredPatch) {
    for (const line of Array.isArray(hunk && hunk.lines) ? hunk.lines : []) {
      if (typeof line !== 'string') continue;
      if (line[0] === '+') add += 1;
      else if (line[0] === '-') del += 1;
    }
  }
  return { add, del };
}

// Cuántas pruebas pasan y fallan, del resumen final de lo que ha escrito la orden: node:test y
// TAP («ℹ pass 12»), Jest y Vitest (la línea «Tests», no la de «Test Suites»), Mocha («12 passing»),
// pytest («=== 1 failed, 20 passed in 2s ===») y dotnet («Failed: 1, Passed: 20»). Si no hay un
// resumen claro, null: mejor nada que una cifra inventada.
function testCounts(text) {
  const t = String(text || '').slice(-8000);
  const lastMatch = (re) => {
    const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`);
    let found = null;
    for (let m = g.exec(t); m; m = g.exec(t)) found = m;
    return found;
  };
  // Lo que no llega a pasar también es un fallo: los «errors» de pytest (no cargan o no arrancan).
  const both = (line) => {
    const pass = /(\d+) passed/.exec(line);
    const fail = /(\d+) failed/.exec(line);
    const errors = /(\d+) errors?\b/.exec(line);
    return pass || fail ? { pass: pass ? Number(pass[1]) : 0, fail: (fail ? Number(fail[1]) : 0) + (errors ? Number(errors[1]) : 0) } : null;
  };
  // Con dos baterías seguidas hay dos resúmenes: se suman (el fallo de la primera no lo borra la segunda).
  const sum = (re) => [...t.matchAll(re)].reduce((n, m) => n + Number(m[1]), 0);
  if (/^(?:ℹ|#) pass \d+\s*$/m.test(t)) {
    // (Las que se cortan, «cancelled», tampoco han pasado.)
    return { pass: sum(/^(?:ℹ|#) pass (\d+)\s*$/gm), fail: sum(/^(?:ℹ|#) fail (\d+)\s*$/gm) + sum(/^(?:ℹ|#) cancelled (\d+)\s*$/gm) };
  }
  const jest = lastMatch(/^\s*Tests:?\s+(.*\d+ (?:passed|failed).*)$/m);
  if (jest && both(jest[1])) {
    const counts = both(jest[1]);
    // Un archivo de pruebas que no carga no suma ninguna prueba fallida: lo dice la línea de los
    // archivos («Test Suites: 1 failed»). Con alguna prueba fallida no se suma: su archivo ya falla por ella.
    const files = lastMatch(/^\s*Test (?:Suites|Files):?\s+(.*)$/m);
    const broken = files && /(\d+) failed/.exec(files[1]);
    if (!counts.fail && broken) counts.fail = Number(broken[1]);
    return counts;
  }
  const mocha = lastMatch(/^\s*(\d+) passing\b/m);
  if (mocha) {
    const fail = lastMatch(/^\s*(\d+) failing\b/m);
    return { pass: Number(mocha[1]), fail: fail ? Number(fail[1]) : 0 };
  }
  const pytest = lastMatch(/^=+ (.*\d+ (?:passed|failed).*) =+\s*$/m);
  if (pytest && both(pytest[1])) return both(pytest[1]);
  const dotnet = lastMatch(/Failed:\s*(\d+),\s*Passed:\s*(\d+)/);
  if (dotnet) return { pass: Number(dotnet[2]), fail: Number(dotnet[1]) };
  return null;
}

// ¿Termina el mensaje preguntando algo? Alguna de sus tres últimas líneas con texto acaba en
// interrogación (sin contar las marcas de formato ni las comillas que la cierren). No cuentan el
// código ni las citas, y una lista de opciones al final es parte de la pregunta que la presenta.
function endsAsking(text) {
  if (typeof text !== 'string') return false;
  const plain = text.slice(-20000).replace(/(```|~~~)[\s\S]*?(?:\1|$)/g, '\n').replace(/`[^`\n]*`/g, ' ');
  const lines = plain.split(/\r?\n/).map((line) => line.trim().replace(/[\s*_~"'»”)\]]+$/, '')).filter((line) => line && !line.startsWith('>'));
  const asks = (line) => /[?？]$/.test(line);
  while (lines.length && /^(?:[-*•–]|\d+[.)])\s/.test(lines[lines.length - 1]) && !asks(lines[lines.length - 1])) lines.pop();
  return lines.slice(-3).some(asks);
}

// Del aviso entero, lo del panel «Actividad»: el paso, de qué agente es (si no es Claude), el
// registro de la conversación, la última respuesta (al pararse) y el error (si ha fallado), y de
// lo ya hecho, las líneas cambiadas y el resultado de las pruebas.
// No sale del proceso principal: el reparto (hook-routes.js) lo quita antes de pasar el aviso a la interfaz.
function narration(eventName, payload) {
  const s = (v, max) => (typeof v === 'string' && v ? v.slice(0, max) : null);
  const shell = shellResult(eventName, payload);
  return {
    diff: eventName === 'PostToolUse' && EDIT_TOOL_NAMES.includes(payload.tool_name) ? patchCounts(payload.tool_response) : null,
    tests: shell && !shell.interrupted ? testCounts(shell.output) : null,
    input: narrInput(payload.tool_name, payload.tool_input),
    task: taskInfo(eventName, payload),
    agentId: s(payload.agent_id, 100),
    agentType: s(payload.agent_type, 100),
    transcript: s(payload.transcript_path, 4000),
    // Entera (hasta 6 000 caracteres): el contraste de lo que dice (claims.js) no debe perder una salvedad del final.
    last: s(payload.last_assistant_message, 6000),
    // Si al pararse termina preguntando algo (plan.js: lo que conteste el usuario sigue el plan que había).
    asks: eventName === 'Stop' ? endsAsking(payload.last_assistant_message) : null,
    error: eventName === 'PostToolUseFailure' ? s(payload.error, 400) : null,
    interrupted: payload.is_interrupt === true,
    // Lo que sigue en segundo plano (plan-files.js): la orden que se queda trabajando y, al
    // pararse Claude, el número de todo lo que sigue en marcha.
    leftRunning: eventName === 'PostToolUse' && payload.tool_response && typeof payload.tool_response === 'object' ? s(payload.tool_response.backgroundTaskId, 100) : null,
    running: eventName === 'Stop' && Array.isArray(payload.background_tasks)
      ? workingTasks(payload).map((t) => (typeof t.id === 'string' ? t.id.slice(0, 100) : null)).filter(Boolean).slice(0, 200) : null,
  };
}

// De una orden de Bash o PowerShell ya ejecutada, lo que necesita «pruebas antes de
// terminar» (testcheck.js): la orden entera (al registro solo va el principio), el final de
// lo que ha escrito y si se interrumpió. No sale del proceso principal: el reparto (hook-routes.js) lo quita
// antes de pasar el aviso a la interfaz y al registro. `partial`: el aviso era tan grande
// que no se tiene lo que escribió.
const SHELL_COMMAND_MAX = 20000;
const SHELL_OUTPUT_MAX = 8000;
const SHELL_BODY_LIMIT = 1024 * 1024; // de un aviso con el resultado de una orden se lee hasta 1 MB
function shellResult(eventName, payload, partial = false) {
  if (eventName !== 'PostToolUse' && eventName !== 'PostToolUseFailure') return null;
  if (payload.tool_name !== 'Bash' && payload.tool_name !== 'PowerShell') return null;
  const input = payload.tool_input;
  const response = payload.tool_response && typeof payload.tool_response === 'object' ? payload.tool_response : {};
  // Si falla, Claude Code manda el texto en `error` («Exit code 1» y lo escrito); si no, en `tool_response`.
  const parts = eventName === 'PostToolUseFailure' ? [payload.error] : [response.stdout, response.stderr];
  return {
    command: input && typeof input === 'object' && typeof input.command === 'string' ? input.command.slice(0, SHELL_COMMAND_MAX) : '',
    output: parts.filter((part) => typeof part === 'string' && part).join('\n').slice(-SHELL_OUTPUT_MAX),
    interrupted: payload.is_interrupt === true || response.interrupted === true,
    partial,
  };
}

// ¿Ha devuelto Read solo una parte del archivo? Uno muy grande lo recorta sin dar error (context.js).
function readCut(eventName, payload) {
  const file = eventName === 'PostToolUse' && payload.tool_name === 'Read' && payload.tool_response && payload.tool_response.file;
  return Boolean(file) && (file.truncatedByTokenCap === true || file.numLines < file.totalLines);
}

// ¿La herramienta deja algo en marcha más allá de la respuesta (una tarea en segundo
// plano, una vigilancia, una tarea programada)? Entonces la sesión no se debe dormir.
const LONG_LIVED_TOOLS = new Set(['Monitor', 'CronCreate', 'ScheduleWakeup']);
function leavesRunning(tool, input) {
  if (typeof tool !== 'string') return false;
  if (LONG_LIVED_TOOLS.has(tool)) return true;
  return Boolean(input && typeof input === 'object' && input.run_in_background);
}
// Lo que Claude Code deja en segundo plano por su cuenta sin que sea trabajo: la vigilancia de las
// páginas publicadas desde la conversación («live updates for artifacts …»: espera comentarios). No
// hace nada mientras tanto, no termina nunca y, si se corta, la vuelve a poner sola. Visto el
// 2026-12-08: contaba como trabajo en marcha, y la pestaña ni cambiaba de cuenta ni se dormía, con
// «En segundo plano» sin fin. Se reconoce por cómo la llama Claude Code (2.1.339), que es lo que salía en la
// cabecera; si la llama de otra forma, vuelve a contar (como antes).
const QUIET = /^live updates for artifacts?\b/i;
// (Con el mismo texto que saldría en la cabecera: su orden o, si no lleva, su descripción.)
const quietText = (t) => String(t.command || t.description || '').trim();
const isQuiet = (t) => QUIET.test(quietText(t));
const listed = (payload) => (Array.isArray(payload.background_tasks) ? payload.background_tasks.filter((t) => t && typeof t === 'object') : []);
// De lo que sigue en segundo plano al pararse, lo que es trabajo…
const workingTasks = (payload) => listed(payload).filter((t) => !isQuiet(t));
// …y lo que se deja fuera: [{ type, label }], para decirlo en el registro.
function quietTasks(eventName, payload) {
  if (eventName !== 'Stop') return [];
  return listed(payload).filter(isQuiet).slice(0, 10).map((t) => ({ type: typeof t.type === 'string' ? t.type.slice(0, 40) : null, label: bgLabel(quietText(t)) }));
}

// Y lo que Claude Code pasa solo a segundo plano: una orden que llega a su límite de tiempo sigue
// trabajando (su respuesta trae `backgroundTaskId`), y al pararse, `background_tasks` dice lo que
// sigue en marcha. Visto el 2026-12-03: «Juego-Edificio» se durmió con un ajuste de 10 minutos
// pasado así a segundo plano, y al cerrarse la sesión se perdió.
function leftInBackground(eventName, payload) {
  const response = payload.tool_response;
  if (eventName === 'PostToolUse' && response && typeof response === 'object' && typeof response.backgroundTaskId === 'string' && response.backgroundTaskId) return true;
  return eventName === 'Stop' && workingTasks(payload).length > 0;
}

// Lo que Claude le pide a Codex. Si tarda más de 2 minutos, pasa a segundo plano: Claude Code contesta
// con el número de su tarea, y la respuesta de verdad llega después, en otro mensaje (turns.js).
// A los agentes no les pasa: esperan su respuesta.
const CODEX_CALL = /^mcp__claudhome-codex__(segunda_opinion|generar_imagen|entender_medio)$/;
const MOVED = /^MCP tool "[^"]+" is still running after \d+s\. It was moved to the background as task ([\w-]+)/;
function backgroundTask(eventName, payload) {
  if (eventName !== 'PostToolUse' || !CODEX_CALL.test(payload.tool_name)) return null;
  const response = payload.tool_response; // una lista de textos, { content: esa lista } o un texto
  const [first] = [response && response.content ? response.content : response].flat();
  const match = MOVED.exec(first && typeof first === 'object' ? first.text : first);
  return match ? match[1] : null;
}

// Lo que la interfaz enseña en la cabecera mientras algo sigue en segundo plano («En segundo
// plano · <orden> · 1:47»). El nombre, de una línea, con las claves tapadas antes de recortarlo.
const BG_LABEL_MAX = 80;
const CODEX_LABELS = { segunda_opinion: 'Codex · segunda opinión', generar_imagen: 'Codex · imagen', entender_medio: 'Codex · audio o vídeo' };
const bgLabel = (text) => redact(String(text || '').split(/\r?\n/).find((line) => line.trim()) || '').trim().slice(0, BG_LABEL_MAX);
// Qué hace, en palabras de Claude: la descripción que escribe con la orden (BACKGROUND_NOTE le pide
// una frase de hasta 30 palabras). En una línea, sin claves y con tope; si es la orden (comparadas
// enteras, antes de recortar ninguna), no se repite.
const BG_WHAT_MAX = 260;
const oneLine = (text) => String(text || '').replace(/\s+/g, ' ').trim();
const bgWhat = (text, command) => {
  if (!oneLine(text) || oneLine(text) === oneLine(command)) return null;
  return redact(oneLine(text)).slice(0, BG_WHAT_MAX).trim() || null;
};
const withWhat = (task, description, command) => {
  const what = command ? bgWhat(description, command) : null;
  return what ? { ...task, what } : task;
};
// Lo que ClaudHome pide a Claude al abrir cada sesión (va con el contexto del proyecto, launch.js):
// así la lista «En segundo plano» dice qué hace cada orden, no la orden.
const BACKGROUND_NOTE = [
  '# Órdenes en segundo plano (ClaudHome)',
  'ClaudHome enseña al usuario, que no es experto, una lista con lo que sigue trabajando en segundo plano, usando la descripción (description) de cada orden.',
  'Cuando lances una orden que pueda tardar (pruebas, compilaciones, servidores, descargas, guiones largos), en segundo plano o no, escribe en su description una frase en español, de 30 palabras como mucho, que diga qué hace y para qué, en palabras sencillas y sin rutas ni opciones técnicas.',
].join('\n');
// Al pasar a segundo plano una orden del hilo principal (Ctrl+B, run_in_background o su límite de
// tiempo) o una llamada a Codex: { id, label, what? }.
function backgroundStart(eventName, payload) {
  if (eventName !== 'PostToolUse' || typeof payload.agent_id === 'string') return null;
  const response = payload.tool_response;
  const shellId = response && typeof response === 'object' && typeof response.backgroundTaskId === 'string' ? response.backgroundTaskId.slice(0, 100) : null;
  const id = shellId || backgroundTask(eventName, payload);
  if (!id) return null;
  const input = payload.tool_input && typeof payload.tool_input === 'object' ? payload.tool_input : {};
  const codex = CODEX_CALL.exec(payload.tool_name || '');
  const label = codex ? CODEX_LABELS[codex[1]] : bgLabel(input.command || input.description || payload.tool_name);
  return codex ? { id, label } : withWhat({ id, label: label || 'Una tarea' }, input.description, input.command);
}
// Al pararse, lo que sigue en marcha: [{ id, label }]. null si no se sabe (el campo no ha llegado,
// p. ej. en un aviso demasiado grande): entonces no se quita nada de lo que se sabía.
function backgroundList(eventName, payload) {
  if (eventName !== 'Stop' || !Array.isArray(payload.background_tasks)) return null;
  return workingTasks(payload)
    .filter((t) => typeof t.id === 'string' && (t.status === undefined || t.status === 'running'))
    .slice(0, 50)
    .map((t) => withWhat({ id: t.id.slice(0, 100), label: bgLabel(t.command || t.description || t.type) || 'Una tarea' }, t.description, t.command));
}

// Valor de una clave de un JSON que puede venir cortado (de los avisos grandes solo
// se lee el principio): busca «"clave":» y lee el valor si está entero.
function jsonField(text, key) {
  const at = text.indexOf(`"${key}":`);
  if (at < 0) return undefined;
  let i = at + key.length + 3;
  while (i < text.length && /\s/.test(text[i])) i += 1;
  const start = i;
  if (text[i] === '"') {
    for (i += 1; i < text.length; i += 1) {
      if (text[i] === '\\') i += 1;
      else if (text[i] === '"') break;
    }
  } else if (text[i] === '{' || text[i] === '[') {
    let depth = 0;
    let inString = false;
    for (; i < text.length; i += 1) {
      const ch = text[i];
      if (inString) {
        if (ch === '\\') i += 1;
        else if (ch === '"') inString = false;
      } else if (ch === '"') inString = true;
      else if (ch === '{' || ch === '[') depth += 1;
      else if ((ch === '}' || ch === ']') && --depth === 0) break;
    }
  } else {
    return undefined;
  }
  if (i >= text.length) return undefined; // cortado: no está entero
  try { return JSON.parse(text.slice(start, i + 1)); } catch { return undefined; }
}

class HookServer {
  constructor(dir, onEvent) {
    this.dir = dir;
    this.onEvent = onEvent;
    this.token = crypto.randomBytes(16).toString('hex');
    this.blockPrompts = false;
    this.mcp = null; // función (tabId, cuerpo) → { status, json }; la pone quien ofrezca herramientas
    this.respond = null; // función (tabId, evento) → objeto con el que contestar al hook, o null
    // función (tabId, nombre, evento) → promesa con lo que hay que tener al día antes de avisar a la
    // app (p. ej. lo que cambió en la carpeta la última orden), o nada si no hay que esperar
    this.prepare = null;
    this.prepareLimit = PREPARE_LIMIT;
    this.onStatus = null; // función (tabId, datos, arranque) con lo que Claude Code pasa a su línea de estado
    this.launchOf = null; // función (tabId) → número del arranque en curso de esa pestaña (o nada)
    this.port = 0;
    this.server = null;
  }

  start() {
    // Los archivos de una ejecución anterior apuntan a un puerto que ya no existe. Si alguno
    // está ocupado, se deja: el de cada pestaña se escribe otra vez al abrirla.
    try { fs.rmSync(this.dir, { recursive: true, force: true }); } catch { /* en uso */ }
    return new Promise((resolve, reject) => {
      this.server = http.createServer((req, res) => this.handle(req, res));
      this.server.once('error', reject);
      this.server.listen(0, '127.0.0.1', () => {
        this.port = this.server.address().port;
        resolve();
      });
    });
  }

  stop() {
    if (this.server) this.server.close();
  }

  // Peticiones MCP de una sesión (herramientas que Claudes ofrece a Claude).
  handleMcp(req, res, tabId) {
    if (req.method !== 'POST') {
      // Sin canal de eventos del servidor: solo se atienden peticiones.
      res.writeHead(405, { Allow: 'POST' });
      res.end();
      return;
    }
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size <= 1024 * 1024) chunks.push(chunk);
    });
    req.on('error', () => { /* conexión cortada */ });
    req.on('end', async () => {
      const reply = (status, json) => {
        if (res.writableEnded) return;
        if (json === undefined) { res.writeHead(status); res.end(); return; }
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(json));
      };
      let body;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        reply(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
        return;
      }
      // Si Claude Code deja de esperar (Esc), la herramienta se entera y puede parar.
      const controller = new AbortController();
      res.on('close', () => { if (!res.writableEnded) controller.abort(); });
      try {
        const { status, json } = await this.mcp(tabId, body, controller.signal);
        reply(status, json);
      } catch (err) {
        reply(500, { jsonrpc: '2.0', id: null, error: { code: -32603, message: String((err && err.message) || err) } });
      }
    });
  }

  // Datos de la línea de estado de una sesión (uso del contexto, modelo…), que la
  // línea de estado que pone Claudes envía con curl. No se muestra nada en ella.
  handleStatus(req, res, tabId, launch = null) {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size <= 256 * 1024) chunks.push(chunk);
    });
    req.on('error', () => { /* conexión cortada */ });
    req.on('end', () => {
      res.writeHead(200);
      res.end();
      try {
        if (this.onStatus) this.onStatus(tabId, JSON.parse(Buffer.concat(chunks).toString('utf8')), launch);
      } catch { /* datos que no se entienden: se ignoran */ }
    });
  }

  handle(req, res) {
    const mcpMatch = /^\/mcp\/([a-f0-9]+)\/([\w-]+)$/.exec(req.url || '');
    if (mcpMatch && mcpMatch[1] === this.token && this.mcp) {
      this.handleMcp(req, res, mcpMatch[2]);
      return;
    }
    const statusMatch = /^\/status\/([a-f0-9]+)\/([\w-]+)(?:\/(\d{1,9}))?$/.exec(req.url || '');
    if (statusMatch && statusMatch[1] === this.token && req.method === 'POST') {
      this.handleStatus(req, res, statusMatch[2], statusMatch[3] ? Number(statusMatch[3]) : null);
      return;
    }
    const match = /^\/hook\/([a-f0-9]+)\/([\w-]+)\/(\w+)$/.exec(req.url || '');
    if (req.method !== 'POST' || !match || match[1] !== this.token) {
      res.writeHead(404);
      res.end();
      return;
    }
    const [, , tabId, eventName] = match;
    const headLimit = eventName === 'PlanReview' ? PLAN_HEAD_LIMIT : HEAD_LIMIT;
    const chunks = [];
    let kept = 0;
    let total = 0;
    // De un aviso grande solo se guarda el principio, pero la ruta del archivo editado se
    // busca en todo él: si Claude escribe un archivo enorme, la entrada llega cortada y la
    // ruta puede ir antes o después del contenido. Se miran los trozos según llegan, con un
    // solape para no partir la ruta entre dos trozos.
    let editPath;
    let tail = '';
    // Salvo el resultado de una orden de Bash o PowerShell, que interesa entero (testcheck.js
    // mira cómo han ido las pruebas), y el de una llamada a Codex (va detrás de la pregunta, que
    // puede ser larga): si el aviso pasa del principio y es de una de ellas, se sigue guardando
    // hasta SHELL_BODY_LIMIT.
    const shellEvent = eventName === 'PostToolUse' || eventName === 'PostToolUseFailure';
    let keepAll = null; // null: aún no se sabe de qué herramienta es
    const last = []; // de una parada, los últimos trozos
    let lastSize = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (eventName === 'Stop') {
        last.push(chunk);
        lastSize += chunk.length;
        while (last.length > 1 && lastSize - last[0].length >= STOP_TAIL) lastSize -= last.shift().length;
      }
      if (kept < headLimit || (keepAll && kept < SHELL_BODY_LIMIT)) {
        chunks.push(chunk);
        kept += chunk.length;
      }
      if (shellEvent && keepAll === null && kept >= headLimit) {
        const tool = jsonField(Buffer.concat(chunks).toString('utf8'), 'tool_name');
        keepAll = tool === 'Bash' || tool === 'PowerShell' || CODEX_CALL.test(tool);
      }
      if (editPath === undefined) {
        const text = tail + chunk.toString('latin1');
        const m = /"(?:file_path|notebook_path)"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(text);
        if (m) {
          try { editPath = JSON.parse(Buffer.from(`"${m[1]}"`, 'latin1').toString('utf8')); } catch { editPath = null; }
        } else {
          tail = text.slice(-PATH_OVERLAP);
        }
      }
    });
    req.on('end', async () => {
      const body = Buffer.concat(chunks);
      const head = (body.length > headLimit && total > headLimit ? body.subarray(0, headLimit) : body).toString('utf8');
      let payload = {};
      let partial = false; // de una orden: ¿falta lo que escribió?
      if (total <= headLimit) {
        try { payload = JSON.parse(head); } catch { payload = {}; }
      } else if (keepAll && kept === total) {
        // El resultado de una orden, entero aunque sea grande.
        try { payload = JSON.parse(body.toString('utf8')); } catch { payload = {}; }
      } else {
        partial = keepAll === true; // una orden con una salida descomunal: no se tiene
        // Aviso grande (p. ej. la respuesta de leer un archivo): lo que interesa está al
        // principio. Claude Code manda primero los campos comunes (session_id, cwd…).
        for (const key of ['session_id', 'transcript_path', 'cwd', 'agent_id', 'agent_type', 'tool_name', 'tool_input', 'notification_type', 'tool_use_id']) {
          const value = jsonField(head, key);
          if (value !== undefined) payload[key] = value;
        }
        // Al escribir un archivo grande, la entrada llega cortada: basta con su ruta.
        // Solo en las herramientas de edición: en otras, un «file_path» puede venir de la
        // respuesta de la herramienta, no de lo que recibió.
        if (payload.tool_input === undefined && typeof editPath === 'string' && EDIT_TOOL_NAMES.includes(payload.tool_name)) {
          payload.tool_input = { file_path: editPath };
        }
        // Las tareas programadas de la sesión van al final de una parada: si la respuesta es larga, se
        // buscan en la cola. Si no están enteras, no se sabe (y la cuenta de la pestaña no se toca).
        if (eventName === 'Stop') {
          const crons = cronsInTail(Buffer.concat(last).toString('utf8'), jsonField);
          if (crons) payload.session_crons = crons;
        }
      }
      // Un cuerpo que no es un objeto (null, una lista…) se trata como vacío.
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) payload = {};
      const rawPlan = eventName === 'PlanReview' && payload.tool_input && typeof payload.tool_input.plan === 'string' ? payload.tool_input.plan : null;
      const event = {
        event: eventName,
        sessionId: typeof payload.session_id === 'string' ? payload.session_id : null,
        notificationType: typeof payload.notification_type === 'string' ? payload.notification_type : null,
        message: typeof payload.message === 'string' ? payload.message.slice(0, 300) : null,
        toolName: typeof payload.tool_name === 'string' ? payload.tool_name : null,
        fromAgent: typeof payload.agent_id === 'string', // de un agente, no del hilo principal
        toolInput: toolInputSummary(payload.tool_name, payload.tool_input),
        ask: askOptions(payload),
        background: leavesRunning(payload.tool_name, payload.tool_input) || leftInBackground(eventName, payload),
        backgroundTask: backgroundTask(eventName, payload),
        backgroundStart: backgroundStart(eventName, payload),
        backgroundList: backgroundList(eventName, payload),
        backgroundQuiet: quietTasks(eventName, payload), // lo que no cuenta como trabajo (la vigilancia de artefactos)
        // Tareas programadas y temporizadores: lo que cambia con este aviso (cron-events.js).
        crons: cronChange(eventName, payload),
        finishedTasks: eventName === 'UserPromptSubmit' ? finishedTasks({ request: payload.prompt }) : [],
        stoppedTask: eventName === 'PostToolUse' && payload.tool_name === 'TaskStop' && payload.tool_input ? String(payload.tool_input.task_id) : null,
        // Para emparejar el antes y el después de una misma llamada.
        toolUseId: typeof payload.tool_use_id === 'string' ? payload.tool_use_id.slice(0, 200) : null,
        relayed: relayedTask(payload),
        // De una orden ya ejecutada: entera, con su salida (solo para el proceso principal).
        shell: shellResult(eventName, payload, partial),
        // Para el panel «Actividad» (solo para el proceso principal).
        narr: narration(eventName, payload),
        // Tras ejecutar una herramienta, el tamaño del aviso ≈ lo que recibió Claude.
        size: eventName === 'PostToolUse' ? total : null,
        prompt: typeof payload.prompt === 'string' ? payload.prompt.slice(0, 80) : null,
        // El mensaje entero (hasta 4 000 caracteres), para la crítica de un plan.
        request: eventName === 'UserPromptSubmit' && typeof payload.prompt === 'string' ? payload.prompt.slice(0, 4000) : null,
        // ¿Es la petición de «Guardar estado y cerrar»? Se mira entero: va detrás de lo que hubiera en el cuadro.
        wrapUp: eventName === 'UserPromptSubmit' && typeof payload.prompt === 'string' && payload.prompt.includes(WRAPUP_START),
        // El plan que presenta Claude (solo en PlanReview).
        // Si no cabe entero, no se manda a medias: se marca como demasiado grande.
        plan: rawPlan !== null && rawPlan.length <= PLAN_MAX ? rawPlan : null,
        planTooBig: eventName === 'PlanReview' && (total > headLimit || (rawPlan !== null && rawPlan.length > PLAN_MAX)),
        // Carpeta de trabajo de la sesión (puede ser una subcarpeta del proyecto).
        cwd: typeof payload.cwd === 'string' ? payload.cwd : null,
        // En Stop: Claude ya sigue por una respuesta anterior a este mismo hook.
        stopHookActive: payload.stop_hook_active === true,
        // En ContextStart: por qué empieza (o sigue) la conversación. En Interrupt: quién lo ha parado
        // (user, otra sesión o el sistema) y por qué (stop, permission_denied).
        source: typeof payload.source === 'string' ? payload.source.slice(0, 20) : null,
        reason: typeof payload.reason === 'string' ? payload.reason.slice(0, 40) : null,
        readCut: readCut(eventName, payload),
      };
      // Antes de avisar, lo que la app necesite tener al día para decidir bien (prepare): lo que
      // cambió en la carpeta la última orden de la terminal, antes de dar el turno por terminado o
      // de que empiece otra. Casi nunca hay nada que esperar, y entonces no se espera (el orden de
      // los avisos no cambia); si lo hay, con tope. Si mientras tanto Claude Code deja de esperar
      // (Esc, pestaña cerrada), este aviso ya no cuenta: decidir ahora sobre un turno que se ha
      // parado lanzaría una pasada o una revisión que nadie va a recibir.
      if (this.prepare && !ONLY_ANSWER.has(eventName)) {
        let waiting;
        try { waiting = this.prepare(tabId, eventName, event); } catch { waiting = null; }
        if (waiting && typeof waiting.then === 'function') {
          let gone = false;
          let timer = null;
          let left = null;
          const closed = new Promise((resolve) => { left = () => { gone = true; resolve(); }; });
          res.once('close', left);
          await Promise.race([
            Promise.resolve(waiting).catch(() => { /* sin eso, se decide con lo que haya */ }),
            new Promise((resolve) => { timer = setTimeout(resolve, this.prepareLimit); }),
            closed,
          ]);
          clearTimeout(timer);
          res.off('close', left);
          if (gone) return;
        }
      }
      // Primero se avisa a la app, en el orden en que llegan los avisos: si se esperara a
      // la respuesta, uno lento (p. ej. tras una edición) podría pisar a otro posterior,
      // como el de «te necesita».
      try {
        if (!ONLY_ANSWER.has(eventName)) this.onEvent(tabId, event);
      } catch (err) {
        console.error('Aviso de hook no procesado:', err.message);
      }
      if (this.blockPrompts && eventName === 'UserPromptSubmit') {
        // Modo de pruebas: el mensaje se rechaza antes de llegar al modelo.
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ decision: 'block', reason: 'ClaudHome en modo de pruebas: mensaje no enviado.' }));
      } else {
        // Quien responde puede tardar un poco (p. ej. contar las líneas de un archivo; en
        // Stop, una revisión de Codex), pero nunca tanto como para que el hook caduque. Si
        // Claude Code deja de esperar (Esc, pestaña cerrada), se avisa con `signal`.
        // Si se agota la espera, también se avisa (y se contesta vacío): lo que llegue
        // después ya no llegaría a Claude.
        const controller = new AbortController();
        res.on('close', () => { if (!res.writableEnded) controller.abort(); });
        let answer;
        let limit = null;
        let timedOut = false;
        try {
          answer = await Promise.race([
            Promise.resolve(this.respond ? this.respond(tabId, eventName, event, controller.signal) : null),
            new Promise((resolve) => {
              limit = setTimeout(() => { timedOut = true; controller.abort(); resolve(null); }, LONG_EVENTS.has(eventName) ? STOP_RESPOND_LIMIT : RESPOND_LIMIT);
            }),
            // Si Claude Code deja de esperar, se deja de esperar también aquí.
            new Promise((resolve) => { controller.signal.addEventListener('abort', () => resolve(null), { once: true }); }),
          ]);
        } catch { answer = null; }
        clearTimeout(limit);
        if (timedOut) answer = null;
        if ((controller.signal.aborted && !timedOut) || res.writableEnded) return; // ya no hay a quién contestar
        if (answer) {
          // Por ejemplo, contexto adicional para Claude junto con el mensaje del usuario.
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(answer));
        } else {
          // Respuesta vacía: Claude Code la trata como «sin nada que decir».
          res.writeHead(200);
          res.end();
        }
      }
    });
    req.on('error', () => { /* conexión cortada: se ignora */ });
  }

  // Escribe el archivo de ajustes de una pestaña y devuelve su ruta. `extra`
  // añade otros ajustes de Claude Code para esa sesión (por ejemplo, el dictado).
  settingsFile(tabId, extra = {}) {
    const hooks = {};
    const urlOf = (event) => `http://127.0.0.1:${this.port}/hook/${this.token}/${tabId}/${event}`;
    const call = (event, timeout = 5) => ({ type: 'http', url: urlOf(event), timeout });
    const events = this.interruptHook ? [...EVENTS, 'Interrupt'] : EVENTS;
    for (const event of events) hooks[event] = [{ hooks: [call(event, event === 'Stop' ? STOP_TIMEOUT : undefined)] }];
    // Al presentar un plan, Codex lo critica antes (review.js): este aviso va aparte, con
    // su propia espera larga (a la app ya le llega el PreToolUse normal).
    hooks.PreToolUse.push({ matcher: 'ExitPlanMode', hooks: [call('PlanReview', STOP_TIMEOUT)] });
    // Lo que ha cambiado del contexto del proyecto (context.js): con cada mensaje y, cuando la
    // conversación se vacía o se resume (también a mitad de un trabajo, sin ningún mensaje), al
    // empezar de nuevo. SessionStart no admite hooks HTTP: curl hace de puente (sin la configuración
    // del usuario ni su proxy: es para este equipo).
    hooks.UserPromptSubmit[0].hooks.push(call('ContextUpdate'));
    const curl = process.platform === 'win32' ? 'curl.exe' : 'curl';
    const command = `${curl} -q -s -m 4 --noproxy 127.0.0.1 -X POST -H "Content-Type: application/json" --data-binary @- ${urlOf('ContextStart')}`;
    hooks.SessionStart = [{ matcher: 'clear|compact', hooks: [{ type: 'command', command, timeout: 5 }] }];
    fs.mkdirSync(this.dir, { recursive: true });
    const file = path.join(this.dir, `${tabId}.json`);
    fs.writeFileSync(file, JSON.stringify({ ...extra, hooks }, null, 2));
    return file;
  }

  // Comando de la línea de estado de una pestaña: reenvía a la app lo que Claude Code
  // le pasa (curl viene con Windows y con Git Bash) y no escribe nada en pantalla.
  // Detrás de la pestaña va el número de su arranque (launchOf), si se sabe: así lo que mande un
  // proceso anterior de esa pestaña que llegue tarde no se toma por lo del nuevo.
  statusLineCommand(tabId) {
    const launch = this.launchOf ? this.launchOf(tabId) : null;
    return `curl -s -m 2 -X POST -H "Content-Type: application/json" --data-binary @- http://127.0.0.1:${this.port}/status/${this.token}/${tabId}${Number.isInteger(launch) ? `/${launch}` : ''}`;
  }

  // Archivo --mcp-config de una pestaña: apunta su sesión al servidor MCP de la app. `timeout` es
  // lo que espera Claude Code a cada herramienta (algo más que la más lenta). Sin él la cortaría a
  // los 5 minutos sin noticias, y solo se contesta al acabar. Vale solo para este servidor:
  // MCP_TOOL_TIMEOUT cambiaría también los del usuario.
  mcpFile(tabId, serverName) {
    const url = `http://127.0.0.1:${this.port}/mcp/${this.token}/${tabId}`;
    fs.mkdirSync(this.dir, { recursive: true });
    const file = path.join(this.dir, `${tabId}.mcp.json`);
    fs.writeFileSync(file, JSON.stringify({ mcpServers: { [serverName]: { type: 'http', url, timeout: OPINION_TIMEOUT + 5 * 60 * 1000 } } }, null, 2));
    return file;
  }

  forget(tabId) {
    for (const name of [`${tabId}.json`, `${tabId}.mcp.json`]) {
      try { fs.unlinkSync(path.join(this.dir, name)); } catch { /* ya no estaba */ }
    }
  }
}

module.exports = { HookServer, jsonField, toolInputSummary, askOptions, shellResult, narration, endsAsking, patchCounts, testCounts, backgroundStart, backgroundList, quietTasks, BACKGROUND_NOTE };
