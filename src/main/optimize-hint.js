// «Optimiza» con mejora comprobada: el botón solo aparece cuando hay una mejora ya preparada,
// probada y medida por ClaudHome. Este módulo lo coordina, proyecto a proyecto:
//
// 1. Señales gratuitas. Con lo que la app ve en los hooks: cada vez que Claude cambia un
//    archivo de código del proyecto (Edit, Write…) se apunta el cambio y cuántas líneas tiene.
//    Umbrales, desde la última mejora aplicada (o desde que la app sigue el proyecto):
//      - muchos cambios: EDITS cambios de código;
//      - un archivo grande: BIG líneas o más, si no lo era o ha crecido un 15 % desde entonces;
//      - hace tiempo: OLD_DAYS días con al menos OLD_EDITS cambios.
// 2. Haiku (optimize-check.js), solo cuando alguna señal pasa su umbral: con los archivos que
//    más han cambiado y el medidor estructural, propone una mejora concreta (de rendimiento o de
//    estructura) o dice que no la ve. Si dice que no, o la mejora no sale, no se vuelve a mirar
//    hasta pasados RECHECK_DAYS días y RECHECK_EDITS cambios más. Si no se le puede preguntar,
//    no pasa nada y se vuelve a intentar al día siguiente.
// 3. Permiso, una vez por proyecto: la primera vez que hay una propuesta, la interfaz pregunta
//    si ClaudHome puede prepararla en segundo plano («Sí» / «Ahora no» / «Nunca aquí»).
// 4. Con permiso, optimize-prep.js la prepara y la comprueba. Solo si gana de verdad se ofrece:
//    el botón «Optimiza» aparece con «mejora lista». Si no, se descarta sin avisar.
// 5. «Aplicar» (optimize-apply.js) une exactamente lo comprobado. Si el proyecto ha avanzado,
//    se vuelve a comprobar sobre lo nuevo. Al aplicar, todo vuelve a cero.
const fs = require('fs');
const path = require('path');
const { isCode, codeLines, norm } = require('./growth');

const EDITS = 150;
const BIG = 800;
const BIG_GROWTH = 1.15;
const OLD_DAYS = 30;
const OLD_EDITS = 40;
const SNOOZE_DAYS = 7;
const RECHECK_DAYS = 7;
const RECHECK_EDITS = 30;
const DAY = 24 * 60 * 60 * 1000;
const MAX_BYTES = 2 * 1024 * 1024; // archivos más grandes no se cuentan
const MAX_FILES = 300; // archivos que se recuerdan por proyecto
const MAX_PROJECTS = 60;
const STORE_KEY = 'optimizeHints';

const fresh = (now) => ({ since: now, last: null, edits: 0, files: {}, baseline: {}, changed: {}, ai: null, attempt: null, consent: null, snoozed: 0, told: false, touched: now });
const nf = (n) => n.toLocaleString('es-ES');
const isBig = (rec, file, lines) => lines >= BIG && !(rec.baseline && rec.baseline[file] && lines < rec.baseline[file] * BIG_GROWTH);

// Las señales gratuitas que pasan su umbral, explicadas.
function signals(rec, now = Date.now()) {
  if (!rec) return [];
  const out = [];
  const from = rec.last ? 'desde la última mejora' : 'desde que ClaudHome sigue este proyecto';
  if (rec.edits >= EDITS) out.push(`${nf(rec.edits)} cambios de código ${from}`);
  const big = Object.entries(rec.files || {}).filter(([file, lines]) => isBig(rec, file, lines)).sort((a, b) => b[1] - a[1]);
  if (big.length) {
    const named = big.slice(0, 2).map(([file, lines]) => `${path.basename(file)} tiene ${nf(lines)} líneas`);
    const more = big.length - 2;
    out.push(more > 0 ? `${named.join(', ')} y ${more === 1 ? 'otro más es muy grande' : `${more} más son muy grandes`}` : named.join(' y '));
  }
  const days = Math.floor((now - (rec.last || rec.since)) / DAY);
  if (days >= OLD_DAYS && rec.edits >= OLD_EDITS && rec.edits < EDITS) out.push(`hace ${days} días ${rec.last ? 'de la última mejora' : 'que ClaudHome lo sigue'} y lleva ${nf(rec.edits)} cambios de código`);
  return out;
}

// ¿Hay una propuesta de Haiku para esta ronda? { recommended, reasons, hypothesis, snoozed,
// signals, needsCheck }. recommended: Haiku propone una mejora y aún no se ha intentado.
function evaluate(rec, now = Date.now()) {
  const sig = signals(rec, now);
  const snoozed = Boolean(rec && rec.snoozed && now < rec.snoozed);
  const base = { recommended: false, reasons: [], hypothesis: null, snoozed, signals: sig, needsCheck: false };
  if (!sig.length) return base;
  const ai = rec.ai && rec.ai.at >= (rec.last || 0) ? rec.ai : null; // la de esta ronda
  if (!ai) return { ...base, needsCheck: !snoozed }; // aún no ha mirado Haiku
  const later = (since, edits) => now - since >= RECHECK_DAYS * DAY && rec.edits >= (edits || 0) + RECHECK_EDITS;
  // Ya se intentó preparar lo que propuso (no salió, o se descartó): se espera como con un «no».
  const attempt = rec.attempt && rec.attempt.at >= ai.at ? rec.attempt : null;
  if (attempt) return { ...base, needsCheck: later(attempt.at, attempt.edits) && !snoozed };
  // Un «sí» sin propuesta concreta (de la 0.40 o anterior) no sirve para preparar: se pregunta otra vez.
  if (ai.verdict === true && !ai.hypothesis) return { ...base, needsCheck: !snoozed };
  if (ai.verdict === true) return { ...base, recommended: true, reasons: [ai.reason, ...sig].filter(Boolean), hypothesis: ai.hypothesis };
  if (ai.verdict === false) return { ...base, needsCheck: later(ai.at, ai.edits) && !snoozed };
  // No se le pudo preguntar: sin su propuesta no se hace nada; se vuelve a intentar al día siguiente.
  return { ...base, needsCheck: !snoozed && now - ai.at >= DAY };
}

// Lo que la interfaz necesita de una oferta (sin rutas ni guiones).
function offerForUi(offer) {
  if (!offer) return null;
  return {
    id: offer.newSha, branch: offer.branch, // «Aplicar» confirma exactamente esta oferta
    tipo: offer.tipo, reason: offer.reason, resumen: offer.resumen || '', at: offer.at,
    rows: (offer.rows || []).map(({ nombre, operacion, unidad, mejor, antes, despues, ganancia }) => ({ nombre, operacion, unidad, mejor, antes, despues, ganancia })),
    estructura: offer.estructura ? { nota: offer.estructura.nota, rows: offer.estructura.rows.map(({ nombre, antes, despues, ganancia }) => ({ nombre, antes, despues, ganancia })) } : null,
    tests: offer.tests || null,
    review: offer.review ? { who: offer.review.who || null, reason: offer.review.reason || '' } : null,
  };
}

// store: store.js · tabs: tabs.js · send(canal, …): a la interfaz · check({ folder, files,
// signals, tabId }): Haiku (optimize-check.js) → { recommend, reason, hypothesis } o { error } ·
// preparer: optimize-prep.js · project(folder) → { ok, folder, branch, sha, error } (el último
// commit) · apply(offer, key) → { ok, reason, moved } (optimize-apply.js).
function createOptimizeHints({ store, tabs, send = () => {}, log = () => {}, now = () => Date.now(), check = null, preparer = null, project = null, apply = null }) {
  const all = () => store.get(STORE_KEY, {}) || {};
  const keyOf = (tabId) => { const folder = (tabs.get(tabId) || {}).folder; return folder ? norm(folder) : null; };
  const folderOf = (key) => { for (const [, tab] of tabs.map) if (tab.folder && norm(tab.folder) === key) return tab.folder; return null; };
  const label = (tabId) => (tabs.label ? tabs.label(tabId) : tabId);
  const nameOf = (key) => { for (const [, tab] of tabs.map) if (tab.folder && norm(tab.folder) === key && tab.name) return tab.name; return path.basename(key); };
  const offers = new Map(); // proyecto → oferta lista (optimize-prep.js)
  const preparing = new Set(); // proyectos con una preparación o comprobación en marcha
  const work = new Set(); // promesas en marcha (para las pruebas: settled)
  const track = (p) => { work.add(p); p.finally(() => work.delete(p)); return p; };

  function save(key, rec) {
    const data = { ...all(), [key]: { ...rec, touched: now() } };
    const keys = Object.keys(data);
    if (keys.length > MAX_PROJECTS) {
      keys.sort((a, b) => (data[a].touched || 0) - (data[b].touched || 0)).slice(0, keys.length - MAX_PROJECTS).forEach((k) => { delete data[k]; });
    }
    store.set(STORE_KEY, data);
  }
  const record = (key) => ({ ...fresh(now()), ...(all()[key] || {}) });

  // El estado para la interfaz: { ready, offer, preparing, ask, allowed, snoozed }.
  function state(key) {
    const rec = key ? all()[key] : null;
    const result = evaluate(rec || null, now());
    const consent = rec ? rec.consent || null : null;
    const ask = result.recommended && consent === null && !result.snoozed && !offers.has(key) ? { reason: result.reasons[0] || '', tipo: (result.hypothesis || {}).tipo || 'rendimiento' } : null;
    return { ready: offers.has(key), offer: offerForUi(offers.get(key)), preparing: preparing.has(key), ask, allowed: consent, snoozed: result.snoozed };
  }
  // A todas las pestañas de ese proyecto.
  function push(key, extra = {}) {
    const hint = { ...state(key), ...extra };
    for (const [id, tab] of tabs.map) if (tab.folder && norm(tab.folder) === key) send('optimize:hint', id, hint);
    return hint;
  }
  const hint = (tabId) => state(keyOf(tabId));

  // Se ha intentado preparar la propuesta de esta ronda (no ha salido o se ha descartado).
  function attempted(key, reason) {
    const rec = record(key);
    save(key, { ...rec, attempt: { at: now(), edits: rec.edits, reason } });
  }

  // Prepara la propuesta de Haiku en segundo plano (con permiso). Una a la vez en toda la app:
  // si hay otra en marcha, se intentará en el siguiente aviso.
  function startPrep(key, hypothesis) {
    if (!preparer || !project || preparing.has(key) || offers.has(key) || preparer.running()) return;
    const folder = folderOf(key);
    if (!folder) return;
    preparing.add(key);
    push(key);
    log(`Optimiza: empieza a preparar una mejora de ${hypothesis.tipo} para «${nameOf(key)}» (${hypothesis.motivo || hypothesis.objetivo || ''})`);
    const allowed = () => record(key).consent === 'si'; // se puede retirar mientras tanto
    track((async () => {
      try {
        const info = await project(folder);
        if (!allowed()) return;
        if (!info || !info.ok) { attempted(key, info && info.error ? info.error : 'no se puede preparar aquí'); return; }
        const result = await preparer.prepare({ key, project: { ...info, name: nameOf(key) }, hypothesis });
        if (result.busy) return;
        if (!allowed()) { if (result.offer) preparer.forget(result.folder); return; }
        if (result.offer) offers.set(key, result);
        else if (result.reason !== 'parada') attempted(key, result.reason || 'sin mejora');
      } catch (err) {
        attempted(key, `error (${err.message})`);
      } finally {
        preparing.delete(key);
        push(key, offers.has(key) ? { first: true } : {});
      }
    })());
  }

  // La oferta se ha quedado atrás (el proyecto ha avanzado): se vuelve a comprobar sobre lo nuevo.
  function recheck(key) {
    const offer = offers.get(key);
    if (!offer || !preparer || !project || preparing.has(key) || preparer.running()) return;
    const folder = folderOf(key) || offer.folder;
    offers.delete(key);
    preparing.add(key);
    push(key);
    track((async () => {
      try {
        const info = await project(folder);
        // En otra rama no se lleva: la oferta sigue siendo para la suya (al aplicar se dirá).
        if (info && info.ok && info.branch !== offer.branch) { offers.set(key, offer); return; }
        if (record(key).consent !== 'si') { preparer.forget(offer.folder); return; }
        const again = info && info.ok ? await preparer.reverify({ key, project: { ...info, name: nameOf(key) }, offer }) : { offer: false, reason: 'no se puede comprobar' };
        if (again.offer && record(key).consent === 'si') offers.set(key, again);
        else if (again.busy) offers.set(key, offer);
        else if (!again.offer) attempted(key, `al volver a comprobarla: ${again.reason}`);
      } finally {
        preparing.delete(key);
        push(key, offers.has(key) ? { first: true } : {});
      }
    })());
  }

  // Tras un cambio: si hay propuesta, se pregunta (una vez) o se prepara; si hace falta, a Haiku.
  function settle(key, rec, tabId) {
    const after = evaluate(rec, now());
    if (after.recommended && !offers.has(key)) {
      if (rec.consent === 'si' && after.hypothesis) startPrep(key, after.hypothesis);
      else if (rec.consent === null && !after.snoozed && !rec.told) {
        save(key, { ...rec, told: true });
        log(`Optimiza: Haiku propone una mejora para ${label(tabId)}: se pide permiso para prepararla (${after.reasons[0] || ''})`);
        push(key, { first: true });
      }
    }
    maybeCheck(key, tabId, after);
  }

  // Haiku, si toca (una a la vez por proyecto, en segundo plano).
  const checking = new Map(); // proyecto → promesa
  function maybeCheck(key, tabId, result) {
    if (!check || !result.needsCheck || checking.has(key)) return;
    const folder = (tabs.get(tabId) || {}).folder;
    if (!folder) return;
    const rec = record(key);
    const round = rec.last;
    // Los archivos que más han cambiado en esta ronda; después, los grandes.
    const changed = Object.entries(rec.changed || {}).map(([name, edits]) => ({ name, edits, lines: (rec.files || {})[name] }));
    const big = Object.entries(rec.files || {}).filter(([name, lines]) => isBig(rec, name, lines) && !(name in (rec.changed || {}))).map(([name, lines]) => ({ name, edits: 0, lines }));
    const files = [...changed.sort((a, b) => b.edits - a.edits || (b.lines || 0) - (a.lines || 0)), ...big.sort((a, b) => b.lines - a.lines)];
    log(`Optimiza: las señales de ${label(tabId)} pasan el umbral (${result.signals.join('; ')}); se lo pregunta a Haiku`);
    const job = Promise.resolve()
      .then(() => check({ folder, files, signals: result.signals, tabId }))
      .catch((err) => ({ error: (err && err.message) || 'falló' }))
      .then((answer) => {
        const current = record(key);
        if (current.last !== round) return; // se ha aplicado una mejora mientras tanto
        const ai = answer && !answer.error && typeof answer.recommend === 'boolean'
          ? { at: now(), verdict: answer.recommend, reason: answer.reason || '', hypothesis: answer.hypothesis || null, edits: current.edits }
          : { at: now(), verdict: null, reason: '', hypothesis: null, edits: current.edits };
        const next = { ...current, ai, told: false };
        save(key, next);
        settle(key, next, tabId);
        push(key);
      })
      .finally(() => { checking.delete(key); });
    checking.set(key, track(job));
  }

  // Al abrir una sesión (o al pedirlo): lo que esté pendiente sigue; una oferta que se haya
  // quedado atrás se vuelve a comprobar.
  function refresh(tabId) {
    const key = keyOf(tabId);
    if (!key) return;
    const offer = offers.get(key);
    if (offer && project) {
      track(project(folderOf(key) || offer.folder).then((info) => { if (info && info.ok && info.branch === offer.branch && info.sha !== offer.baseSha) recheck(key); }).catch(() => {}));
    }
    const rec = all()[key];
    push(key);
    if (rec) settle(key, rec, tabId);
  }

  // Claude ha cambiado un archivo (con éxito). base: carpeta de trabajo para una ruta relativa.
  async function edited(tabId, file, base = null) {
    const tab = tabs.get(tabId);
    if (!tab || !tab.folder || typeof file !== 'string' || !isCode(file)) return;
    const key = norm(tab.folder);
    const full = path.resolve(base || tab.folder, file);
    const rel = path.relative(tab.folder, full);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return; // fuera del proyecto
    let lines = null;
    try {
      const st = await fs.promises.stat(full);
      if (st.isFile() && st.size <= MAX_BYTES) lines = codeLines(full, await fs.promises.readFile(full, 'utf8'));
    } catch { /* ya no existe o no se puede leer: cuenta el cambio, sin líneas */ }
    const rec = record(key);
    const name = rel.split(path.sep).join('/');
    if (Number.isFinite(lines)) {
      rec.files = { ...rec.files, [name]: lines };
      const names = Object.keys(rec.files);
      if (names.length > MAX_FILES) delete rec.files[names[0]];
    }
    rec.edits += 1;
    rec.changed = { ...rec.changed, [name]: ((rec.changed || {})[name] || 0) + 1 };
    const names = Object.keys(rec.changed);
    if (names.length > MAX_FILES) delete rec.changed[names[0]];
    save(key, rec);
    settle(key, rec, tabId);
  }

  // La respuesta a «¿la preparo?»: 'si', 'ahora-no' o 'nunca'.
  function consent(tabId, answer) {
    const key = keyOf(tabId);
    if (!key) return hint(tabId);
    const rec = record(key);
    if (answer === 'si') {
      save(key, { ...rec, consent: 'si', snoozed: 0 });
      log(`Optimiza: ${label(tabId)} permite preparar mejoras en segundo plano`);
      settle(key, record(key), tabId);
    } else if (answer === 'nunca') {
      save(key, { ...rec, consent: 'no' });
      log(`Optimiza: ${label(tabId)} no quiere mejoras preparadas en segundo plano`);
    } else {
      save(key, { ...rec, snoozed: now() + SNOOZE_DAYS * DAY });
      log(`Optimiza: ${label(tabId)} lo deja para más adelante (${SNOOZE_DAYS} días)`);
    }
    return push(key);
  }

  // El interruptor de la rueda de opciones: dar o quitar el permiso de este proyecto. Al
  // quitarlo, se para lo que esté en marcha y se descarta lo preparado.
  function setAllowed(tabId, allowed) {
    const key = keyOf(tabId);
    if (!key) return hint(tabId);
    save(key, { ...record(key), consent: allowed ? 'si' : 'no' });
    if (!allowed) {
      if (preparer) preparer.stop(key);
      const offer = offers.get(key);
      offers.delete(key);
      if (offer && preparer) preparer.forget(offer.folder);
    } else settle(key, record(key), tabId);
    log(`Optimiza: ${label(tabId)} ${allowed ? 'permite' : 'ya no permite'} preparar mejoras en segundo plano`);
    return push(key);
  }

  // «Aplicar» la mejora lista. → { ok, reason, moved, offer (lo ganado, para decirlo) }
  // expected: la oferta que el usuario ha visto (su id): si ha cambiado mientras, no se aplica.
  async function applyReady(tabId, expected = null) {
    const key = keyOf(tabId);
    const offer = key ? offers.get(key) : null;
    if (!offer || !apply) return { ok: false, reason: 'No hay ninguna mejora lista.', moved: false };
    if (expected && expected !== offer.newSha) return { ok: false, reason: 'La mejora ha cambiado mientras la mirabas: vuelve a pulsar «Optimiza» para ver la de ahora.', moved: false };
    const result = await apply(offer, key);
    if (result.ok) {
      offers.delete(key);
      if (preparer) preparer.forget(offer.folder);
      const rec = record(key);
      // Todo a cero: lo aplicado es el nuevo punto de partida.
      save(key, { ...rec, last: now(), edits: 0, baseline: { ...rec.files }, changed: {}, ai: null, attempt: null, snoozed: 0, told: false });
      log(`Optimiza: mejora aplicada en «${nameOf(key)}» (${offer.reason})`);
      push(key);
      return { ...result, offer: offerForUi(offer) };
    }
    if (result.moved) recheck(key);
    return result;
  }

  // «Descartar» la mejora lista: no se vuelve a proponer hasta pasados unos días y cambios.
  function discard(tabId) {
    const key = keyOf(tabId);
    const offer = key ? offers.get(key) : null;
    if (!offer) return hint(tabId);
    offers.delete(key);
    if (preparer) preparer.forget(offer.folder);
    attempted(key, 'descartada por el usuario');
    log(`Optimiza: ${label(tabId)} descarta la mejora preparada`);
    return push(key);
  }

  // «Parar» la preparación en marcha de este proyecto.
  function stop(tabId) {
    const key = keyOf(tabId);
    if (key && preparer) preparer.stop(key);
    return hint(tabId);
  }

  // Al arrancar: las ofertas listas que quedaron de antes.
  function restore() {
    if (!preparer) return;
    for (const { key, offer } of preparer.restore()) offers.set(key, offer);
  }

  // Para las pruebas: espera a que termine lo que esté en marcha.
  const settled = async () => { while (work.size) await Promise.all([...work]); };

  return { edited, refresh, hint, consent, setAllowed, applyReady, discard, stop, restore, settled, offers };
}

module.exports = { createOptimizeHints, evaluate, signals, offerForUi, EDITS, BIG, OLD_DAYS, OLD_EDITS, SNOOZE_DAYS, RECHECK_DAYS, RECHECK_EDITS };
