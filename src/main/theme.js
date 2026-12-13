// ── Modo día y modo noche: el tema de Claude Code de cada sesión ──
// La app y sus terminales cambian al momento (la interfaz). Claude Code, en cambio, pinta con su propio
// tema (por defecto el oscuro, con grises que sobre blanco no se leen) y solo lo elige al arrancar: se
// le pasa con --settings ({ "theme": … }) sin tocar la configuración del usuario. Su tema «auto» no
// sirve aquí: no pregunta el fondo a la terminal (comprobado con la 2.1.346 en Windows).
// Prueba: test/tema.test.js.
const fs = require('fs');
const path = require('path');

const MODES = ['night', 'day'];
const modeOf = (value) => (value === 'day' ? 'day' : 'night');

// Los colores de la ventana que no pinta la interfaz: el fondo mientras carga y la franja de los
// botones de Windows (minimizar, maximizar, cerrar).
const CHROME = {
  night: { background: '#0C0E11', symbol: '#A9AFB9' },
  day: { background: '#ECEEF1', symbol: '#3F4650' },
};

// El tema que hay que pasar a una sesión que se abre en ese modo, o null si no hace falta pasar nada
// (ya es el que toca, o es uno hecho por el usuario que no se toca).
function claudeTheme(mode, mine) {
  const light = mode === 'day';
  if (mine === undefined || mine === null || mine === '') return light ? 'light' : null;
  if (mine === 'auto') return light ? 'light' : 'dark';
  const m = /^(dark|light)(-daltonized|-ansi)?$/.exec(String(mine));
  if (!m) return null; // custom:… o desconocido: el del usuario
  const wanted = `${light ? 'light' : 'dark'}${m[2] || ''}`;
  return wanted === mine ? null : wanted;
}

const BOM = new RegExp(`^${String.fromCharCode(0xfeff)}`);
const readJson = (file) => {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(BOM, '')) || {}; } catch { return {}; }
};

// El tema que el usuario tiene puesto en Claude Code: el de settings.json y, si no hay, el antiguo
// de .claude.json (en la carpeta de inicio o, con CLAUDE_CONFIG_DIR, dentro de esa carpeta).
function ownTheme({ configDir, home, custom = false }) {
  const settings = readJson(path.join(configDir, 'settings.json'));
  if (typeof settings.theme === 'string' && settings.theme) return settings.theme;
  const legacy = readJson(custom ? path.join(configDir, '.claude.json') : path.join(home, '.claude.json'));
  return typeof legacy.theme === 'string' && legacy.theme ? legacy.theme : undefined;
}

// Cada sesión se queda con el tema con que se abrió: si ClaudHome rehace sus ajustes con la sesión
// abierta (al cambiar el contexto), no se le cambia a medias. Cambia al volver a abrirse.
function createThemes({ mode, own }) {
  const launched = new Map();
  return {
    forLaunch(tabId) {
      const theme = claudeTheme(mode(), own());
      launched.set(tabId, theme);
      return theme;
    },
    forTab: (tabId) => (launched.has(tabId) ? launched.get(tabId) : null),
  };
}

module.exports = { MODES, CHROME, modeOf, claudeTheme, ownTheme, createThemes };
