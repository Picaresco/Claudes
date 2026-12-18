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
//    no pasa nada y se vuelve a intentar al día siguiente. Un error de ClaudHome al prepararla
//    (no un «no hay mejora») tampoco cuenta: se vuelve a preparar al día siguiente, sin
//    preguntar otra vez a Haiku, hasta MAX_INTERNAL veces seguidas.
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
const MAX_INTERNAL = 3; // errores de ClaudHome seguidos al preparar: después ya cuenta como un intento
// ¿El intento acabó por un error de la app? (Los guardados antes de la 0.47 solo llevan el texto.)
const brokeInside = (attempt) => attempt.internal === true || (attempt.internal === undefined && /^error \(/.test(String(attempt.reason || '')));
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
  const later = (since, edits) => now - since >= RECHECK_DAYS * DAY && rec.edits >= (edits || 0) + RECHECK_EDITS;
  const ai = rec.ai && rec.ai.at >= (rec.last || 0) ? rec.ai : null; // la de esta ronda
  if (!ai) {
    // Aún no ha mirado Haiku. Pero si el usuario acaba de deshacer la mejora aplicada (un intento
    // sin propuesta en esta ronda), se espera como con un «no» antes de proponer otra.
    const undone = rec.attempt && rec.attempt.at >= (rec.last || 0) ? rec.attempt : null;
    return { ...base, needsCheck: !snoozed && (!undone || later(undone.at, undone.edits)) };
  }
  // Ya se intentó preparar lo que propuso (no salió, o se descartó): se espera como con un «no».
  const attempt = rec.attempt && rec.attempt.at >= ai.at ? rec.attempt : null;
  if (attempt) {
    const again = brokeInside(attempt) && (attempt.tries || 1) < MAX_INTERNAL; // falló ClaudHome, no la mejora
    if (!again) return { ...base, needsCheck: later(attempt.at, attempt.edits) && !snoozed };
    if (now - attempt.at < DAY) return base; // mañana, con la misma propuesta
  }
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
    // Qué parte de lo cambiado ejecutan las pruebas (optimize-coverage.js), sin rutas completas.
    cobertura: offer.cobertura ? {
      medida: Boolean(offer.cobertura.medida), motivo: offer.cobertura.motivo || null, parte: offer.cobertura.parte,
      lineas: offer.cobertura.lineas, sinMedir: (offer.cobertura.sinMedir || []).map((n) => path.basename(n)).slice(0, 5),
    } : null,
    review: offer.review ? { who: offer.review.who || null, reason: offer.review.reason || '' } : null,
  };
}

// store: store.js · tabs: tabs.js · send(canal, …): a la interfaz · check({ folder, files,
// signals, tabId }): Haiku (optimize-check.js) → { recommend, reason, hypothesis } o { error } ·
// preparer: optimize-prep.js · project(folder) → { ok, folder, branch, sha, error } (el último
// commit) · apply(offer, key) → { ok, reason, moved } (optimize-apply.js) · readiness(folder) →
// prepState de optimize.js · keep(folder, kind, { key, branch }) → { ok, reason }: guardar el estado ('save') o
// activar git ('git'), con el clic del usuario · undo(applied, key) → { ok, reason }.
const BLOCKED_WAIT = DAY; // un proyecto que no se puede preparar se vuelve a mirar al día siguiente
const NEED_WAIT = 10 * 60 * 1000; // con la tarjeta de guardar a la vista, no se mira cada cambio
function createOptimizeHints({ store, tabs, send = () => {}, log = () => {}, now = () => Date.now(), check = null, preparer = null, project = null, apply = null, readiness = null, keep = null, undo = null }) {
  const all = () => store.get(STORE_KEY, {}) || {};
  const keyOf = (tabId) => { const folder = (tabs.get(tabId) || {}).folder; return folder ? norm(folder) : null; };
  const folderOf = (key) => { for (const [, tab] of tabs.map) if (tab.folder && norm(tab.folder) === key) return tab.folder; return null; };
  const label = (tabId) => (tabs.label ? tabs.label(tabId) : tabId);
  const nameOf = (key) => { for (const [, tab] of tabs.map) if (tab.folder && norm(tab.folder) === key && tab.name) return tab.name; return path.basename(key); };
  const offers = new Map(); // proyecto → oferta lista (optimize-prep.js)
  const preparing = new Set(); // proyectos con una preparación o comprobación en marcha
  const halted = new Set(); // y los que el usuario ha parado («Parar»)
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

  // El estado para la interfaz: { ready, offer, preparing, ask, allowed, snoozed, undo }.
  // ask: la tarjeta, con save si antes hay que guardar el estado o activar git:
  // { kind: 'cambios' | 'git', files, branch, first }. Con permiso, solo sale si hay que guardar.
  function state(key) {
    const rec = key ? all()[key] : null;
    const result = evaluate(rec || null, now());
    const consent = rec ? rec.consent || null : null;
    const need = rec && rec.need ? rec.need : null;
    const save = need ? { kind: need.state === 'git' ? 'git' : 'cambios', files: need.files || 0, branch: need.branch || null, first: Boolean(need.first) } : null;
    const free = result.recommended && !offers.has(key) && !preparing.has(key);
    const askConsent = free && consent === null && !result.snoozed;
    const askSave = free && consent === 'si' && save && !(rec.saveSnoozed && now() < rec.saveSnoozed);
    const ask = askConsent || askSave ? { reason: result.reasons[0] || '', tipo: (result.hypothesis || {}).tipo || 'rendimiento', save, first: consent === null } : null;
    const applied = rec && rec.applied ? { reason: rec.applied.reason, at: rec.applied.at } : null;
    return { ready: offers.has(key), offer: offerForUi(offers.get(key)), preparing: preparing.has(key), ask, allowed: consent, snoozed: result.snoozed, undo: applied };
  }
  // A todas las pestañas de ese proyecto.
  function push(key, extra = {}) {
    const hint = { ...state(key), ...extra };
    for (const [id, tab] of tabs.map) if (tab.folder && norm(tab.folder) === key) send('optimize:hint', id, hint);
    return hint;
  }
  const hint = (tabId) => state(keyOf(tabId));

  // Se ha intentado preparar la propuesta de esta ronda (no ha salido o se ha descartado).
  // internal: no ha salido por un error de ClaudHome (se vuelve a probar al día siguiente; evaluate).
  function attempted(key, reason, { internal = false } = {}) {
    const rec = record(key);
    const before = rec.attempt && rec.ai && rec.attempt.at >= rec.ai.at && brokeInside(rec.attempt) ? rec.attempt.tries || 1 : 0;
    save(key, { ...rec, attempt: { at: now(), edits: rec.edits, reason, ...(internal ? { internal: true, tries: before + 1 } : {}) } });
    if (internal) log(`Optimiza: la preparación de «${nameOf(key)}» ha fallado por un error de ClaudHome (${before + 1} de ${MAX_INTERNAL}): ${before + 1 < MAX_INTERNAL ? 'se vuelve a probar mañana' : 'ya no se insiste'}`);
  }
  // El proyecto no se puede preparar ahora (sin penalizar la propuesta): se vuelve a mirar mañana.
  function blockedFor(key, reason) {
    save(key, { ...record(key), blocked: { at: now(), reason }, need: null });
    log(`Optimiza: «${nameOf(key)}» no se puede preparar ahora (${reason})`);
  }
  // Antes hay que guardar el estado o activar git: lo decide el usuario con un clic (la tarjeta).
  function needFor(key, ready) {
    const had = record(key).need;
    save(key, { ...record(key), need: { state: ready.state, files: ready.files || 0, branch: ready.branch || null, first: Boolean(ready.first), at: now() }, blocked: null });
    if (!had) log(`Optimiza: para preparar la mejora de «${nameOf(key)}» antes hay que ${ready.state === 'git' ? 'activar git' : `guardar ${ready.files} cambio${ready.files === 1 ? '' : 's'} en «${ready.branch}»`}: se le pregunta`);
  }

  // Prepara la propuesta de Haiku en segundo plano (con permiso). Una a la vez en toda la app:
  // si hay otra en marcha, se intentará en el siguiente aviso.
  function startPrep(key, hypothesis) {
    if (!preparer || !project || preparing.has(key) || offers.has(key) || preparer.running()) return;
    const folder = folderOf(key);
    if (!folder) return;
    const rec0 = record(key);
    // Con la tarjeta de guardar a la vista (o sin poder prepararse), no se mira en cada cambio.
    if (rec0.need && now() - rec0.need.at < NEED_WAIT) return;
    if (rec0.blocked && now() - rec0.blocked.at < BLOCKED_WAIT) return;
    preparing.add(key);
    halted.delete(key);
    push(key);
    // El permiso se puede retirar mientras tanto, y el usuario puede pulsar «Parar».
    const allowed = () => record(key).consent === 'si' && !halted.has(key);
    let behind = false; // el proyecto ha avanzado mientras se preparaba
    track((async () => {
      try {
        // ¿Se puede preparar tal cual, o antes hay que guardar el estado (eso, con un clic)?
        const ready = readiness ? await readiness(folder) : { state: 'ready' };
        if (!allowed()) return;
        if (ready.state === 'blocked') { blockedFor(key, ready.reason); return; }
        if (ready.state !== 'ready') { needFor(key, ready); return; }
        save(key, { ...record(key), need: null, blocked: null });
        log(`Optimiza: empieza a preparar una mejora de ${hypothesis.tipo} para «${nameOf(key)}» (${hypothesis.motivo || hypothesis.objetivo || ''})`);
        const info = await project(folder);
        if (!allowed()) return;
        if (!info || !info.ok) { attempted(key, info && info.error ? info.error : 'no se puede preparar aquí'); return; }
        const result = await preparer.prepare({ key, project: { ...info, name: nameOf(key) }, hypothesis });
        if (result.busy) return;
        if (!allowed()) { if (result.offer) preparer.forget(result.folder); return; }
        if (result.offer) {
          offers.set(key, result);
          // Si mientras tanto se ha confirmado algo en esa rama, se vuelve a comprobar ya sobre lo
          // nuevo, antes de enseñarla: así «Aplicar» no se encuentra con otro proyecto (visto en
          // la prueba real: la oferta salía y al pulsar decía que el proyecto había cambiado).
          const latest = await project(folder).catch(() => null);
          behind = Boolean(latest && latest.ok && latest.branch === result.branch && latest.sha !== result.baseSha);
        } else if (result.reason !== 'parada') attempted(key, result.reason || 'sin mejora', { internal: result.internal === true });
      } catch (err) {
        // Si mientras tanto lo ha parado el usuario (o ha quitado el permiso), eso es lo que cuenta.
        if (allowed()) attempted(key, `error (${err.message})`, { internal: true });
      } finally {
        preparing.delete(key);
        if (behind && offers.has(key)) recheck(key); // avisa ella (y, si no puede empezar, se ofrece tal cual)
        if (!preparing.has(key)) push(key, offers.has(key) ? { first: true } : {});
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
    if (rec.blocked && now() - rec.blocked.at < BLOCKED_WAIT) return; // no se puede preparar: mañana
    const round = rec.last;
    // Los archivos que más han cambiado en esta ronda; después, los grandes.
    const changed = Object.entries(rec.changed || {}).map(([name, edits]) => ({ name, edits, lines: (rec.files || {})[name] }));
    const big = Object.entries(rec.files || {}).filter(([name, lines]) => isBig(rec, name, lines) && !(name in (rec.changed || {}))).map(([name, lines]) => ({ name, edits: 0, lines }));
    const files = [...changed.sort((a, b) => b.edits - a.edits || (b.lines || 0) - (a.lines || 0)), ...big.sort((a, b) => b.lines - a.lines)];
    const job = Promise.resolve()
      .then(async () => {
        // Antes de gastar nada: si el proyecto no se puede preparar, ni se pregunta a Haiku.
        if (readiness) {
          const ready = await readiness(folder);
          if (ready.state === 'blocked') { blockedFor(key, ready.reason); return { skipped: true }; }
          if (ready.state === 'ready') save(key, { ...record(key), need: null, blocked: null });
          else needFor(key, ready);
        }
        log(`Optimiza: las señales de ${label(tabId)} pasan el umbral (${result.signals.join('; ')}); se lo pregunta a Haiku`);
        return check({ folder, files, signals: result.signals, tabId });
      })
      .catch((err) => ({ error: (err && err.message) || 'falló' }))
      .then((answer) => {
        if (answer && answer.skipped) return;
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

  // La respuesta a la tarjeta: 'si', 'guardar' (guardar el estado o activar git, con ese clic, y
  // preparar), 'ahora-no' o 'nunca'. → el estado, con `error` si no se ha podido guardar.
  /** @param {string} tabId @param {string} answer @param {object | null} [expected] lo que decía la tarjeta */
  async function consent(tabId, answer, expected = null) {
    const key = keyOf(tabId);
    if (!key) return hint(tabId);
    if (answer === 'guardar') return keepAndPrepare(tabId, key, expected);
    const rec = record(key);
    if (answer === 'si') {
      if (rec.consent !== 'si') log(`Optimiza: ${label(tabId)} permite preparar mejoras en segundo plano`);
      save(key, { ...rec, consent: 'si', snoozed: 0, saveSnoozed: 0 });
      settle(key, record(key), tabId);
    } else if (answer === 'nunca') {
      save(key, { ...rec, consent: 'no' });
      log(`Optimiza: ${label(tabId)} no quiere mejoras preparadas en segundo plano`);
    } else if (rec.consent === 'si') {
      // «Ahora no» a guardar el estado esta vez: se vuelve a preguntar mañana.
      save(key, { ...rec, saveSnoozed: now() + DAY });
    } else {
      save(key, { ...rec, snoozed: now() + SNOOZE_DAYS * DAY });
      log(`Optimiza: ${label(tabId)} lo deja para más adelante (${SNOOZE_DAYS} días)`);
    }
    return push(key);
  }

  // «Guardar el estado y preparar» / «Activar git y preparar»: hace exactamente lo que decía la
  // tarjeta que vio el usuario (expected: { kind, branch, files, first }). Si el proyecto ya no
  // está así (otra rama, otros cambios…), no se escribe nada y se enseña la tarjeta de ahora. Un
  // clic a la vez por proyecto, y nada si mientras tanto se retira el permiso.
  const keeping = new Set();
  const STALE = 'El proyecto ha cambiado mientras mirabas la tarjeta: no se ha guardado nada. Revisa la de ahora y vuelve a pulsar si te parece bien.';
  const sameCard = (ready, card) => {
    const kind = ready.state === 'git' ? 'git' : 'cambios';
    if (!card || card.kind !== kind) return false;
    return kind === 'git' || (card.branch === ready.branch && Number(card.files) === Number(ready.files) && Boolean(card.first) === Boolean(ready.first));
  };
  async function keepAndPrepare(tabId, key, expected) {
    if (!keep || !readiness) return push(key, { error: 'Aquí no se puede guardar el estado.' });
    if (!record(key).need || !expected) return push(key, { error: STALE });
    if (keeping.has(key)) return push(key, { error: 'Ya se está guardando el estado de este proyecto.' });
    keeping.add(key);
    try {
      const had = record(key).consent;
      const folder = folderOf(key);
      const ready = folder ? await readiness(folder) : { state: 'blocked', reason: 'la carpeta no está abierta' };
      if (record(key).consent !== had) return push(key); // se ha dado o retirado el permiso mientras
      if (ready.state === 'blocked') { blockedFor(key, ready.reason); return push(key, { error: `No se puede preparar: ${ready.reason}.` }); }
      if (ready.state !== 'ready' && !sameCard(ready, expected)) { needFor(key, ready); return push(key, { error: STALE }); }
      if (had !== 'si') log(`Optimiza: ${label(tabId)} permite preparar mejoras en segundo plano`);
      save(key, { ...record(key), consent: 'si', snoozed: 0, saveSnoozed: 0 });
      if (ready.state !== 'ready') {
        const kept = await keep(folder, ready.state, { key, branch: ready.branch || null });
        if (!kept.ok) { needFor(key, ready); return push(key, { error: `No se ha guardado nada: ${kept.reason}.` }); }
      }
      save(key, { ...record(key), need: null, blocked: null });
      settle(key, record(key), tabId);
      return push(key);
    } finally {
      keeping.delete(key);
    }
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
  /** @param {string} tabId @param {string | null} [expected] la mejora que vio el usuario */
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
      // Y se recuerda lo aplicado, para poder deshacerlo hasta la siguiente mejora.
      const applied = { at: now(), folder: offer.folder, branch: offer.branch, baseSha: offer.baseSha, newSha: offer.newSha, reason: offer.reason };
      save(key, { ...rec, last: now(), edits: 0, baseline: { ...rec.files }, changed: {}, ai: null, attempt: null, snoozed: 0, told: false, need: null, applied });
      log(`Optimiza: mejora aplicada en «${nameOf(key)}» (${offer.reason})`);
      push(key);
      return { ...result, offer: offerForUi(offer) };
    }
    if (result.moved) recheck(key);
    return result;
  }

  // «Deshacer la última mejora» aplicada (optimize-apply.js, con git revert). Si sale, se olvida y
  // cuenta como intento: no se vuelve a proponer otra enseguida. → { ok, reason }
  async function undoLast(tabId) {
    const key = keyOf(tabId);
    const rec = key ? record(key) : null;
    if (!rec || !rec.applied || !undo) return { ok: false, reason: 'No hay ninguna mejora aplicada que deshacer.' };
    const result = await undo(rec.applied, key);
    if (result.ok) {
      save(key, { ...record(key), applied: null });
      attempted(key, 'deshecha por el usuario');
      log(`Optimiza: ${label(tabId)} deshace la mejora aplicada (${rec.applied.reason})`);
      push(key);
    }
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

  // «Parar» la preparación en marcha de este proyecto (también si aún está empezando). Cuenta
  // como intento: no vuelve a empezar con el siguiente cambio, sino pasados unos días y cambios,
  // como cuando una mejora no sale. Cerrar la app, en cambio, no cuenta: se retoma al volver.
  function stop(tabId) {
    const key = keyOf(tabId);
    if (!key || !preparing.has(key)) return hint(tabId);
    halted.add(key);
    if (preparer) preparer.stop(key);
    attempted(key, 'parada por el usuario');
    log(`Optimiza: ${label(tabId)} para la preparación de la mejora`);
    return hint(tabId);
  }

  // Al arrancar: las ofertas listas que quedaron de antes.
  function restore() {
    if (!preparer) return;
    for (const { key, offer } of preparer.restore()) offers.set(key, offer);
  }

  // Para las pruebas: espera a que termine lo que esté en marcha.
  const settled = async () => { while (work.size) await Promise.all([...work]); };

  return { edited, refresh, hint, consent, setAllowed, applyReady, undoLast, discard, stop, restore, settled, offers };
}

module.exports = { createOptimizeHints, evaluate, signals, offerForUi, EDITS, BIG, OLD_DAYS, OLD_EDITS, SNOOZE_DAYS, RECHECK_DAYS, RECHECK_EDITS };
