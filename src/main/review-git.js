// ── «Codex no puede revisar aquí» ────────────────────────────────
// Codex solo revisa los cambios de proyectos con git (review.js). Sin él, la revisión se salta y
// hasta la 0.46 solo lo decía un aviso de pasada: en 8 días de uso real se saltó 40 veces en tres
// proyectos. Ahora la interfaz enseña una tarjeta (ui/review-git.js) con tres respuestas:
// - «Crear git aquí»: el mismo git local que crea SuperPowers (git-init.js: sin remoto, con una foto
//   del proyecto y sin lo que parezca llevar claves). Solo con ese clic sobre una tarjeta que se ha
//   ofrecido, solo en la carpeta de la pestaña (la que conoce el proceso principal, no la que diga
//   la interfaz) y con Claude parado en todas las pestañas de esa carpeta: si alguna trabaja, la
//   foto se llevaría sus cambios a medias y Codex ya no los vería.
// - «Ahora no»: no se vuelve a ofrecer en una semana.
// - «No avisar aquí»: nunca más en ese proyecto.
// Lo apuntado es por carpeta (vale para todas sus pestañas) y se guarda en el estado de la app.
const path = require('path');

const KEY = 'reviewGit';
const LATER = 7 * 24 * 60 * 60 * 1000;
const MAX_PROJECTS = 60;
const norm = (folder) => path.resolve(folder).toLowerCase();

// store: store.js · tabs: tabs.js · usable(): Codex con cuenta de ChatGPT · isRepo(folder) ·
// unsuitable(folder) → por qué no se debe crear git ahí (null si se puede; puede tardar) · busy(tabId): Claude
// trabaja en esa pestaña · create(folder) → { state, reason, excluded, unchecked, repo }.
function createReviewGit({ store, tabs, usable = () => true, isRepo, unsuitable = () => null, busy = () => false, create, log = () => {}, now = Date.now }) {
  const all = () => store.get(KEY, {}) || {};
  const folderOf = (tabId) => (tabs.get(String(tabId)) || {}).folder || null;
  const nameOf = (tabId) => (tabs.get(String(tabId)) || {}).name || String(tabId);
  const offered = new Set(); // carpetas en las que se ha enseñado la tarjeta (sin ella no se crea nada)
  const creating = new Set(); // y las que tienen la foto en marcha
  // Las pestañas abiertas en esa carpeta: si Claude trabaja en cualquiera, no se hace la foto.
  const tabsOf = (key) => [...tabs.map].filter(([, tab]) => tab.folder && norm(tab.folder) === key).map(([id]) => id);

  function put(key, rec) {
    const data = { ...all() };
    if (rec) data[key] = { ...rec, at: now() };
    else if (key in data) delete data[key];
    else return; // nada que quitar: no se escribe
    // Un «Ahora no» ya pasado no dice nada: fuera. Si aun así sobran, primero los aplazados más
    // antiguos; un «No avisar aquí» es lo último que se olvida.
    for (const k of Object.keys(data)) if (!data[k].never && (data[k].later || 0) <= now()) delete data[k];
    const keys = Object.keys(data);
    if (keys.length > MAX_PROJECTS) {
      keys.sort((a, b) => (Boolean(data[a].never) - Boolean(data[b].never)) || ((data[a].at || 0) - (data[b].at || 0)))
        .slice(0, keys.length - MAX_PROJECTS).forEach((k) => { delete data[k]; });
    }
    store.set(KEY, data);
  }

  // ¿Se enseña la tarjeta en esa pestaña? { show } · quiet: el usuario ya dijo que no (ni un aviso) ·
  // reason: no se puede crear git ahí (se le dice por qué).
  async function offer(tabId) {
    const folder = folderOf(tabId);
    if (!folder || !usable() || isRepo(folder)) return { show: false };
    const key = norm(folder);
    const rec = all()[key];
    if (rec && (rec.never || now() < (rec.later || 0))) return { show: false, quiet: true };
    const why = await unsuitable(folder);
    if (why) return { show: false, reason: why };
    offered.add(key);
    return { show: true };
  }

  // La respuesta a la tarjeta: 'crear', 'luego' o 'nunca'.
  async function answer(tabId, choice) {
    const folder = folderOf(tabId);
    if (!folder) return { state: 'failed', reason: 'la pestaña ya no está abierta', repo: false };
    const key = norm(folder);
    if (choice === 'nunca') {
      put(key, { never: true });
      log(`revisión de Codex: en ${nameOf(tabId)} no se avisa más de que falta git`);
      return { state: 'never' };
    }
    if (choice === 'luego') {
      if (!(all()[key] || {}).never) put(key, { later: now() + LATER });
      return { state: 'later' };
    }
    if (choice !== 'crear') return { state: 'failed', reason: 'respuesta desconocida', repo: false };
    // Ya lo tiene (lo ha creado la tarjeta de otra pestaña de la carpeta, o el usuario): nada que hacer.
    if (isRepo(folder)) { offered.delete(key); put(key, null); return { state: 'exists', reason: '', repo: true }; }
    if (!offered.has(key)) return { state: 'failed', reason: 'no se ha ofrecido crear git en este proyecto', repo: false };
    if (!usable()) return { state: 'failed', reason: 'Codex no está disponible con tu cuenta de ChatGPT', repo: false };
    if (creating.has(key)) return { state: 'failed', reason: 'ya se está creando', repo: false, again: true };
    if (tabsOf(key).some((id) => busy(id))) return { state: 'failed', reason: 'se podrá cuando Claude termine en todas las pestañas de esta carpeta (si no, la foto se llevaría sus cambios a medias)', repo: false, again: true };
    creating.add(key);
    log(`revisión de Codex: ${nameOf(tabId)} pide crear git en ${folder}`);
    let res;
    try { res = await create(folder); } catch (err) { res = { state: 'failed', reason: err.message, repo: false }; } finally { creating.delete(key); }
    // Si Claude ha empezado a trabajar en la carpeta mientras se hacía la foto, puede haberse llevado
    // algún cambio suyo: se dice (raced), porque la primera revisión de Codex no lo vería.
    if (res && res.repo && res.state === 'created' && tabsOf(key).some((id) => busy(id))) res = { ...res, raced: true };
    if (res && res.repo) { offered.delete(key); put(key, null); }
    // No se ha podido: no se insiste hasta la semana que viene (salvo que entre tanto dijera «No avisar aquí»).
    else if (!(all()[key] || {}).never) put(key, { later: now() + LATER });
    return res || { state: 'failed', reason: 'sin respuesta', repo: false };
  }

  return { offer, answer };
}

module.exports = { createReviewGit, LATER, MAX_PROJECTS };
