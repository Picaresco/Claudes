// Las animaciones que no paran avanzan a saltos (src/renderer/ui/slow-motion.js): cuáles, cómo se
// cogen y se sueltan, y que la hoja de estilos y la app están de acuerdo con la lista.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'src', 'renderer', 'ui', 'slow-motion.js')).href);
const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'styles.css'), 'utf8');

// Una animación de mentira, como las de document.getAnimations().
function fake(animationName, { playState = 'running', currentTime = 0 } = {}) {
  const a = { animationName, playState, currentTime, calls: [] };
  a.pause = () => { a.calls.push('pause'); a.playState = 'paused'; };
  a.play = () => { a.calls.push('play'); a.playState = 'running'; };
  return a;
}

test('una animación continua de la lista se pausa y avanza con el reloj, desde donde iba', async () => {
  const { createSlowMotion } = await load();
  const spin = fake('spin', { currentTime: 300 });
  let clock = 10000;
  const motion = createSlowMotion({ animations: () => [spin], now: () => clock });
  assert.equal(motion.tick(), 1);
  assert.deepEqual([spin.playState, spin.currentTime, spin.calls], ['paused', 300, ['pause']]);
  clock += 125;
  motion.tick();
  assert.equal(spin.currentTime, 425);
  clock += 1000;
  motion.tick();
  assert.equal(spin.currentTime, 1425);
  assert.deepEqual(spin.calls, ['pause'], 'solo se pausa una vez');
});

test('las cortas y las de las ventanas que se abren un rato no se tocan', async () => {
  const { createSlowMotion, isSlow } = await load();
  const others = [fake('wf-run'), fake('acct-pulse'), fake('sp-turn'), fake(undefined), fake('tab-rise')];
  const motion = createSlowMotion({ animations: () => others, now: () => 5000 });
  assert.equal(motion.tick(), 0);
  for (const a of others) assert.deepEqual([a.playState, a.currentTime, a.calls], ['running', 0, []]);
  // El cursor del terminal (xterm le pone un número) sí.
  assert.deepEqual(['blink_block_1', 'blink_underline_3', 'spin', 'sp-zap', 'bg-orbit'].map(isSlow), [true, true, true, true, true]);
  assert.deepEqual(['wf-spin', 'blink', '', null, 'spinner'].map(isSlow), [false, false, false, false, false]);
});

test('con la ventana oculta no se hace nada, y al volver siguen donde se quedaron', async () => {
  const { createSlowMotion } = await load();
  const dot = fake('dot-attn');
  let clock = 1000;
  let hidden = false;
  const motion = createSlowMotion({ animations: () => [dot], now: () => clock, hidden: () => hidden });
  motion.tick();
  hidden = true;
  clock += 60000;
  assert.equal(motion.tick(), 0);
  assert.equal(dot.currentTime, 0);
  hidden = false;
  motion.tick();
  assert.equal(dot.currentTime, 60000, 'retoma según el reloj: no se queda atrás');
});

test('cada animación nueva empieza por su principio: el cursor se ve nada más escribir', async () => {
  const { createSlowMotion } = await load();
  let clock = 50000;
  const first = fake('blink_block_1');
  let live = [first];
  const motion = createSlowMotion({ animations: () => live, now: () => clock });
  motion.tick();
  clock += 750; // el cursor va por su mitad apagada…
  motion.tick();
  assert.equal(first.currentTime, 750);
  const second = fake('blink_block_1', { currentTime: 40 }); // …y con una tecla xterm lo vuelve a empezar
  live = [second];
  clock += 60;
  motion.tick();
  assert.equal(second.currentTime, 40, 'sigue desde su principio, no desde el reloj general');
  clock += 125;
  motion.tick();
  assert.equal(second.currentTime, 165);
});

test('mientras SuperPowers se enciende, lo suyo va fluido y después se vuelve a coger', async () => {
  const { createSlowMotion } = await load();
  const zap = fake('sp-zap');
  let clock = 2000;
  let igniting = false;
  const motion = createSlowMotion({ animations: () => [zap], now: () => clock, exempt: () => igniting });
  motion.tick();
  assert.equal(zap.playState, 'paused');
  igniting = true;
  clock += 125;
  assert.equal(motion.tick(), 0);
  assert.deepEqual([zap.playState, zap.calls], ['running', ['pause', 'play']]);
  motion.tick();
  assert.deepEqual(zap.calls, ['pause', 'play'], 'suelta una vez, no en cada salto');
  igniting = false;
  zap.currentTime = 900; // ha seguido sola
  clock += 500;
  assert.equal(motion.tick(), 1);
  assert.deepEqual([zap.playState, zap.currentTime], ['paused', 900]);
});

test('una animación pausada por otro, sin empezar o terminada no se coge', async () => {
  const { createSlowMotion } = await load();
  const list = [fake('spin', { playState: 'paused' }), fake('spin', { playState: 'idle' }), fake('spin', { playState: 'finished' })];
  const motion = createSlowMotion({ animations: () => list, now: () => 3000 });
  assert.equal(motion.tick(), 0);
  for (const a of list) assert.deepEqual(a.calls, []);
});

test('la lista coincide con la hoja de estilos: las que pueden estar horas a la vista van a saltos', async () => {
  const { isSlow } = await load();
  const infinite = new Set();
  for (const m of css.matchAll(/animation:\s*([^;}]+)[;}]/g)) {
    for (const part of m[1].split(',')) if (/\binfinite\b/.test(part)) infinite.add(part.trim().split(/\s+/)[0]);
  }
  const slow = [...infinite].filter(isSlow).sort();
  // Las que pueden estar horas a la vista, todas a saltos.
  for (const name of ['spin', 'dot-attn', 'sp-zap', 'sp-spin', 'sp-ember-glow', 'sp-rise', 'bg-orbit', 'bg-col-a', 'bg-col-b', 'bg-beat', 'cx-beat', 'cx-glow', 'act-pulse', 'plan-spin', 'opt-spin']) {
    assert.ok(slow.includes(name), `${name} tendría que ir a saltos y estar en styles.css como continua`);
    assert.match(css, new RegExp(`@keyframes ${name}\\b`), `falta @keyframes ${name}`);
  }
  // La rueda da la vuelta en 1 s: 8 saltos iguales de 45°.
  assert.match(css, /\.spin \{ animation: spin 1s linear infinite; \}/);
  // Y la app lo pone en marcha al arrancar.
  const renderer = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'renderer.js'), 'utf8');
  assert.match(renderer, /startSlowMotion\(\);/);
});

test('los brillos lentos avanzan 4 veces por segundo, y el cursor solo al encenderse o apagarse', async () => {
  const { createSlowMotion, STEP_MS } = await load();
  const writes = (a) => { let n = 0; let value = a.currentTime; Object.defineProperty(a, 'currentTime', { get: () => value, set: (v) => { value = v; n += 1; } }); return () => n; };
  const zap = fake('sp-zap');
  const spin = fake('spin');
  const cursor = fake('blink_block_1', { currentTime: 40 });
  cursor.effect = { getComputedTiming: () => ({ duration: 1000 }) };
  const count = { zap: writes(zap), spin: writes(spin), cursor: writes(cursor) };
  let clock = 7000;
  const motion = createSlowMotion({ animations: () => [zap, spin, cursor], now: () => clock });
  for (let i = 0; i <= 16; i += 1) { motion.tick(); clock += STEP_MS; } // 2 segundos
  assert.equal(count.spin(), 17, 'la rueda, en cada salto');
  assert.equal(count.zap(), 9, 'el brillo, uno de cada dos');
  assert.equal(count.cursor(), 5, 'el cursor: 40, 540, 1040, 1540 y 2040 ms');
  assert.deepEqual([spin.currentTime, zap.currentTime, cursor.currentTime], [2000, 2000, 2040]);
});
