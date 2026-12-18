// Canales de los paneles: «Actividad» y el plan de cada pestaña, la tarjeta del proyecto, los modelos,
// los límites del plan, la CPU y la memoria, «Optimiza» y el mapa «Workflow». Los registra ipc.js.
// @ts-check
const { repoUrl } = require('./project-card');
const { revealTarget, isFolder } = require('./open-file');

/**
 * Lo que usan estos canales de cada pieza (solo esos métodos: uno mal escrito falla al comprobar tipos).
 * @typedef {object} PanelsDeps
 * @property {{ ipcMain: import('electron').IpcMain, shell: Pick<import('electron').Shell, 'showItemInFolder'> }} electron
 * @property {Pick<InstanceType<typeof import('./store').Store>, 'get' | 'set'>} store
 * @property {Pick<InstanceType<typeof import('./tabs').Tabs>, 'get'>} tabs
 * @property {Pick<ReturnType<typeof import('./narrator').createNarrator>, 'isEnabled' | 'get' | 'forget' | 'setEnabled'>} narrator
 * @property {Pick<ReturnType<typeof import('./plan').createPlanTracker>, 'forget' | 'get' | 'detail'>} planTracker
 * @property {Pick<ReturnType<typeof import('./models').createModels>, 'snapshot' | 'seen'> | null} models
 * @property {Pick<InstanceType<typeof import('./limits').Limits>, 'snapshot'> | null} limits
 * @property {Pick<InstanceType<typeof import('./system-usage').SystemUsage>, 'snapshot'> | null} systemUsage
 * @property {Pick<ReturnType<typeof import('./optimize-hint').createOptimizeHints>, 'hint' | 'consent' | 'setAllowed' | 'applyReady' | 'discard' | 'undoLast' | 'stop'>} optimizeHints
 * @property {Pick<ReturnType<typeof import('./workflow').createWorkflow>, 'open' | 'close' | 'redo'>} workflow
 */

/** @param {PanelsDeps} deps */
function registerPanelsIpc({ electron: { ipcMain, shell }, store, tabs, narrator, planTracker, models, limits, systemUsage, optimizeHints, workflow }) {
  const folderOf = (tabId) => (tabs.get(tabId) || {}).folder || null;

  // Panel «Actividad»: activada o no (rueda de opciones: si no, Haiku no cuenta nada), la
  // columna a la vista u oculta (la pestaña lateral; oculta, sigue contando) y lo de cada pestaña.
  const activityState = () => ({ enabled: narrator.isEnabled(), open: store.get('activityOpen', true) !== false });
  ipcMain.handle('activity:get', (_e, tabId) => (typeof tabId === 'string' ? narrator.get(tabId) : activityState()));
  // Al cerrar la pestaña (no al dormirla: dormida conserva lo contado).
  ipcMain.on('activity:forget', (_e, tabId) => {
    if (typeof tabId !== 'string') return;
    narrator.forget(tabId);
    planTracker.forget(tabId);
  });
  ipcMain.handle('activity:setEnabled', (_e, on) => {
    store.set('activityEnabled', narrator.setEnabled(on));
    return activityState();
  });
  ipcMain.handle('activity:setOpen', (_e, on) => {
    store.set('activityOpen', Boolean(on));
    return activityState();
  });
  // El plan de la pestaña (plan.js), al pie del panel: lo que haya al abrirlo o cambiar de pestaña.
  ipcMain.handle('plan:get', (_e, tabId) => (typeof tabId === 'string' ? planTracker.get(tabId) : null));
  // Y todo lo de cada punto, para la ficha «Ver detalle» (plan-detail.js).
  ipcMain.handle('plan:detail', (_e, tabId) => (typeof tabId === 'string' ? planTracker.detail(tabId) : null));
  // Tarjeta del proyecto: la dirección del proyecto en GitHub, para compartirla (project-card.js).
  // La carpeta de la sesión de la pestaña o, si aún no ha arrancado, la que dice la interfaz
  // (solo si es una carpeta que existe).
  ipcMain.handle('tab:repo', async (_e, tabId, cwd) => {
    const tab = typeof tabId === 'string' ? tabs.get(tabId) : null;
    let folder = tab && tab.folder;
    if (!folder && typeof cwd === 'string' && cwd && await isFolder(cwd)) folder = cwd;
    return folder ? repoUrl(folder) : null;
  });

  // Los modelos de ahora (models.js): las familias de Claude para la tarjeta de la pestaña, los de
  // Codex y los cambios de los que aún no se ha avisado.
  ipcMain.handle('models:get', () => (models ? models.snapshot() : null));
  ipcMain.on('models:seen', () => { if (models) models.seen(); });
  // Límites de uso del plan (5 horas y semanal) y tokens gastados en cada periodo.
  ipcMain.handle('limits:get', () => (limits ? limits.snapshot() : null));
  // CPU y memoria del equipo en los últimos 2 minutos.
  ipcMain.handle('system:get', () => (systemUsage ? systemUsage.snapshot() : null));

  // «Optimiza» con mejora comprobada (optimize-hint.js): el estado de la pestaña, la respuesta al
  // permiso, el interruptor de la rueda, aplicar o descartar la mejora lista y parar la preparación.
  const CONSENT = new Set(['si', 'guardar', 'ahora-no', 'nunca']);
  ipcMain.handle('optimize:hint', (_e, tabId) => optimizeHints.hint(String(tabId)));
  // Con «guardar», lo que decía la tarjeta que vio el usuario: solo se hace si sigue siendo así.
  const card = (x) => (x && typeof x === 'object' ? { kind: String(x.kind), branch: x.branch == null ? null : String(x.branch), files: Number(x.files) || 0, first: Boolean(x.first) } : null);
  ipcMain.handle('optimize:consent', (_e, tabId, answer, expected) => (CONSENT.has(answer) ? optimizeHints.consent(String(tabId), answer, card(expected)) : optimizeHints.hint(String(tabId))));
  ipcMain.handle('optimize:allow', (_e, tabId, on) => optimizeHints.setAllowed(String(tabId), Boolean(on)));
  ipcMain.handle('optimize:apply', (_e, tabId, expected) => optimizeHints.applyReady(String(tabId), typeof expected === 'string' ? expected : null));
  ipcMain.handle('optimize:discard', (_e, tabId) => optimizeHints.discard(String(tabId)));
  ipcMain.handle('optimize:undo', (_e, tabId) => optimizeHints.undoLast(String(tabId)));
  ipcMain.handle('optimize:stop', (_e, tabId) => optimizeHints.stop(String(tabId)));

  // Botón «Workflow» (workflow.js): el mapa del proyecto de la pestaña, aparte de su sesión.
  ipcMain.handle('workflow:open', (_e, tabId) => workflow.open(folderOf(String(tabId)), String(tabId)));
  ipcMain.on('workflow:close', (_e, tabId) => workflow.close(folderOf(String(tabId))));
  ipcMain.handle('workflow:redo', (_e, tabId) => workflow.redo(folderOf(String(tabId))));
  // Pulsar una pieza del mapa: su archivo (o su carpeta, si ya no está), seleccionado en el
  // Explorador. Nunca se abre, y solo dentro del proyecto (open-file.js).
  ipcMain.on('workflow:reveal', (_e, tabId, rel) => {
    const target = revealTarget(folderOf(String(tabId)), rel);
    if (target) shell.showItemInFolder(target);
  });
}

module.exports = { registerPanelsIpc };
