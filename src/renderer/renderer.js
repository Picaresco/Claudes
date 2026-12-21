// Interfaz de Claudes: pestañas, vista dividida, terminal extra, recientes y avisos.
// Este archivo es la entrada: restaura el estado guardado y conecta los módulos de ui/.
import { wireActivity, setActivity, activityShown, showActivity } from './ui/activity.js';
import { wireSuperpowers, setSuperpowers } from './ui/superpowers.js';
import { ignite } from './ui/sp-ignite.js';
import { wireIdeas, setIdea } from './ui/ideas.js';
import { wireZoom } from './ui/zoom.js';
import { wireBackground } from './ui/background.js';
import { wireTheme, themeMode, setMode } from './ui/theme.js';
import { wireVoice, setAppControls } from './ui/voice-call.js';
import { wireAccounts } from './ui/accounts.js';
import { savedMark } from './ui/account-switch.js';
import { wireInstructions } from './ui/instructions.js';
import { wireGuard } from './ui/guard.js';
import { wireSystem, renderSystem } from './ui/system.js';
import { wireTabCard } from './ui/tabcard.js';
import { wireModels } from './ui/model.js';
import { EFFORT_LEVELS } from './ui/constants.js';
import { renderCodex, codexInfo } from './ui/codex.js';
import { setOptimizeHint } from './ui/optimize.js';
import { COLORS, BASE_FONT, MAX_RECENTS } from './ui/constants.js';
import { addToContext, addLinks, toggleContext } from './ui/context.js';
import { renderDebug } from './ui/debug.js';
import { api, $ } from './ui/dom.js';
import { wireTabs, wireChrome, wireDialog, wireKeyboard } from './ui/events.js';
import { setLimitsSnap, renderPlanLimits } from './ui/limits.js';
import { wireLog } from './ui/log.js';
import { wireWorkflow, workflowNote, workflowShownFor } from './ui/workflow.js';
import { wireGit } from './ui/git-panel.js';
import { baseName } from './ui/newtab.js';
import { wireRainbow } from './ui/rainbow.js';
import { startSlowMotion } from './ui/slow-motion.js';
import { renderTabs, renderStatusbar, layout } from './ui/render.js';
import { onHook, onPtyExit, onReviewResult } from './ui/session-events.js';
import { createView } from './ui/sessions.js';
import { sleepAfterMs, setSleepAfterMs, sleepIdleSessions } from './ui/sleep.js';
import { toggleExtra } from './ui/views.js';
import { S, views, terms, info, setInfo, byId, clamp, touchMru, toast, save, folders } from './ui/state.js';
import { setStatus } from './ui/status.js';
import { activate, closeAll } from './ui/tabs.js';
import { pasteClip } from './ui/terminals.js';
import { renderVoice, renderBrief, renderReview } from './ui/toggles.js';
import { renderUpdate } from './ui/update.js';

// ── Arranque ─────────────────────────────────────────────────────

function restore(saved) {
  if (!saved || typeof saved !== 'object') return;
  const text = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
  const validColor = (v) => (COLORS.some((c) => c.key === v) ? v : '');
  const validShell = (v) => (info.shells.some((s) => s.key === v) ? v : 'powershell');
  // El contexto de cada carpeta; el que se guardaba con cada pestaña o reciente (antes de la 0.45) se le
  // junta sin perder nada.
  folders.load(saved.contexts, saved.contextsLeftover);
  const leftBefore = folders.leftover().length;
  const ctxOf = (raw) => { folders.adopt(String(raw.cwd), raw.context); return folders.of(String(raw.cwd)); };
  const seen = new Set();
  for (const raw of Array.isArray(saved.tabs) ? saved.tabs : []) {
    if (!raw || typeof raw.id !== 'string' || !raw.cwd || seen.has(raw.id)) continue;
    seen.add(raw.id);
    S.tabs.push({
      id: raw.id,
      name: text(raw.name, 60) || baseName(String(raw.cwd)),
      cwd: String(raw.cwd),
      color: validColor(raw.color),
      shell: validShell(raw.shell),
      sessionId: typeof raw.sessionId === 'string' ? raw.sessionId : null,
      // Con qué cuenta le toca empezar otra conversación en vez de retomar esa (ui/account-switch.js).
      fresh: savedMark(raw.fresh),
      zoom: clamp(Number(raw.zoom) || 1, 0.6, 2.4),
      extraOpen: Boolean(raw.extraOpen),
      extraHeight: Number(raw.extraHeight) || 0,
      context: ctxOf(raw),
      contextOpen: Boolean(raw.contextOpen),
      // El modelo y el esfuerzo elegidos para esta pestaña (null: los predeterminados).
      model: typeof raw.model === 'string' && /^[\w.[\]-]{2,60}$/.test(raw.model) ? raw.model : null,
      effort: EFFORT_LEVELS.some((e) => e.level === raw.effort) ? raw.effort : null,
      modelDefault: raw.modelDefault === true, // sigue el predeterminado que se guardó desde aquí
      // Autocompactar de la pestaña (null: «Automático», lo decide Claude Code) y el tamaño de su contexto.
      compact: Number.isInteger(raw.compact) && raw.compact >= 30 && raw.compact <= 95 ? raw.compact : null,
      ctxSize: Number(raw.ctxSize) > 0 ? Number(raw.ctxSize) : null,
      superpowers: raw.superpowers === true, // SuperPowers en esta pestaña (apagado de serie)
    });
  }
  for (const raw of Array.isArray(saved.recents) ? saved.recents : []) {
    if (!raw || !raw.cwd || S.recents.length >= MAX_RECENTS) continue;
    S.recents.push({
      name: text(raw.name, 60) || baseName(String(raw.cwd)),
      cwd: String(raw.cwd),
      color: validColor(raw.color),
      shell: validShell(raw.shell),
      sessionId: typeof raw.sessionId === 'string' ? raw.sessionId : null,
      fresh: savedMark(raw.fresh),
      zoom: clamp(Number(raw.zoom) || 1, 0.6, 2.4),
      extraHeight: Number(raw.extraHeight) || 0,
    });
    folders.adopt(String(raw.cwd), raw.context);
  }
  // Al juntar las de varias pestañas de una carpeta, lo que no cabía se guarda aparte (no se pierde).
  if (folders.leftover().length > leftBefore) {
    setTimeout(() => toast('Al juntar el contexto de varias pestañas de la misma carpeta, parte no cabía (más de 8000 caracteres o de 100 documentos). No se ha perdido: está guardado aparte en el estado de ClaudHome (contextsLeftover).', 20000), 1500);
  }
  S.activeId = typeof saved.activeId === 'string' ? saved.activeId : null;
  S.focusSide = saved.focusSide === 'right' ? 'right' : 'left';
  S.lastShell = validShell(saved.lastShell);
  S.actScale = clamp(Number(saved.actScale) || 1, 0.8, 1.2);
  if (saved.split && typeof saved.split === 'object') {
    S.split = { left: saved.split.left, right: saved.split.right, ratio: clamp(Number(saved.split.ratio) || 0.5, 0.2, 0.8) };
  }
}

// Lo que se le dice al usuario si algo va mal con lo guardado (src/main/store.js). No se quita solo.
const STATE_PROBLEMS = {
  locked: 'No he podido leer tus pestañas, recientes y notas: otro programa está usando el archivo. No se ha perdido nada. Cierra ClaudHome y vuelve a abrirlo; hasta entonces no se guardarán los cambios, para no pisar lo que había.',
  recovered: 'El archivo con tus pestañas y notas faltaba o estaba dañado, y lo he recuperado de la última copia. Puede faltar algún cambio reciente.',
  reset: 'El archivo con tus pestañas y notas estaba dañado y no había copia, así que empiezas de cero. Tus conversaciones con Claude siguen ahí: abre cada carpeta con «Continuar la última conversación». El archivo dañado está guardado junto a los datos de la app.',
  save: 'No se pueden guardar tus pestañas y notas. Comprueba que queda espacio en el disco; mientras tanto, lo sigo intentando.',
};
const tellStateProblem = (problem) => { if (problem && STATE_PROBLEMS[problem.kind]) toast(STATE_PROBLEMS[problem.kind], true); };

async function init() {
  setInfo(await api.info());
  // Animación de arranque: corre por encima mientras la app se prepara debajo (no se espera).
  if (info.splash === false) window.ClaudHomeSplash.remove($('#splash'));
  else window.ClaudHomeSplash.play({ root: $('#splash'), freezeAt: info.splashAt }).catch(() => window.ClaudHomeSplash.remove($('#splash')));
  $('#app-version').textContent = info.version ? `v${info.version}` : '';
  setSleepAfterMs((info.sleepMinutes || 45) * 60 * 1000);
  setInterval(sleepIdleSessions, Math.min(60 * 1000, Math.max(1000, sleepAfterMs / 4)));
  // Solo al ejecutar desde el código: pegar texto en la pestaña activa como si
  // viniera del portapapeles, para las pruebas automáticas (CLAUDES_TEST_JS).
  if (info.dev) {
    window.claudesTest = {
      pasteText: (text) => {
        const view = views.get(S.activeId);
        return view ? pasteClip(view.term, view, { files: [], text, imagePath: null }) : null;
      },
      addContext: (paths) => {
        const view = views.get(S.activeId);
        if (view) addToContext(view, paths);
      },
      addLinks: (urls) => {
        const view = views.get(S.activeId);
        return view ? addLinks(view, urls) : false;
      },
      // Columnas y filas de la terminal de la pestaña activa (para compararlas con las del proceso).
      termSize: () => {
        const view = views.get(S.activeId);
        return view ? { cols: view.term.cols, rows: view.term.rows } : null;
      },
      // Todo el texto de la terminal de la pestaña activa (historial incluido), fila a fila.
      termLines: () => {
        const view = views.get(S.activeId);
        if (!view) return [];
        const buffer = view.term.buffer.active;
        const lines = [];
        for (let i = 0; i < buffer.length; i += 1) lines.push(buffer.getLine(i).translateToString(true));
        return lines;
      },
      // Pone el indicador de Codex como si su estado fuera otro (los campos que se den).
      showCodex: (fields) => renderCodex({ ...(codexInfo || {}), ...fields }),
      // Enciende o apaga SuperPowers en la pestaña activa (con Codex listo, sale el gas verde).
      setPowers: (on) => setSuperpowers(S.activeId, on),
      // Repite la animación de encendido con Codex (si SuperPowers está encendido y Codex listo).
      showIgnite: () => ignite(),
      // Enseña en «Actividad» lo que se le dé (p. ej. la tarjeta de la pasada final de SuperPowers).
      showActivity: (snap) => setActivity(S.activeId, snap),
      // Pinta estas tomas de CPU y memoria en la barra inferior: { cpu: [%…], memory: [%…] }.
      showSystem: (snap) => renderSystem(snap),
      // Enseña una idea para el proyecto de SuperPowers en la pestaña activa.
      showIdea: (card) => setIdea(S.activeId, card),
      // Pone una pestaña en un estado, para ver cómo se pinta.
      showStatus: (index, status) => {
        const tab = S.tabs[index];
        const view = tab && views.get(tab.id);
        if (view) setStatus(view, status);
        return Boolean(view);
      },
      // Mide cómo rinde la terminal de la pestaña activa: vuelca `megas` MB de salida
      // con colores y devuelve lo que tarda en procesarla y cómo se ha ido pintando.
      benchTerminal: (megas = 4) => new Promise((resolve) => {
        const view = views.get(S.activeId);
        if (!view) { resolve(null); return; }
        const line = `\x1b[32m${'abcdefghij'.repeat(6)}\x1b[0m \x1b[1;34m${'0123456789'.repeat(3)}\x1b[0m normal\r\n`;
        const chunk = line.repeat(Math.ceil(65536 / line.length));
        const chunks = Math.ceil((megas * 1024 * 1024) / chunk.length);
        let frames = 0;
        let worst = 0;
        let last = performance.now();
        let running = true;
        const tick = (now) => { frames += 1; worst = Math.max(worst, now - last); last = now; if (running) requestAnimationFrame(tick); };
        requestAnimationFrame(tick);
        const start = performance.now();
        for (let i = 0; i < chunks; i += 1) {
          view.term.write(chunk, i === chunks - 1 ? () => {
            const ms = performance.now() - start;
            running = false;
            const mb = (chunks * chunk.length) / 1024 / 1024;
            resolve({ megas: Math.round(mb * 10) / 10, ms: Math.round(ms), mbPorSegundo: Math.round((mb / ms) * 10000) / 10, fotogramas: frames, fotogramasPorSegundo: Math.round(frames / (ms / 1000)), peorParonMs: Math.round(worst) });
          } : undefined);
        }
      }),
    };
  }
  restore(await api.loadState());

  // xterm mide la letra al abrirse: las fuentes tienen que estar cargadas antes.
  await Promise.all([
    document.fonts.load(`${BASE_FONT}px 'IBM Plex Mono'`),
    document.fonts.load(`600 ${BASE_FONT}px 'IBM Plex Mono'`),
    document.fonts.load("14px 'IBM Plex Sans'"),
  ]).catch(() => { /* se usarán las fuentes de reserva */ });

  wireChrome();
  wireRainbow();
  wireModels(); // los modelos de ahora: la lista de la tarjeta y el aviso si hay alguno nuevo
  startSlowMotion(); // las animaciones que no paran, a 8 saltos por segundo (gastan mucho menos)
  wireLog();
  wireWorkflow();
  wireGit();
  wireActivity();
  wireSuperpowers();
  wireIdeas();
  wireZoom();
  wireBackground(); // al pulsar «En segundo plano», la lista con lo que sigue y su tiempo
  wireTheme(); // el botón del sol y la luna: modo día o noche
  wireVoice(); // «Hablar»: la conversación por voz (ui/voice-call.js)
  // Lo de ClaudHome que Amancio puede manejar cuando el usuario se lo pide por voz: lo mismo que pulsar
  // cada botón, en la pestaña de la llamada. El flujo se abre de la pestaña que se ve: antes, se va a ella.
  setAppControls({
    status: (tabId) => {
      const tab = byId(tabId);
      return {
        superpowers: Boolean(tab && tab.superpowers === true),
        workflow: workflowShownFor(tabId), workflowNote: workflowNote(tabId),
        context: Boolean(tab && tab.contextOpen),
        activity: activityShown(),
        terminal: Boolean(tab && tab.extraOpen),
        day: themeMode() === 'day',
      };
    },
    superpowers: (tabId, on) => setSuperpowers(tabId, on),
    workflow: (tabId, on) => {
      if (!on) { $('#dlg-workflow').close(); return; }
      if (S.activeId !== tabId) activate(tabId);
      $('#btn-workflow').click();
    },
    context: (tabId, on) => { const view = views.get(tabId); if (view) toggleContext(view, on); },
    activity: (_tabId, on) => showActivity(on),
    terminal: (tabId, on) => { const view = views.get(tabId); if (view && Boolean(view.tab.extraOpen) !== on) toggleExtra(view); },
    day: (_tabId, on) => setMode(on ? 'day' : 'night'),
  });
  wireAccounts();
  wireInstructions().catch((err) => api.log(`instrucciones: ${err.message}`));
  wireGuard().catch((err) => api.log(`agentes de seguridad: ${err.message}`)); // el escudo y su token
  wireSystem();
  wireTabCard();
  wireTabs();
  wireDialog();
  wireKeyboard();

  api.onPtyData((id, data) => { const term = terms.get(id); if (term) term.write(data); });
  api.onPtyExit(onPtyExit);
  // Claude ha cambiado algo en una carpeta que quedó fuera del git local por su nombre (dist, build…).
  api.onGitLeft((tabId, info) => {
    const tab = byId(tabId);
    if (tab && info && info.folder) toast(`«${tab.name}»: Claude ha cambiado algo en la carpeta «${info.folder}», que quedó fuera del git local porque por su nombre parece de resultados generados. Codex no revisará ese cambio.`, 15000);
  });
  // Un Claude (o una terminal) que no se ha cerrado ni forzándolo: se dice, y cómo terminarlo.
  api.onPtyStuck((id, info) => toast(`No se ha podido cerrar del todo ${info && info.name ? info.name : 'una pestaña'}: sigue abierto por detrás${info && info.pid ? ` (proceso ${info.pid})` : ''}. Para terminarlo, cierra ClaudHome y ábrelo de nuevo.`, true));
  api.onHook(onHook);
  api.onUsage((tabId, usage) => {
    const view = views.get(tabId);
    if (!view) return;
    view.usage = usage;
    // El tamaño del contexto, para el autocompactar del próximo arranque (tarjeta del proyecto).
    if (usage && Number(usage.size) > 0 && view.tab.ctxSize !== usage.size) { view.tab.ctxSize = usage.size; save(); }
    renderTabs();
    renderStatusbar();
  });
  api.onModel((tabId, model) => {
    const view = views.get(tabId);
    if (!view) return;
    view.model = model;
    renderStatusbar();
  });
  let limitsArrived = false;
  const takeLimits = (snap) => {
    if (!snap || typeof snap !== 'object') return;
    limitsArrived = true;
    setLimitsSnap({ plan: snap.plan || null, conversations: snap.conversations || {}, account: snap.account || null });
    renderStatusbar();
    renderTabs(); // los tokens de cada conversación van en el texto emergente de su pestaña
  };
  api.onLimits(takeLimits);
  api.limitsGet().then((snap) => { if (!limitsArrived) takeLimits(snap); }).catch(() => { /* sin límites */ });
  // «hoy a las 21:00» pasa a ser «ayer…» con el cambio de día.
  setInterval(renderPlanLimits, 60 * 1000);
  api.onSystem(renderSystem);
  api.systemGet().then(renderSystem).catch(() => { /* sin CPU ni memoria hasta la próxima toma */ });
  api.onNotifyClick((tabId) => { if (byId(tabId)) activate(tabId); });
  api.onOptimizeHint(setOptimizeHint);
  api.onCodexChanged((codexState) => {
    renderCodex(codexState);
    api.reviewGet().then(renderReview).catch(() => { /* sin botón «Codex asesora» */ });
  });
  api.codexStatus(false).then(renderCodex).catch(() => { /* sin indicador hasta la próxima comprobación */ });
  api.debugGet().then(renderDebug).catch(() => { /* sin interruptor de depuración */ });
  api.voiceGet().then(renderVoice).catch(() => { /* sin botón de micrófono */ });
  api.briefGet().then(renderBrief).catch(() => { /* sin botón «Resumido» */ });
  api.reviewGet().then(renderReview).catch(() => { /* sin botón «Codex asesora» */ });
  api.onReviewResult(onReviewResult);
  api.onUpdateChanged(renderUpdate);
  api.updateGet().then((u) => {
    renderUpdate(u);
    // Resultado de la actualización instalada al cerrar la vez anterior.
    if (u && u.result) {
      toast(u.result.ok
        ? `ClaudHome se ha actualizado a la versión ${u.result.version}.`
        : `No se ha podido instalar ClaudHome ${u.result.version}. Los detalles están en la carpeta de registros.`);
    }
  }).catch(() => { /* sin botón de actualizar */ });
  // Los errores de la interfaz también quedan en el registro de la app.
  window.addEventListener('error', (e) => api.log(`ERROR: ${e.message} (${String(e.filename).split('/').pop()}:${e.lineno})`));
  window.addEventListener('unhandledrejection', (e) => api.log(`promesa rechazada: ${(e.reason && e.reason.stack) || e.reason}`));
  api.onWrapUpAll(closeAll); // «Guardar estado y cerrar»

  for (const tab of S.tabs) createView(tab, 'resume');
  if (S.activeId) touchMru(S.activeId);
  layout();

  if (!info.claudeFound) toast('No encuentro Claude Code en este equipo: instálalo o añádelo al PATH.');
  if (info.crashed) toast('ClaudHome ha tenido un fallo y se ha vuelto a cargar. Las sesiones retoman su conversación; si Claude estaba a medias, dile que continúe.', 15000);
  api.onStateProblem(tellStateProblem);
  tellStateProblem(info.stateProblem); // lo último: que otro aviso del arranque no lo tape
}

init();
