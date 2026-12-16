// ── Lo que cambia una orden de la terminal en el proyecto (para SuperPowers) ──
// Los avisos de Claude Code dicen qué cambia Claude con sus herramientas de edición, pero no lo que
// cambia con una orden (un `sed -i`, un guion, un formateador, un generador de código). Para
// SuperPowers eso era un turno «sin cambios»: sin pasada final y sin revisión de Codex (auditoría del
// 2026-12-10). Aquí se compara una foto de la carpeta (project-look.js) con la anterior, y lo que
// haya cambiado sin que Claude lo editara con su herramienta se le dice a quien lo pida (found).
//
// Cuándo se hace la foto:
//   - al empezar el turno (la de partida: lo cambiado a mano entre turnos queda dentro);
//   - un momento después de cada orden de Bash o PowerShell (varias seguidas, una sola foto);
//   - justo antes de otra orden, si Claude ha editado algo con su herramienta desde la última foto:
//     así eso queda dentro y no se le apunta a la orden que viene (sin esto, editar un archivo y pasar
//     las pruebas contaba la edición dos veces, y la segunda, como hecha «después»);
//   - y antes de dar el turno por terminado, si la última orden aún no se había mirado.
// Las dos últimas se esperan (las pide hook-routes.js y el servidor de avisos pone el tope): la app decide con la foto al día.
//
// Solo en las pestañas que lo quieren (wanted: las de SuperPowers): cada foto cuesta. Lo que cambie
// otro a la vez en esa carpeta (tú en tu editor, otra pestaña) también se ve: no se sabe de quién es,
// así que quien lo recibe se queda solo con lo que tenga pinta de código (superpowers.shellChanged)
// y no lo da por escrito por Claude (review.js). Si la carpeta es demasiado grande para la foto, no
// se mira; si la foto falla o tarda, no se mira más en ese turno. La ficha del plan (plan-files.js)
// lleva sus propias fotos, con sus dueños.
const path = require('path');
const { look: takeLook } = require('./project-look');

const SHELLS = new Set(['Bash', 'PowerShell']);
const WAIT_MS = 300; // tras la orden, un momento: varias seguidas, una sola foto
const MAX_DIRECT = 2000; // ediciones de Claude sin foto posterior que se recuerdan

// Una ruta dentro de la carpeta, para comparar: con «/» y sin mayúsculas (Windows no las distingue).
const keyOf = (rel) => String(rel).split('\\').join('/').toLowerCase();

// look: la de project-look.js (o una de prueba) · folderOf(pestaña): su carpeta · wanted(pestaña):
// si se mira · found(pestaña, archivos, líneas, { tests }): rutas dentro de la carpeta que han
// cambiado tras una orden; en el mismo orden, las líneas que añade y quita cada cambio ({ add, del };
// null si no se saben), y si entre las órdenes de esa foto había alguna de pruebas.
function createShellChanges({ look = takeLook, folderOf = () => null, wanted = () => true, found = () => {}, log = () => {}, wait = WAIT_MS } = {}) {
  // pestaña → { folder, photo, turn, off, timer, direct, tests, want, active, chain }
  //   direct: lo que Claude ha editado con su herramienta y aún no está en ninguna foto
  //   tests: ¿había unas pruebas entre las órdenes terminadas desde la última foto?
  //   want: la foto pedida y aún sin empezar ({ report, turn }); active: fotos en marcha o por hacer
  const tabs = new Map();

  async function scan(tabId, st, want) {
    if (st.off || tabs.get(tabId) !== st) return;
    const folder = folderOf(tabId);
    if (!folder) return;
    if (st.folder !== folder) { st.folder = folder; st.photo = null; } // otra carpeta: empieza de cero
    // Lo que Claude ya había editado al empezar la foto va dentro de ella: después se olvida. Lo que
    // edite mientras se hace puede haber entrado o no: se recuerda hasta la siguiente.
    const inside = [...st.direct];
    const tests = st.tests;
    st.tests = false;
    let result;
    try {
      result = await look(folder, st.photo);
    } catch (err) {
      st.off = (err && err.why) || 'fail';
      log(`cambios por órdenes: no se mira ${folder} (${st.off})`);
      return;
    }
    if (tabs.get(tabId) !== st) return; // se cerró mientras tanto
    const first = !st.photo;
    st.photo = { files: result.files, skip: result.skip, memo: result.memo };
    const fresh = result.changes.filter((change) => !st.direct.has(keyOf(change.rel)));
    for (const key of inside) st.direct.delete(key);
    // La primera foto no tiene con qué comparar, y la de un turno anterior ya no interesa.
    if (!want.report || first || want.turn !== st.turn || !fresh.length) return;
    // Con cada archivo, las líneas que añade y quita el cambio, si la foto las sabe (el tamaño del cambio).
    found(tabId, fresh.map((change) => change.rel), fresh.map((change) => ({ add: change.add, del: change.del })), { tests });
  }

  // Pide una foto. Como mucho hay una en marcha y otra esperando: las órdenes que terminan mientras
  // tanto comparten la siguiente (si no, con fotos lentas se iban acumulando una por orden).
  function request(tabId, st, report) {
    if (st.off) return st.chain;
    const queued = Boolean(st.want);
    const pending = queued && st.want.turn === st.turn && st.want.report; // lo pedido en un turno anterior ya no se cuenta
    st.want = { report: Boolean(report || pending), turn: st.turn };
    if (!queued) {
      st.active += 1;
      st.chain = st.chain
        .then(() => { const want = st.want; st.want = null; return want ? scan(tabId, st, want) : null; })
        .catch(() => { /* lo que falle al avisar no corta las siguientes */ })
        .then(() => { st.active -= 1; });
    }
    return st.chain;
  }

  // Empieza un turno: la foto de partida. Lo cambiado a mano entre turnos queda dentro de ella.
  function turnStarted(tabId) {
    if (!wanted(tabId)) { forget(tabId); return; }
    let st = tabs.get(tabId);
    if (!st) {
      st = { folder: null, photo: null, turn: 0, off: null, timer: null, direct: new Set(), tests: false, want: null, active: 0, chain: Promise.resolve() };
      tabs.set(tabId, st);
    }
    st.turn += 1;
    clearTimeout(st.timer);
    st.timer = null;
    st.tests = false;
    if (st.off && st.off !== 'big') st.off = null; // un fallo pasajero se vuelve a intentar; una carpeta enorme, no
    request(tabId, st, false);
  }

  // Claude ha cambiado un archivo con su herramienta de edición: eso no es de ninguna orden.
  function edited(tabId, file, cwd = null) {
    const st = tabs.get(tabId);
    const folder = st && !st.off ? folderOf(tabId) : null;
    if (!folder || typeof file !== 'string' || !file) return;
    const rel = path.relative(folder, path.resolve(cwd || folder, file));
    if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return; // de fuera de la carpeta
    st.direct.add(keyOf(rel));
    if (st.direct.size > MAX_DIRECT) st.direct.delete(st.direct.values().next().value);
  }

  // Termina una orden de la terminal (también la de un agente): se mira qué ha cambiado. tests: si
  // la orden era de pruebas (lo que cambie entonces puede ser de antes de pasarlas, o suyo).
  function toolDone(tabId, toolName, { tests = false } = {}) {
    if (!SHELLS.has(toolName)) return;
    const st = tabs.get(tabId);
    if (!st || st.off) return;
    if (tests) st.tests = true;
    clearTimeout(st.timer);
    st.timer = setTimeout(() => { st.timer = null; request(tabId, st, true); }, wait);
    if (st.timer.unref) st.timer.unref();
  }

  // La foto, al día antes de decidir algo. Devuelve una promesa si hay que esperar a alguna, o null
  // (lo normal: no hay nada pendiente y no se espera nada).
  function upToDate(tabId, st, absorb) {
    if (!st || st.off) return null;
    // La orden anterior, sin esperar su momento; o lo que Claude ha editado, para que quede dentro.
    if (st.timer) { clearTimeout(st.timer); st.timer = null; request(tabId, st, true); } else if (absorb && st.direct.size) request(tabId, st, true);
    return st.active > 0 ? st.chain : null;
  }
  // Va a empezar una orden de la terminal: que la foto de partida esté hecha y lleve dentro lo que
  // Claude ha editado con su herramienta (no es de esta orden).
  const beforeCommand = (tabId, toolName) => (SHELLS.has(toolName) ? upToDate(tabId, tabs.get(tabId), true) : null);
  // Claude va a pararse: lo que cambió la última orden cuenta antes de dar el turno por terminado.
  const beforeStop = (tabId) => upToDate(tabId, tabs.get(tabId), false);

  // Lo que esté mirándose o por mirar, terminado (para las pruebas).
  const settled = (tabId) => { const st = tabs.get(tabId); return st ? st.chain : Promise.resolve(); };
  function forget(tabId) {
    const st = tabs.get(tabId);
    if (st) clearTimeout(st.timer);
    tabs.delete(tabId);
  }

  return { turnStarted, edited, toolDone, beforeCommand, beforeStop, forget, settled, size: () => tabs.size };
}

module.exports = { createShellChanges, WAIT_MS };
