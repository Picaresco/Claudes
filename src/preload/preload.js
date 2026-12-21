// Puente entre la interfaz y el proceso principal. La interfaz no tiene acceso
// a Node: todo lo que toca el sistema pasa por estas funciones.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const on = (channel) => (fn) => {
  const handler = (_event, ...args) => fn(...args);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
};

/* global document */
// El modo (día o noche) se pide al proceso principal al abrir la interfaz, también si se recarga tras
// una caída (theme:now, en settings-ipc.js): se pone antes de que se pinte nada, para que no destelle el otro.
const startTheme = ipcRenderer.sendSync('theme:now') === 'day' ? 'day' : 'night';
if (document.documentElement) document.documentElement.dataset.theme = startTheme;
else document.addEventListener('readystatechange', () => { document.documentElement.dataset.theme = startTheme; }, { once: true });

contextBridge.exposeInMainWorld('api', {
  info: () => ipcRenderer.invoke('app:info'),
  startTheme: () => startTheme,
  themeSet: (mode) => ipcRenderer.invoke('theme:set', mode === 'day' ? 'day' : 'night'),

  loadState: () => ipcRenderer.invoke('state:load'),
  saveState: (state) => ipcRenderer.send('state:save', state),

  ptyCreate: (options) => ipcRenderer.invoke('pty:create', options),
  ptyWrite: (id, data) => ipcRenderer.send('pty:write', id, data),
  ptyLeave: (id) => ipcRenderer.invoke('pty:leave', String(id)), // que Claude Code salga por sí mismo → ¿ha salido?
  ptyAutoBackground: (id, toolUseId) => ipcRenderer.invoke('pty:autoBackground', String(id), String(toolUseId)),
  ptyResize: (id, cols, rows) => ipcRenderer.send('pty:resize', id, cols, rows),
  ptyKill: (id) => ipcRenderer.invoke('pty:kill', id),
  onPtyData: on('pty:data'),
  onPtyExit: on('pty:exit'),
  onGitLeft: on('git:left'), // (tabId, { folder }) Claude ha cambiado algo en una carpeta que quedó fuera del git local
  onPtyStuck: on('pty:stuck'), // (id, { name, pid }) un proceso que no ha salido al cerrarlo, ni forzándolo

  onHook: on('hook'),
  onUsage: on('session:usage'), // (tabId, { size, used, pct }) cuánto ocupa la conversación
  onModel: on('session:model'), // (tabId, { id, name, effort, fast }) el modelo y el esfuerzo de la sesión
  modelSaveDefault: (choice) => ipcRenderer.invoke('model:saveDefault', choice), // { model, effort } → configuración de Claude Code
  modelsGet: () => ipcRenderer.invoke('models:get'), // { claude: [{ alias, id, name }], codex, news }
  modelsSeen: () => ipcRenderer.send('models:seen'), // el aviso de modelos nuevos ya se ha enseñado
  onModelsUpdate: on('models:update'),
  // Límites de uso del plan: { five_hour, seven_day }, cada uno { pct, resetsAt, expired, tokens }.
  limitsGet: () => ipcRenderer.invoke('limits:get'),
  onLimits: on('limits:update'),
  // CPU y memoria del equipo: { cpu, memory }, cada una con sus últimas tomas en %, la más nueva al final.
  systemGet: () => ipcRenderer.invoke('system:get'),
  onSystem: on('system:update'),
  onNotifyClick: on('notify:click'),
  notify: (options) => ipcRenderer.send('notify', options),
  setSummary: (summary) => ipcRenderer.send('status:summary', summary),

  isDir: (target) => ipcRenderer.invoke('fs:isDir', target),
  pickFolder: (startAt) => ipcRenderer.invoke('dialog:pickFolder', startAt),
  confirm: (options) => ipcRenderer.invoke('dialog:confirm', options),
  choose: (options) => ipcRenderer.invoke('dialog:choose', options),
  // Tarjeta del proyecto (botón derecho sobre una pestaña): la dirección del proyecto en GitHub (o null).
  tabRepo: (tabId, cwd) => ipcRenderer.invoke('tab:repo', String(tabId), String(cwd || '')),

  // Devuelve { files, text, imagePath }: lo que haya que pegar, por ese orden de preferencia.
  clipboardRead: () => ipcRenderer.invoke('clipboard:read'),
  clipboardWrite: (text) => ipcRenderer.send('clipboard:write', text),
  pathForFile: (file) => webUtils.getPathForFile(file),
  // Vista previa: datos de un archivo (miniatura, primera página, primeras líneas…)
  // y, de una lista de rutas candidatas, las que existen.
  preview: (file) => ipcRenderer.invoke('preview:file', file),
  existingFiles: (list) => ipcRenderer.invoke('preview:existing', list),

  // Contexto del proyecto de una pestaña (nota y documentos que Claude tiene presentes).
  contextDescribe: (items) => ipcRenderer.invoke('context:describe', items),
  contextLook: (items) => ipcRenderer.invoke('context:look', items),
  contextUpdate: (tabId, name, context) => ipcRenderer.invoke('context:update', tabId, name, context),
  contextPrompt: (tabId, name, context) => ipcRenderer.invoke('context:prompt', tabId, name, context),
  contextPick: (kind) => ipcRenderer.invoke('context:pick', kind),
  contextLink: (url) => ipcRenderer.invoke('context:link', url),
  instructionsGet: () => ipcRenderer.invoke('instructions:get'),
  instructionsSet: (text) => ipcRenderer.invoke('instructions:set', text),
  instructionsReset: () => ipcRenderer.invoke('instructions:reset'),

  // Registro de llamadas al exterior («Log»).
  netlogGet: () => ipcRenderer.invoke('netlog:get'),
  netlogOpenFile: () => ipcRenderer.send('netlog:openFile'),
  onNetlogEntry: on('netlog:entry'),
  onNetlogUpdate: on('netlog:update'),
  openPath: (target) => ipcRenderer.send('shell:openPath', target),

  // Codex: detección de la suscripción e interruptor de «imágenes con Codex».
  codexStatus: (refresh) => ipcRenderer.invoke('codex:status', Boolean(refresh)),
  codexSetEnabled: (on) => ipcRenderer.invoke('codex:setEnabled', Boolean(on)),
  // «Deshacer la última mejora» de «Optimiza» (src/main/optimize-undo.js).
  optimizeHint: (tabId) => ipcRenderer.invoke('optimize:hint', String(tabId)),
  optimizeUndo: (tabId) => ipcRenderer.invoke('optimize:undo', String(tabId)),
  // Cuentas de Claude (src/main/profiles.js).
  profilesList: () => ipcRenderer.invoke('profiles:list'),
  profilesUse: (id) => ipcRenderer.invoke('profiles:use', String(id)),
  profilesCrossing: (id, tabs) => ipcRenderer.invoke('profiles:crossing', String(id), tabs),
  profilesAdd: (email = '', attempt = '') => ipcRenderer.invoke('profiles:add', String(email || ''), String(attempt || '')),
  profilesLogin: (id, attempt = '', email = '') => ipcRenderer.invoke('profiles:login', String(id), String(attempt || ''), String(email || '')),
  profilesCancelLogin: (attempt) => ipcRenderer.invoke('profiles:cancelLogin', String(attempt || '')),
  onProfilesLoginStarted: on('profiles:loginStarted'), // ({ attempt, id, until, privateWindow })
  profilesRemove: (id) => ipcRenderer.invoke('profiles:remove', String(id)),
  profilesRecheck: (id) => ipcRenderer.invoke('profiles:recheck', String(id)),
  profilesInUse: (id) => ipcRenderer.invoke('profiles:inUse', String(id)),
  onProfilesUpdate: on('profiles:update'),
  onInstructionsChanged: on('instructions:changed'),
  onOptimizeHint: on('optimize:hint'), // (tabId, { undo }): la mejora de «Optimiza» que se puede deshacer
  // SuperPowers: ideas para el proyecto (src/main/ideas.js).
  ideasGet: (tabId) => ipcRenderer.invoke('ideas:get', String(tabId)),
  ideasAct: (tabId, id, action) => ipcRenderer.invoke('ideas:act', String(tabId), String(id), String(action)),
  onIdea: on('ideas:card'), // (tabId, card)
  onIdeaClear: on('ideas:clear'), // (tabId, id): respondida o aplazada
  powerStats: (tabId) => ipcRenderer.invoke('superpowers:stats', String(tabId)), // o null
  powerGit: (tabId) => ipcRenderer.invoke('superpowers:git', String(tabId)), // { state, reason, excluded, repo }
  // «Codex no puede revisar aquí» (src/main/review-git.js): ¿se ofrece crear git en ese proyecto?, y la respuesta.
  reviewGitOffer: (tabId) => ipcRenderer.invoke('review:gitOffer', String(tabId)), // { show, quiet, reason }
  reviewGitAnswer: (tabId, choice) => ipcRenderer.invoke('review:gitAnswer', String(tabId), String(choice)), // 'crear' | 'luego' | 'nunca'
  onCodexChanged: on('codex:changed'),

  // Botón «Workflow»: el mapa del proyecto de una pestaña (lo dibuja un modelo aparte).
  workflowOpen: (tabId) => ipcRenderer.invoke('workflow:open', String(tabId)),
  workflowClose: (tabId) => ipcRenderer.send('workflow:close', String(tabId)),
  workflowRedo: (tabId) => ipcRenderer.invoke('workflow:redo', String(tabId)),
  workflowReveal: (tabId, rel) => ipcRenderer.send('workflow:reveal', String(tabId), String(rel || '')), // un archivo del proyecto, en el Explorador
  onWorkflow: on('workflow:update'), // ({ key, folder, map, status, at, engine, error, next… })

  // Panel «Actividad»: lo que va haciendo Claude en cada pestaña, contado por Haiku.
  activityGet: (tabId) => ipcRenderer.invoke('activity:get', tabId === undefined ? undefined : String(tabId)),
  activitySetEnabled: (on) => ipcRenderer.invoke('activity:setEnabled', Boolean(on)), // rueda de opciones
  activitySetOpen: (on) => ipcRenderer.invoke('activity:setOpen', Boolean(on)), // la columna, a la vista u oculta
  activityForget: (tabId) => ipcRenderer.send('activity:forget', String(tabId)),
  onActivity: on('activity:update'), // (tabId, { entries, now, enabled })
  // El plan de cada pestaña, al pie del panel: { steps: [{ id, text, status }], done, total } o null.
  planGet: (tabId) => ipcRenderer.invoke('plan:get', String(tabId)),
  onPlan: on('plan:update'), // (tabId, plan)
  // Todo lo de cada punto (ficha «Ver detalle»): { request, at, steps } o null. onPlanChanged avisa de que ha cambiado.
  planDetail: (tabId) => ipcRenderer.invoke('plan:detail', String(tabId)),
  onPlanChanged: on('plan:changed'), // (tabId)

  // Actualización desde GitHub: estado, generar la versión nueva y reiniciar para instalarla.
  updateGet: () => ipcRenderer.invoke('update:get'),
  updateChanges: () => ipcRenderer.invoke('update:changes'),
  updateStart: () => ipcRenderer.invoke('update:start'),
  updateRestart: () => ipcRenderer.send('update:restart'),
  onUpdateChanged: on('update:changed'),

  // Botón «Resumido»: respuestas cortas o con explicaciones, en todas las pestañas.
  briefGet: () => ipcRenderer.invoke('brief:get'),
  briefSet: (on) => ipcRenderer.invoke('brief:set', Boolean(on)),

  // Interruptor «Codex asesora»: segunda opinión, crítica de planes y revisión del código.
  reviewGet: () => ipcRenderer.invoke('review:get'),
  reviewSet: (on) => ipcRenderer.invoke('review:set', Boolean(on)),
  // «Agentes de seguridad»: { enabled, hasKey, legacy, canStore }; el token va una vez y no vuelve.
  guardGet: () => ipcRenderer.invoke('guard:get'),
  guardSet: (on) => ipcRenderer.invoke('guard:set', Boolean(on)),
  guardSetKey: (token) => ipcRenderer.invoke('guard:setKey', String(token || '')),
  guardImportLegacy: () => ipcRenderer.invoke('guard:importLegacy'),
  guardRemoveLegacy: () => ipcRenderer.invoke('guard:removeLegacy'),
  guardClearKey: () => ipcRenderer.invoke('guard:clearKey'),
  onReviewResult: on('review:result'), // (tabId, { state, count, priorities, seconds, file, reason })

  // Micrófono para dictar con la barra espaciadora mantenida.
  voiceGet: () => ipcRenderer.invoke('voice:get'),
  voiceSet: (on) => ipcRenderer.invoke('voice:set', Boolean(on)),
  // Conversación por voz (src/main/voice-call.js): Whisper en el equipo, el compañero y su decisión.
  // El panel «Git» (git-ipc.js): solo lee. scope: 'all' | 'main' | 'mine'.
  gitHistory: (tabId, opts) => ipcRenderer.invoke('git:history', String(tabId), { scope: String((opts && opts.scope) || 'all'), limit: Number(opts && opts.limit) || 0 }),
  gitCommit: (tabId, hash) => ipcRenderer.invoke('git:commit', String(tabId), String(hash || '')),
  voiceCallStatus: () => ipcRenderer.invoke('voice:callStatus'),
  voiceInstall: () => ipcRenderer.invoke('voice:install'),
  voiceStart: (tabId, token) => ipcRenderer.invoke('voice:start', String(tabId), String(token || '')),
  voiceEnd: (tabId, token) => ipcRenderer.invoke('voice:end', String(tabId), String(token || '')),
  voiceHeard: (tabId, wav) => ipcRenderer.invoke('voice:heard', String(tabId), wav instanceof Uint8Array ? wav : new Uint8Array(0)),
  voiceDecide: (tabId, text, recent) => ipcRenderer.invoke('voice:decide', String(tabId), String(text || ''), Array.isArray(recent) ? recent.map(String) : []),
  voiceTalk: (tabId, id, text, screen, opts) => ipcRenderer.invoke('voice:talk', String(tabId), String(id), String(text || ''), String(screen || ''), { shot: Boolean(opts && opts.shot === true), app: String((opts && opts.app) || ''), needs: Boolean(opts && opts.needs === true), more: Boolean(opts && opts.more === true) }),
  voiceUnsaid: (tabId) => ipcRenderer.invoke('voice:unsaid', String(tabId)),
  voiceSpeak: (tabId, text) => ipcRenderer.invoke('voice:speak', String(tabId), String(text || '')), // → WAV (Uint8Array) o null
  voiceScreen: (tabId, id, text) => ipcRenderer.invoke('voice:screen', String(tabId), String(id || ''), String(text || '')),
  voiceCapture: (tabId, token) => ipcRenderer.invoke('voice:capture', String(tabId), String(token || '')), // → { ok, files } o { ok: false, ask }
  voiceAllowScreen: (on) => ipcRenderer.invoke('voice:allowScreen', on === true),
  voiceAside: (tabId, question, answer) => ipcRenderer.invoke('voice:aside', String(tabId), String(question || ''), String(answer || '')),
  voiceInstallVoice: () => ipcRenderer.invoke('voice:installVoice'),
  voiceOpenVoices: () => ipcRenderer.invoke('voice:openVoices'),
  onVoiceSay: on('voice:say'), // (tabId, { id, delta } o { id, done, text }): lo que va diciendo el compañero
  onVoiceNeeds: on('voice:needs'), // (tabId, { id }): Claude espera al usuario; la ventana lee la pantalla
  onVoiceSubmitted: on('voice:submitted'), // (tabId): a Claude le ha llegado un mensaje de esa pestaña
  onVoiceProgress: on('voice:progress'), // ({ part, got, total }): la descarga de Whisper

  // Registro de depuración: interruptor y anotaciones de la interfaz.
  debugGet: () => ipcRenderer.invoke('debug:get'),
  debugSet: (on) => ipcRenderer.invoke('debug:set', Boolean(on)),
  log: (text) => ipcRenderer.send('log', String(text)),

  // Cierre de la app con sesiones trabajando.
  onStateProblem: on('state:problem'),
  onWrapUpAll: on('app:wrapup'),
  closeNow: () => ipcRenderer.send('app:closeNow'),
  closeCancelled: () => ipcRenderer.send('app:closeCancelled'), // al final no se cierra
  claudeResting: (tabId, resting) => ipcRenderer.send('session:resting', tabId, resting), // lo dice el título de su terminal
  maybeInterrupted: (tabId) => ipcRenderer.send('session:maybeInterrupted', tabId), // quizá el usuario ha parado a Claude
  sessionClosing: (tabId, on) => ipcRenderer.send('session:closing', tabId, on), // guarda su estado para cerrarse

  // Solo responde al ejecutar desde el código: ratón y teclado simulados para las pruebas.
  devInput: (event) => ipcRenderer.send('dev:input', event),
});
