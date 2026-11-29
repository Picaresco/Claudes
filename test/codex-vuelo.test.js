// La animación de Codex: qué vuela hacia su indicador y cuándo (src/renderer/ui/flight-queue.js),
// y que ninguna llamada a Codex se quede sin ella.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const root = path.join(__dirname, '..', 'src');
const load = () => import(pathToFileURL(path.join(root, 'renderer', 'ui', 'flight-queue.js')).href);
const job = (what, extra = {}) => ({ kind: 'advise', icon: 'opinion', tabId: 't1', startedAt: 1, what, ...extra });

async function scene() {
  const { createFlights } = await load();
  const s = { visible: true, time: 0, seen: [] };
  s.flights = createFlights({
    visible: () => s.visible, now: () => s.time,
    go: (j) => s.seen.push(`ida ${j.what}`), back: (j) => s.seen.push(`vuelta ${j.what}`),
  });
  s.flights.update([]);
  s.take = () => s.seen.splice(0);
  return s;
}

test('lo que empieza vuela hacia Codex y su respuesta vuelve, una vez cada cosa', async () => {
  const s = await scene();
  s.flights.update([job('a')]);
  s.flights.update([job('a'), job('b')]);
  s.flights.update([job('a'), job('b')]); // sin cambios
  assert.deepEqual(s.take(), ['ida a', 'ida b']);
  s.flights.update([job('b')]);
  s.flights.update([job('b'), job('a', { startedAt: 2 })]); // otra igual, más tarde
  assert.deepEqual(s.take(), ['vuelta a', 'ida a']);
});

test('no vuela lo que ya estaba en marcha al arrancar, lo que no es de una pestaña ni lo que hace la app por su cuenta', async () => {
  const { createFlights } = await load();
  const seen = [];
  const flights = createFlights({ visible: () => true, go: (j) => seen.push(j.what), back: (j) => seen.push(`vuelta ${j.what}`) });
  flights.update([job('de antes')]);
  flights.update([job('de antes'), job('el mapa', { tabId: null }), job('visto bueno a una idea', { background: true })]);
  assert.deepEqual(seen, []);
  flights.update([]);
  assert.deepEqual(seen, ['vuelta de antes']);
});

test('lo que empieza con la ventana tapada vuela al volver, si Codex sigue con ello', async () => {
  const s = await scene();
  s.visible = false;
  s.flights.update([job('a')]);
  s.flights.shown(); // falsa alarma: sigue tapada
  assert.deepEqual(s.take(), []);
  s.time = 10 * 60 * 1000; // da igual cuánto lleve: sigue en marcha
  s.visible = true;
  s.flights.shown();
  s.flights.shown();
  assert.deepEqual(s.take(), ['ida a']);
  s.flights.update([]);
  assert.deepEqual(s.take(), ['vuelta a']);
});

test('lo que acaba con la ventana tapada se ve al volver, si hace poco; lo viejo no', async () => {
  const s = await scene();
  s.flights.update([job('a')]);
  assert.deepEqual(s.take(), ['ida a']);
  s.visible = false;
  s.flights.update([job('b')]); // acaba «a» y empieza «b»…
  s.flights.update([]); // …que también acaba: al volver, solo su respuesta
  s.time = 59 * 1000;
  s.visible = true;
  s.flights.shown();
  s.flights.shown();
  assert.deepEqual(s.take(), ['vuelta a', 'vuelta b']);
  s.visible = false;
  s.flights.update([job('c')]);
  s.flights.update([]);
  s.time += 61 * 1000;
  s.visible = true;
  s.flights.shown();
  assert.deepEqual(s.take(), []);
});

test('el vuelo sale de la línea de la herramienta que lo pide, sea cual sea su icono', async () => {
  const { callOf } = await load();
  const jobs = [...['segunda opinión', 'segunda opinión de seguridad', 'segunda opinión de un plan'].map((what) => job(what)), { kind: 'draw', what: 'imagen' }];
  for (const one of jobs) {
    // Como lo escribe Claude Code: resumido (lo normal), al acabar y con todo el detalle (Ctrl+O).
    for (const line of ['● Calling claudhome-codex… (ctrl+o to expand)', '  Called claudhome-codex (ctrl+o to expand)', '● claudhome-codex - segunda_opinion (MCP)(pregunta: "¿…?")']) assert.match(line, callOf(one));
    assert.doesNotMatch('❯ Llama a la herramienta segunda_opinion o generar_imagen', callOf(one)); // un mensaje que la nombra no es la llamada
  }
  assert.equal(require('../src/main/netlog').OWN_MCP, 'claudhome-codex'); // el nombre del servidor MCP
  for (const what of ['revisión del código', 'crítica de un plan']) assert.equal(callOf(job(what)), null); // no las pide una línea
});

test('toda llamada a Codex avisa al indicador, y cada icono tiene su dibujo animado', () => {
  const main = path.join(root, 'main');
  let calls = 0;
  for (const name of fs.readdirSync(main).filter((f) => f.endsWith('.js'))) {
    const lines = fs.readFileSync(path.join(main, name), 'utf8').split('\n');
    lines.forEach((line, i) => {
      if (!/\bcodex\.(askCodex|reviewChanges|generateImage)\(/.test(line)) return;
      calls += 1;
      const before = lines.slice(Math.max(0, i - 12), i + 1).join('\n');
      assert.match(before, /onBusy\(1,|job\(1,|codexState\.during\(/, `${name}:${i + 1} llama a Codex sin avisar al indicador`);
    });
  }
  assert.ok(calls >= 6, `solo se han encontrado ${calls} llamadas`);
  const html = fs.readFileSync(path.join(root, 'renderer', 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'renderer', 'styles.css'), 'utf8');
  for (const icon of ['review', 'plan', 'opinion', 'security', 'draw', 'map']) {
    const drawn = new RegExp(`id="codex-job-${icon}"[^\\n]*`).exec(html);
    assert.ok(drawn, `falta el dibujo de «${icon}»`);
    const classes = [...drawn[0].matchAll(/class="(cx-[a-z-]+)[^"]*"/g)].map((m) => m[1]).filter((c) => !['cx-work', 'cx-time'].includes(c));
    assert.ok(classes.some((c) => new RegExp(`\\.${c}\\b[^{}]*\\{[^}]*animation:`).test(css)), `«${icon}» no se mueve`);
  }
});
