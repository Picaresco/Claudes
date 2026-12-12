// Lo que ClaudHome pide a Codex (src/main/codex.js) va por su servidor compartido (codex-api.js) y,
// si no se puede usar, por el camino de antes (codex exec).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const codex = require('../src/main/codex');

// Un servidor de mentira: apunta lo que se le pide y contesta lo que se le diga.
function fake(answer = {}) {
  const calls = [];
  return {
    calls,
    ask: async (o) => { calls.push(['ask', o]); return { ok: true, message: 'Mi opinión', text: 'Mi opinión', seconds: 1, aborted: false, timedOut: false, blocked: false, partial: false, ...answer }; },
    review: async (o) => { calls.push(['review', o]); return { ok: true, text: 'Resumen.', seconds: 2, aborted: false, timedOut: false, ...answer }; },
    request: async (method, params) => { calls.push(['request', method, params]); return answer.limits === undefined ? { rateLimits: { primary: { usedPercent: 30, windowDurationMins: 10080, resetsAt: 100 } } } : answer.limits; },
    close: () => { calls.push(['close']); },
  };
}
test.afterEach(() => codex.useServer(null));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-via-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('una consulta va por el servidor, con su carpeta real, su modelo y su razonamiento', async () => {
  const s = fake();
  codex.useServer(s);
  const stop = new AbortController();
  const r = await codex.askCodex({ cwd: dir, prompt: '¿Qué opinas?', model: 'gpt-6.3-astra', effort: 'medium', signal: stop.signal, timeout: 5000 });
  assert.equal(r.ok, true);
  assert.equal(r.text, 'Mi opinión');
  const [, o] = s.calls[0];
  assert.deepEqual([o.cwd, o.prompt, o.model, o.effort, o.signal, o.timeout], [fs.realpathSync.native(dir), '¿Qué opinas?', 'gpt-6.3-astra', 'medium', stop.signal, 5000]);
  // Sin respuesta no vale, aunque el turno acabe bien.
  codex.useServer(fake({ message: '', text: '' }));
  assert.equal((await codex.askCodex({ cwd: dir, prompt: 'x', timeout: 5000 })).ok, false);
});

test('la revisión de los cambios también, con lo que encuentre', async () => {
  const s = fake();
  codex.useServer(s);
  const r = await codex.reviewChanges({ cwd: dir, model: 'gpt-6.3-astra', effort: 'medium', timeout: 5000 });
  assert.equal(r.text, 'Resumen.');
  assert.deepEqual(s.calls[0][1].model, 'gpt-6.3-astra');
});

test('los límites de uso, también', async () => {
  const s = fake();
  codex.useServer(s);
  const limits = await codex.readLimits();
  assert.equal(limits.pct, 30);
  assert.equal(s.calls[0][1], 'account/rateLimits/read');
});

test('si el servidor no se puede usar, se va por el camino de antes', async () => {
  const s = fake({ unavailable: true });
  codex.useServer(s);
  const before = process.env.PATH;
  process.env.PATH = ''; // sin Codex en el PATH, el camino de antes contesta que no está
  try {
    const r = await codex.askCodex({ cwd: dir, prompt: 'x', timeout: 5000 });
    assert.equal(s.calls.length, 1);
    assert.equal(r.ok, false);
    assert.match(r.log, /no está instalado/);
  } finally { process.env.PATH = before; }
});

test('al cerrar la app se cierra también el servidor', () => {
  const s = fake();
  codex.useServer(s);
  codex.stopReviews();
  assert.deepEqual(s.calls, [['close']]);
});
