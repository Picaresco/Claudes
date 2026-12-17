// La forma de main.js: lo que solo se puede ver leyendo cómo crea y une las piezas al arrancar (el
// orden, qué recibe cada una). Son las únicas comprobaciones de main.js como texto que quedan, y van
// juntas aquí a propósito: probarlas por comportamiento exigiría arrancar Electron entero. Lo que hacen
// las piezas que main.js une se prueba por su lado (main-piezas.test.js, avisos-reparto.test.js,
// ipc-canales.test.js, arranque-sesion.test.js). Si una reordenación sin cambio de comportamiento rompe
// una de estas, comprueba que el comportamiento sigue igual y ajústala.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'main.js'), 'utf8').replace(/\r\n/g, '\n');

test('el arranque: la red se endurece antes de Chromium, todo pasa por boot y la ventana se abre después de crear las piezas', () => {
  // Antes de que arranque Chromium, y una sola vez «disable-features» (un segundo sustituiría al primero).
  assert.ok(main.indexOf('hardenNetwork(app)') > 0 && main.indexOf('hardenNetwork(app)') < main.indexOf('app.whenReady()'));
  assert.equal(main.split("'disable-features'").length, 1);
  // Si algo falla al arrancar, boot.js lo dice y cierra (caidas.test.js prueba boot).
  assert.match(main, /app\.whenReady\(\)\.then\(\(\) => boot\(start, \{/);
  // La ventana se crea esperándola (si se cierra mientras carga, no queda nada a medias)…
  assert.match(main, /\n {4}await wm\.create\(\);/);
  // …y con ella abierta (no retrasa el arranque) se pregunta por modelos nuevos y por una versión nueva de Codex.
  assert.match(main, /await wm\.create\(\);[\s\S]{0,400}models\.refresh\(\);[\s\S]{0,200}codexUpdate\.start\(\);/);
});

test('lo que se hace con la app abierta semanas: los registros viejos se borran cada 6 horas', () => {
  assert.match(main, /setInterval\(\(\) => logger\.clean\(\), 6 \* 3600 \* 1000\)\.unref\(\)/);
});

test('Codex se actualiza con los datos de la app (la nota de «instalando») y según updateEnabled', () => {
  assert.match(main, /codexUpdate = appCodexUpdate\(\{\s*app, codex, codexState, store,/);
  assert.match(main, /enabled: \(\) => updateEnabled\(app\)/);
});

test('el cierre y la caída de la interfaz pasan por shutdown.js con las piezas de ese momento', () => {
  assert.match(main, /app\.on\('window-all-closed', \(\) => quitApp\(shutdownParts\)\)/);
  assert.match(main, /onCrash: \(\) => afterCrash\(shutdownParts\)/);
  // stopCards cambia al crear las fichas: se lee al cerrar, no al arrancar.
  assert.match(main, /const shutdownParts = \(\) => \(\{[\s\S]*?\bstopCards\b[\s\S]*?\}\);/);
});

test('cada pieza recibe lo que necesita y lo que se crea tarde se lee al usarlo', () => {
  // Lo que llega a varias piezas a la vez (session-events.js), con las piezas al momento.
  assert.match(main, /send: ptyEvents\(\{ send, turnsOpen, parts: \(\) => \(\{ narrator, planTracker, autoBackground, shellChanges \}\) \}\)/);
  assert.match(main, /send: reviewEvents\(\{ send, parts: \(\) => \(\{ narrator, stopFlow \}\) \}\)/);
  assert.match(main, /found: shellFound\(\{ tabs, parts: \(\) => \(\{ superpowers, review, testcheck, narrator \}\) \}\)/);
  // Lo que se decide al pararse Claude (stop-flow.js).
  assert.match(main, /createStopFlow\(\{ tabs, parts: \(\) => \(\{ superpowers, testcheck, claims, review, ideas, powerStats \}\) \}\)/);
  // El git local se crea antes que el arranque de las sesiones, que lo usa; el revisor, al usarlo.
  assert.ok(main.indexOf('createGitHere({') < main.indexOf('createLauncher({'));
  assert.match(main, /createGitHere\(\{ tabs, codexState, review: \(\) => review,/);
  // Los ayudantes, con la cuenta de ese momento; y una cuenta en uso no se puede quitar (account-env.js).
  assert.match(main, /createHelperEnv\(\{ profiles: \(\) => profiles, childEnv \}\)/);
  assert.match(main, /profiles\.inUse = createInUse\(\{ startingWith, tabs, ptys \}\)/);
  // El arranque de las sesiones lee el traspaso al arrancar cada una (se crea después).
  assert.match(main, /createHandoff\(\{/);
  assert.match(main, /get handoff\(\) \{ return handoff; \}/);
  // El plan se acuerda de sus números en el estado de la app.
  assert.match(main, /createPlanTracker\(\{.*memory: planMemory\(store\)/);
  // Sin el hook Interrupt, el registro y el título dicen si se ha parado a Claude (interrupted.js).
  assert.match(main, /stopped: \(tabId\) => userStopped\(tabId\)/);
  // Los canales reciben las piezas que usan al cerrar una pestaña (ipc-canales.test.js prueba qué hacen).
  assert.match(main, /registerIpc\(\{[\s\S]{0,900}\bshellChanges,\s*\}\);/);
  // Los avisos de cada edición también miran si quedó fuera del git local (avisos-reparto.test.js).
  assert.match(main, /createHookServer\([\s\S]{0,200}tellLeftOut,/);
});
