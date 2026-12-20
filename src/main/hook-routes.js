// El reparto de los avisos de Claude Code (hooks): a qué pieza le llega cada aviso, qué se le contesta y
// qué pasa cuando el usuario para a Claude. Antes vivía dentro de main.js; aquí se puede probar con el
// servidor de avisos de verdad (hooks.js) y piezas de mentira (test/avisos-reparto.test.js).
//
// Las piezas se piden con parts() al llegar cada aviso: algunas se crean después de que el servidor
// arranque (el «Log», por ejemplo), y hasta entonces valen null.
const { HookServer } = require('./hooks');
const { EDIT_TOOLS, isCode } = require('./growth');
const { isAgentReport } = require('./turns');
const { trackSession } = require('./interrupted');
const { usageFrom, modelFrom } = require('./claude-config');

// Avisos tras una edición: el hook espera 2 s; cada aviso tiene 1,5 s para decidir (si se
// pasa, no anota nada) y a los 1,7 s se contesta con lo que haya.
const NOTICE_BUDGET = 1500;
const NOTICE_LIMIT = 1700;

// deps:
//   tabs, turnsOpen (las pestañas con un turno abierto), send (a la interfaz), log, isClosing(tabId),
//   tellLeftOut(tabId, file, cwd), opinionTool (el nombre completo de la herramienta de segunda opinión),
//   logHooks (escribir cada aviso en la consola, solo al probar) y parts() → { netlog, autoBackground,
//   review, testcheck, superpowers, shellChanges, claims, loops, contexts, narrator,
//   planTracker, limits, growth, secrets, style, stopFlow, voiceCall }.
// Lo que el compañero de voz cuenta cuando Claude espera al usuario en la pantalla. → { text, soft } o null.
// Las opciones de un permiso no se dicen aquí: cambian con cada versión de Claude Code (la 2.1.353 da tres
// para crear un archivo y otras para una orden), así que la ventana las lee de la pantalla (voice-call.js).
function voiceNeed(event) {
  if (event.event === 'PreToolUse' && event.toolName === 'AskUserQuestion' && Array.isArray(event.ask)) {
    const text = event.ask.map((q) => {
      const opts = q.options.length ? ` Opciones (${q.options.length}${q.multi ? ', se pueden elegir varias' : ''}): ${q.options.map((o, i) => `${i + 1}) ${o}`).join('; ')}.` : '';
      return `Claude pregunta: «${q.question}»${opts}`;
    }).join('\n');
    return { text, soft: false };
  }
  if (event.event === 'PermissionRequest') {
    if (event.toolName === 'AskUserQuestion') return null; // ya se contó con sus opciones
    if (event.toolName === 'ExitPlanMode') return { text: 'Claude enseña su plan en la pantalla y pregunta si lo apruebas o sigue planeando.', soft: false };
    if (!event.toolName) return { text: event.message || 'Claude necesita una respuesta en la pantalla.', soft: false };
    const input = (event.narr && event.narr.input) || {};
    const what = String(input.description || input.file || input.command || input.url || input.summary || '').slice(0, 160);
    return { text: `Claude pide permiso para usar ${event.toolName}${what ? ` (${what})` : ''}.`, soft: false };
  }
  if (event.event === 'Notification' && ['permission_prompt', 'elicitation_dialog', 'agent_needs_input'].includes(event.notificationType)) {
    return { text: event.message || 'Claude necesita una respuesta en la pantalla.', soft: true };
  }
  return null;
}

function createHookRoutes({ tabs, turnsOpen, send, log, isClosing, tellLeftOut, opinionTool, logHooks = false, parts }) {
  const tabLabel = (id) => tabs.label(id);
  const lastSaid = new Map(); // pestaña → lo último que ha dicho Claude al pararse (para la voz)

  // El usuario ha parado a Claude (Esc o un permiso rechazado): con Claude Code 2.1.335 o posterior
  // llega el hook Interrupt; con las anteriores, lo descubre interrupted.js. Se le dice a todo.
  // `by`: quién lo ha parado según el hook (user, otra sesión o el sistema); sin hook, el usuario.
  const userStopped = (tabId, { by = 'user', why = '' } = {}) => {
    const { review, narrator, planTracker } = parts();
    log(`${by === 'user' ? 'el usuario ha parado' : 'se ha parado'} a Claude en ${tabLabel(tabId)}${why ? ` (${why})` : ''}`);
    turnsOpen.delete(tabId);
    review.interrupted(tabId);
    // En el orden de llegada, como los demás avisos: después del mensaje que se haya parado.
    setImmediate(() => narrator.event(tabId, { event: 'Interrupted', by }));
    planTracker.event(tabId, { event: 'Interrupted' });
    send('hook', tabId, { event: 'Interrupted' });
  };

  // Cada aviso, al llegar (antes de contestarlo): a quién le interesa.
  function onEvent(tabId, event) {
    const { netlog, autoBackground, review, testcheck, superpowers, shellChanges, claims, loops, contexts, narrator, planTracker, limits, stopFlow, voiceCall } = parts();
    if (logHooks) console.log('[hook]', event.event, event.prompt ? `«${event.prompt}»` : '');
    log(`hook de ${tabLabel(tabId)}: ${event.event}${event.toolName ? ` ${event.toolName}` : ''}${event.notificationType ? ` ${event.notificationType}` : ''}`);
    // El «Log» escribe en disco y puede leer la carpeta del proyecto: se hace después de
    // contestar al hook (setImmediate conserva el orden de llegada).
    if (netlog) setImmediate(() => netlog.fromHook(tabId, event));
    autoBackground.hook(tabId, event); // antes que nada: también el Interrupt, que vuelve aquí abajo
    // Un agente parado (p. ej. un permiso suyo rechazado) no para el turno principal.
    if (event.event === 'Interrupt') {
      if (!event.fromAgent) userStopped(tabId, { by: event.source || 'user', why: [event.source, event.reason].filter(Boolean).join(', ') });
      return;
    }
    // Lo que necesita la revisión de Codex: si el turno ha editado código y, al pararse,
    // si se va a revisar (la interfaz no lo da por terminado mientras tanto).
    // El informe de un agente (o el aviso de una tarea terminada) llega como un mensaje, pero no
    // empieza un turno nuevo: lo que el turno lleva hecho sigue contando (turns.js).
    if (event.event === 'UserPromptSubmit' && isAgentReport(event)) event.agentReport = true;
    const known = tabs.get(tabId);
    if (known) trackSession(known, event);
    contexts.noticed(tabId, event); // si Claude sigue trabajando, ya sabe lo que se le contó del contexto
    const newTurn = event.event === 'UserPromptSubmit' && !event.agentReport;
    if (newTurn) {
      event.midTurn = turnsOpen.has(tabId); // llega con Claude aún trabajando: no es otro encargo (plan.js)
      turnsOpen.add(tabId);
    }
    if (event.event === 'StopFailure') turnsOpen.delete(tabId); // el Stop, al contestarlo (puede retenerse)
    // En una conversación por voz, el compañero cuenta lo que Claude espera en la pantalla: la pregunta con
    // sus opciones o el permiso que pide (voice-call.js). El aviso de Claude Code que llega después del
    // mismo permiso no se repite (soft).
    const need = voiceCall ? voiceNeed(event) : null;
    if (need) voiceCall.needsYou(tabId, need.text, { soft: need.soft });
    if (voiceCall) voiceCall.progress(tabId, event); // cómo va Claude, por si el usuario lo pregunta
    if (newTurn) {
      review.turnStarted(tabId, event.prompt, event.request);
      testcheck.turnStarted(tabId, event.prompt);
      superpowers.turnStarted(tabId, event.prompt, event.request);
      shellChanges.turnStarted(tabId);
      claims.turnStarted(tabId);
      loops.turnStarted(tabId);
    }
    if (event.event === 'PostToolUse') {
      review.toolUsed(tabId, event.toolName, event.toolInput && event.toolInput.file, event.cwd);
      superpowers.toolUsed(tabId, event.toolName, event.toolInput && event.toolInput.file, event.cwd, event.narr && event.narr.diff);
      // Lo que edita con su herramienta no es de ninguna orden de la terminal (shell-changes.js).
      if (EDIT_TOOLS.has(event.toolName)) shellChanges.edited(tabId, event.toolInput && event.toolInput.file, event.cwd);
    }
    // Un archivo editado en una carpeta que quedó fuera del git local: se le recuerda (git-here.js).
    if (event.event === 'PostToolUse' && EDIT_TOOLS.has(event.toolName) && event.toolInput && event.toolInput.file) {
      tellLeftOut(tabId, event.toolInput.file, event.cwd);
    }
    // Pruebas antes de terminar: qué se cambia, qué pruebas se pasan y cómo acaban.
    if (event.event === 'PreToolUse') testcheck.toolStarting(tabId, event.toolName, event.toolUseId);
    // Conversación resumida: con el siguiente mensaje se le recuerda cuándo pedir a Codex.
    if (event.event === 'PostCompact') { review.compacted(tabId); superpowers.compacted(tabId); }
    if (event.event === 'PostToolUse' || event.event === 'PostToolUseFailure') {
      event.testRuns = testcheck.toolUsed(tabId, event.toolName, event.toolInput, {
        // También la que Claude Code pasa sola a segundo plano: aún no ha terminado (no hay resultado).
        cwd: event.cwd, failed: event.event === 'PostToolUseFailure', background: event.background || Boolean(event.narr && event.narr.leftRunning), shell: event.shell, toolUseId: event.toolUseId,
      });
      // Tras una orden de la terminal: ¿ha cambiado algo en la carpeta? (solo con SuperPowers)
      shellChanges.toolDone(tabId, event.toolName, { tests: event.testRuns.length > 0 });
      // La misma orden fallando una y otra vez: al tercer fallo seguido, que pare (se le dice al contestar).
      // (Solo un cambio de código vuelve a contar: una nota o el README entre intentos, no.)
      if (event.event === 'PostToolUse' && EDIT_TOOLS.has(event.toolName) && event.toolInput && typeof event.toolInput.file === 'string' && isCode(event.toolInput.file)) loops.edited(tabId);
      event.loopAsk = loops.used(tabId, {
        toolName: event.toolName, toolUseId: event.toolUseId, cwd: event.cwd, agentId: event.narr && event.narr.agentId,
        command: event.shell && event.shell.command ? event.shell.command : event.toolInput && event.toolInput.command,
        failed: event.event === 'PostToolUseFailure', interrupted: Boolean((event.shell && event.shell.interrupted) || (event.narr && event.narr.interrupted)),
      });
    }
    delete event.shell; // la orden entera y su salida no van al registro ni a la interfaz
    // Al pararse: la pasada final, las pruebas, lo que dice de ellas y la revisión de Codex
    // (stop-flow.js). Al cerrarla con «Guardar estado y cerrar», no se le pide nada más: solo el resumen.
    if (event.event === 'Stop' && !isClosing(tabId)) stopFlow.atStop(tabId, event);
    // Con /clear la pestaña pasa a otra conversación: los hooks llevan la actual.
    const tab = tabs.get(tabId);
    if (event.sessionId && tab && tab.folder) tab.session = event.sessionId;
    if (event.cwd && tab) tab.cwd = event.cwd; // donde trabaja ahora (para preguntar a Codex)
    // La carpeta del agente que va a pedir una segunda opinión (puede ser un subagente en otra copia).
    if (event.event === 'PreToolUse' && event.toolName === opinionTool && tab) tab.opinionCwd = event.cwd;
    if (limits && (event.event === 'Stop' || event.event === 'StopFailure')) limits.refreshSoon();
    // El panel «Actividad», después de contestar al hook (lee el registro de la conversación) y
    // en el orden de llegada, con lo que ya se sabe de Stop (pruebas, revisión).
    const forActivity = { ...event };
    // Los cambios del plan llegan dos veces (relayed, hooks.js): se cuentan una. El plan mira las dos.
    if (!event.relayed) setImmediate(() => narrator.event(tabId, forActivity));
    if (planTracker) planTracker.event(tabId, forActivity); // el plan, al pie del panel

    // Lo último que ha dicho Claude, para el compañero de voz al terminar del todo (respond): el aviso
    // que va a la ventana ya no lo lleva.
    if (event.event === 'Stop') lastSaid.set(tabId, event.narr ? event.narr.last : null);
    delete event.narr; // solo para el panel «Actividad»
    delete event.testRuns; // solo para la ficha del plan
    send('hook', tabId, event);
  }

  // La línea de estado de cada sesión: límites del plan, modelo y uso del contexto.
  const onStatus = (tabId, data, launch = null) => {
    const { limits } = parts();
    const tab = tabs.get(tabId);
    if (!tab || (launch !== null && launch !== tab.launch)) return; // de una pestaña ya olvidada (cerrada, con su proceso aún saliendo) o de su proceso anterior, que llega tarde
    // Los límites son de la cuenta con la que arrancó esa sesión (hasta que arranca, aún no la tiene).
    if (tab.profile) limits.fromStatus(data, tab.profile, `${tabId}#${tab.launch}`);
    limits.refreshSoon();
    // El modelo y el esfuerzo de la sesión (barra inferior), cuando cambian.
    const model = modelFrom(data);
    const known = tab && tab.model;
    if (model && tab && (!known || known.name !== model.name || known.effort !== model.effort || known.fast !== model.fast)) {
      tab.model = model;
      send('session:model', tabId, model);
    }
    const usage = usageFrom(data);
    if (!usage) return;
    const last = tab && tab.usage;
    if (last && last.pct === usage.pct && last.size === usage.size) return;
    if (tab) tab.usage = usage;
    send('session:usage', tabId, usage);
  };

  // Antes de decidir si el turno termina, y antes de que empiece otra orden de la terminal, la foto
  // de la carpeta al día (shell-changes.js): si no, lo que cambió la última orden llegaría tarde (un
  // turno sin pasada final) o lo que Claude editó se le apuntaría a la orden siguiente. Solo con
  // SuperPowers y solo si hay algo pendiente; el servidor de avisos pone el tope de la espera.
  const prepare = (tabId, eventName, event) => {
    const { shellChanges } = parts();
    if (eventName === 'Stop') return isClosing(tabId) ? null : shellChanges.beforeStop(tabId);
    if (eventName === 'PreToolUse') return shellChanges.beforeCommand(tabId, event.toolName);
    return null;
  };

  // Lo que se le contesta a Claude Code. Con cada mensaje, lo que la sesión tenga que saber: el estilo
  // del botón «Resumido» si ha cambiado, cuándo pedir ayuda a Codex… y, en una respuesta aparte, lo que
  // ha cambiado del contexto del proyecto (también al vaciarse o resumirse la conversación). Y tras cada
  // edición de Claude, los avisos de buenas prácticas: si el archivo ha crecido hasta un escalón
  // (growth.js) o si lleva una clave escrita (secrets.js).
  const respond = async (tabId, eventName, event, signal) => {
    const { planTracker, superpowers, testcheck, claims, review, loops, contexts, growth, secrets, style, voiceCall } = parts();
    // Antes de cada herramienta que puede cambiar algo, el plan mira lo que cambió la anterior
    // (plan-files.js): como mucho 1,5 s, y casi siempre ya está mirado.
    if (eventName === 'PreToolUse') {
      if (planTracker) await planTracker.ready(tabId, event);
      return null;
    }
    // Al pararse Claude: la revisión de Codex, si toca.
    if (eventName === 'Stop') {
      if (isClosing(tabId)) return null; // al cerrarse, su proceso termina y el turno se da por acabado (ptys)
      let answer;
      if (event.superAsk) answer = await superpowers.answer(tabId, testcheck.facts(tabId));
      else if (event.testsAsk) answer = await testcheck.answer(tabId);
      else answer = await (event.claimAsk ? claims.answer(tabId) : review.onStop(tabId, event, signal));
      // El turno solo acaba si no se le retiene (no se deshace una mejora ni se crea un git local con Claude trabajando).
      if (!(answer && answer.decision === 'block')) {
        turnsOpen.delete(tabId);
        if (voiceCall) voiceCall.turnDone(tabId, lastSaid.get(tabId)); // el compañero de voz cuenta lo que ha hecho
        lastSaid.delete(tabId);
      }
      return answer;
    }
    // La tercera vez seguida que falla la misma orden: que pare y piense (loops.js).
    if (eventName === 'PostToolUseFailure') return event && event.loopAsk ? loops.answer(tabId) : null;
    // Al presentar un plan: la crítica de Codex, si toca.
    if (eventName === 'PlanReview') return review.onPlan(tabId, event, signal);
    if (eventName === 'ContextUpdate') {
      contexts.refresh(tabId); // por si ha cambiado algún documento (se sabrá con el siguiente mensaje)
      return contexts.pendingUpdate(tabId, { session: event.sessionId, signal });
    }
    if (eventName === 'ContextStart') {
      contexts.restarted(tabId, { source: event.source, session: event.sessionId });
      return contexts.pendingUpdate(tabId, { event: 'SessionStart', session: event.sessionId, signal });
    }
    if (eventName === 'PostToolUse') {
      const tab = tabs.get(tabId);
      const file = event && EDIT_TOOLS.has(event.toolName) && event.toolInput && event.toolInput.file;
      // Una ruta relativa se resuelve con la carpeta de trabajo de la sesión (puede ser
      // una subcarpeta); el proyecto, para recordar lo avisado, es la carpeta de la pestaña.
      if (!file || !tab || !tab.folder) return null;
      // Cada aviso con su propio límite, por debajo del de la respuesta: si uno se retrasa,
      // el otro llega igual. Lo que acaba fuera de plazo no se anota (lo comprueban antes).
      const within = (promise) => Promise.race([promise, new Promise((resolve) => { setTimeout(resolve, NOTICE_LIMIT, null); })]);
      const notices = (await Promise.all([
        within(growth.edited(tab.folder, file, { base: event.cwd, budget: NOTICE_BUDGET, defer: true })),
        within(secrets.edited(tab.folder, file, { base: event.cwd, budget: NOTICE_BUDGET, defer: true })),
      ])).filter(Boolean);
      // Solo se anota lo avisado si el aviso llega a Claude (si no, se repetirá).
      if (signal && signal.aborted) return null;
      notices.forEach((n) => n.commit());
      const notice = notices.map((n) => n.notice).join('\n\n');
      return notice ? { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: notice } } : null;
    }
    if (eventName !== 'UserPromptSubmit') return null;
    const lines = [];
    const styleText = style.update(tabId);
    if (styleText) lines.push(styleText);
    // «Codex asesora»: cuándo pedir la segunda opinión (o que se ha apagado), si la sesión no lo sabe.
    const advisor = event && event.agentReport ? null : review.advisorNote(tabId, event && event.prompt, event && event.sessionId);
    if (advisor) lines.push(advisor);
    // SuperPowers: cómo trabajar (habilidades, agentes, pasada final), si la sesión no lo sabe.
    const powers = event && event.agentReport ? null : superpowers.note(tabId, event);
    if (powers) lines.push(powers);
    // SuperPowers y una petición que parece un fallo: reproducirlo antes de arreglarlo.
    const bug = event && event.agentReport ? null : superpowers.bugHint(tabId);
    if (bug) lines.push(bug);
    // Conversación por voz: con el primer mensaje de cada llamada, que habla por voz con Amancio; y con cada
    // encargo de Amancio, las palabras exactas del usuario (voice-call.js).
    const voice = voiceCall && !(event && event.agentReport) ? voiceCall.promptNote(tabId, event && event.prompt) : null;
    if (voice) lines.push(voice);
    return lines.length ? { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: lines.join('\n\n') } } : null;
  };

  return { onEvent, onStatus, prepare, respond, userStopped };
}

// El servidor de avisos con su reparto ya conectado. Cada arranque de una pestaña lleva su número en
// la dirección de su línea de estado (launchOf). Lo demás del servidor (MCP, bloquear mensajes, el
// hook Interrupt) lo pone main.js.
function createHookServer(dir, deps) {
  const routes = createHookRoutes(deps);
  const server = new HookServer(dir, routes.onEvent);
  server.launchOf = (tabId) => (deps.tabs.get(tabId) || {}).launch;
  server.onStatus = routes.onStatus;
  server.prepare = routes.prepare;
  server.respond = routes.respond;
  return { server, userStopped: routes.userStopped };
}

module.exports = { createHookServer, createHookRoutes, NOTICE_BUDGET, NOTICE_LIMIT };
