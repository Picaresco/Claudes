// ── Lo que aporta SuperPowers en cada proyecto ───────────────────
// Para que el usuario vea si le compensa: de las tareas que cambian algo, cuántas se han hecho
// con SuperPowers y cuántas sin, cuánto han tardado, en cuántas Claude ha vuelto a cambiar algo del
// proyecto tras pedirle la pasada final (y qué: código o pruebas), cuántas han terminado con las
// pruebas en verde y cuántos posibles problemas ha señalado Codex al revisar. Todo con lo que ve
// ClaudHome (no con lo que diga Claude) y sin tokens: con agentes en paralelo no se pueden repartir bien.
// Se guarda en state.json («powerStats»), por carpeta.
//
// Lo que NO dice (auditoría del 2026-12-10): que el resultado sea mejor. Las tareas con SuperPowers
// las elige el usuario, así que no son comparables con las demás; «volvió a cambiar algo» no es
// «arregló un fallo» (por eso se separa el código de las pruebas, desde esa fecha: detail), y los
// hallazgos de Codex no están confirmados ni tienen con qué compararse.
const path = require('path');

const MAX_SECONDS = 4 * 3600; // una tarea que se queda abierta no infla la media
// detail: tareas en las que ya se apuntó qué tocó tras la pasada (code: código; added: pruebas).
const blank = () => ({ turns: 0, seconds: 0, fixed: 0, tested: 0, green: 0, detail: 0, code: 0, added: 0 });

function createPowerStats({ store, now = () => Date.now() }) {
  const all = store.get('powerStats', {}) || {};
  const save = () => store.set('powerStats', all);
  const keyOf = (folder) => path.resolve(folder).toLowerCase();
  const project = (folder) => {
    const key = keyOf(folder);
    if (!all[key]) all[key] = { with: blank(), without: blank(), codex: 0, since: now() };
    return all[key];
  };

  // Una tarea terminada (superpowers.js, turnEnded): { mode: 'with'|'without', seconds, fixed, code,
  // added, tests, ran }.
  function record(folder, rec) {
    if (!folder || !rec || !['with', 'without'].includes(rec.mode)) return;
    const s = project(folder)[rec.mode];
    s.turns += 1;
    s.seconds += Math.min(MAX_SECONDS, Math.max(0, Math.round(Number(rec.seconds) || 0)));
    if (rec.fixed) s.fixed += 1;
    if (typeof rec.code === 'boolean') {
      s.detail = (s.detail || 0) + 1;
      if (rec.code) s.code = (s.code || 0) + 1;
      if (rec.added) s.added = (s.added || 0) + 1;
    }
    // Probada: se vio pasar alguna prueba en la tarea. Unas «pendientes» que nunca se lanzaron no
    // cuentan (antes sí: sin saber si se lanzaron, se sigue contando por el veredicto).
    const ran = typeof rec.ran === 'boolean' ? rec.ran : ['ok', 'partial', 'launched', 'failing', 'pending'].includes(rec.tests);
    if (ran || rec.tests === 'ok') s.tested += 1; // en verde, solo la batería entera
    if (rec.tests === 'ok') s.green += 1;
    save();
  }

  // Codex ha encontrado posibles problemas al revisar una tarea con SuperPowers.
  function codexFound(folder, count) {
    if (!folder || !(count > 0)) return;
    project(folder).codex += Math.round(count);
    save();
  }

  // Para la tarjeta del proyecto, o null si aún no hay nada con SuperPowers.
  function get(folder) {
    const p = folder ? all[keyOf(folder)] : null;
    if (!p || !p.with.turns) return null;
    const side = (s) => ({
      turns: s.turns,
      minutes: s.turns ? Math.round(s.seconds / s.turns / 6) / 10 : 0,
      fixed: s.fixed,
      tested: s.tested,
      green: s.green,
      detail: s.detail || 0,
      code: s.code || 0,
      added: s.added || 0,
    });
    return { with: side(p.with), without: side(p.without), codex: p.codex, since: p.since };
  }

  return { record, codexFound, get };
}

module.exports = { createPowerStats };
