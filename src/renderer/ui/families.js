// ── Las familias de Claude (opus, sonnet…) y su modelo de ahora ──
// Sin nada de la ventana: solo la lista y cómo se lee. La usan la tarjeta de la pestaña (tabcard.js)
// y model.js, que la pone al día con lo que dice el proceso principal (src/main/models.js).
import { MODELS } from './constants.js';

// Las familias de Claude que se pueden elegir ([{ alias, id, name, desc }]): las de siempre hasta que
// el proceso principal dice las de ahora.
const DESC = Object.fromEntries(MODELS.map((m) => [m.alias, m.desc]));
const OTHER = 'Otro modelo disponible en tu plan';
let families = MODELS;
const listeners = [];
export const modelList = () => families;
// Avisa cuando la lista cambia (la tarjeta abierta se repasa: tabcard.js).
export const onModelList = (fn) => { listeners.push(fn); };
export function setModelList(list) {
  const valid = (Array.isArray(list) ? list : []).filter((m) => m && typeof m.alias === 'string' && m.alias && typeof m.id === 'string' && m.id && typeof m.name === 'string');
  if (!valid.length) return;
  const before = JSON.stringify(families.map((m) => [m.alias, m.id, m.name]));
  families = valid.map((m) => ({ alias: m.alias, id: m.id, name: m.name || m.id, desc: DESC[m.alias] || OTHER }));
  if (JSON.stringify(families.map((m) => [m.alias, m.id, m.name])) !== before) for (const fn of listeners) fn();
}
const familyOf = (model) => (model ? families.find((m) => m.alias === model || m.id === model) : null) || null;
// La familia de un modelo (opus, sonnet…) si es el de ahora de alguna; si no, el propio modelo.
export const modelKey = (model) => { const f = familyOf(model); return f ? f.alias : model || null; };
export const modelName = (model) => { const f = familyOf(model); return f ? f.name : model; };
// Las pestañas que estaban con el modelo de ahora de una familia pasan a seguir a la familia: hoy es
// el mismo modelo, y cuando salga el siguiente lo usarán sin tocar nada. Las que están con un modelo
// más antiguo, elegido a propósito, no se tocan. → cuántas han cambiado.
export function followFamilies(tabs) {
  let changed = 0;
  for (const tab of tabs) {
    const key = modelKey(tab.model);
    if (tab.model && key !== tab.model) { tab.model = key; changed += 1; }
  }
  return changed;
}

// ── Codex: el modelo que se enseña debajo de su nombre ──
// picks: { review: { id, name }, map: { id, name } } (src/main/models.js) · jobs: lo que hace ahora.
// → { text, full, off }: el nombre corto (sin «GPT-»), el entero, y off si ahora solo dibuja (ese
// modelo lo decide Codex, no ClaudHome). null si aún no se sabe.
export const shortModel = (name) => String(name || '').replace(/^gpt[- ]/i, '');
// La versión de Codex, si se sabe y tiene forma de versión.
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;
export const codexVersion = (info) => (info && typeof info.version === 'string' && VERSION.test(info.version) ? info.version : '');
// Lo que se dice cuando Codex se ha actualizado solo, o ha quedado roto al intentarlo
// (src/main/codex-update.js). notice: { kind: 'updated' | 'broken', from, to }. Sin nada que decir, ''.
export function codexNoticeText(notice) {
  if (!notice || !VERSION.test(notice.from) || !VERSION.test(notice.to)) return '';
  if (notice.kind === 'updated') return `Codex se ha actualizado solo a la versión ${notice.to} (antes tenías la ${notice.from}).`;
  if (notice.kind === 'broken') return `No se ha podido actualizar Codex a la versión ${notice.to} y ha quedado sin instalar. Para arreglarlo, escribe en una terminal: npm install -g @openai/codex`;
  return '';
}
// Solo hay un sitio donde decir las cosas, y el aviso de los modelos nuevos llega un instante después
// del de «Codex se ha actualizado»: lo taparía. Se recuerda un momento para que el segundo lo lleve delante.
const KEEP_NOTICE = 15000;
let lastNotice = { text: '', at: 0 };
export const noteCodexNotice = (text, now = Date.now()) => { lastNotice = { text: String(text || ''), at: now }; };
// Lo que se dice cuando cambian los modelos. news: lo que cambia, en frases cortas.
export function modelsNoticeText(news, now = Date.now()) {
  if (!Array.isArray(news) || !news.length) return '';
  const before = lastNotice.text && now - lastNotice.at >= 0 && now - lastNotice.at < KEEP_NOTICE ? `${lastNotice.text} ` : '';
  return `${before}Modelos actualizados: ${news.join('; ')}. ClaudHome ya trabaja con ellos.`;
}
export function codexLine(picks, jobs = []) {
  const named = (m) => (m && typeof m.name === 'string' && m.name ? m.name : m && typeof m.id === 'string' ? m.id : '');
  const review = picks ? named(picks.review) : '';
  const map = picks ? named(picks.map) : '';
  if (!review) return null;
  const kinds = jobs.map((job) => job && job.kind);
  // Revisando el código o en una segunda opinión de seguridad, el modelo de seguridad (models.js).
  const security = picks ? named(picks.security) : '';
  const guarded = security && jobs.some((job) => job && job.kind === 'advise' && (job.icon === 'review' || job.icon === 'security'));
  // Asesorando (lo que espera Claude) manda sobre el mapa; con solo el mapa, su modelo.
  const full = guarded ? security : kinds.includes('advise') || !kinds.includes('map') || !map ? review : map;
  return { text: shortModel(full), full, off: kinds.length > 0 && kinds.every((kind) => kind === 'draw') };
}
