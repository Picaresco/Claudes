// Conversación por voz: cómo se junta lo que dice el usuario y cuándo le llega a Claude
// (src/renderer/ui/voice-turns.js), con un reloj de mentira.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'src', 'renderer', 'ui', 'voice-turns.js')).href);

// Un reloj que solo avanza cuando la prueba lo dice.
function clock() {
  let now = 0;
  let next = 1;
  const timers = new Map();
  const setTimer = (fn, ms) => { const id = next++; timers.set(id, { at: now + ms, fn }); return id; };
  const clearTimer = (id) => { timers.delete(id); };
  const advance = (ms) => {
    const end = now + ms;
    for (;;) {
      const due = [...timers.entries()].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      now = due[1].at;
      due[1].fn();
    }
    now = end;
  };
  return { setTimer, clearTimer, advance };
}

async function setup({ canSend = () => true } = {}) {
  const { createTurns, QUIET_MS } = await load();
  const c = clock();
  const sent = [];
  const turns = createTurns({ deliver: (t) => sent.push(t), canSend, setTimer: c.setTimer, clearTimer: c.clearTimer });
  return { turns, sent, advance: c.advance, QUIET_MS };
}

test('tras unos 4,5 s de silencio, lo dicho le llega a Claude de una vez', async () => {
  const s = await setup();
  assert.equal(s.QUIET_MS, 4500);
  s.turns.speechStarted();
  s.turns.speechStopped();
  s.turns.heard(null, 'Quiero que el botón de enviar');
  s.advance(4000);
  assert.deepEqual(s.sent, []); // aún es una pausa corta
  s.turns.speechStarted(); // sigue hablando: se suma al mismo mensaje
  s.advance(3000);
  s.turns.speechStopped();
  s.turns.heard(null, 'sea verde.');
  s.advance(4400);
  assert.deepEqual(s.sent, []);
  s.advance(200);
  assert.deepEqual(s.sent, ['Quiero que el botón de enviar sea verde.']);
  s.advance(20000);
  assert.equal(s.sent.length, 1); // nada se repite
});

test('si la transcripción llega tarde, se espera a ella antes de enviar', async () => {
  const s = await setup();
  s.turns.speechStarted();
  s.turns.speechStopped();
  s.advance(4600); // el silencio ya ha pasado, pero falta el texto
  assert.deepEqual(s.sent, []);
  s.turns.heard(null, 'Pasa las pruebas.');
  s.advance(800);
  assert.deepEqual(s.sent, ['Pasa las pruebas.']);
});

test('con una pregunta de Claude en pantalla no se escribe nada: se espera a que la contestes', async () => {
  let blocked = true;
  const s = await setup({ canSend: () => !blocked });
  s.turns.speechStarted();
  s.turns.speechStopped();
  s.turns.heard(null, 'Y después sube los cambios.');
  s.advance(10000);
  assert.deepEqual(s.sent, []);
  assert.equal(s.turns.text, 'Y después sube los cambios.');
  blocked = false;
  s.advance(2100);
  assert.deepEqual(s.sent, ['Y después sube los cambios.']);
});

test('lo dicho siempre es un mensaje: sin saltos ni caracteres de control, y nunca una orden de Claude Code', async () => {
  const { cleanSpoken } = await load();
  assert.equal(cleanSpoken('  hola\r\n\tmundo\u0007 '), 'hola mundo');
  assert.equal(cleanSpoken('/clear todo'), 'clear todo');
  assert.equal(cleanSpoken('! rm -rf'), 'rm -rf');
  assert.equal(cleanSpoken('# recuerda esto'), 'recuerda esto');
  assert.equal(cleanSpoken('x'.repeat(9000)).length, 4000);
  const s = await setup();
  s.turns.speechStarted();
  s.turns.speechStopped();
  s.turns.heard(null, '/compact\n');
  s.advance(5000);
  assert.deepEqual(s.sent, ['compact']);
});

test('cada trozo va en el orden en que se dijo, aunque su transcripción llegue antes que la del anterior', async () => {
  const s = await setup();
  s.turns.speechStarted('a');
  s.turns.speechStopped();
  s.turns.speechStarted('b');
  s.turns.speechStopped();
  s.turns.heard('b', 'no, mejor azul.');
  s.turns.heard('a', 'Ponlo verde,');
  s.advance(5000);
  assert.deepEqual(s.sent, ['Ponlo verde, no, mejor azul.']);
  // Un trozo que se descarta (el eco del compañero) no deja hueco ni hace esperar.
  s.turns.speechStarted('c');
  s.turns.speechStopped();
  s.turns.heard('c', '');
  s.advance(12000);
  assert.equal(s.sent.length, 1);
});

test('silencio sin palabras no envía nada, y colgar descarta lo que no ha salido', async () => {
  const s = await setup();
  s.turns.speechStarted();
  s.turns.speechStopped();
  s.turns.heard(null, '   ');
  s.advance(12000);
  assert.deepEqual(s.sent, []);
  s.turns.speechStarted();
  s.turns.speechStopped();
  s.turns.heard(null, 'Esto no llega');
  s.turns.reset();
  s.advance(12000);
  assert.deepEqual(s.sent, []);
  assert.equal(s.turns.text, '');
});

test('lo que acaba de decir el compañero y vuelve por el micrófono no se toma por algo del usuario', async () => {
  const { isEcho } = await load();
  const recent = ['Claude ya ha terminado: ha cambiado el color del botón y las pruebas pasan.'];
  assert.equal(isEcho('ha cambiado el color del botón y las pruebas pasan', recent), true);
  assert.equal(isEcho('Ha cambiado el color del botón, ¡y las pruebas pasan!', recent), true); // con otra puntuación
  assert.equal(isEcho('Vale, ahora sube los cambios a GitHub', recent), false);
  assert.equal(isEcho('el botón', recent), true);
  assert.equal(isEcho('sí', recent), false); // una palabra suelta del usuario no se pierde
  assert.equal(isEcho('ha cambiado el color', []), false); // si no ha hablado, nada es eco
  assert.equal(isEcho('', recent), false);
});

test('si Claude saca un permiso entre pegar lo dicho e Intro, ese Intro no se pulsa', async () => {
  const { sendSpoken } = await load();
  const c = clock();
  const run = (okAtEnter) => {
    const log = [];
    let ok = true;
    sendSpoken({ text: 'hola', paste: (t) => log.push(`pega ${t}`), enter: () => log.push('intro'), stillOk: () => ok, done: (sent) => log.push(sent ? 'enviado' : 'sin enviar'), setTimer: c.setTimer });
    ok = okAtEnter;
    c.advance(500);
    return log;
  };
  assert.deepEqual(run(true), ['pega hola', 'intro', 'enviado']);
  assert.deepEqual(run(false), ['pega hola', 'sin enviar']); // el permiso apareció a mitad
  const log = [];
  sendSpoken({ text: 'x', paste: () => log.push('pega'), enter: () => log.push('intro'), stillOk: () => false, done: (sent) => log.push(String(sent)), setTimer: c.setTimer });
  c.advance(500);
  assert.deepEqual(log, ['false']); // ya había una pregunta: ni se pega
});

test('lo gastado en la llamada se suma de cada respuesta, sin contar dos veces lo que OpenAI cobra más barato', async () => {
  const { addUsage, usageCost } = await load();
  const usage = { input_token_details: { audio_tokens: 1000, text_tokens: 500, cached_tokens_details: { audio_tokens: 400, text_tokens: 100 } }, output_token_details: { audio_tokens: 2000, text_tokens: 50 } };
  const total = addUsage(addUsage(null, usage), usage);
  assert.deepEqual(total, { audioIn: 1200, audioCached: 800, audioOut: 4000, textIn: 800, textCached: 200, textOut: 100 });
  assert.equal(usageCost(total).toFixed(6), ((1200 * 32 + 800 * 0.4 + 4000 * 64 + 800 * 4 + 200 * 0.4 + 100 * 24) / 1e6).toFixed(6));
  assert.deepEqual(addUsage(total, null), total); // una respuesta sin uso no cambia nada
  assert.equal(usageCost(null), 0);
});
