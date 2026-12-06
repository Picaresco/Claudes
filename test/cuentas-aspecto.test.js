// El aspecto de las cuentas de Claude en la lista y en la barra (src/renderer/ui/account-look.js):
// la inicial, el color por su sitio y lo que dice el anillo del uso semanal.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'src', 'renderer', 'ui', 'account-look.js')).href);
const when = (ms) => `el día ${ms}`;
const NOW = 1000;

test('la inicial y el color: la principal con el de Claude, y sin correo un «?»', async () => {
  const { initialOf, avatarColor } = await load();
  assert.deepEqual([initialOf('marketing@ejemplo.com'), initialOf('  ñu@ejemplo.com'), initialOf(''), initialOf(null)], ['M', 'Ñ', '?', '?']);
  assert.equal(avatarColor(0), '#E08A68');
  assert.notEqual(avatarColor(1), avatarColor(0));
  assert.equal(avatarColor(6), avatarColor(0), 'con muchas cuentas, los colores se repiten en orden');
  assert.equal(avatarColor(undefined), avatarColor(0));
});

test('el anillo: el uso de la semana, agotada, renovada o sin datos', async () => {
  const { usageOf } = await load();
  const acc = (limits, more = {}) => ({ loggedIn: true, principal: false, limits, ...more });
  assert.deepEqual(usageOf(acc({ seven_day: { pct: 23.4, resetsAt: 5000 } }), when, NOW), { pct: 23, label: 'semana', text: 'Se renueva el día 5000' });
  assert.deepEqual(usageOf(acc({ seven_day: { pct: 104, resetsAt: 5000 } }), when, NOW), { pct: 100, label: 'semana', text: 'Agotada · se renueva el día 5000' });
  assert.deepEqual(usageOf(acc({ seven_day: { pct: 100, resetsAt: 500 } }), when, NOW), { pct: 0, label: 'semana', text: 'Renovada: tiene todo su límite' });
  assert.equal(usageOf(acc({ five_hour: { pct: 40, resetsAt: 5000 } }), when, NOW).label, '5 h', 'sin límite semanal, el de 5 horas');
  assert.equal(usageOf(acc(null), when, NOW).pct, null);
  assert.match(usageOf(acc(null), when, NOW).text, /Sin datos de uso/);
});

test('una tarjeta repetida dice de cuál y que se quite con ×', async () => {
  const { usageOf } = await load();
  const limits = { seven_day: { pct: 5, resetsAt: 5000 } };
  const dup = usageOf({ loggedIn: true, principal: false, repeated: true, twin: 'principal', limits }, when, NOW);
  assert.deepEqual(dup, { pct: 5, label: 'semana', text: 'Repetida: es la misma que la cuenta principal. Quítala con ×' });
  assert.match(usageOf({ loggedIn: true, principal: false, repeated: true, twin: 'cuenta-2', limits }, when, NOW).text, /misma que otra tarjeta/);
});

test('una cuenta sin sesión pide iniciarla; la principal nunca', async () => {
  const { usageOf } = await load();
  assert.deepEqual(usageOf({ loggedIn: false, principal: false, limits: { seven_day: { pct: 5, resetsAt: 5000 } } }, when, NOW), { pct: null, label: '', text: 'No llegó a entrar ninguna cuenta: inicia sesión o quítala con ×' });
  assert.equal(usageOf({ loggedIn: false, principal: false, email: 'a@ejemplo.invalid' }, when, NOW).text, 'Sesión cerrada: vuelve a entrar con esta cuenta');
  assert.equal(usageOf({ loggedIn: false, principal: true, limits: { seven_day: { pct: 5, resetsAt: 5000 } } }, when, NOW).pct, 5);
});
