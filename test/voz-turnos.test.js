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

test('si lo pegado no se ve en la sesión (se lo ha quedado un panel), no se pulsa Intro; si tarda en verse, se espera', async () => {
  const { sendSpoken, pastedVisible } = await load();
  const c = clock();
  const run = (seenAfter) => {
    const log = [];
    let checks = 0;
    sendSpoken({ text: 'hola', paste: () => log.push('pega'), enter: () => log.push('intro'), stillOk: () => true, landed: () => { checks += 1; return checks > seenAfter; }, done: (sent, left, why) => log.push(sent ? 'enviado' : why || 'sin enviar'), setTimer: c.setTimer });
    c.advance(5000);
    return log;
  };
  assert.deepEqual(run(0), ['pega', 'intro', 'enviado']);
  assert.deepEqual(run(2), ['pega', 'intro', 'enviado']); // tardó un poco en pintarse
  assert.deepEqual(run(99), ['pega', 'unseen']); // no aparece: ni Intro
  // Lo que se mira en la pantalla: el principio de lo dicho (aunque la terminal lo parta), o lo largo pegado.
  assert.equal(pastedVisible(['❯ Cambia el botón de enviar', ' a verde'], 'Cambia el botón de enviar a verde'), true);
  assert.equal(pastedVisible(['❯ [Image #1] Cambia el botón de', 'enviar a verde'], 'Cambia el botón de enviar a verde'), true);
  assert.equal(pastedVisible(['❯ [Pasted text #1 +3 lines]'], 'Un texto muy largo dictado'), true);
  assert.equal(pastedVisible(['  /btw di solo hola', '    Hola.', '  esc to close'], 'Cambia el botón de enviar a verde'), false);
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
  // Los trozos de un mismo turno comparten su número (así se sabe si sigue hablando: MORE_NOTE), y el
  // siguiente, aunque repita y amplíe lo de antes, ya es otro.
  assert.equal(old.turn, s.turns.snapshot().turn - 1);
  s.turns.speechStarted(3);
  s.turns.speechStopped(900);
  s.turns.heard(3, 'Pon el título en mayúsculas y en rojo.');
  const next = s.turns.snapshot();
  assert.notEqual(next.turn, old.turn);
  s.turns.speechStarted(4);
  s.turns.heard(4, '¿Me oyes?');
  assert.equal(s.turns.snapshot().turn, next.turn);
  // Lo que se descarta (no era para Claude) también cierra el turno.
  s.turns.decided(s.turns.snapshot().version, null);
  s.turns.speechStopped(900);
  s.turns.decided(s.turns.snapshot().version, { done: true, forClaude: false });
  assert.notEqual(s.turns.snapshot().turn, next.turn);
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
  const thinking = btwPanel(BTW_PENSANDO);
  assert.deepEqual([thinking.open, thinking.kind, thinking.ready, thinking.answer], [true, 'line', false, '']);
  const p = btwPanel(BTW_LISTO);
  assert.equal(p.open, true);
  assert.equal(p.kind, 'line');
  assert.equal(p.ready, true);
  assert.equal(p.more, false);
  assert.match(p.answer, /^No estoy haciendo nada en este momento\./);
  assert.ok(!/esc to close|\/btw/.test(p.answer));
  assert.equal(btwPanel(['❯ ', '  ⏸ manual mode on · esc to interrupt']).open, false); // sin panel: no se pulsa Esc
  // Lo de un /btw ya cerrado que siga arriba, sin el pie del panel, tampoco es un panel abierto.
  assert.equal(btwPanel(['  /btw ¿qué haces?', '    Escribo el cuento.', '❯ ', '  ⏸ manual mode on · esc to interrupt']).open, false);
});



// ── El panel de /btw en recuadro y las respuestas que no caben (Claude Code 2.1.353) ──
// Recuadro a la derecha (cuenta 2, 2.1.353, 2026-12-20): pensando.
const BOX_PENSANDO = [
  "                                                                                  │                                                               ✕",
  " ▐▛███▛█   Claude Code v2.1.353                                                   │",
  "▝▜██████▀  Haiku 5.5 with medium effort · Claude Ultra                            │ ❯ Explícame con detalle, en unos diez párrafos, qué vas a",
  " ▝▝   ▝▝   ~\\proyecto                                                             │   contar en el cuento y por qué.",
  "                                                                                  │",
  "  Updated: 50 features, 263 fixes, 99 other changes                               │ ✢ Answering…",
  "  /changelog for details                                                          │",
  "                                                                                  │",
  "▎ Talk with Claude out loud · /voice call                                         │",
  "                                                                                  │",
  "❯ Escribe aquí mismo, sin usar ninguna herramienta, un cuento de unas 4000        │",
  "  palabras sobre un faro.                                                         │",
  "                                                                                  │",
  "                                                                                  │",
  "                                                                                  │",
  "                                                                                  │",
  "                                                                                  │",
  "                                                                                  │",
  "                                                                                  │",
  "                                                                                  │",
  "                                                                                  │",
  "                                                                                  │",
  "                                                                                  │",
  "                                                                                  │─────────────────────────────────────────────────────────────────",
  "                                                                                  │ ❯ Ask a side question ⏎",
  "                                                                                  │─────────────────────────────────────────────────────────────────",
  "✢ Crystallizing… (21s · ↓ 2.5k tokens)                                            │   esc to stop · ctrl+x x to close",
  "                                                                                  │",
  "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "❯",
  "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "",
  "  ⏸ manual mode on"
];
// El mismo, con la respuesta y más abajo («↓ 87 more»), el cursor en su casilla.
const BOX_LISTO = [
  "                                                                                  │                                                               ✕",
  " ▐▛███▛█   Claude Code v2.1.353                                                   │ ❯ Explícame con detalle, en unos diez párrafos, qué vas a",
  "▝▜██████▀  Haiku 5.5 with medium effort · Claude Ultra                            │   contar en el cuento y por qué.",
  " ▝▝   ▝▝   ~\\proyecto                                                             │",
  "                                                                                  │ ● Voy a explicar el plan del cuento, pero no lo he escrito",
  "▎ Talk with Claude out loud · /voice call                                         │   aquí: tu pregunta pide la explicación, no el texto. Si",
  "                                                                                  │   quieres el relato completo, puedo escribirlo en la",
  "❯ Escribe aquí mismo, sin usar ninguna herramienta, un cuento de unas 4000        │   conversación principal.",
  "  palabras sobre un faro.                                                         │",
  "                                                                                  │   El cuento se llama «La luz que no se apaga» y transcurre en",
  "                                                                                  │   un faro sobre un islote rocoso de la costa gallega, en una",
  "                                                                                  │   noche de niebla de noviembre. Su protagonista es Marcos",
  "                                                                                  │   Ibáñez, fareo desde hace treinta y un años, el último que",
  "                                                                                  │   vive en la isla antes de que el faro pase a funcionar de",
  "                                                                                  │   forma automática.",
  "                                                                                  │",
  "                                                                                  │   La historia empieza con una carta del Ministerio que",
  "                                                                                  │   anuncia la automatización. Marcos la lee dos veces en la",
  "                                                                                  │   cocina y después sube a la linterna, como cada noche, a",
  "                                                                                  │   revisar el mecanismo de relojería que hace girar la lente.",
  "                                                                                  │   Esa rutina cotidiana es el punto de partida: quiero que el",
  "                                                                                  │   lector vea primero el trabajo minucioso, casi ceremonial,",
  "                                                                                  │ ↑ 1 more · ↓ 87 more",
  "                                                                                  │─────────────────────────────────────────────────────────────────",
  "                                                                                  │ ❯ Ask a side question ⏎",
  "                                                                                  │─────────────────────────────────────────────────────────────────",
  "✽ Cogitating… (26s · ↓ 3.3k tokens)                                               │   esc to go back · ctrl+x c/f/s to copy/fork/send",
  "                                                                                  │",
  "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "❯",
  "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "",
  "  ⏸ manual mode on"
];
// Tras Av Pág: ya no se ve ni la pregunta ni el «●».
const BOX_BAJADO = [
  "                                                                                  │                                                               ✕",
  " ▐▛███▛█   Claude Code v2.1.353                                                   │   antes de que se le quite sentido.",
  "▝▜██████▀  Haiku 5.5 with medium effort · Claude Ultra                            │",
  " ▝▝   ▝▝   ~\\proyecto                                                             │   La estructura va en tres movimientos que se alternan. El",
  "                                                                                  │   presente ocurre durante una sola noche, desde el crepúsculo",
  "▎ Talk with Claude out loud · /voice call                                         │   hasta el amanecer. Los recuerdos aparecen en fragmentos",
  "                                                                                  │   breves, y el más importante es el de un temporal de 1989 en",
  "❯ Escribe aquí mismo, sin usar ninguna herramienta, un cuento de unas 4000        │   el que Marcos mantuvo encendida la luz durante cuarenta",
  "  palabras sobre un faro.                                                         │   horas porque el motor del generador de reserva había",
  "                                                                                  │   fallado. Ese episodio le da a la historia su peso moral: la",
  "                                                                                  │   luz importaba entonces porque había barcos en la",
  "                                                                                  │   oscuridad.",
  "                                                                                  │",
  "                                                                                  │   El otro personaje relevante es Lucía, la hija de Marcos,",
  "                                                                                  │   que vive en Vigo y lo llama cada domingo. No aparece en",
  "                                                                                  │   escena más que por teléfono, y decidí así porque quiero que",
  "                                                                                  │   la tensión entre el deber y la familia se sienta a",
  "                                                                                  │   distancia, en las pausas de la conversación y en lo que",
  "                                                                                  │   Marcos no dice. Hay también un ayudante joven, Tomás, que",
  "                                                                                  │   ha venido a sustituirlo durante el traspaso y que",
  "                                                                                  │   representa el futuro sin ser un villano: es competente y",
  "                                                                                  │   amable, y su mundo funciona con sensores y paneles.",
  "                                                                                  │ ↑ 22 more · ↓ 66 more",
  "                                                                                  │─────────────────────────────────────────────────────────────────",
  "                                                                                  │ ❯ Ask a side question ⏎",
  "                                                                                  │─────────────────────────────────────────────────────────────────",
  "· Cogitating… (27s · ↓ 3.4k tokens)                                               │   esc to go back · ctrl+x c/f/s to copy/fork/send",
  "                                                                                  │",
  "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "❯",
  "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "",
  "  ⏸ manual mode on"
];
// Tras Esc: el recuadro sigue, pero el cursor ha vuelto a Claude.
const BOX_FUERA = [
  "                                                                                  │                                                               ✕",
  " ▐▛███▛█   Claude Code v2.1.353                                                   │   lector entienda que el faro es un oficio y también una",
  "▝▜██████▀  Haiku 5.5 with medium effort · Claude Ultra                            │   forma de vivir, así que los detalles técnicos (el mecanismo",
  " ▝▝   ▝▝   ~\\proyecto                                                             │   de relojería, el recambio de la mecha, el tañido de la",
  "                                                                                  │   campana de niebla) tienen que estar integrados en su vida",
  "  Updated: 50 features, 263 fixes, 99 other changes                               │   diaria.",
  "  /changelog for details                                                          │",
  "                                                                                  │   En la segunda sección llega la carta del Ministerio. Elías",
  "▎ Talk with Claude out loud · /voice call                                         │   la lee dos veces y la guarda en el cajón de la mesa, sin",
  "                                                                                  │   contárselo a nadie. Me interesa esta negación silenciosa",
  "❯ Escribe aquí mismo, sin usar ninguna herramienta, un cuento de unas 4000        │   porque hace que el lector sospeche antes que el personaje",
  "  palabras sobre un faro.                                                         │   lo admita.",
  "                                                                                  │",
  "                                                                                  │   La tercera sección será la visita de Marta, su hija, que",
  "                                                                                  │   viene a pasar unos días y trae una propuesta: quedarse en",
  "                                                                                  │   tierra, venderse la casa y volver a la ciudad con él. Marta",
  "                                                                                  │   no es una villana. Quiero que tenga razón en muchas cosas,",
  "                                                                                  │   para que el conflicto entre los dos no tenga un bando",
  "                                                                                  │   claro.",
  "                                                                                  │",
  "                                                                                  │   En la cuarta sección llega la tormenta, y con ella el",
  "                                                                                  │   momento central: una luz que parece de un barco pequeño que",
  "                                                                                  │ ↑ 22 more · ↓ 43 more",
  "                                                                                  │─────────────────────────────────────────────────────────────────",
  "                                                                                  │ ❯ Ask a side question",
  "                                                                                  │─────────────────────────────────────────────────────────────────",
  "✢ Crystallizing… (41s · ↓ 4.6k tokens)                                            │   ctrl+x tab to type here · /btw to hide",
  "                                                                                  │",
  "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "❯",
  "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "",
  "  ⏸ manual mode on · esc to interrupt"
];
// En línea (cuenta principal, 2.1.353), con la respuesta y más abajo (la flecha al final).
const LINEA_MAS = [
  "  /btw Explícame con detalle, en unos diez párrafos, qué vas a contar en el cuento y por qué.",
  "",
  "    Todavía no he escrito el cuento: en esta respuesta solo describo el plan. Lo que quiero contar es la última noche de un farero en un islote de",
  "    la costa cantábrica, el día antes de que la automatización apague para siempre la lámpara que él ha cuidado durante cuarenta años.",
  "",
  "    Elijo ese momento porque concentra la historia en una sola noche. El cuento puede avanzar a ritmo lento, con el tiempo dentro de la torre: las",
  "    escaleras, el reloj de cuerda, el cristal de la lente que hay que limpiar, el aceite que ya no hace falta.",
  "",
  "    El protagonista se llama Anselmo Ruiz, tiene sesenta y tantos años y vive solo desde que su mujer murió hace tres inviernos. Su hija, Marta,",
  "    vino el verano pasado con la idea de llevárselo a tierra, pero él no ha querido hablar del asunto. Prefiero que el conflicto sea íntimo y",
  "    concreto y no una tragedia grande, porque así la emoción sale de los pequeños gestos.",
  "",
  "    El faro funciona como metáfora sin que el cuento lo subraye. Durante décadas ha emitido una señal que casi nadie agradece: los barcos pasan,",
  "    la gente duerme en tierra y nadie piensa en quien mantiene la luz encendida. Esa invisibilidad es lo que quiero que el lector sienta, y",
  "    prefiero mostrarla con hechos (un pescador que saluda desde lejos, una carta sin firma) que con reflexiones explícitas.",
  "",
  "    La estructura será lineal y dividida en secciones cortas, una por cada hora importante de la noche: el encendido al atardecer, la visita del",
  "    relevo técnico que trae el nuevo sistema, la cena, el recuerdo de la mujer, la tormenta que llega hacia medianoche y la guardia final al",
  "    amanecer. Cada sección tendrá una tarea concreta que da ritmo al texto y sostiene la tensión sin necesidad de giros.",
  "",
  "    El tono será sobrio, en primera persona cercana o en tercera muy pegada al protagonista; todavía no he decidido cuál. Usaré frases largas para ↓",
  "",
  "  ↑/↓ to scroll · c to copy · f to fork · esc to close"
];
// El mismo, bajado hasta el final.
const LINEA_FIN = [
  "  /btw Explícame con detalle, en unos diez párrafos, qué vas a contar en el cuento y por qué.",
  "",
  "    La estructura será lineal y dividida en secciones cortas, una por cada hora importante de la noche: el encendido al atardecer, la visita del   ↑",
  "    relevo técnico que trae el nuevo sistema, la cena, el recuerdo de la mujer, la tormenta que llega hacia medianoche y la guardia final al",
  "    amanecer. Cada sección tendrá una tarea concreta que da ritmo al texto y sostiene la tensión sin necesidad de giros.",
  "",
  "    El tono será sobrio, en primera persona cercana o en tercera muy pegada al protagonista; todavía no he decidido cuál. Usaré frases largas para",
  "    los momentos de rutina y frases cortas para los de emoción, de modo que el ritmo del texto refleje el del propio faro.",
  "",
  "    Quiero evitar los clichés habituales del género: no habrá un naufragio heroico ni una revelación sobre el pasado del protagonista. Tampoco",
  "    habrá un final de reconciliación obligada con la hija. Lo que sí habrá es una decisión pequeña y cargada de sentido, como dejar la lámpara",
  "    encendida una última vez antes de que el relevo la apague.",
  "",
  "    El cierre será una imagen: el haz girando sobre el mar al amanecer, la lente vacía después, y una llamada de Marta que él deja sonar mientras",
  "    mira el agua. Es un final abierto pero no ambiguo, porque el lector sabrá qué ha decidido Anselmo aunque no lo diga.",
  "",
  "    Por eso el cuento tiene unas 4000 palabras: es lo que hace falta para que la rutina pese lo suficiente y el final se gane sin prisas. Un",
  "    relato más corto obligaría a resumir la vida del farero, y uno más largo se alargaría sin aportar nada.",
  "",
  "    Si quieres, lo escribo en la conversación principal, donde puedo ajustar el punto de vista, el nombre del faro o la longitud antes de darlo",
  "    por bueno.",
  "",
  "  ↑/↓ to scroll · c to copy · f to fork · esc to close"
];
// El recuadro debajo, con la terminal estrecha, como salió en la prueba del usuario (2026-12-20, cuenta 2):
// copiado de su captura, con el borde a los dos lados.
const BOX_ESTRECHO = [
  "+ Deciphering… (2m 3s · ↓ 11.3k tokens · deep in thought with xhigh effort)",
  "  └ Next: Escribir el juego de coches estilo OutRun",
  " ╭──────────────────────────────────────────────────────────────────────────────────────────────── ✕ ╮",
  " │ ❯ ¿Y qué está haciendo ahora? Porque tarda mucho.                                                │",
  " │                                                                                                  │",
  " │ ● Ahora mismo está a punto de escribir el código del juego, o ya ha empezado. Va lento porque    │",
  " │   escribe el juego entero, en un solo archivo, antes de guardarlo, y mientras tanto no se ve     │",
  " │ ↓ 14 more                                                                                        │",
  " │ ──────────────────────────────────────────────────────────────────────────────────────────────── │",
  " │ ❯ Ask a side question ⏎                                                                          │",
  " │   esc to go back · ctrl+x c/f/s to copy/fork/send · ctrl+x x to close                            │",
  " ╰──────────────────────────────────────────────────────────────────────────────────────────────────╯",
  "",
  "  Escribe aquí mismo, sin usar ninguna herramienta, un cuento de unas 5000 palabras sobre un coche de … ─",
  "❯ Press up to edit queued messages",
  "──────────────────────────────────────────────────────────────────────────────────────────────────────",
  "  ⏸ manual mode on · ctrl+t to show tasks",
];

test('el recuadro de /btw: pensando, con la respuesta, bajado y con el cursor fuera', async () => {
  const { btwPanel } = await load();
  const t = btwPanel(BOX_PENSANDO);
  assert.deepEqual([t.open, t.kind, t.ready, t.focused], [true, 'box', false, true]);
  const p = btwPanel(BOX_LISTO);
  assert.deepEqual([p.open, p.kind, p.ready, p.more, p.focused], [true, 'box', true, true, true]);
  assert.match(p.answer, /^Voy a explicar el plan del cuento/); // sin el «●» ni la pregunta
  assert.ok(!/Explícame|Ask a side|esc to|more|│|Claude Code|Haiku/.test(p.answer), p.answer);
  const down = btwPanel(BOX_BAJADO);
  assert.equal(down.ready, true);
  assert.match(down.answer, /^antes de que se le quite sentido\./);
  const out = btwPanel(BOX_FUERA);
  assert.deepEqual([out.open, out.kind, out.focused], [true, 'box', false]); // se vuelve a él antes de cerrarlo
  // Lo que solo nombra el panel (Claude explicando /btw) no es un panel: no se le pulsa nada.
  assert.equal(btwPanel(['● En el recuadro sale «❯ Ask a side question» y abajo «esc to go back».', '❯ ', '  ⏸ manual mode on · esc to interrupt']).open, false);
  assert.equal(btwPanel(['  │ ❯ Ask a side question', '  │   (ejemplo copiado en un mensaje)', '❯ ', '  ⏸ manual mode on · esc to interrupt']).open, false); // sin pie del panel
  assert.equal(btwPanel(['  Así se ve: ❯ Ask a side question', '    esc to go back · ctrl+x c/f/s to copy/fork/send', '❯ ', '  ⏸ manual mode on · esc to interrupt']).open, false); // sin el borde
  assert.equal(btwPanel(['  /btw ¿qué haces?', '    Escribo el cuento.', '  c to copy · f to fork · esc to close', '❯ ', '  ⏸ manual mode on · esc to interrupt']).open, false); // el pie, pero no al final
  // Una respuesta que empieza por una lista, sin «●»: lo que va tras la pregunta (prueba del usuario).
  const sinPunto = [
    ' ╭──────────────────────────────────────────── ✕ ╮',
    ' │ ❯ ¿De verdad te llega todo lo que te digo?     │',
    ' │                                                │',
    ' │   - Sí: lo que dices va a la conversación.     │',
    ' │   - Lo verá al terminar lo que está haciendo.  │',
    ' │ ────────────────────────────────────────────── │',
    ' │ ❯ Ask a side question ⏎                        │',
    ' │   esc to go back · ctrl+x c/f/s to copy/fork/send │',
    ' ╰────────────────────────────────────────────────╯',
  ];
  const sp = btwPanel(sinPunto);
  assert.deepEqual([sp.open, sp.ready], [true, true]);
  assert.equal(sp.answer, '- Sí: lo que dices va a la conversación. - Lo verá al terminar lo que está haciendo.');
  assert.match(sp.shape, /sin «●», pie «esc to go back/);
  // Con la pregunta a la vista y nada tras ella, todavía no hay respuesta.
  assert.equal(btwPanel([...sinPunto.slice(0, 2), ...sinPunto.slice(5)]).ready, false);
  // Ni con la pregunta en dos filas: su segunda fila no es la respuesta.
  assert.equal(btwPanel([...sinPunto.slice(0, 2), ' │   y otra cosa más que pregunto              │', ...sinPunto.slice(5)]).ready, false);
  // El de la prueba del usuario, debajo y con borde a los dos lados: antes no se reconocía.
  const narrow = btwPanel(BOX_ESTRECHO);
  assert.deepEqual([narrow.open, narrow.kind, narrow.ready, narrow.more, narrow.focused], [true, 'box', true, true, true]);
  assert.equal(narrow.answer, 'Ahora mismo está a punto de escribir el código del juego, o ya ha empezado. Va lento porque escribe el juego entero, en un solo archivo, antes de guardarlo, y mientras tanto no se ve');
});

test('el panel en línea dice si queda más abajo; al bajar se juntan los trozos sin repetir', async () => {
  const { btwPanel, joinScrolled, answerText } = await load();
  const first = btwPanel(LINEA_MAS);
  assert.deepEqual([first.kind, first.ready, first.more], ['line', true, true]);
  assert.ok(!/[↑↓]/.test(first.answer), first.answer);
  const last = btwPanel(LINEA_FIN);
  assert.deepEqual([last.ready, last.more], [true, false]);
  const all = answerText(joinScrolled(first.lines, last.lines));
  assert.match(all, /Usaré frases largas para/);
  assert.match(all, /por bueno\.$/);
  // Tras dos preguntas, el pie cambia y se ven las dos (prueba real del 2026-12-20): vale la última.
  const two = btwPanel([
    '✻ Unfurling… (31s · ↓ 4.0k tokens)',
    '▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔',
    '  /btw ¿Qué plan estás siguiendo ahora mismo? (Contesta en dos o tres frases cortas: te escucho por',
    '  /btw di solo hola',
    '',
    '    Hola.',
    '',
    '  tab to browse · c to copy · f to fork · x to clear history · esc to close',
  ]);
  assert.deepEqual([two.open, two.kind, two.ready, two.answer], [true, 'line', true, 'Hola.']);
  // La fila de «/btw» viene marcada como continuación de la raya: juntas, el panel se sigue viendo.
  assert.match(LINEA_FIN[0], /^\s*\/btw /);
  const glued = [`${'▔'.repeat(148)}${LINEA_FIN[0]}`, ...LINEA_FIN.slice(1)];
  assert.deepEqual([btwPanel(glued).open, btwPanel(glued).ready], [true, true]);
  assert.deepEqual(joinScrolled(['a', 'b', 'c'], ['b', 'c', 'd']), ['a', 'b', 'c', 'd']);
  assert.deepEqual(joinScrolled(['a', 'b'], ['c', 'd']), ['a', 'b', 'c', 'd']); // una página entera, sin repetir nada
  assert.deepEqual(joinScrolled(['a', ''], ['', 'c']), ['a', '', '', 'c']); // dos filas en blanco no cuentan como repetidas
});


// Permiso de PowerShell con la 2.1.353 (2026-12-20, terminal de 104 columnas): fila en blanco antes del pie.
const PERMISO_PS = [
  "────────────────────────────────────────────────────────────────────────────────────────────────────────",
  " PowerShell command",
  " Listar los tres primeros elementos de la carpeta docs",
  "",
  "╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌",
  " │ Get-ChildItem C:\\Users\\usuario\\Documents\\CLAUDE\\Claudes\\docs | Select-Object -First 3",
  "╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌",
  "",
  " Do you want to proceed?",
  " ❯ 1. Yes",
  "   2. Yes, allow reading from /c/Users/usuario/Documents/CLAUDE/Claudes/docs from this project",
  "   3. No",
  "",
  " tab to amend · ctrl+x r to report unwanted prompt · esc to cancel"
];

test('un permiso con una fila en blanco antes del pie se lee; una lista con el pie lejos, no', async () => {
  const { screenChoices } = await load();
  const c = screenChoices(PERMISO_PS);
  assert.ok(c, 'se ven las opciones');
  assert.equal(c.question, 'Do you want to proceed?');
  assert.deepEqual(c.options.map((o) => o.n), [1, 2, 3]);
  assert.equal(c.options[2].text, 'No');
  // Con algo entre la fila en blanco y el pie, ya no es el permiso.
  const far = [...PERMISO_PS.slice(0, -1), '  Otra cosa que ha escrito Claude.', PERMISO_PS[PERMISO_PS.length - 1]];
  assert.equal(screenChoices(far), null);
});

test('el turno se cierra diciendo por qué: ha terminado, iba a seguir o sin decisión', async () => {
  const { createTurns, GRACE_MS, LONG_MS, QUIET_MS } = await load();
  const c = clock();
  const closed = [];
  const turns = createTurns({ deliver: (text, why) => closed.push([text, why]), setTimer: c.setTimer, clearTimer: c.clearTimer });
  const say = (id, text, verdict) => { turns.speechStarted(id); turns.speechStopped(0); turns.heard(id, text); if (verdict !== undefined) turns.decided(turns.snapshot().version, verdict); };
  say(1, 'hazme un juego', { done: true, forClaude: true });
  c.advance(GRACE_MS + 10);
  say(2, 'quiero que', { done: false, forClaude: true });
  c.advance(LONG_MS + 10);
  say(3, 'sin decisión');
  c.advance(QUIET_MS + 10);
  assert.deepEqual(closed, [['hazme un juego', 'done'], ['quiero que', 'long'], ['sin decisión', 'quiet']]);
});

test('la casilla de Claude: lo que hay escrito entre las dos rayas de abajo (tras parar a Claude, vuelve lo pedido)', async () => {
  const { promptBox } = await load();
  const rule = '─'.repeat(100);
  // Lo que Claude Code vuelve a poner tras el Esc (2.1.353, prueba del 2026-12-21).
  const back = promptBox(['∷ Interrupted · What should Claude do instead?', rule, '❯ Escribe aquí mismo, sin usar ninguna herramienta, un cuento de unas 4000', '  palabras sobre un faro.', rule, '  ⏸ manual mode on']);
  assert.equal(back.text, 'Escribe aquí mismo, sin usar ninguna herramienta, un cuento de unas 4000 palabras sobre un faro.');
  assert.equal(back.row, -4); // la fila de la casilla, contada desde abajo (para mirar si es la sugerencia en gris)
  assert.equal(promptBox([rule, '❯ ', rule, '  ⏸ manual mode on · esc to interrupt']).text, '');
  assert.equal(promptBox(['sin casilla a la vista']), null);
  assert.equal(promptBox([rule, 'algo que no es la casilla', rule]), null);
});

test('lo de ClaudHome que maneja Amancio: la misma lista que en sus instrucciones, y su estado en palabras', async () => {
  const { appCommand, appStateText, APP_NAMES } = await load();
  const { APP_COMMANDS } = require('../src/main/voice-companion');
  assert.deepEqual([...APP_NAMES].sort(), [...APP_COMMANDS].sort());
  assert.deepEqual(appCommand('superpowers_activar'), { what: 'superpowers', on: true });
  assert.deepEqual(appCommand('flujo_cerrar'), { what: 'workflow', on: false });
  assert.deepEqual(appCommand('modo_dia'), { what: 'day', on: true });
  assert.equal(appCommand('toString'), null); // nada de lo que traen los objetos de JavaScript
  assert.equal(appCommand('pestana_cerrar'), null);
  assert.equal(appStateText({ superpowers: true, workflow: false, context: true, activity: false, day: false }),
    'SuperPowers: activado; el flujo (el mapa del proyecto): cerrado; el panel Contexto: abierto; el panel Actividad: oculto; la terminal: cerrada; modo noche.');
  assert.equal(appStateText(null), '');
  // Con el mapa aún dibujándose, Amancio lo sabe (si no, preguntaba si cerraba el flujo).
  const drawing = appStateText({ superpowers: false, workflow: true, workflowNote: 'el mapa aún se está dibujando (lo hace un modelo aparte, no Claude, va por 0:34; suele tardar de uno a tres minutos y sale solo)', context: false, activity: true, day: true });
  assert.match(drawing, /el flujo \(el mapa del proyecto\): abierto, el mapa aún se está dibujando/);
  assert.ok(drawing.length <= 400 && drawing.endsWith('modo día.'), 'cabe entero en lo que se le pasa a Amancio');
});
