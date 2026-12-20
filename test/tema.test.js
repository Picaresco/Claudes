// Modo día y modo noche (pedido el 2026-12-13): qué tema de Claude Code lleva cada sesión.
// src/main/theme.js. Claude Code pinta con su propio tema (por defecto, oscuro: grises que sobre
// blanco no se leen). Se elige al abrir cada sesión con --settings; no cambia en caliente.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { claudeTheme, ownTheme, createThemes, MODES } = require('../src/main/theme');

test('el tema de Claude Code según el modo, respetando el que haya elegido el usuario', () => {
  // Sin tema propio: de día, el claro; de noche, nada (Claude Code ya usa el oscuro).
  assert.equal(claudeTheme('day', undefined), 'light');
  assert.equal(claudeTheme('night', undefined), null);
  // Con uno propio, su versión clara u oscura (el de daltonismo o el de colores básicos se mantienen).
  assert.equal(claudeTheme('day', 'dark-daltonized'), 'light-daltonized');
  assert.equal(claudeTheme('day', 'dark-ansi'), 'light-ansi');
  assert.equal(claudeTheme('night', 'light-daltonized'), 'dark-daltonized');
  assert.equal(claudeTheme('night', 'light'), 'dark');
  // Si ya es el que toca, no hace falta pasar nada.
  assert.equal(claudeTheme('day', 'light'), null);
  assert.equal(claudeTheme('night', 'dark-ansi'), null);
  // «auto» no mira el fondo de nuestras terminales (comprobado: no lo pregunta): se fija el del modo.
  assert.equal(claudeTheme('day', 'auto'), 'light');
  assert.equal(claudeTheme('night', 'auto'), 'dark');
  // Un tema hecho por el usuario (custom:…) o desconocido no se toca.
  assert.equal(claudeTheme('day', 'custom:mio'), null);
  assert.equal(claudeTheme('night', 'otro-raro'), null);
  // Un modo desconocido cuenta como noche.
  assert.equal(claudeTheme('tarde', undefined), null);
  assert.deepEqual(MODES, ['night', 'day']);
});

test('el tema propio: el de settings.json y, si no hay, el antiguo de .claude.json', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tema-'));
  try {
    const home = path.join(dir, 'casa');
    const config = path.join(home, '.claude');
    fs.mkdirSync(config, { recursive: true });
    assert.equal(ownTheme({ configDir: config, home }), undefined);
    fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ theme: 'dark-daltonized' }));
    assert.equal(ownTheme({ configDir: config, home }), 'dark-daltonized');
    fs.writeFileSync(path.join(config, 'settings.json'), String.fromCharCode(0xfeff) + JSON.stringify({ theme: 'light-ansi' }));
    assert.equal(ownTheme({ configDir: config, home }), 'light-ansi'); // manda el de settings.json
    fs.writeFileSync(path.join(config, 'settings.json'), '{roto');
    assert.equal(ownTheme({ configDir: config, home }), 'dark-daltonized');
    // Con CLAUDE_CONFIG_DIR, el .claude.json está dentro de esa carpeta.
    const other = path.join(dir, 'perfil');
    fs.mkdirSync(other);
    fs.writeFileSync(path.join(other, '.claude.json'), JSON.stringify({ theme: 'light' }));
    assert.equal(ownTheme({ configDir: other, home, custom: true }), 'light');
    assert.equal(ownTheme({ configDir: path.join(dir, 'no-existe'), home: path.join(dir, 'tampoco') }), undefined);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('cada sesión guarda el tema con que se abrió: al rehacer sus ajustes no cambia', () => {
  let mode = 'day';
  const themes = createThemes({ mode: () => mode, own: () => undefined });
  assert.equal(themes.forLaunch('a'), 'light');
  mode = 'night';
  assert.equal(themes.forTab('a'), 'light'); // ya abierta: sigue con el suyo hasta que se vuelva a abrir
  assert.equal(themes.forLaunch('b'), null);
  assert.equal(themes.forTab('b'), null);
  assert.equal(themes.forLaunch('a'), null); // al volver a abrirse, el del modo de ahora
  assert.equal(themes.forTab('a'), null);
  assert.equal(themes.forTab('nunca'), null);
});

// La interfaz (src/renderer/ui/theme.js, módulo ESM): el aspecto de cada terminal según el modo.
const { pathToFileURL } = require('node:url');
const loadUi = () => import(pathToFileURL(path.join(__dirname, '..', 'src', 'renderer', 'ui', 'theme-look.js')));

test('las terminales: de día, fondo claro y contraste mínimo para leer lo que Claude Code pinta en gris', async () => {
  const { lookFor } = await loadUi();
  const night = lookFor('night', false);
  const day = lookFor('day', false);
  assert.equal(night.theme.background, '#14171C'); // el de siempre
  assert.equal(night.minimumContrastRatio, 1); // de noche, los colores tal cual
  assert.equal(day.theme.background, '#FFFFFF');
  assert.equal(day.minimumContrastRatio, 7); // el gris 153 de Claude Code (2,85:1) se oscurece; el atenuado, a 3,5:1
  assert.equal(lookFor('day', true).theme.background, '#F6F7F9'); // la terminal de abajo, un poco distinta
  assert.equal(lookFor('night', true).theme.background, '#0C0E11');
  assert.equal(lookFor('raro', false).theme.background, '#14171C');
});

// La ventana abre con el fondo del modo guardado y lo cambia al pulsar el botón. (La interfaz pide el
// modo al abrirse, también tras una caída: el puente, con «theme:now». Visto en la app el 2026-12-13:
// cuando iba en las opciones de arranque, la app abría siempre de noche.)
test('la ventana abre en el modo guardado y cambia su fondo al pulsar el botón', async () => {
  const { EventEmitter } = require('node:events');
  const { createWindowManager } = require('../src/main/window');
  let saved = 'day';
  let options = null;
  const calls = [];
  class BrowserWindow extends EventEmitter {
    constructor(o) {
      super();
      options = o;
      this.webContents = new EventEmitter();
      this.webContents.send = () => {};
      this.webContents.setWindowOpenHandler = () => {};
      this.webContents.session = { setPermissionRequestHandler: () => {}, setPermissionCheckHandler: () => {} };
    }
    loadFile() { return undefined; }
    show() {}
    maximize() {}
    isDestroyed() { return false; }
    setBackgroundColor(c) { calls.push(['fondo', c]); }
    setTitleBarOverlay(o) { calls.push(['franja', o.color, o.symbolColor]); }
  }
  const wm = createWindowManager({
    electron: { app: {}, BrowserWindow, dialog: {}, screen: { getAllDisplays: () => [] } },
    store: { get: (k, d) => (k === 'appTheme' ? saved : d), set() {}, flush() {} },
    log: () => {}, dev: false, onCloseCancelled: () => {},
  });
  await wm.create();
  assert.equal(options.backgroundColor, '#ECEEF1');
  assert.deepEqual([options.titleBarOverlay.color, options.titleBarOverlay.symbolColor], ['#ECEEF1', '#3F4650']);
  saved = 'night';
  wm.setTheme();
  assert.deepEqual(calls, [['fondo', '#0C0E11'], ['franja', '#0C0E11', '#A9AFB9']]);
});

test('en modo día, el botón de SuperPowers encendido se lee (letra oscura, no blanca sobre el fondo claro)', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'styles.css'), 'utf8');
  assert.match(css, /\.sp-btn\[data-on="true"\] \{\s*color: #fff;/); // de noche, blanca
  assert.match(css, /:root\[data-theme="day"\] \.sp-btn\[data-on="true"\] \{ color: var\(--txt\); \}/);
});
