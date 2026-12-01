// CPU y memoria del equipo en la barra inferior: las tomas (src/main/system-usage.js) y las cuentas
// de lo que se pinta (src/renderer/ui/system-bars.js, un módulo ESM: se carga con import()).
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { SystemUsage, EVERY, SAMPLES } = require('../src/main/system-usage');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'src', 'renderer', 'ui', 'system-bars.js')));

// Un equipo de mentira con dos núcleos: se le dice cuánto ha trabajado y cuánta memoria queda.
function fakeSystem() {
  const cores = [0, 1].map(() => ({ times: { user: 1000, nice: 0, sys: 500, idle: 8000, irq: 10 } }));
  const state = { at: 1_000_000, free: 60, sent: [] };
  const usage = new SystemUsage({
    send: (channel, snap) => state.sent.push([channel, snap]),
    system: { cpus: () => cores.map((core) => ({ times: { ...core.times } })), totalmem: () => 100, freemem: () => state.free },
    now: () => state.at,
  });
  // Pasa el tiempo: cada núcleo está ocupado ese porcentaje, la mitad en programas y la mitad en el
  // sistema, que en Windows ya incluye las interrupciones.
  const work = (percents, ms = EVERY) => {
    state.at += ms;
    cores.forEach(({ times }, i) => {
      const busy = (ms * percents[i]) / 100;
      times.user += busy / 2;
      times.sys += busy / 2;
      times.irq += busy / 4;
      times.idle += ms - busy;
    });
  };
  usage.reset();
  return { usage, state, cores, work };
}

test('cada toma: lo ocupados que han estado los núcleos desde la anterior y la memoria en uso', () => {
  const { usage, state, work } = fakeSystem();
  assert.deepEqual(usage.snapshot(), { cpu: [], memory: [] });
  work([80, 20]);
  usage.sample();
  assert.deepEqual(usage.snapshot(), { cpu: [50], memory: [40] });
  work([0, 0]);
  state.free = 12.34;
  usage.sample();
  work([100, 100]);
  state.free = 0;
  usage.sample();
  assert.deepEqual(usage.snapshot(), { cpu: [50, 0, 100], memory: [40, 87.7, 100] });
  // La interfaz recibe todas las tomas cada vez.
  assert.deepEqual(state.sent.map(([channel]) => channel), Array(3).fill('system:update'));
  assert.deepEqual(state.sent[2][1], usage.snapshot());
});

test('se quedan las 6 últimas, de la más antigua a la más nueva', () => {
  assert.equal(SAMPLES * EVERY, 2 * 60 * 1000);
  const { usage, work } = fakeSystem();
  for (let i = 1; i <= 9; i += 1) { work([i, i]); usage.sample(); }
  assert.deepEqual(usage.snapshot().cpu, [4, 5, 6, 7, 8, 9]);
  assert.equal(usage.snapshot().memory.length, 6);
});

test('tras una suspensión (o si cambia la hora) se empieza de cero, sin contar ese rato', () => {
  for (const jump of [EVERY * 3 + 1, 8 * 3600 * 1000, -3600 * 1000]) {
    const { usage, state, work } = fakeSystem();
    work([30, 30]);
    usage.sample();
    work([90, 90]);
    state.at += jump - EVERY;
    usage.sample();
    assert.deepEqual(usage.snapshot(), { cpu: [], memory: [] }, String(jump));
    assert.deepEqual(state.sent.at(-1), ['system:update', { cpu: [], memory: [] }]); // la interfaz también se entera
    work([20, 20]);
    usage.sample();
    assert.deepEqual(usage.snapshot().cpu, [20], String(jump));
  }
  // Un retraso pequeño (la app, ocupada) no borra nada.
  const { usage, work } = fakeSystem();
  work([30, 30]);
  usage.sample();
  work([60, 60], EVERY * 2);
  usage.sample();
  assert.deepEqual(usage.snapshot().cpu, [30, 60]);
});

test('una lectura rara no rompe nada: ni porcentajes imposibles ni divisiones por cero', () => {
  const { usage, cores, work } = fakeSystem();
  usage.sample(); // sin que haya pasado el tiempo
  assert.deepEqual(usage.snapshot().cpu, []);
  work([50, 50]);
  cores[0].times.idle -= EVERY * 1.5; // el tiempo parada, hacia atrás: saldría un 200 %
  usage.sample();
  work([50, 50]);
  cores[0].times.user -= EVERY * 1.25; // y el ocupado: saldría un −33 %
  usage.sample();
  assert.deepEqual(usage.snapshot().cpu, [100, 0]);
});

test('si no se sabe nada de los núcleos, la CPU se queda sin datos y la memoria sigue', () => {
  const { usage, state, cores, work } = fakeSystem();
  work([30, 30]);
  usage.sample();
  const saved = cores.splice(0);
  for (const free of [50, 40]) {
    state.at += EVERY;
    state.free = free;
    usage.sample();
  }
  assert.deepEqual(usage.snapshot(), { cpu: [], memory: [40, 50, 60] });
  // Al volver, la primera lectura no cuenta: compararla con nada daría lo trabajado desde el arranque.
  cores.push(...saved);
  work([70, 70]);
  usage.sample();
  assert.deepEqual(usage.snapshot().cpu, []);
  work([20, 20]);
  usage.sample();
  assert.deepEqual(usage.snapshot().cpu, [20]);
  assert.equal(usage.snapshot().memory.length, 5);
});

test('al volver de una suspensión, aunque sea corta, se empieza de cero y se avisa a la interfaz', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { usage, state, work } = fakeSystem();
  usage.start();
  work([90, 90]);
  t.mock.timers.tick(EVERY);
  assert.deepEqual(usage.snapshot().cpu, [90]);
  work([50, 50], EVERY / 2); // se suspende a mitad de una toma
  t.mock.timers.tick(EVERY / 2);
  usage.restart();
  assert.deepEqual(state.sent.at(-1), ['system:update', { cpu: [], memory: [] }]);
  work([10, 10], EVERY / 2);
  t.mock.timers.tick(EVERY / 2);
  assert.deepEqual(usage.snapshot().cpu, []); // los 20 segundos se cuentan desde que vuelve
  work([10, 10], EVERY / 2);
  t.mock.timers.tick(EVERY / 2);
  assert.deepEqual(usage.snapshot().cpu, [10]);
  const { length } = state.sent;
  usage.stop();
  t.mock.timers.tick(5 * EVERY);
  assert.equal(state.sent.length, length);
});

test('mide cada 20 segundos desde que arranca y para al cerrar', (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1_000_000 });
  const sent = [];
  const cpus = () => [{ times: { user: Date.now(), nice: 0, sys: 0, idle: 3 * Date.now(), irq: 0 } }];
  const usage = new SystemUsage({ send: (_channel, snap) => sent.push(snap.cpu), system: { cpus, totalmem: os.totalmem, freemem: os.freemem } });
  usage.start();
  t.mock.timers.tick(EVERY - 1);
  assert.deepEqual(sent, []);
  t.mock.timers.tick(1);
  t.mock.timers.tick(EVERY);
  assert.deepEqual(sent, [[25], [25, 25]]);
  usage.stop();
  t.mock.timers.tick(10 * EVERY);
  assert.equal(sent.length, 2);
});

test('con el equipo de verdad salen porcentajes con sentido', async () => {
  const usage = new SystemUsage({ send() {} });
  await new Promise((resolve) => { setTimeout(resolve, 300); });
  usage.sample();
  const { cpu, memory } = usage.snapshot();
  assert.equal(cpu.length, 1);
  assert.ok(cpu[0] >= 0 && cpu[0] <= 100, `CPU ${cpu[0]}`);
  assert.ok(memory[0] > 0 && memory[0] <= 100, `memoria ${memory[0]}`);
});

test('la CPU es la media y la memoria, la última toma, con aviso desde el 80 y el 90 %', async () => {
  const { average, numberOf, levelOf, pctText, SLOTS } = await load();
  assert.deepEqual([numberOf.cpu([20, 40, 90]), numberOf.memory([20, 40, 90.4])], [50, 90]);
  assert.deepEqual([numberOf.cpu([]), numberOf.memory([])], [null, null]);
  assert.equal(SLOTS, SAMPLES);
  assert.equal(average([]), null);
  assert.equal(average([18, 41, 72, 33, 22, 18]), 34);
  assert.equal(average([10.4, 10.7]), 11); // se redondea al final, no cada toma
  assert.deepEqual([0, 79, 80, 89, 90, 100].map(levelOf), ['low', 'low', 'mid', 'mid', 'high', 'high']);
  assert.deepEqual([null, 0, 34, 89, 90, 100].map(pctText), ['—', '0 %', '34 %', '89 %', '⚠ 90 %', '⚠ 100 %']);
});

test('la CPU avisa si sigue alta 2 minutos y no por un pico de 1; la memoria, con la primera toma', async () => {
  const { average, numberOf, levelOf } = await load();
  // El aviso tras cada toma, con la subida justo después de la última toma normal.
  const levels = (what, from, to) => Array.from({ length: SAMPLES }, (_, i) => levelOf(numberOf[what]([...Array(SAMPLES - 1 - i).fill(from), ...Array(i + 1).fill(to)])));
  assert.deepEqual(levels('cpu', 10, 100), ['low', 'low', 'low', 'low', 'mid', 'high']); // ámbar a los 100 s y rojo a los 120
  assert.deepEqual(levels('memory', 60, 95), Array(SAMPLES).fill('high'));
  assert.equal(levelOf(average([10, 10, 10, 100, 100, 100])), 'low');
});

test('la última toma va a la derecha y la altura es el porcentaje', async () => {
  const { barBoxes, barsPath } = await load();
  const size = { width: 6, step: 8, height: 10 };
  assert.deepEqual(barBoxes([20, 50, 100], size).map(({ x, y }) => [x, y]), [[24, 8], [32, 5], [40, 0]]);
  assert.deepEqual(barBoxes(Array.from({ length: 8 }, (_, i) => i), size).map((bar) => bar.value), [2, 3, 4, 5, 6, 7]);
  assert.deepEqual(barBoxes([-5, 140], size).map((bar) => bar.tall), [0, 10]); // nunca se sale
  assert.equal(barsPath([], size), '');
  assert.equal(barsPath([0, 25], size), 'M40 10V7.5h6V10z'); // un 0 % no se pinta
  // Con las esquinas redondeadas, una barra más baja que su esquina no se deforma.
  const big = { width: 24, step: 47.8, height: 56, base: 71, radius: 3 };
  assert.equal(barsPath([50], big), 'M239 71V46q0 -3 3 -3h18q3 0 3 3V71z');
  assert.equal(barsPath([1], big), 'M239 71V71q0 -0.56 0.56 -0.56h22.88q0.56 0 0.56 0.56V71z');
});

test('en el detalle llevan número la última y, si es más alta, la mayor (la más reciente)', async () => {
  const { barBoxes, labelled } = await load();
  const marks = (values) => labelled(barBoxes(values, { step: 1, height: 56 })).map((bar) => [bar.x, bar.value]);
  assert.deepEqual(marks([]), []);
  assert.deepEqual(marks([40]), [[5, 40]]);
  assert.deepEqual(marks([72, 20, 72, 30]), [[4, 72], [5, 30]]);
  assert.deepEqual(marks([30, 63, 63]), [[5, 63]]);
  assert.deepEqual(marks([63.4, 10, 63.1]), [[5, 63.1]]); // se leen igual: con una basta
});

test('los textos del detalle, también para quien no lo ve', async () => {
  const { howText, sumText, labelText } = await load();
  assert.equal(sumText('cpu', [18, 72, 30]), 'media 40 % · máxima 72 %');
  assert.equal(sumText('memory', [60, 88.2, 62]), 'ahora 62 % · máxima 88 %');
  assert.equal(sumText('cpu', []), 'todavía sin datos');
  assert.equal(labelText({ cpu: [18, 72, 30], memory: [60, 88.2, 62] }), 'Este equipo en los últimos 2 minutos. CPU: ahora 30 %, media 40 %, máxima 72 %. Memoria: ahora 62 %, media 70 %, máxima 88 %.');
  assert.equal(labelText({ cpu: [], memory: [50] }), 'Este equipo en los últimos 2 minutos. CPU: todavía sin datos. Memoria: ahora 50 %, media 50 %, máxima 50 %.');
  assert.match(howText(0), /primera está a punto de llegar/);
  assert.match(howText(1), /De momento solo hay 1\. En la barra/);
  assert.match(howText(3), /De momento hay 3\. En la barra/);
  assert.equal(howText(6), 'Una toma cada 20 segundos. En la barra, la CPU es la media y la memoria, la última toma.');
});
