// El paso a Codex (src/main/codex-gate.js): cuántos procesos suyos hay en marcha y el cerrojo con
// el que se cambia de versión sin que nadie lo esté usando.
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createGate } = require('../src/main/codex-gate');

// Un proceso de mentira: con pid si llegó a arrancar.
const child = (pid = 4321) => Object.assign(new EventEmitter(), { pid });
const tick = () => new Promise((resolve) => setImmediate(resolve));
// Un reloj de mentira: lo programado solo salta cuando se dice.
function clock() {
  const pending = new Set();
  return {
    timers: { set: (fn, ms) => { const t = { fn, ms }; pending.add(t); return t; }, clear: (t) => pending.delete(t) },
    pending,
    pass: () => { for (const t of [...pending]) { pending.delete(t); t.fn(); } },
  };
}

test('cuenta cada proceso de Codex hasta que se cierra del todo', () => {
  const gate = createGate();
  assert.equal(gate.busy(), 0);
  const a = gate.track(child());
  const b = gate.track(child());
  assert.equal(gate.busy(), 2);
  a.emit('exit', 0); // ha salido, pero puede quedar lo que lanzó: aún cuenta
  assert.equal(gate.busy(), 2);
  a.emit('close', 0);
  a.emit('close', 0); // dos veces no descuenta dos
  assert.equal(gate.busy(), 1);
  b.emit('error', new Error('no se pudo parar')); // un error con el proceso vivo no lo da por cerrado
  assert.equal(gate.busy(), 1);
  b.emit('close', 1);
  assert.equal(gate.busy(), 0);
  // El que no llegó a arrancar (sin pid) no se queda contado para siempre.
  const never = gate.track(Object.assign(new EventEmitter(), { pid: undefined }));
  never.emit('error', new Error('ENOENT'));
  assert.equal(gate.busy(), 0);
  assert.equal(gate.track(null), null); // sin proceso, nada
});

test('con Codex en marcha no se cambia; al quedar libre, se avisa', async () => {
  const gate = createGate();
  const running = gate.track(child());
  let ran = false;
  assert.deepEqual(await gate.exclusive(async () => { ran = true; }), { ran: false });
  assert.equal(ran, false);
  const idle = [];
  gate.onIdle(() => idle.push('libre'));
  const forget = gate.onIdle(() => idle.push('olvidado'));
  forget();
  assert.deepEqual(idle, []);
  running.emit('close', 0);
  assert.deepEqual(idle, ['libre']);
  gate.onIdle(() => idle.push('ya')); // sin nadie, al momento
  assert.deepEqual(idle, ['libre', 'ya']);
  assert.deepEqual(await gate.exclusive(async () => 7), { ran: true, result: 7 });
});

test('sin cambio en marcha, Codex se lanza en el acto (sin dar tiempo a que empiece uno)', async () => {
  const gate = createGate();
  const order = [];
  const result = gate.pass((waited) => { order.push(`lanzado tras ${waited}`); return 'proceso'; });
  order.push('después');
  assert.equal(result, 'proceso'); // lo que devuelve lanzar, tal cual: ni una promesa de por medio
  assert.deepEqual(order, ['lanzado tras 0', 'después']);
});

test('mientras se cambia Codex, lo que llega espera; al acabar, pasa y sabe cuánto esperó', async () => {
  const time = { now: 1000 };
  const gate = createGate({ now: () => time.now });
  let finish;
  const change = gate.exclusive(() => new Promise((resolve) => { finish = resolve; }));
  assert.equal(gate.changing(), true);
  assert.deepEqual(await gate.exclusive(async () => 1), { ran: false }); // dos cambios a la vez, no
  const launched = [];
  const waiting = gate.pass((waited) => { launched.push(waited); return 'ok'; });
  await tick();
  assert.deepEqual(launched, []); // sigue esperando
  time.now = 1900;
  finish('hecho');
  assert.deepEqual(await change, { ran: true, result: 'hecho' });
  assert.equal(await waiting, 'ok');
  assert.deepEqual(launched, [900]);
  assert.equal(gate.changing(), false);
});

test('el cerrojo se suelta aunque el cambio falle', async () => {
  const gate = createGate();
  await assert.rejects(gate.exclusive(async () => { throw new Error('npm se ha roto'); }), /npm se ha roto/);
  assert.equal(gate.changing(), false);
  assert.equal(gate.pass(() => 'sigue'), 'sigue');
});

test('quien espera puede cancelar, y nadie espera sin fin', async () => {
  const { timers, pass, pending } = clock();
  const gate = createGate({ timers, maxWait: 5000 });
  let finish;
  const change = gate.exclusive(() => new Promise((resolve) => { finish = resolve; }));
  // Cancelado antes de esperar y mientras espera: no se lanza nada.
  const gone = new AbortController();
  gone.abort();
  assert.equal(await gate.pass(() => 'lanzado', { signal: gone.signal, cancelled: () => 'cancelado' }), 'cancelado');
  const stop = new AbortController();
  const cancelled = gate.pass(() => 'lanzado', { signal: stop.signal, cancelled: () => 'cancelado' });
  stop.abort();
  assert.equal(await cancelled, 'cancelado');
  assert.equal(pending.size, 0); // y no deja su reloj puesto
  // Pasado el máximo no se lanza (Codex sigue a medio cambiar): se contesta que está ocupado, que los
  // avisos de Claude Code tienen su plazo.
  let launched = false;
  const late = gate.pass(() => { launched = true; return 'lanzado'; }, { cancelled: () => 'cancelado', late: () => 'se está actualizando' });
  await tick();
  assert.equal([...pending][0].ms, 5000);
  pass();
  assert.equal(await late, 'se está actualizando');
  assert.equal(launched, false);
  // Quien no dice qué contestar al pasarse, lo mismo que al cancelar.
  const plain = gate.pass(() => { launched = true; return 'lanzado'; }, { cancelled: () => 'cancelado' });
  await tick();
  pass();
  assert.equal(await plain, 'cancelado');
  assert.equal(launched, false);
  assert.equal(gate.changing(), true); // el cambio sigue
  finish();
  await change;
});
