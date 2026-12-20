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
    sendSpoken({ text: 'hola', paste: (t) => log.push(`pega ${t}`), enter: () => log.push('intro'), stillOk: () => ok, done: (sent, left) => log.push(sent ? 'enviado' : left ? 'queda escrito' : 'sin enviar'), setTimer: c.setTimer });
    ok = okAtEnter;
    c.advance(500);
    return log;
  };
  assert.deepEqual(run(true), ['pega hola', 'intro', 'enviado']);
  assert.deepEqual(run(false), ['pega hola', 'queda escrito']); // el permiso apareció a mitad: se avisa
  const log = [];
  sendSpoken({ text: 'x', paste: () => log.push('pega'), enter: () => log.push('intro'), stillOk: () => false, done: (sent) => log.push(String(sent)), setTimer: c.setTimer });
  c.advance(500);
  assert.deepEqual(log, ['false']); // ya había una pregunta: ni se pega
});

test('con la decisión: si ha terminado, sale enseguida; si va a seguir, se espera; si no es para Claude, se tira', async () => {
  const { GRACE_MS, LONG_MS } = await load();
  const s = await setup();
  s.turns.speechStarted(1);
  s.turns.speechStopped(900); // el detector se da cuenta 900 ms después de la última palabra
  s.turns.heard(1, 'Cambia el botón a verde.');
  const snap = s.turns.snapshot();
  assert.equal(s.turns.decided(snap.version, { done: true, forClaude: true }), true);
  s.advance(GRACE_MS - 10);
  assert.deepEqual(s.sent, []);
  s.advance(20);
  assert.deepEqual(s.sent, ['Cambia el botón a verde.']); // no espera los 4,5 s
  // A medias: se espera más de lo normal.
  s.turns.speechStarted(2);
  s.turns.speechStopped(900);
  s.turns.heard(2, 'Quiero que el botón de');
  s.turns.decided(s.turns.snapshot().version, { done: false, forClaude: true });
  s.advance(LONG_MS - 100);
  assert.equal(s.sent.length, 1);
  s.advance(200);
  assert.deepEqual(s.sent[1], 'Quiero que el botón de');
  // No es para Claude: se tira, y lo que llegue tarde de ese trozo, también.
  s.turns.speechStarted(3);
  s.turns.speechStopped(900);
  s.turns.heard(3, 'Cariño, ¿has visto mis llaves?');
  s.turns.decided(s.turns.snapshot().version, { done: true, forClaude: false });
  s.turns.heard(3, 'otra vez');
  s.advance(20000);
  assert.equal(s.sent.length, 2);
  assert.equal(s.turns.text, '');
});

test('una decisión vieja (ha seguido hablando desde entonces) no vale, y sin decisión manda la regla fija', async () => {
  const s = await setup();
  s.turns.speechStarted(1);
  s.turns.speechStopped(900);
  s.turns.heard(1, 'Pon el título');
  const old = s.turns.snapshot();
  s.turns.speechStarted(2); // sigue hablando
  assert.equal(s.turns.decided(old.version, { done: true, forClaude: true }), false);
  s.turns.speechStopped(900);
  s.turns.heard(2, 'en mayúsculas.');
  assert.equal(s.turns.decided(s.turns.snapshot().version, null), false); // sin decisión
  s.advance(3500);
  assert.deepEqual(s.sent, []);
  s.advance(200); // 4,5 s desde la última palabra (900 + 3 600)
  assert.deepEqual(s.sent, ['Pon el título en mayúsculas.']);
});

test('lo que dice el compañero se lee por frases enteras según llegan', async () => {
  const { createSentences } = await load();
  const s = createSentences();
  assert.deepEqual(s.push('Vale, lo mi'), []);
  assert.deepEqual(s.push('ro. Y otra cosa'), ['Vale, lo miro.']);
  assert.deepEqual(s.push(': ¿quieres '), []);
  assert.deepEqual(s.push('que pruebe? Bien'), ['Y otra cosa: ¿quieres que pruebe?']);
  assert.deepEqual(s.end(), ['Bien']);
  assert.deepEqual(s.end(), []);
});

test('el compañero solo habla si has terminado y es para Claude; sin decisión, habla', async () => {
  const { mayAnswer } = await load();
  assert.equal(mayAnswer({ done: true, forClaude: true }), true);
  assert.equal(mayAnswer({ done: false, forClaude: true }), false); // a medias: sigue escuchando, callado
  assert.equal(mayAnswer({ done: true, forClaude: false }), false); // otra conversación, la tele…
  assert.equal(mayAnswer({ done: 'sí', forClaude: 1 }), false); // solo un sí de verdad
  assert.equal(mayAnswer(null), true); // la decisión no ha llegado: mejor contestar que callar
});

// Dos pantallas de Claude Code 2.1.353, tal cual (las de arriba, recortadas).
const PERMISO = [
  " prueba-voz.txt",
  "╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌",
  "  1 hola",
  "╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌",
  " Do you want to create prueba-voz.txt?",
  " ❯ 1. Yes",
  "   2. Yes, and switch to accept edits (auto-approve file edits and common file commands) for this session (shift+tab)",
  "   3. No",
  " tab to amend · ctrl+x r to report unwanted prompt · esc to cancel"
];
const PREGUNTA = [
  "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "  Ask · Color botón",
  "  ¿De qué color quieres el botón?",
  "  ❯ 1. Rojo",
  "       Botón de color rojo",
  "    2. Verde",
  "       Botón de color verde",
  "    3. Azul",
  "       Botón de color azul",
  "    4. Type something else",
  "  ↑/↓ to navigate · enter to select · esc to cancel"
];

test('de la pantalla se sacan la pregunta y las opciones tal como salen, con su descripción', async () => {
  const { screenChoices, describeChoices } = await load();
  const p = screenChoices(['● Write(prueba-voz.txt)', ...PERMISO]);
  assert.equal(p.question, 'Do you want to create prueba-voz.txt?');
  assert.deepEqual(p.options.map((o) => o.n), [1, 2, 3]);
  assert.equal(p.options[0].text, 'Yes');
  assert.equal(p.options[0].selected, true);
  assert.match(p.options[1].text, /^Yes, and switch to accept edits/);
  assert.equal(p.options[2].text, 'No');
  const q = screenChoices(PREGUNTA);
  assert.equal(q.question, '¿De qué color quieres el botón?');
  assert.equal(q.title, 'Ask · Color botón');
  assert.deepEqual(q.options.map((o) => o.text), ['Rojo (Botón de color rojo)', 'Verde (Botón de color verde)', 'Azul (Botón de color azul)', 'Type something else']);
  assert.equal(describeChoices(q), 'En la pantalla: «Ask · Color botón · ¿De qué color quieres el botón?». Opciones (4): 1) Rojo (Botón de color rojo) [marcada]; 2) Verde (Botón de color verde); 3) Azul (Botón de color azul); 4) Type something else.');
  // El contenido del archivo («  1 hola») no es una opción, y sin opciones a la vista no hay nada.
  assert.equal(screenChoices(['  1 hola', '❯ Crea el archivo']), null);
  assert.equal(screenChoices(['1. Solo una']), null);
  // Con la terminal estrecha, la opción larga sigue en la línea de abajo (sin más sangría): va entera.
  const narrow = screenChoices([' Do you want to create index.html?', ' ❯ 1. Yes', '   2. Yes, and switch to accept edits (auto-approve file', 'edits and common file commands) for this session (shift+tab)', '   3. No', ' tab to amend · esc to cancel']);
  assert.equal(narrow.options.length, 3);
  assert.equal(narrow.options[1].text, 'Yes, and switch to accept edits (auto-approve file edits and common file commands) for this session (shift+tab)');
  // La de la prueba real, con el panel «Actividad» abierto: la opción 2 en dos líneas y «↑ 55 more lines»
  // antes del pie (con eso no se veían las opciones).
  const real = screenChoices([" Do you want to create juego-voz.html?"," ❯ 1. Yes","   2. Yes, and switch to accept edits (auto-approve file edits and common file commands) for this","      session (shift+tab)","   3. No"," ↑ 55 more lines"," tab to amend · ctrl+x r to report unwanted prompt · esc to cancel"]);
  assert.equal(real.question, 'Do you want to create juego-voz.html?');
  assert.deepEqual(real.options.map((o) => o.text), ['Yes', 'Yes, and switch to accept edits (auto-approve file edits and common file commands) for this (session (shift+tab))', 'No']);
  // Una lista numerada de la salida de una orden, sin el pie de Claude Code debajo, no es una pregunta.
  assert.equal(screenChoices(['Pasos:', '1. Instalar', '2. Probar', '3. Publicar', '', '❯ ']), null);
  assert.equal(describeChoices(null), '');
});


test('se reconoce cuándo habla de su pantalla, con tildes y sin confundir otras palabras', async () => {
  const { wantsScreen } = await load();
  for (const yes of ['Mira mi pantalla, que esto sale mal', 'Fíjate aquí, en el botón', 'fijate en esto', '¿Ves lo que sale?', 'Hazme una captura', 'Mira esto.', 'En las pantallas de la app']) assert.equal(wantsScreen(yes), true, yes);
  for (const no of ['Crea una app de tareas', 'Mira, quiero un Tetris', 'capturar errores en el log', 'Cambia el botón a verde', '', 'No mires mi pantalla', 'no hagas una captura', 'No hace falta que veas la pantalla']) assert.equal(wantsScreen(no), false, no);
});

// Dos pantallas de /btw con Claude Code 2.1.353: pensando y con la respuesta.
const BTW_PENSANDO = [
  "❯ Escribe aquí mismo, sin usar ninguna herramienta, un cuento de unas 1500 palabras sobre un coche de carreras.",
  "✽ Fiddle-faddling… (10s · ↓ 1.1k tokens)",
  "▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔",
  "  /btw ¿qué estás haciendo ahora mismo y cuánto te queda?",
  "    ✽ Answering…",
  "  esc to close"
];
const BTW_LISTO = [
  "❯ Escribe aquí mismo, sin usar ninguna herramienta, un cuento de unas 1500 palabras sobre un coche de carreras.",
  "✽ Fiddle-faddling… (16s · ↓ 1.8k tokens)",
  "▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔",
  "  /btw ¿qué estás haciendo ahora mismo y cuánto te queda?",
  "    No estoy haciendo nada en este momento. No tengo ninguna tarea en curso, ni herramientas ejecutándose, ni pasos pendientes en la lista de",
  "    tareas.",
  "    El cuento de unas 1500 palabras sobre un coche de carreras que pediste antes no aparece escrito en esta conversación. Parece que la petición",
  "    quedó como pregunta lateral y no se respondió, así que no puedo darte un avance de ese trabajo.",
  "    No sé cuánto te queda porque no hay un trabajo medible en marcha. El número de \"total_tokens\" que aparece en el contexto es el presupuesto de",
  "    la sesión, no el avance de una tarea.",
  "    ¿Quieres que escriba el cuento ahora, en español, de unas 1500 palabras?",
  "    ★ Insight ─────────────────────────────────────",
  "    Una pregunta lateral se responde en un solo mensaje y sin herramientas. Si pide algo largo, como un cuento, conviene que se responda en el",
  "    hilo principal, porque si no queda sin respuesta, como ha pasado aquí.",
  "    ─────────────────────────────────────────────────",
  "  c to copy · f to fork · esc to close"
];

test('mientras Claude trabaja: el contador de la pantalla y el panel de /btw, pensando y con la respuesta', async () => {
  const { spinnerStatus, btwPanel } = await load();
  assert.equal(spinnerStatus(BTW_PENSANDO), '10s · 1.1k tokens');
  assert.equal(spinnerStatus(['❯ hola', '  ⏸ manual mode on']), '');
  assert.deepEqual(btwPanel(BTW_PENSANDO), { open: true, ready: false, answer: '' });
  const p = btwPanel(BTW_LISTO);
  assert.equal(p.open, true);
  assert.equal(p.ready, true);
  assert.match(p.answer, /^No estoy haciendo nada en este momento\./);
  assert.ok(!/esc to close|\/btw/.test(p.answer));
  assert.deepEqual(btwPanel(['❯ ', '  ⏸ manual mode on · esc to interrupt']), { open: false, ready: false, answer: '' }); // sin panel: no se pulsa Esc
  // Lo de un /btw ya cerrado que siga arriba, sin el pie del panel, tampoco es un panel abierto.
  assert.deepEqual(btwPanel(['  /btw ¿qué haces?', '    Escribo el cuento.', '❯ ', '  ⏸ manual mode on · esc to interrupt']), { open: false, ready: false, answer: '' });
});

test('una pregunta va al vuelo (/btw); una petición, como siempre', async () => {
  const { isAside } = await load();
  for (const q of ['¿Qué plan estás siguiendo?', 'dime el plan que sigue Claude', 'Por qué tarda tanto', 'cómo va', '¿para qué sirve ese archivo?', 'y eso es seguro?']) assert.equal(isAside(q), true, q);
  for (const p of ['Cambia el color a rojo', '¿Puedes cambiar el color?', 'Haz el juego más rápido', 'vale', 'para un momento', '']) assert.equal(isAside(p), false, p);
});

