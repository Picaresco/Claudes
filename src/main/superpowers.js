// ── SuperPowers ──────────────────────────────────────────────────
// Opción por pestaña (la enciende el usuario: gasta más y tarda más). Con ella, Claude:
//   - trabaja con esfuerzo alto, las habilidades del plugin src/plugins/superpowers y hasta dos
//     agentes en paralelo (eso se pone al arrancar la sesión: main.js, createPty);
//   - recibe al empezar cómo trabajar (note: aviso por UserPromptSubmit, como «Codex asesora»);
//   - no da por terminado un turno que ha cambiado algo sin la «pasada final» (willAsk/answer en
//     el Stop, antes que el recordatorio de pruebas y la revisión de Codex, que también hace);
//   - y al acabar, la pasada se resume con lo comprobado (summary), con pruebas de verdad, no con
//     lo que diga Claude.
// El turno lo marca turns.js: el informe de un agente no empieza uno nuevo.
const path = require('path');
const { cutLine: clip } = require('./text');

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const CAPTURE_TOOL = 'mcp__claudhome-codex__capturar_pantalla';
// Lo que se ve: si cambia, la pasada pide revisarlo con capturas.
const VISUAL = /\.(html?|css|scss|sass|less|vue|svelte|jsx|tsx|svg|astro|hbs|ejs|njk|liquid)$/i;
const NOTE_EVERY = 30; // mensajes: se le recuerda cómo trabajar (como «Codex asesora»)
// Cambio pequeño (pasada ligera): como mucho 2 archivos del proyecto y 6 ediciones.
const SMALL_FILES = 2;
const SMALL_EDITS = 6;
const WRAPUP = 'Voy a cerrar esta sesión ahora.'; // el turno de cerrar la sesión no tiene pasada

const NOTE_ON = [
  'ClaudHome · SuperPowers (activado por el usuario en esta pestaña): trabaja a fondo y no des nada por terminado sin comprobarlo. El usuario ha aceptado gastar más tiempo y tokens a cambio de calidad.',
  '- Habilidades (plugin claudhome-superpowers): verification-before-completion antes de afirmar que algo funciona; systematic-debugging ante cualquier fallo (la causa antes que el arreglo); pruebas-primero para lógica nueva y para cada fallo que arregles (nunca borres código que funciona); revision-visual si cambias algo que se ve (herramienta capturar_pantalla a 390, 1024 y 1440 px).',
  '- Agentes: tú eres el único que edita. Si puedes seguir avanzando mientras tanto, delega en hasta dos agentes de solo lectura con un encargo concreto (p. ej. pasar la suite y resumir fallos, mirar las capturas, comprobar un módulo) y que te devuelvan pruebas, no opiniones. No delegues tareas pequeñas: explicarlas cuesta más que hacerlas.',
  '- Al terminar habrá una pasada final (te la pedirá ClaudHome): pruebas, lo pedido punto por punto y capturas si hay algo visual. Cierra diciendo qué has comprobado y qué queda pendiente. Si ves mejoras que de verdad merezcan la pena, propón como mucho tres, sin aplicarlas.',
  '- Al empezar una tarea, apunta en tu lista lo que se pide y lo que el usuario daría por hecho aunque no lo diga (los usos evidentes, los casos límite y las entradas no válidas o malintencionadas de lo que toques) y trabaja contra esa lista; lo que no hagas, dilo como pendiente.',
  '- Proporción: el esfuerzo de comprobar, a la medida del cambio. En un cambio pequeño no montes bancos de pruebas ni copias o páginas de vista previa aparte (para las capturas, arranca el servidor del propio proyecto y mira la página real), y no escribas pruebas nuevas para algo que solo cambia cómo se ve.',
].join('\n');
const NOTE_OFF = 'ClaudHome · SuperPowers desactivado por el usuario en esta pestaña: vuelve a trabajar como siempre (sin pasada final ni agentes extra).';
// ¿Parece la petición un fallo que arreglar? Solo es un indicio: decide Claude, y si no se
// puede reproducir, lo dice.
const BUG = /\b(?:arregl\w*|corrig\w*|repar\w*|falla\w*|fallo\w*|error\w*|bugs?|no\s+(?:funciona|va|carga|arranca|sale|guarda|abre)|rot[oa]s?|se\s+rompe|crash\w*|excepci[oó]n|peta\w*|se\s+cuelga|fix\w*|broken|fails?|failing)\b/i;
const BUG_NOTE = 'ClaudHome · SuperPowers: esta petición parece un fallo que arreglar. Antes de cambiar el código, reprodúcelo: una prueba que falle por ese motivo (o, si no cabe en una prueba, una orden que lo muestre) y enseña su salida. Después del arreglo, que esa misma prueba pase. Si no se puede reproducir (depende de la red, de algo visual o de datos que no tienes), dilo y explica cómo lo has comprobado en su lugar. Si en realidad no es un fallo, sigue como siempre.';

// Al arrancar la sesión con SuperPowers: esfuerzo alto como mínimo (si el elegido para la
// pestaña, o el predeterminado de Claude Code, ya es mayor, ese).
const LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];
function powerEffort(chosen, fallback) {
  const have = LEVELS.includes(chosen) ? chosen : LEVELS.includes(fallback) ? fallback : null;
  return have && LEVELS.indexOf(have) >= LEVELS.indexOf('high') ? have : 'high';
}
// …y hasta dos agentes a la vez, que no lancen otros (Claude Code: de serie, 20 a la vez). Si el
// usuario ya tiene puestas las variables, mandan las suyas. env: process.env.
function powerEnv(env = process.env) {
  const out = {};
  if (env.CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS === undefined) out.CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS = '2';
  if (env.CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH === undefined) out.CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH = '1';
  return out;
}

function createSuperpowers({ tabs, log = () => {}, now = () => Date.now() }) {
  const on = (tabId) => Boolean((tabs.get(tabId) || {}).superpowers);
  // Las conversaciones que recibieron el aviso de «activado». Aquí y no en la pestaña: al
  // reiniciar la sesión (encender o apagar), la app olvida lo de la pestaña, pero la conversación
  // que se retoma sigue llevando el aviso.
  const heardOn = new Set();

  // Empieza un turno del usuario (no un informe de agente: main.js lo filtra con turns.js).
  function turnStarted(tabId, prompt, request) {
    const tab = tabs.ensure(tabId);
    const said = typeof request === 'string' && request ? request : String(prompt || '');
    tab.spRequest = clip(said, 1500);
    tab.spSkip = said.startsWith(WRAPUP.slice(0, 30));
    tab.spBug = !tab.spSkip && BUG.test(said); // ¿parece un fallo? (reproducirlo antes de arreglarlo)
    tab.spBugTold = false;
    tab.spEdited = false;
    tab.spVisual = [];
    tab.spCaptures = 0; // imágenes capturadas en el turno
    tab.spSeq = 0; // orden de lo que pasa: ¿hay capturas después del último cambio visual?
    tab.spVisualSeq = 0;
    tab.spCaptureSeq = 0;
    tab.spFiles = []; // archivos del proyecto cambiados (para saber si el cambio es pequeño)
    tab.spEdits = 0;
    tab.spLogic = false; // ¿ha cambiado código que no es solo de vista?
    tab.superAsked = false;
    tab.spAfter = 0; // cambios después de pedirle la pasada final
    tab.spMeasured = false;
    tab.spPass = null; // { at, visual, told } desde que se le pide la pasada
    tab.spTurnAt = now();
    tab.spCodexIds = new Set(); // hallazgos de Codex ya contados en este turno
  }

  // Lo que cambia Claude (también sus agentes). Que ha cambiado algo se apunta también sin
  // SuperPowers, para comparar (power-stats.js); y si cambia algo después de pedirle la pasada
  // final, es que la pasada ha corregido algo.
  function toolUsed(tabId, toolName, file = null, cwd = null) {
    const tab = tabs.get(tabId);
    if (!tab || !EDIT_TOOLS.has(toolName)) return;
    tab.spEdited = true;
    // Tras pedirle la pasada, cuenta como corrección lo que cambia en el proyecto: no un guion de
    // comprobación que deja en su carpeta temporal. (Sin saber qué archivo es, se cuenta.)
    const where = typeof file === 'string' && file && tab.folder ? path.relative(tab.folder, path.resolve(cwd || tab.folder, file)) : null;
    const outside = where !== null && (!where || where === '..' || where.startsWith(`..${path.sep}`) || path.isAbsolute(where)); // («..config.js» es del proyecto)
    if (tab.superAsked && !outside) tab.spAfter = (tab.spAfter || 0) + 1;
    if (!on(tabId)) return;
    // El tamaño del cambio: solo lo del proyecto (no los guiones que Claude deja en su carpeta temporal).
    if (typeof file === 'string' && file) {
      const full = path.resolve(cwd || tab.folder || '', file);
      const rel = tab.folder ? path.relative(tab.folder, full) : '';
      if (tab.folder && rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
        if (!(tab.spFiles || []).includes(rel)) tab.spFiles = [...(tab.spFiles || []), rel].slice(0, 50);
        tab.spEdits = (tab.spEdits || 0) + 1;
        if (!VISUAL.test(file) && /\.(js|mjs|cjs|ts|py|rb|go|rs|java|kt|cs|php|swift|c|cc|cpp|h|hpp|lua|dart|sh|ps1|sql)$/i.test(file)) tab.spLogic = true;
      }
    }
    if (typeof file === 'string' && VISUAL.test(file)) {
      const name = path.basename(file);
      if (!(tab.spVisual || []).includes(name)) tab.spVisual = [...(tab.spVisual || []), name].slice(0, 12);
      tab.spSeq = (tab.spSeq || 0) + 1;
      tab.spVisualSeq = tab.spSeq;
    }
  }

  // Una captura que ha salido bien (main.js, al devolverla la herramienta): cuántas imágenes.
  function captured(tabId, images) {
    const tab = tabs.get(tabId);
    if (!tab || !(images > 0)) return;
    tab.spCaptures = (tab.spCaptures || 0) + images;
    tab.spSeq = (tab.spSeq || 0) + 1;
    tab.spCaptureSeq = tab.spSeq;
  }

  // ¿Toca la pasada final en este Stop? Una vez por turno, si ha cambiado algo.
  function willAsk(tabId) {
    const tab = tabs.get(tabId);
    if (!tab || !on(tabId) || !tab.spEdited || tab.superAsked || tab.spSkip) return false;
    tab.superAsked = true;
    tab.spPass = { at: now(), visual: [...(tab.spVisual || [])], told: false }; // lo visual hasta aquí, para pedírselo
    log(`SuperPowers: pasada final en ${tabId}`);
    return true;
  }

  // ¿Es un cambio pequeño? Pocos archivos del proyecto y pocas ediciones: pasada ligera.
  const isSmall = (tab) => (tab.spFiles || []).length <= SMALL_FILES && (tab.spEdits || 0) <= SMALL_EDITS;

  // Con el mensaje del usuario: si parece un fallo, que lo reproduzca antes de arreglarlo (una vez
  // por turno, aparte del aviso de cómo trabajar, que no llega con cada mensaje).
  function bugHint(tabId) {
    const tab = tabs.get(tabId);
    if (!tab || !on(tabId) || !tab.spBug || tab.spBugTold) return null;
    tab.spBugTold = true;
    return BUG_NOTE;
  }

  // La respuesta al Stop: que no termine sin la pasada final, proporcional al cambio. facts: lo
  // visto de las pruebas (testcheck.facts), para saber si se vio el fallo antes del arreglo.
  function answer(tabId, facts = null) {
    const tab = tabs.get(tabId) || {};
    // (Solo si ha cambiado lógica: un arreglo de cómo se ve se comprueba con capturas, no con pruebas.)
    const unreproduced = tab.spBug && tab.spLogic && !(facts && facts.failedThenPassed);
    const visual = (tab.spPass && tab.spPass.visual) || [];
    const small = isSmall(tab);
    const asked = `«${tab.spRequest || 'lo que pidió en este turno'}»`;
    const expected = 'Piensa también en lo que el usuario daría por hecho aunque no lo haya dicho: si es claro y pequeño, hazlo; si no, déjalo anotado como pendiente.';
    const shots = visual.length
      ? `Has cambiado archivos que se ven (${visual.join(', ')}): ${small ? 'una ronda' : 'revísalos'} con capturar_pantalla a 390, 1024 y 1440 px después de tu último cambio (habilidad revision-visual); mira las imágenes y arregla solapes, textos cortados o contraste.`
      : 'Si algo de lo cambiado se ve en pantalla, revísalo con capturar_pantalla (habilidad revision-visual).';
    const close = 'Termina con un bloque «Pasada final» breve: lo comprobado (con su prueba: comando y resultado, capturas), lo que queda pendiente y, solo si merecen la pena de verdad, hasta tres mejoras propuestas (sin aplicarlas).';
    // Un fallo que la app no ha visto fallar y luego pasar: que lo cubra una prueba (o diga por qué no).
    const repro = unreproduced
      ? ' Además, esto parecía un fallo y ClaudHome no ha visto una prueba que fallara antes del arreglo y pase ahora: añade una que cubra este caso y pásala; si no se puede reproducir con una prueba, di por qué y cómo lo has comprobado.'
      : '';
    const steps = small
      ? [
        (tab.spLogic
          ? '1. Pasa las pruebas que tenga el proyecto y que toquen lo cambiado (si no tiene, comprueba lo cambiado de una forma que se pueda repetir). Para un cambio así de pequeño no hace falta un archivo de pruebas nuevo.'
          : '1. No hace falta escribir pruebas nuevas para un cambio que solo cambia cómo se ve; si el proyecto tiene pruebas de esa parte, pásalas.') + repro,
        `2. Repasa punto por punto lo que pidió el usuario: ${asked}. ${expected}`,
        `3. ${shots} Mira la página real (con el servidor del propio proyecto si lo necesita), sin montar copias ni vistas previas aparte.`,
        `4. ${close}`,
      ]
      : [
        `1. Pasa la suite de pruebas completa del proyecto (si no tiene, una comprobación que se pueda repetir de lo que has cambiado)${tab.spLogic ? ' y añade las pruebas que falten para la lógica cambiada (no hacen falta para lo que solo cambia cómo se ve)' : ''}. Que la salida lo demuestre.${repro}`,
        `2. Repasa punto por punto lo que pidió el usuario: ${asked}. ${expected}`,
        `3. ${shots}`,
        '4. Si puedes, reparte la comprobación: un agente de solo lectura para las pruebas o las capturas mientras tú repasas lo pedido.',
        `5. ${close}`,
      ];
    return { decision: 'block', reason: `ClaudHome · SuperPowers: antes de terminar, la pasada final${small ? ' (cambio pequeño: pasada ligera)' : ''}.\n${steps.join('\n')}` };
  }

  // El resumen de la pasada para la interfaz, con lo que se ha visto (no con lo que diga Claude),
  // una sola vez por turno. tests: el veredicto de testcheck ('ok', 'failing', 'pending', 'none' o
  // 'unknown'); codex: si Codex va a revisar ahora; facts: lo visto de las pruebas
  // (testcheck.facts), para la fila del fallo reproducido.
  function summary(tabId, { tests = 'unknown', codex = false, facts = null } = {}) {
    const tab = tabs.get(tabId);
    if (!tab || !tab.spPass || tab.spPass.told) return null;
    tab.spPass.told = true;
    // Lo visual de todo el turno (también lo cambiado en la pasada), y bien solo si hay capturas
    // después del último cambio visual (una de antes no enseña cómo ha quedado).
    const visual = [...(tab.spVisual || [])];
    const images = tab.spCaptures || 0;
    const after = (tab.spCaptureSeq || 0) > (tab.spVisualSeq || 0);
    return {
      tests,
      captures: visual.length ? (after ? 'ok' : 'missing') : images ? 'ok' : 'skip',
      captured: images,
      visual,
      codex: Boolean(codex),
      // Si parecía un fallo: ¿se vio una prueba fallar y luego pasar? ('ok', 'missing' o 'skip').
      repro: tab.spBug && tab.spLogic ? (facts && facts.failedThenPassed ? 'ok' : 'missing') : 'skip',
      seconds: Math.max(0, Math.round((now() - tab.spPass.at) / 1000)),
    };
  }

  // Termina una tarea que ha cambiado algo (una vez por turno): para medir lo que aporta
  // SuperPowers (power-stats.js). tests: el veredicto de testcheck. early: lo pide el final de la
  // revisión de Codex, que se lanza a la vez que la pasada final y puede acabar antes: con la
  // pasada aún en marcha la tarea no ha terminado, y medirla ahí dejaría fuera lo que la pasada
  // tarda y corrige (se medirá cuando Claude se pare de verdad).
  function turnEnded(tabId, tests = 'unknown', { early = false } = {}) {
    const tab = tabs.get(tabId);
    if (!tab || !tab.spEdited || tab.spSkip || tab.spMeasured || !tab.spTurnAt) return null;
    if (early && tab.spPass && !tab.spPass.told) return null;
    tab.spMeasured = true;
    const powered = on(tabId);
    return {
      mode: powered ? 'with' : 'without',
      seconds: Math.max(0, Math.round((now() - tab.spTurnAt) / 1000)),
      fixed: powered && (tab.spAfter || 0) > 0,
      tests,
    };
  }

  // Lo que encuentra Codex en este turno, para la estadística: cuántos hallazgos son nuevos. La
  // segunda ronda revisa otra vez todos los cambios y repite los que siguen ahí: solo cuenta lo
  // que pase de lo ya contado en el turno.
  // ids: cada hallazgo, por su título y su archivo (review.js): así el que se repite en la segunda
  // ronda no cuenta otra vez y uno nuevo sí. Sin ellos (Codex no los ha escrito en su forma
  // habitual), se cuentan todos.
  function codexFound(tabId, count, ids = []) {
    const n = Math.max(0, Math.round(Number(count) || 0));
    const tab = tabs.get(tabId);
    if (!tab) return n;
    const known = Array.isArray(ids) ? [...new Set(ids.filter((id) => typeof id === 'string' && id))] : []; // el mismo dos veces en una ronda, una
    if (!tab.spCodexIds) tab.spCodexIds = new Set();
    let extra;
    if (known.length) {
      extra = known.filter((id) => !tab.spCodexIds.has(id)).length;
      for (const id of known) tab.spCodexIds.add(id);
    } else extra = n; // sin saber cuáles son, no se puede decir que alguno sea el mismo
    return extra;
  }

  // El aviso a Claude: una vez por sesión, otra vez tras /clear, al resumirse la conversación o
  // cada 30 mensajes. Y si se apaga: encender o apagar reinicia la sesión retomando la misma
  // conversación, que ya lleva el aviso de «activado», así que se le dice que se ha apagado
  // (se recuerda qué conversaciones lo recibieron: spOnSessions).
  function note(tabId, event) {
    const tab = tabs.ensure(tabId);
    if (event && typeof event.prompt === 'string' && event.prompt.startsWith(WRAPUP.slice(0, 30))) return null;
    const sessionId = (event && event.sessionId) || null;
    tab.spPrompts = (tab.spPrompts || 0) + 1;
    const stale = tab.spTold === true && ((sessionId && tab.spSession && sessionId !== tab.spSession) || tab.spPrompts > NOTE_EVERY);
    if (on(tabId)) {
      if (tab.spTold === true && !stale) return null;
      tab.spTold = true;
      tab.spSession = sessionId || tab.spSession || null;
      tab.spPrompts = 0;
      if (sessionId) {
        heardOn.add(sessionId);
        if (heardOn.size > 200) heardOn.delete(heardOn.values().next().value);
      }
      log(`SuperPowers: se le dice a la sesión ${tabId} cómo trabajar`);
      return NOTE_ON;
    }
    const heard = tab.spTold === true || Boolean(sessionId && heardOn.has(sessionId));
    tab.spTold = false;
    if (!heard) return null;
    if (sessionId) heardOn.delete(sessionId);
    return NOTE_OFF;
  }
  const sessionStarted = (tabId) => { tabs.ensure(tabId).spTold = undefined; };
  const compacted = (tabId) => { const tab = tabs.get(tabId); if (tab && tab.spTold === true) tab.spTold = undefined; };

  return { on, turnStarted, toolUsed, captured, willAsk, answer, bugHint, summary, turnEnded, codexFound, note, sessionStarted, compacted, CAPTURE_TOOL };
}

module.exports = { createSuperpowers, powerEffort, powerEnv, NOTE_ON, NOTE_OFF };
