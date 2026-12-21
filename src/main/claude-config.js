// Lo que la app lee de Claude Code: la configuración del usuario y los datos que
// Claude Code pasa a la línea de estado.
const fs = require('fs');
const os = require('os');
const path = require('path');

// La carpeta de configuración de Claude Code: ~/.claude, salvo que CLAUDE_CONFIG_DIR diga otra.
const configDir = (env = process.env) => env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
// Donde Claude Code guarda las conversaciones, una carpeta por proyecto.
const projectsDir = () => path.join(configDir(), 'projects');

// Configuración de Claude Code del usuario (~/.claude/settings.json), o {}.
function userSettings() {
  const dir = configDir(); // fuera del try: si no se puede saber la carpeta, el error sigue saliendo
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8').replace(/^\uFEFF/, '')) || {};
  } catch {
    return {}; // sin archivo o ilegible
  }
}

// Cuánto ocupa la conversación, a partir de lo que Claude Code da a la línea de estado: siempre sobre
// el contexto entero, la escala de «Se resume sola al X %». Se calcula con los tokens porque
// `used_percentage` cambió en la 2.1.336: sin CLAUDE_AUTOCOMPACT_PCT_OVERRIDE se mide sobre una
// ventana de autocompactar de unos 400 000 tokens (medido con la 2.1.337: 42 039 tokens, 11 %).
function usageFrom(data) {
  const window = data && data.context_window;
  if (!window || !(window.context_window_size > 0)) return null;
  const current = window.current_usage;
  // Sin current_usage no se deduce de total_input_tokens: en versiones anteriores era la suma de toda
  // la sesión y podría pasar del 100 %.
  const used = current
    ? (current.input_tokens || 0) + (current.cache_creation_input_tokens || 0) + (current.cache_read_input_tokens || 0)
    : null;
  // Sin current_usage tampoco vale used_percentage: con «Automático» va sobre la ventana de autocompactar.
  const pct = used !== null ? (used / window.context_window_size) * 100 : null;
  return { size: window.context_window_size, used, pct: pct === null ? null : Math.round(pct) };
}

// El modelo y el esfuerzo de la sesión, de lo mismo que Claude Code le pasa a su línea de
// estado: { id, name, effort, fast } o null. (Comprobado con Claude Code 2.1.331: model.id,
// model.display_name, effort.level y fast_mode.)
function modelFrom(data) {
  const model = data && data.model;
  if (!model || typeof model !== 'object') return null;
  const name = typeof model.display_name === 'string' && model.display_name ? model.display_name : typeof model.id === 'string' ? model.id : null;
  if (!name) return null;
  const effort = data.effort && typeof data.effort.level === 'string' ? data.effort.level : null;
  return { id: typeof model.id === 'string' ? model.id : null, name: name.slice(0, 60), effort: effort ? effort.slice(0, 20) : null, fast: data.fast_mode === true };
}

// Las familias de Claude y su modelo de ahora, mientras no se sepa otra cosa: las de verdad las da
// models.js (se las pregunta a Claude Code en cada arranque) y llegan en `families`.
const FAMILIES = [
  { alias: 'opus', id: 'claude-opus-5-6' },
  { alias: 'sonnet', id: 'claude-sonnet-5-6' },
  { alias: 'haiku', id: 'claude-haiku-5-5' },
];
const familyOf = (families, model) => (Array.isArray(families) ? families : FAMILIES).find((f) => f && (f.alias === model || f.id === model)) || null;

// Guarda el modelo y el esfuerzo como predeterminados de Claude Code para las sesiones nuevas,
// igual que /model y /effort: «model» (la familia si la hay: así sigue al modelo nuevo cuando
// salga) y modelSettings.<id>.effortLevel. `model` puede ser la familia o el id.
// Si la configuración no se puede leer, no se toca. → { ok } o { ok: false, error }.
const EFFORT_VALUES = ['low', 'medium', 'high', 'xhigh', 'max'];
function saveDefaultModel({ model, effort } = {}, families = FAMILIES) {
  if (typeof model !== 'string' || !/^[\w.[\]-]{2,60}$/.test(model)) return { ok: false, error: 'modelo no válido' };
  if (effort !== null && effort !== undefined && !EFFORT_VALUES.includes(effort)) return { ok: false, error: 'esfuerzo no válido' };
  const dir = configDir();
  const file = path.join(dir, 'settings.json');
  let settings = {};
  try {
    if (fs.existsSync(file)) settings = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) || {};
  } catch {
    return { ok: false, error: 'tu configuración de Claude Code (settings.json) no se puede leer, así que no se toca' };
  }
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return { ok: false, error: 'tu configuración de Claude Code no tiene el formato esperado' };
  const family = familyOf(families, model);
  const id = family ? family.id : model;
  settings.model = family ? family.alias : model;
  if (effort) {
    settings.modelSettings = settings.modelSettings && typeof settings.modelSettings === 'object' && !Array.isArray(settings.modelSettings) ? settings.modelSettings : {};
    settings.modelSettings[id] = { ...(settings.modelSettings[id] || {}), effortLevel: effort };
  }
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(settings, null, 2)}\n`);
  } catch (err) {
    return { ok: false, error: err.message };
  }
  return { ok: true };
}

// El modelo y el esfuerzo predeterminados de Claude Code (los de settings.json): { model, effort },
// con el modelo como id si su familia es conocida; null en lo que no haya.
function defaultModel(families = FAMILIES) {
  const settings = userSettings();
  const raw = typeof settings.model === 'string' ? settings.model : null;
  const family = raw ? familyOf(families, raw) : null;
  const id = family ? family.id : raw;
  const per = id && settings.modelSettings && settings.modelSettings[id];
  return { model: id, effort: per && typeof per.effortLevel === 'string' ? per.effortLevel : null };
}

module.exports = { configDir, projectsDir, userSettings, usageFrom, modelFrom, saveDefaultModel, defaultModel };
