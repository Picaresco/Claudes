// El arranque de la sesión de una pestaña: qué conversación retoma, con qué cuenta, ajustes,
// contexto, plugins y herramientas arranca Claude Code, y que no haya dos en la misma conversación.
// (También la terminal extra de la pestaña.) Lo usa main.js, que le pasa lo suyo en `deps`.
const fs = require('fs');
const path = require('path');
const sessions = require('./sessions');
const { readRule } = require('./context');
const { isGitRepo } = require('./review');
const { savedTasks, PLAN_NOTE } = require('./plan');
const { BACKGROUND_NOTE } = require('./hooks');
const { powerEffort, powerEnv } = require('./superpowers');
const { isFolder } = require('./open-file');
const { CAPTURE_TOOL, tabDir } = require('./capture');
const { compactTarget, compactEnv } = require('./project-card');
const { localStamp, safeFileName } = require('./applog');
const { shellCommand, childEnv, claudeCommand } = require('./shells');
const { defaultModel } = require('./claude-config');
const { handoffEnv } = require('./handoff');

// deps: lo que es de main.js (ver launchPty). → { createPty, startingWith }
function createLauncher(deps) {
  // La cuenta con la que está arrancando cada pestaña: mientras arranca (espera al contexto, a la
  // versión de Claude Code…) aún no hay proceso, y su cuenta no se puede quitar (profiles.inUse).
  const startingWith = new Map();
  let launches = 0; // sesiones arrancadas desde que se abrió la app
  async function createPty(o) {
    let res = null;
    try {
      res = await launchPty(o);
      return res;
    } finally {
      startingWith.delete(o && o.id);
      deps.ptys.unclaim(o && o.id);
      // Sin proceso lanzado, el tamaño de terminal que se apuntó era para este intento (ptys.dropSize).
      if (!(res && res.ok) && o && typeof o.id === 'string') deps.ptys.dropSize(o.id);
    }
  }

  async function launchPty(o) {
    // Lo de main.js. Parte se crea después de abrir la app (las cuentas, el contexto, el servidor de
    // avisos…): por eso se lee en cada arranque y no al crear esto.
    const { DEV, ptys, tabs, appLog, tabLabel, style, codexState, logger, logsDir, autoBackground, capturesDir, checkClaudeVersion, sessionSettings, powerGit, CODEX_SERVER, profiles, contexts, hookServer, models, review, superpowers, planTracker, optimizeUndo, handoff } = deps;
    if (!o || typeof o.id !== 'string' || typeof o.cwd !== 'string') return { ok: false, error: 'Petición no válida.' };
    if (!(await isFolder(o.cwd))) return { ok: false, error: `La carpeta no existe: ${o.cwd}` };

    await ptys.kill(o.id);
    const base = { cwd: o.cwd, cols: o.cols, rows: o.rows };

    if (o.kind === 'shell') {
      const sh = shellCommand(o.shell);
      ptys.spawn(o.id, sh.file, sh.args, { ...base, env: childEnv(sh.env) });
      appLog(`terminal extra de ${tabLabel(o.id)} arranca: ${path.basename(sh.file)} en ${o.cwd}`);
      return { ok: true };
    }

    const tab = tabs.ensure(o.id);
    tab.closing = false;
    tab.launch = (launches += 1); // cada arranque es otro proceso: lo que diga no se compara con lo que dijo el anterior (limits.js)
    if (typeof o.name === 'string' && o.name) tab.name = o.name;
    // SuperPowers (botón de la barra, por pestaña): lo leen la pasada final y la revisión de Codex.
    const powers = o.superpowers === true;
    tab.superpowers = powers;
    const exe = sessions.findClaude();
    if (!exe) {
      appLog(`sesión ${tabLabel(o.id)}: no se encuentra claude en el equipo`);
      return { ok: false, error: 'No encuentro Claude Code en este equipo (el comando «claude» no está instalado o no está en el PATH).' };
    }
    // La cuenta con la que arranca (y con la que se queda, aunque se cambie mientras arranca).
    const profile = profiles ? profiles.active() : 'principal';
    startingWith.set(o.id, profile);
    const chosen = sessions.plan({ cwd: o.cwd, sessionId: o.sessionId, mode: o.mode, exclude: o.exclude, fresh: o.fresh, profile });
    // Has aceptado traer una conversación del segundo plano de Claude Code (o.takeBack, handoff.js) y
    // ya no es la que arrancaría (la han borrado, o la ha abierto otra pestaña): se dice, y no se abre
    // otra en su lugar como si fuera esa.
    if (o.takeBack && typeof o.takeBack === 'object' && o.takeBack.session !== chosen.sessionId) {
      appLog(`sesión ${tabLabel(o.id)}: la conversación que se iba a traer del segundo plano (${String(o.takeBack.session).slice(0, 36)}) ya no se puede retomar aquí`);
      return { ok: false, error: 'La conversación que ibas a traer ya no se puede retomar aquí (ya no está, o la ha abierto otra pestaña). Pulsa Intro para arrancar sin ella.' };
    }
    // Dos pestañas nuevas pueden elegir la misma a la vez (la interfaz aún no sabe cuál ha elegido la
    // otra): se la queda la primera, hasta que arranca.
    if (!ptys.claim(chosen.sessionId, o.id)) return { ok: false, error: 'Esa conversación se está abriendo ahora mismo en otra pestaña.' };
    if (ptys.holder(chosen.sessionId, o.id)) return { ok: false, error: 'Esa conversación ya está abierta en otra pestaña.' };
    // Si esa conversación la tiene todavía un Claude que no llegó a cerrarse (el de una pestaña ya
    // cerrada), no se abre otro encima: escribirían los dos en ella.
    const held = await ptys.release(chosen.sessionId, o.id);
    if (held) {
      appLog(`sesión ${tabLabel(o.id)}: no arranca, su conversación la tiene aún el proceso ${held.pid}, que no ha salido`);
      return { ok: false, error: `El Claude anterior de esta conversación todavía no se ha cerrado (proceso ${held.pid}). Espera unos segundos y vuelve a intentarlo; si sigue igual, cierra ClaudHome y ábrelo de nuevo.` };
    }
    // …ni si la tiene abierta el servicio de segundo plano de Claude Code (handoff.js): mientras esté
    // allí, Claude Code se niega a retomarla. La pestaña lo pregunta y, con el sí (o.takeBack), se
    // cierra allí antes de seguir.
    if (chosen.resumed && handoff) {
      const gate = await handoff.gate({ session: chosen.sessionId, agreed: o.takeBack, label: tabLabel(o.id) });
      if (!gate.ok) return gate;
    }
    // Plan del panel «Actividad» (plan.js): la lista de tareas de Claude Code, que viene apagada
    // con los modelos nuevos. Si el usuario la ha apagado él mismo, se respeta y no se le pide.
    const ownTodo = process.env.CLAUDE_CODE_ENABLE_TODO_TOOLS;
    const planOn = ownTodo === undefined || /^(1|true|yes|on)$/i.test(ownTodo.trim());
    // Contexto del proyecto de la pestaña: resumen para Claude y permiso para leer sus documentos
    // (delante, cómo llevar el plan).
    let ctx = { promptFile: null, allow: [] };
    try {
      ctx = await contexts.prepare(o.id, o.name, o.context, [planOn ? PLAN_NOTE : '', BACKGROUND_NOTE].filter(Boolean).join('\n\n'), { session: chosen.sessionId, resumed: chosen.resumed });
    } catch (err) {
      appLog(`contexto de ${tabLabel(o.id)}: no se pudo preparar (${err.message})`);
    }
    // Con SuperPowers: la herramienta de capturas sin preguntar y poder volver a abrir sus imágenes.
    const allow = [...ctx.allow];
    if (powers) {
      allow.push(`mcp__${CODEX_SERVER}__${CAPTURE_TOOL.name}`);
      const rule = readRule(tabDir(capturesDir(), o.id), true); // solo las de esta pestaña
      if (rule) allow.push(rule);
    }
    // La primera pestaña espera a saber la versión de Claude Code (como mucho 3 s): si no, arrancaría sin el hook.
    await Promise.race([checkClaudeVersion(), new Promise((resolve) => { setTimeout(resolve, 3000); })]);
    const args = [...chosen.args, '--settings', hookServer.settingsFile(o.id, sessionSettings(o.id, allow, true))];
    tab.interruptHook = Boolean(hookServer.interruptHook); // con él, interrupted.js no mira (ya llega el aviso)
    // El modelo y el esfuerzo elegidos para esta pestaña (barra inferior): solo para esta sesión.
    if (typeof o.model === 'string' && /^[\w.[\]-]{2,60}$/.test(o.model)) args.push('--model', o.model);
    // Con SuperPowers, alto como mínimo.
    const effort = powers ? powerEffort(o.effort, defaultModel(models ? models.claude() : undefined).effort) : o.effort;
    if (['low', 'medium', 'high', 'xhigh', 'max'].includes(effort)) args.push('--effort', effort);
    // Solo al ejecutar desde el código: arrancar en un modo de permisos (p. ej. «plan»), para las pruebas.
    if (DEV && process.env.CLAUDES_TEST_PERMISSION_MODE) args.push('--permission-mode', process.env.CLAUDES_TEST_PERMISSION_MODE);
    // …y sin Claude in Chrome (el navegador real del usuario), para que una sesión de prueba no lo use.
    if (DEV && process.env.CLAUDES_TEST_NO_CHROME) args.push('--no-chrome');
    tab.usage = null;
    if (review) review.sessionStarted(o.id); // con su primer mensaje sabrá cuándo pedir la segunda opinión
    if (superpowers) superpowers.sessionStarted(o.id); // y cómo trabajar con SuperPowers
    if (ctx.promptFile) args.push('--append-system-prompt-file', ctx.promptFile);
    const plugins = style.sessionPlugins();
    // SuperPowers: sus habilidades (src/plugins/superpowers).
    const powerPlugin = powers ? style.superpowersPlugin() : null;
    if (powerPlugin) plugins.push(powerPlugin);
    // El plan ya está en el panel: la lista de tareas no se despliega en la conversación.
    const planPlugin = planOn ? style.planPlugin() : null;
    if (planPlugin) plugins.push(planPlugin);
    // Y al retomarla (p. ej. al volver a abrir la app), el panel recupera el plan que tenga guardado:
    // las últimas tareas y las que el plan tuviera apuntadas, aunque sean anteriores.
    if (chosen.resumed && planTracker) planTracker.restore(o.id, chosen.sessionId, await savedTasks(chosen.sessionId, process.env, planTracker.known(chosen.sessionId)));
    for (const plugin of plugins) args.push('--plugin-dir', plugin.dir);
    style.started(o.id, plugins);
    // handoffEnv: sin el traspaso al servicio de segundo plano de Claude Code (← y /background): aquí la
    // pestaña es la sesión, y una conversación que se va allí no se puede cerrar ni retomar (handoff.js).
    const extraEnv = { CLAUDE_CODE_FORCE_SYNC_OUTPUT: '1', CLAUDES_TAB_ID: o.id, ...handoffEnv(), ...(powers ? powerEnv() : {}) };
    if (ownTodo === undefined) extraEnv.CLAUDE_CODE_ENABLE_TODO_TOOLS = '1';
    // Autocompactar (tarjeta del proyecto): de serie, «Automático» (null: no se pone la variable y
    // decide Claude Code); con un porcentaje, al llegar la conversación a ese % del contexto Claude
    // Code la resume sola. Lo lee al arrancar: un cambio con la sesión abierta se aplica al
    // reiniciarla. Si el usuario ya tiene la variable puesta, manda la suya.
    const compact = compactTarget(o.compact);
    const ownCompact = process.env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE !== undefined;
    if (!ownCompact && compact !== null) extraEnv.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE = compactEnv(compact, Number(o.ctxSize));

    // Con Codex instalado, la sesión arranca con las herramientas de la app: «segunda_opinion»
    // (que se niega si no hay sesión de ChatGPT o el asesor está apagado: así sirve aunque se
    // inicie sesión después) y «generar_imagen» si las imágenes están activadas.
    if (!codexState.state.checkedAt) await codexState.refresh();
    // SuperPowers con Codex, recién encendido con el botón (nunca al abrir una pestaña): si la carpeta
    // no tiene git, uno local con una foto de partida, para que Codex pueda revisar (git-init.js).
    const git = powers && o.initGit === true && codexState.usable() ? await powerGit(o.cwd) : null;
    const withMcp = Boolean(codexState.state.installed) || powers; // con SuperPowers, por la de capturas
    const withCodex = withMcp && codexState.state.enabled; // con la herramienta de imágenes
    tab.folder = o.cwd;
    if (withMcp) {
      args.push('--mcp-config', hookServer.mcpFile(o.id, CODEX_SERVER));
    }

    // Registro de depuración de Claude Code para este arranque.
    let logFile = null;
    if (logger.enabled) {
      fs.mkdirSync(logsDir(), { recursive: true });
      logFile = path.join(logsDir(), `${localStamp()}-${safeFileName(o.name)}.log`);
      args.push('--debug-file', logFile);
      tab.log = logFile;
    }
    appLog(`sesión ${tabLabel(o.id)} arranca: ${chosen.resumed ? 'retoma' : chosen.fresh ? 'conversación nueva (por el cambio de cuenta)' : 'conversación nueva'} ${chosen.sessionId} en ${o.cwd}`
      + `${withMcp ? ` · con Codex (segunda opinión${withCodex ? ' e imágenes' : ''})` : ''}${ctx.text ? ` · con contexto (${ctx.allow.length} permisos de lectura)` : ''}`
      + `${planOn ? ' · con lista de tareas' : ''} · autocompactar ${ownCompact ? 'con la variable del usuario' : compact === null ? 'automático (lo decide Claude Code)' : `al ${compact} %`}`
      + `${o.model || effort ? ` · modelo ${o.model || 'predeterminado'}${effort ? `, esfuerzo ${effort}` : ''}` : ''}`
      + `${powers ? ' · con SuperPowers' : ''}`
      + `${plugins.length ? ` · plugins: ${plugins.map((p) => p.name).join(', ')}` : ''}`
      + `${logFile ? ` · registro ${path.basename(logFile)}` : ''} · ${path.basename(exe)}`);
    // Nunca con otra cuenta que la decidida: si ya no está (su carpeta se borró), no arranca.
    if (profiles && !profiles.has(profile)) return { ok: false, error: 'La cuenta de Claude con la que iba a arrancar ya no está. Pulsa Intro para arrancar con la que está en uso.' };
    tab.profile = profile;
    const cmd = claudeCommand(exe, args, childEnv({ ...extraEnv, ...(profiles ? profiles.envFor(profile) : {}) }));
    autoBackground.forget(o.id);
    // Otra vez, ya sin esperas por delante: mientras se preparaba, otra pestaña puede haber pasado a tenerla.
    if (ptys.holder(chosen.sessionId, o.id)) {
      appLog(`sesión ${tabLabel(o.id)}: al final no arranca, su conversación acaba de abrirse en otra pestaña`);
      return { ok: false, error: 'Esa conversación ya está abierta en otra pestaña.' };
    }
    tab.session = chosen.sessionId; // solo cuando de verdad arranca: si no, la pestaña contaría como suyos los tokens de una conversación que no ha abierto
    // tag: de quién es el proceso, por si no sale al cerrar su pestaña (la conversación puede cambiar con /clear).
    ptys.spawn(o.id, cmd.file, cmd.args, { ...base, env: cmd.env, tag: () => ({ session: tab.session, profile }) });
    if (optimizeUndo) optimizeUndo.refresh(o.id); // si su proyecto tiene una mejora de «Optimiza» que se pueda deshacer
    // compact: el autocompactar con el que arranca (null si manda la variable del usuario); repo: con
    // SuperPowers, si la carpeta tiene git (sin él, Codex no revisa); git: lo hecho al encenderlo.
    return { ok: true, sessionId: chosen.sessionId, resumed: chosen.resumed, codex: withCodex, compact: ownCompact ? null : compact, repo: powers ? isGitRepo(o.cwd) : null, git };
  }

  return { createPty, startingWith };
}

module.exports = { createLauncher };
