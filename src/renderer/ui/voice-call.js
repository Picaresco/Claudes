// ── Conversación por voz ─────────────────────────────────────────
// Los cascos de arriba, con «Amancio» al lado, abren una llamada con Amancio, el compañero de voz, todo lo
// posible en el equipo:
//   - El micrófono se escucha aquí (a 16 kHz, con un AudioWorklet, voice-pcm.js) y el detector de voz
//     (voice-vad.js) corta lo que dice el usuario en trozos. Whisper, en el equipo, los pasa a texto
//     (src/main/whisper-local.js): el audio no sale de aquí.
//   - Con cada frase, a la vez: Amancio piensa su respuesta (src/main/voice-companion.js: Codex o Haiku) y
//     el modelo de decisión dice si el usuario ha terminado y si es para él. Amancio solo habla si sí, y
//     cuando se cierra el turno (voice-turns.js) hace lo que ha decidido: pedirle algo a Claude con el
//     encargo que ha escrito, preguntarle (con /btw si trabaja), pararle, mirar la pantalla (la foto, con
//     permiso) o, si el usuario se lo pide, encender, apagar, abrir o cerrar algo de ClaudHome (runApp).
//     Tras lo que cuente Claude puede dar algún paso por su cuenta (lo limita src/main/voice-call.js).
//   - Habla con la voz de Piper en el equipo (src/main/piper-local.js; si no está, con una voz de Windows en
//     español), frase a frase según llega, y en el botón se le mueve la boca (voice-mouth.js). Si el usuario habla encima, se calla al momento. Lo que suena como lo que acaba de decir (su eco) no se toma por el usuario.
//   - Cuando Claude termina o pide permiso, Amancio lo cuenta, cuando el usuario no está hablando.
// Una llamada a la vez; se cuelga sola si se cierra su pestaña o su sesión.
import { $, api } from './dom.js';
import { S, views, toast } from './state.js';
import { createVad, toWav, RATE } from './voice-vad.js';
import { createTurns, isEcho, sendSpoken, createSentences, mayAnswer, screenChoices, describeChoices, wantsScreen, spinnerStatus, btwPanel, joinScrolled, answerText, pastedVisible, promptBox, appCommand, appStateText } from './voice-turns.js';
import { joinPaths } from './terminals.js';
import { createMouth } from './voice-mouth.js';

const SEND_DELAY_MS = 400; // entre pegar el texto e Intro, como las ideas (ideas.js)
const ECHO_MS = 20000; // lo que ha dicho el compañero en estos segundos puede volver por el micrófono
// Si el usuario empieza a hablar, la voz de Piper no se corta de golpe: baja hasta callarse en este tiempo,
// como quien se calla para escuchar (lo pidió el usuario el 2026-12-20). La de Windows no se puede bajar.
const FADE_S = 0.6;

let call = null; // la llamada abierta (una a la vez)
let progress = null; // lo que lleva descargado la preparación
let voiceInstalling = false; // instalando la voz en español
let voiceNote = ''; // lo que se dice de esa instalación
let downloadError = ''; // por qué falló la última descarga
let voiceOn = false; // la voz se puede usar (src/main/main.js: por ahora, solo con CLAUDES_VOICE=1)
let mouth = null; // la boca de Amancio en el botón (voice-mouth.js), al abrir la primera llamada
const mouthOf = () => mouth || (mouth = createMouth($('#btn-voice-mouth')));

const viewOf = (tabId) => views.get(tabId) || null;
const live = (tabId) => { const view = viewOf(tabId); return Boolean(view && view.started && !view.exited); };
const canSend = (tabId) => {
  const view = viewOf(tabId);
  return Boolean(view && view.started && !view.exited && !view.closing && view.status !== 'needs');
};
const median = (list) => { const s = [...list].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null; };

// ── Las voces de Windows en español ──
export function spanishVoice() {
  const voices = (typeof speechSynthesis !== 'undefined' ? speechSynthesis.getVoices() : []).filter((v) => v.localService && /^es(-|$)/i.test(v.lang));
  return voices.find((v) => /^es-ES$/i.test(v.lang)) || voices[0] || null;
}

// ── Hablar ──
const recentSpoken = (c) => c.spoken.filter((s) => Date.now() - s.at < ECHO_MS).map((s) => s.text);
// El compañero empieza o deja de sonar: mientras suena, el detector pide más fuerza (su voz por el altavoz),
// y su boca se mueve (con source, el volumen de la voz de Piper; sin él, la de Windows).
function talkStarted(c, source = null) { if (call !== c) return; c.talking += 1; c.vad.loud = true; c.state = 'hablando'; mouthOf().talk(true, source); paintVoice(); }
function talkEnded(c) {
  if (call !== c) return;
  c.talking = Math.max(0, c.talking - 1);
  if (!c.talking) { c.vad.loud = false; c.state = c.vad.speaking ? 'oyendo' : 'escuchando'; mouthOf().talk(false); }
  paintVoice();
}
function say(c, sentence) {
  const text = String(sentence || '').trim();
  if (!text || text === '-' || c !== call) return;
  c.caption = text;
  c.spoken = [...c.spoken.filter((s) => Date.now() - s.at < ECHO_MS), { at: Date.now(), text }].slice(-8);
  paintVoice();
  if (c.piper) { sayPiper(c, text); return; }
  sayWindows(c, text);
}
// Con una voz de Windows en español; sin ella, solo se lee bajo la barra. → done() al acabar.
function sayWindows(c, text, done = () => {}) {
  const voice = spanishVoice();
  if (!voice) { done(); return; }
  const u = new SpeechSynthesisUtterance(text);
  u.voice = voice;
  u.lang = voice.lang;
  u.rate = 1.05;
  let started = false;
  u.onstart = () => { started = true; talkStarted(c); };
  const finish = () => { if (started) talkEnded(c); done(); };
  u.onend = finish;
  u.onerror = finish;
  speechSynthesis.speak(u);
}
// Con Piper (src/main/piper-local.js): cada frase se pide en cuanto llega, para que la siguiente esté lista
// al acabar la anterior, y suenan en orden. Si una no llega, esa se dice con la voz de Windows. Suena por
// esta página: así la cancelación de eco del micrófono la conoce.
function sayPiper(c, text) {
  c.voiceQueue.push({ gen: c.voiceGen, text, wav: api.voiceSpeak(c.tabId, text).catch(() => null) });
  if (!c.playing) playNext(c).catch(() => { c.playing = false; });
}
async function playNext(c) {
  const item = c.voiceQueue.shift();
  if (!item || call !== c) { c.playing = false; return; }
  c.playing = true;
  const bytes = await item.wav;
  if (call !== c || item.gen !== c.voiceGen) { playNext(c).catch(() => {}); return; }
  let buffer = null;
  if (bytes && bytes.length > 44) {
    const copy = new Uint8Array(bytes).buffer; // decodeAudioData se queda con el suyo
    buffer = await c.out.decodeAudioData(copy).catch(() => null);
  }
  if (call !== c || item.gen !== c.voiceGen) { playNext(c).catch(() => {}); return; }
  // Esa frase no ha llegado: con la voz de Windows, y la siguiente espera a que acabe (no se pisan).
  if (!buffer) { sayWindows(c, item.text, () => { playNext(c).catch(() => {}); }); return; }
  const source = c.out.createBufferSource();
  source.buffer = buffer;
  const gain = c.out.createGain(); // para bajar la voz poco a poco (hush)
  source.connect(gain);
  gain.connect(c.level); // por el medidor del volumen (para la boca) hasta el altavoz
  c.source = source;
  c.gain = gain;
  talkStarted(c, c.level);
  source.onended = () => {
    if (c.source === source) c.source = null;
    talkEnded(c);
    playNext(c).catch(() => {});
  };
  source.start();
}
// Lo que ya se puede decir de cada respuesta: si está permitida y el usuario no está hablando.
function flushReplies(c = call) {
  if (!c || c !== call || c.vad.speaking) return;
  for (const [id, r] of c.replies) {
    if (r.allowed !== true) continue;
    while (r.ready.length) say(c, r.ready.shift());
    if (r.done && (r.acted || !/^u/.test(id))) c.replies.delete(id); // la del usuario, cuando ya ha hecho lo suyo
  }
}
// La frase de Piper que suena baja hasta callarse (FADE_S) y se para.
function fadeOut(c) {
  const src = c.source;
  const gain = c.gain;
  c.source = null;
  c.gain = null;
  c.playing = false;
  src.onended = null;
  const t = c.out.currentTime;
  try {
    gain.gain.cancelScheduledValues(t);
    gain.gain.setValueAtTime(gain.gain.value, t);
    gain.gain.linearRampToValueAtTime(0, t + FADE_S);
    src.stop(t + FADE_S);
  } catch { try { src.stop(); } catch { /* ya */ } }
}
// El usuario habla encima: el compañero se calla (la voz de Piper, bajando poco a poco) y lo que tenía
// pendiente no se dice.
function hush(c) {
  if (!c.talking && !c.playing && !c.voiceQueue.length && !speechSynthesis.speaking && !speechSynthesis.pending) return;
  speechSynthesis.cancel();
  c.voiceGen += 1; // lo de Piper que ya estaba pedido no suena
  c.voiceQueue = [];
  if (c.source) fadeOut(c);
  for (const r of c.replies.values()) if (r.allowed === true) { r.ready = []; r.allowed = false; }
  c.talking = 0;
  mouthOf().talk(false); // la boca se cierra mientras la voz baja
  // La voz que baja aún suena un momento: hasta que se calla, el detector sigue pidiendo más fuerza.
  setTimeout(() => { if (call === c && !c.talking) c.vad.loud = false; }, FADE_S * 1000);
}

// Lo que va diciendo el compañero (src/main/voice-call.js): a trozos, por frases.
export function onVoiceSay(tabId, piece) {
  const c = call;
  if (!c || c.tabId !== tabId || !piece || typeof piece.id !== 'string') return;
  let r = c.replies.get(piece.id);
  if (!r) {
    // Lo que cuenta de Claude se dice siempre (cuando el usuario no habla); lo demás, solo si se ha pedido.
    if (!piece.id.startsWith('claude-')) return;
    // Tras lo que cuenta Claude, Amancio puede dar un paso por su cuenta (lo controla voice-call.js).
    r = { allowed: true, sentences: createSentences(), ready: [], done: false, words: '', files: [], action: '', task: '', closed: 'note', acted: false };
    c.replies.set(piece.id, r);
  }
  if (typeof piece.delta === 'string') r.ready.push(...r.sentences.push(piece.delta));
  if (piece.done) {
    r.ready.push(...r.sentences.end());
    r.done = true;
    r.action = typeof piece.action === 'string' ? piece.action : '';
    r.task = typeof piece.task === 'string' ? piece.task : '';
    r.app = typeof piece.app === 'string' ? piece.app : '';
    act(c, piece.id, r);
  }
  if (r.allowed === false && r.done) c.replies.delete(piece.id);
  flushReplies(c);
}

// ── Lo que Claude pone en la pantalla para elegir ──
// Claude espera al usuario (voice:needs): se leen de la terminal la pregunta y las opciones tal como salen
// y se le pasan al compañero. El aviso llega a la vez que el dibujo: se mira cada 200 ms, 3 s como mucho.
// Se leen las filas tal cual (screenRows): Claude Code 2.1.353 marca como continuación (isWrapped) filas que
// no lo son, como «❯ 1. Yes» tras la pregunta, y al juntarlas no se veía ninguna opción (prueba del
// 2026-12-20). Una opción partida de verdad la junta screenChoices.
// termTail sí junta las filas partidas: para buscar en la pantalla un texto que pudo partirse.
const termTail = (view) => {
  const buffer = view.term.buffer.active;
  const lines = [];
  for (let i = Math.max(0, buffer.length - 80); i < buffer.length; i += 1) {
    const line = buffer.getLine(i);
    const text = line ? line.translateToString(true) : '';
    if (line && line.isWrapped && lines.length) lines[lines.length - 1] += text;
    else lines.push(text);
  }
  return lines;
};
// Las filas tal cual, sin juntar las partidas: el panel de /btw las pinta una a una, y al juntarlas la de
// «/btw pregunta» se pegaba a la raya de encima y el panel en línea no se veía (prueba del 2026-12-20).
// Solo la pantalla de ahora, sin el historial de arriba: un recuadro viejo que quedó en el historial no
// es un panel abierto (lo vio Codex).
const screenRows = (view) => {
  const buffer = view.term.buffer.active;
  const lines = [];
  for (let i = Math.max(0, buffer.length - Math.max(1, view.term.rows || 80)); i < buffer.length; i += 1) {
    const line = buffer.getLine(i);
    lines.push(line ? line.translateToString(true) : '');
  }
  return lines;
};
export function onVoiceNeeds(tabId, need) {
  if (!need || typeof need.id !== 'string') return;
  const view = viewOf(tabId);
  let tries = 0;
  const look = () => {
    let choices = null;
    try { if (view && !view.exited) choices = screenChoices(screenRows(view)); } catch { /* la pestaña se ha cerrado */ }
    if (choices || tries >= 15) {
      if (!choices) api.log('voz: no se ven las opciones en la pantalla; el compañero lo cuenta sin ellas');
      api.voiceScreen(tabId, need.id, describeChoices(choices)).catch(() => {});
      return;
    }
    tries += 1;
    setTimeout(look, 200);
  };
  look();
}

// ── A Claude: las palabras del usuario, en su sesión ──
// Si habla de su pantalla, la captura va delante de sus palabras (como una imagen pegada). La primera vez se
// le pregunta; mientras contesta, lo dicho espera.
let screenAsk = null;
let screenAnswer = null; // cierra el aviso sin contestar (al colgar)
function askScreen() {
  if (screenAsk) return screenAsk;
  screenAsk = new Promise((resolve) => {
    const dlg = $('#dlg-voice-screen');
    let settled = false;
    const finish = (on, save) => {
      if (settled) return;
      settled = true;
      screenAsk = null;
      screenAnswer = null;
      if (dlg.open) dlg.close();
      if (save) api.voiceAllowScreen(on).catch(() => {});
      resolve(on);
    };
    screenAnswer = () => finish(false, false);
    const done = (on) => finish(on, true);
    $('#vsc-yes').onclick = () => done(true);
    $('#vsc-no').onclick = () => done(false);
    dlg.oncancel = () => done(false);
    dlg.showModal();
  });
  return screenAsk;
}
// La foto de la pantalla, con el permiso del usuario: si lo dicho habla de ella o si Amancio pide mirarla
// (force). → las rutas, o [] (sin permiso o sin foto).
async function screenFor(c, text, force = false) {
  if (!force && !wantsScreen(text)) return [];
  let shot = await api.voiceCapture(c.tabId, c.token).catch(() => null);
  if (shot && shot.ask && call === c && (await askScreen()) && call === c) shot = await api.voiceCapture(c.tabId, c.token).catch(() => null);
  return shot && shot.ok && Array.isArray(shot.files) ? shot.files : [];
}
// El encargo (o la pregunta) que Amancio ha escrito para Claude. files: la foto de la pantalla de este turno.
function deliver(c, text, { ask = false, files = [] } = {}) {
  if (!c || call !== c) return;
  const view = viewOf(c.tabId);
  // Una pregunta con Claude trabajando: con /btw, que contesta al vuelo sin dejar lo que hace.
  if (ask && view && view.status === 'working' && !files.length && !c.held) { askAside(c, view, text).catch(() => { c.aside = false; }); return; }
  // Un panel de /btw abierto se quedaría con lo que se escribe (en recuadro tiene su propia casilla): se
  // cierra antes y, si no se puede, no se escribe nada.
  const live = () => call === c && viewOf(c.tabId) === view;
  afterAside(c)
    .then(() => (view && live() ? closeBtw(view, live).catch(() => false) : live()))
    .then((closed) => {
      if (!live()) return;
      if (!closed) {
        // Con Claude esperando al usuario no se cierra nada ni se pega (y no se sigue: al contestar él, el
        // panel podría volver a quedarse lo dicho).
        if (view.status === 'needs') api.log(`voz: lo dicho no se envía en «${view.tab.name}» (Claude pregunta algo)`);
        else btwStuck();
        return;
      }
      sendWithShots(c, text, files);
    });
}
// Lo pegado no se ve donde escribe Claude (un panel que no se reconoce se lo ha quedado): no se pulsa Intro.
const landedIn = (view, text) => { try { return pastedVisible(termTail(view), text); } catch { return true; } };
function lostPaste() {
  api.log('voz: lo pegado no se ve en la sesión y no se pulsa Intro');
  toast('Lo que has dicho no se ve en la sesión de Claude (puede que haya un panel abierto), así que no se ha enviado. Mira la pantalla y vuelve a decirlo.', 12000);
}
function btwStuck() {
  api.log('voz: queda abierto un panel de /btw y lo dicho no se envía (iría a parar ahí)');
  toast('Ha quedado abierto el panel de las preguntas al vuelo y lo que has dicho no se ha enviado, para que no se escriba ahí. Ciérralo con Ctrl+X X (o Esc) y vuelve a decirlo.', 12000);
}

// ── Preguntas al vuelo (/btw) ──
// Se escribe «/btw pregunta» y Claude Code abre un panel con la respuesta, sin parar a Claude (comprobado con
// la 2.1.353; no queda en la conversación, por eso se lee de la pantalla). El panel tiene dos formas (ver
// btwPanel): el de línea se cierra con Esc y el recuadro con Ctrl+X X; Esc se pulsa solo con el panel a la
// vista, porque sin él pararía a Claude. Si la respuesta no cabe, se baja con Av Pág y se juntan los trozos.
// Mientras tanto, lo demás que diga espera.
const ASIDE_MS = 60000;
const ASIDE_PAGES = 6;
const BRIEF = ' (Contesta en dos o tres frases cortas: te escucho por voz.)';
const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
// Cierra un panel de /btw que siga abierto. Con el recuadro, el cursor puede estar en Claude («ctrl+x tab to
// type here»): se vuelve al recuadro antes de cerrarlo. El de línea recibe un solo Esc: si la pantalla
// tardara en quitarlo, un segundo Esc pararía a Claude. ok(): si la llamada sigue (colgada, no se pulsa nada
// más). → true si ya no queda panel.
// Con Claude esperando al usuario (un permiso, una pregunta) no se pulsa nada: Claude Code esconde el recuadro
// y esas teclas irían al permiso (en la prueba del 2026-12-20, Ctrl+X Tab movió la opción marcada a «3. No»).
export async function closeBtw(view, ok = () => true) {
  const now = () => { try { return btwPanel(screenRows(view)); } catch { return { open: true, kind: '' }; } };
  for (let i = 0; i < 2; i += 1) {
    const panel = now();
    if (!panel.open) return true;
    if (!panel.kind || !ok() || view.status === 'needs' || (panel.kind === 'line' && i > 0)) return false;
    api.ptyWrite(view.tab.id, panel.kind === 'line' ? '\x1b' : panel.focused ? '\x18x' : '\x18\t\x18x');
    const until = Date.now() + 1500;
    while (Date.now() < until && now().open) await wait(150);
  }
  return !now().open;
}
// Baja la respuesta con Av Pág hasta el final (o ASIDE_PAGES veces) y la junta. closeBtw y readAll se
// exportan para probarlas en la app de verdad (con c = null, sin llamada abierta).
export async function readAll(c, view, first) {
  let lines = first.lines || [];
  let panel = first;
  // Se espera a que cambie lo de dentro del panel, no la pantalla entera: Claude sigue trabajando y su
  // contador cambia solo (lo vio Codex).
  const inside = (p) => JSON.stringify(p.lines || []);
  for (let page = 0; panel.more && page < ASIDE_PAGES && call === c; page += 1) {
    if (view.status === 'needs') break; // un permiso tiene ahora el cursor: Av Pág iría a él
    const before = inside(panel);
    api.ptyWrite(view.tab.id, '\x1b[6~');
    const until = Date.now() + 2000;
    let next = panel;
    while (Date.now() < until) {
      await wait(150);
      try { next = btwPanel(screenRows(view)); } catch { next = { open: false }; }
      if (!next.open || inside(next) !== before) break;
    }
    if (!next.open || inside(next) === before) break;
    panel = next;
    lines = joinScrolled(lines, panel.lines || []);
  }
  return answerText(lines);
}
// Lo demás espera a que la pregunta al vuelo termine del todo (respuesta, páginas y cierre: hasta unos 75 s),
// para que nadie toque el panel mientras se lee. El tope es solo por si algo se quedara colgado.
const afterAside = (c) => new Promise((resolve) => {
  const started = Date.now();
  const wait = () => { if (!c.aside || call !== c || Date.now() - started > ASIDE_MS + 40000) resolve(null); else setTimeout(wait, 300); };
  wait();
});
export async function askAside(c, view, question) {
  while (c.aside && call === c) await afterAside(c); // dos preguntas seguidas: una tras otra
  if (call !== c) return;
  c.aside = true;
  const q = question.replace(/^[/!#\s]+/, '').slice(0, 500);
  const stillOk = () => call === c && canSend(c.tabId) && viewOf(c.tabId) === view;
  if (boxBusy(view)) { c.aside = false; api.voiceAside(c.tabId, q, '').catch(() => {}); return; }
  // Un panel de antes, abierto, se quedaría con lo que se escribe: si no se cierra, no se pregunta.
  if (!(await closeBtw(view, stillOk).catch(() => false))) {
    c.aside = false;
    if (call === c) { btwStuck(); api.voiceAside(c.tabId, q, '').catch(() => {}); }
    return;
  }
  const sent = await new Promise((resolve) => {
    sendSpoken({ text: `/btw ${q}${BRIEF}`, stillOk, landed: () => landedIn(view, q), delay: SEND_DELAY_MS, paste: (t) => view.term.paste(t), enter: () => api.ptyWrite(view.tab.id, '\r'), done: (ok, pasted, why) => { if (why === 'unseen') lostPaste(); resolve(ok); } });
  });
  if (!sent) { c.aside = false; api.voiceAside(c.tabId, q, '').catch(() => {}); return; }
  api.log(`voz: se le pregunta a Claude al vuelo (/btw, ${q.length} caracteres)`);
  const started = Date.now();
  let answer = '';
  let kind = '';
  let shape = ''; // cómo se veía el recuadro (sin su texto), por si no se reconoce la respuesta
  while (call === c && Date.now() - started < ASIDE_MS) {
    await wait(500);
    let panel;
    try { panel = btwPanel(screenRows(view)); } catch { break; }
    if (panel.open) { kind = panel.kind; shape = panel.shape || shape; }
    // Claude pide un permiso: Claude Code esconde el recuadro y las teclas irían al permiso (prueba del
    // 2026-12-20). Se deja la pregunta con lo que ya se vea, sin pulsar nada; se mira antes que la respuesta.
    if (view.status === 'needs') { answer = panel.ready ? panel.answer : ''; api.log('voz: Claude pide algo en la pantalla; se deja la pregunta al vuelo'); break; }
    if (panel.ready) { try { answer = await readAll(c, view, panel); } catch { answer = panel.answer; } break; }
  }
  // Se cierra el panel, si sigue ahí (y solo entonces: un Esc de más pararía a Claude).
  const closed = await closeBtw(view, () => call === c && viewOf(c.tabId) === view).catch(() => false);
  c.aside = false;
  api.log(`voz: Claude contesta al vuelo en ${Math.round((Date.now() - started) / 100) / 10} s${answer ? ` (${answer.length} caracteres)` : ' (sin respuesta)'}${kind ? `, panel ${kind === 'box' ? 'en recuadro' : 'en línea'}` : ', sin ver el panel'}${closed ? '' : ', y no se ha podido cerrar'}${!answer && shape ? ` (se veía: ${shape})` : ''}`);
  if (call === c) api.voiceAside(c.tabId, q, answer).catch(() => {});
}
function sendWithShots(c, text, files) {
  if (call !== c) return;
  const view = viewOf(c.tabId);
  if (!view) return;
  const stillOk = () => call === c && canSend(c.tabId) && viewOf(c.tabId) === view;
  // Justo antes de pegar: si ha vuelto a salir un panel de /btw (tras la foto de la pantalla o su permiso),
  // se quedaría lo dicho.
  const panelNow = (() => { try { return btwPanel(screenRows(view)).open; } catch { return true; } })();
  if (panelNow) { btwStuck(); return; }
  // Algo escrito ya en la casilla (no por la llamada) saldría junto con lo nuevo: no se escribe encima.
  if (!c.held && boxBusy(view)) return;
  // Si quedó algo escrito sin enviar (apareció una pregunta entre pegar e Intro), lo nuevo se escribe
  // detrás sin pulsar Intro: un Intro lo enviaría todo junto sin que el usuario lo haya visto. Vuelve a
  // enviarse solo en cuanto a Claude le llega un mensaje de la pestaña (onVoiceSubmitted).
  const holding = c.held;
  sendSpoken({
    text: holding ? ` ${text}` : text, stillOk, delay: SEND_DELAY_MS,
    landed: () => holding || landedIn(view, text),
    paste: (t) => { if (files.length) view.term.paste(joinPaths(files)); view.term.paste(t); },
    enter: () => { if (!holding) api.ptyWrite(view.tab.id, '\r'); },
    done: (sent, pasted, why) => {
      if (why === 'unseen') { lostPaste(); return; }
      if (holding && sent) { api.log(`voz: lo dicho se escribe sin enviar en «${view.tab.name}» (queda algo pendiente de antes)`); return; }
      if (!sent && pasted && call === c) {
        c.held = true;
        toast('Lo que has dicho se ha quedado escrito en la sesión sin enviar, porque Claude pregunta algo. Contesta, revisa el texto y pulsa Intro tú: hasta entonces, lo que digas se escribe sin enviarse.', 12000);
      }
      if (!sent) { api.log(`voz: lo dicho no se envía en «${view.tab.name}» (Claude pregunta algo o se ha colgado)`); return; }
      c.sent += 1;
      api.log(`voz: se le pasa a Claude lo dicho en «${view.tab.name}» (${text.length} caracteres${files.length ? `, con ${files.length} captura${files.length > 1 ? 's' : ''} de la pantalla` : ''})`);
      paintVoice();
    },
  });
}

// ── Lo que dice el usuario ──
// Con cada trozo, a la vez: Amancio piensa (con lo dicho entero hasta ahora) y el modelo de decisión
// decide si el usuario ha terminado y si es para el asistente. Lo de Amancio solo se dice si este dice que
// sí, y su encargo para Claude solo sale cuando se cierra el turno (turnClosed): con «terminado» o tras el
// silencio si la decisión no ha llegado, nunca con «va a seguir» (lo vio Codex: un encargo a medias).
async function onSegment(c, id, samples, last) {
  const res = await api.voiceHeard(c.tabId, toWav(samples, RATE)).catch(() => null);
  if (call !== c) return;
  if (res && res.ms) c.whisperMs.push(res.ms);
  const text = res && res.ok ? String(res.text || '') : '';
  const echo = Boolean(text) && isEcho(text, recentSpoken(c));
  if (echo) api.log('voz: se descarta un trozo que repite lo que acaba de decir el compañero (eco)');
  c.turns.heard(id, echo ? '' : text);
  if (!last || echo || !text) return;
  c.heardText = c.turns.text;
  paintVoice();
  const snap = c.turns.snapshot();
  const words = snap.text;
  if (!words) return;
  // Sigue hablando en el mismo turno tras pedirle ya una respuesta: esa ya no hará nada (turnClosed solo
  // atiende la última), y Amancio lo sabe para repetir el encargo si sigue valiendo (MORE_NOTE). Se mira por
  // el turno, no por las respuestas guardadas: una que se calla al hablar encima se borra antes (lo vio Codex).
  const more = c.askedTurn === snap.turn;
  c.askedTurn = snap.turn;
  // Si habla de su pantalla, la foto antes (con su permiso): la ven Amancio y Claude.
  let files = [];
  if (wantsScreen(words)) { files = await screenFor(c, words).catch(() => []); if (call !== c) return; }
  const replyId = `u${(c.replyN += 1)}`;
  c.replies.set(replyId, { allowed: null, sentences: createSentences(), ready: [], done: false, words, files, action: '', task: '', closed: '', acted: false, more });
  api.voiceTalk(c.tabId, replyId, words, counterOf(c), { shot: files.length > 0, app: appStatus(c), needs: waitsYou(c), more }).catch(() => {}); // con el contador de la pantalla, si Claude trabaja o espera, lo que hay abierto y si sigue hablando
  const t = Date.now();
  const verdict = await api.voiceDecide(c.tabId, words, recentSpoken(c)).catch(() => null);
  if (call !== c) return;
  c.decideMs.push(Date.now() - t);
  if (verdict && verdict.by) c.decidedBy[verdict.by] = (c.decidedBy[verdict.by] || 0) + 1;
  c.turns.decided(snap.version, verdict);
  const r = c.replies.get(replyId);
  if (!r) return;
  r.allowed = mayAnswer(verdict);
  if (!r.allowed) { r.dropped = true; api.voiceUnsaid(c.tabId).catch(() => {}); }
  flushReplies(c);
}
const waitsYou = (c) => { const v = viewOf(c.tabId); return Boolean(v && v.status === 'needs'); };
function counterOf(c) {
  const tview = viewOf(c.tabId);
  try { return tview && !tview.exited ? spinnerStatus(termTail(tview)) : ''; } catch { return ''; }
}
// El turno se ha cerrado (createTurns): why es «done» (la decisión dice que ha terminado), «quiet» (sin
// decisión, tras el silencio) o «long» (la decisión decía que iba a seguir y se ha quedado callado).
function turnClosed(c, text, why) {
  if (!c || call !== c) return;
  let found = null;
  for (const [id, r] of c.replies) if (/^u/.test(id) && r.words === text) found = [id, r];
  if (why === 'long') {
    // Se ha quedado a medias: no se manda nada; Amancio le pregunta si quiere seguir.
    if (found) c.replies.delete(found[0]);
    note(c, `[ClaudHome] El usuario se ha quedado a medias y lleva un rato callado. Lo que ha dicho: «${text}». No mandes nada a Claude: pregúntale en corto si quiere seguir o qué le falta.`);
    return;
  }
  if (!found) return;
  // Las respuestas a lo dicho antes en este turno (siguió hablando) ya no valen.
  for (const [id, r] of [...c.replies]) if (/^u/.test(id) && r !== found[1] && !r.acted) c.replies.delete(id);
  found[1].closed = why;
  act(c, found[0], found[1]);
}
// Lo que hace Amancio con su respuesta, cuando ya la tiene entera y el turno está cerrado.
function act(c, id, r) {
  if (call !== c || r.acted || !r.done || !r.closed || r.dropped) return;
  r.acted = true;
  if (r.action === 'mirar') { look(c, r).catch(() => {}); return; }
  if (r.action === 'parar') { stopClaude(c, r).catch(() => {}); return; }
  if (r.action === 'app') { runApp(c, r.app).catch(() => {}); return; }
  if ((r.action === 'encargar' || r.action === 'preguntar') && r.task) deliver(c, r.task, { ask: r.action === 'preguntar', files: r.files });
}
// Amancio pide ver la pantalla: la foto (con permiso) y vuelve a contestar con ella; lo que diga entonces
// también puede traer encargo. «m…» si fue por lo que dijo el usuario; «p…» si fue por su cuenta, tras lo
// que contó Claude.
async function look(c, r) {
  const own = !r.words;
  const files = await screenFor(c, r.words, true).catch(() => []);
  if (call !== c) return;
  if (!files.length) { note(c, '[ClaudHome] No se ha podido ver su pantalla (no ha dado permiso o no ha salido la foto). Díselo en corto y sigue con lo que ha dicho.'); return; }
  const id = `${own ? 'p' : 'm'}${(c.replyN += 1)}`;
  c.replies.set(id, { allowed: true, sentences: createSentences(), ready: [], done: false, words: r.words, files, action: '', task: '', closed: r.closed, acted: false, more: r.more });
  api.voiceTalk(c.tabId, id, own ? '[ClaudHome · ya tienes la foto de su pantalla] Mírala para seguir con lo que pidió el usuario.' : `[ClaudHome · ya tienes la foto de su pantalla] ${r.words}`, counterOf(c), { shot: true, app: appStatus(c), needs: waitsYou(c), more: Boolean(r.more) }).catch(() => {});
}
// El usuario ha pedido que Claude pare: un solo Esc (dos seguidos abren otro menú de Claude Code), solo si
// está trabajando, sin panel de /btw y sin nada que contestar en la pantalla (ahí Esc lo cancelaría).
// Comprobado con la 2.1.353: se para al momento y lo que había en cola se manda solo justo después.
// Cuando ya no trabaja, va lo que haya pedido (r.task), como un encargo normal.
async function stopClaude(c, r) {
  const view = viewOf(c.tabId);
  if (!view || call !== c) return;
  if (view.status !== 'working') { api.log(`voz: Claude no está trabajando (${view.status}): no hace falta pararlo`); if (r.task) deliver(c, r.task, { files: r.files }); return; }
  await afterAside(c);
  if (call !== c || viewOf(c.tabId) !== view) return;
  const closed = await closeBtw(view, () => call === c && viewOf(c.tabId) === view).catch(() => false);
  if (!closed || view.status !== 'working') { note(c, '[ClaudHome] No se ha podido parar a Claude ahora (hay algo abierto en la pantalla o ya no trabaja). Díselo en corto.'); return; }
  api.ptyWrite(view.tab.id, '\x1b');
  api.log('voz: se para a Claude con Esc (lo ha pedido el usuario)');
  const until = Date.now() + 8000;
  while (Date.now() < until && call === c && view.status === 'working') await wait(200);
  if (call !== c) return;
  if (view.status === 'working') { note(c, '[ClaudHome] Claude no se ha parado todavía. Díselo en corto.'); return; }
  // Claude Code vuelve a poner en la casilla lo que se le había pedido (no la sugerencia en gris, que no
  // cuenta): se vacía con Ctrl+U antes de escribir, para que no salga junto con lo nuevo.
  const until2 = Date.now() + 1500;
  let box = typedBox(view);
  while (Date.now() < until2 && !(box && box.text)) { await wait(150); box = typedBox(view); }
  for (let i = 0; i < 3 && box && box.text && call === c; i += 1) { api.ptyWrite(view.tab.id, '\x15'); await wait(250); box = typedBox(view); }
  if (box && box.text) { note(c, '[ClaudHome] Claude se ha parado, pero ha quedado algo escrito en su casilla y no se le manda nada encima. Díselo en corto.'); return; }
  if (r.task) deliver(c, r.task, { files: r.files });
}
function boxBusy(view) {
  const box = typedBox(view);
  if (!box || !box.text) return false;
  api.log('voz: hay algo escrito en la casilla de Claude y no se escribe encima');
  toast('Hay algo escrito en la casilla de Claude, así que lo que has dicho no se ha enviado, para no mezclarlo. Envíalo o bórralo y vuelve a decirlo.', 12000);
  return true;
}
// Lo escrito en la casilla de Claude (promptBox), sin contar la sugerencia en gris que Claude Code pone a
// veces (si todo lo escrito en esa fila es tenue, es la sugerencia). → { text } o null.
function typedBox(view) {
  try {
    const rows = screenRows(view);
    const box = promptBox(rows);
    if (!box || !box.text) return box;
    const buffer = view.term.buffer.active;
    const line = buffer.getLine(buffer.length + box.row);
    if (!line) return box;
    let bright = 0;
    for (let x = 2; x < line.length; x += 1) { const cell = line.getCell(x); if (cell && cell.getChars().trim() && !cell.isDim()) bright += 1; }
    return bright ? box : { ...box, text: '' };
  } catch { return null; }
}
// ── Lo de ClaudHome que maneja Amancio ──
// Cuando el usuario se lo pide (accion «app»; solo de lo que dice él, lo filtra src/main/voice-call.js):
// SuperPowers, el flujo, Contexto, Actividad y el modo día o noche. Las piezas las pone renderer.js
// (setAppControls), para no atar este archivo a cada panel: status(tabId) → { superpowers, workflow,
// context, activity, day } y una función por parte, (tabId, on).
/** @type {null | Record<string, (tabId: string, on: boolean) => unknown> & { status: (tabId: string) => Record<string, boolean> }} */
let controls = null;
export function setAppControls(c) { controls = c; }
function appStatus(c) {
  if (!controls) return '';
  try { return appStateText(controls.status(c.tabId)); } catch { return ''; }
}
async function runApp(c, name) {
  const cmd = appCommand(name);
  if (!cmd || !controls || typeof controls[cmd.what] !== 'function' || call !== c) return;
  let st = null;
  try { st = controls.status(c.tabId); } catch { /* sin estado: se hace igual */ }
  if (st && st[cmd.what] === cmd.on) { api.log(`voz: Amancio no toca «${name}»: ya estaba así`); return; }
  try {
    await controls[cmd.what](c.tabId, cmd.on);
    api.log(`voz: Amancio hace «${name}» en ClaudHome (lo ha pedido el usuario)`);
  } catch (err) {
    api.log(`voz: Amancio no ha podido hacer «${name}»: ${err && err.message}`);
    if (call === c) note(c, '[ClaudHome] No se ha podido hacer lo que te pidió en ClaudHome. Díselo en corto.');
  }
}

// Algo que ClaudHome le cuenta a Amancio para que lo diga (sin encargo).
function note(c, text) {
  const id = `x${(c.replyN += 1)}`;
  c.replies.set(id, { allowed: true, sentences: createSentences(), ready: [], done: false, words: '', files: [], action: '', task: '', closed: '', acted: true });
  api.voiceTalk(c.tabId, id, text, counterOf(c), { shot: false }).catch(() => {});
}

// ── Abrir y colgar ──
async function startCall() {
  const view = viewOf(S.activeId);
  if (!view || !view.started || view.exited) { toast('Abre antes la sesión de Claude de esta pestaña.'); return; }
  const tabId = view.tab.id;
  const c = {
    tabId, name: view.tab.name, token: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`, mic: null, ctx: null, node: null, vad: null, turns: null, at: Date.now(), clock: null,
    held: false, aside: false, piper: false, out: null, level: null, source: null, gain: null, playing: false, voiceQueue: [], voiceGen: 0, replies: new Map(), replyN: 0, askedTurn: -1, spoken: [], talking: 0, sent: 0, segments: 0, whisperMs: [], decideMs: [], decidedBy: {},
    state: 'conectando', caption: '', heardText: '',
  };
  call = c;
  paintVoice();
  const status = await api.voiceCallStatus().catch(() => null);
  if (call !== c) return;
  if (!status || !status.installed) { hangUp(null); openVoiceSetup().catch(() => {}); return; }
  const res = await api.voiceStart(tabId, c.token).catch(() => null);
  if (call !== c) { api.voiceEnd(tabId, c.token).catch(() => {}); return; }
  if (!res || !res.ok) { hangUp(null); toast((res && res.error) || 'No se ha podido abrir la llamada.', 10000); return; }
  c.piper = res.voice === true;
  if (c.piper) {
    c.out = new AudioContext(); // para la voz de Piper (22 050 Hz: lo convierte el navegador)
    c.level = c.out.createAnalyser(); // lo que mueve la boca de Amancio
    c.level.fftSize = 256;
    c.level.smoothingTimeConstant = 0.35;
    c.level.minDecibels = -80; // con más margen arriba, para que la boca no vaya siempre abierta
    c.level.maxDecibels = -15;
    c.level.connect(c.out.destination);
  }
  let mic;
  try {
    mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch (err) {
    if (call === c) hangUp(null);
    toast(`No se puede usar el micrófono (${err && err.name === 'NotAllowedError' ? 'Windows no da permiso: mira Configuración › Privacidad › Micrófono' : 'no se encuentra'}).`, 10000);
    return;
  }
  if (call !== c) { for (const track of mic.getTracks()) track.stop(); return; }
  c.mic = mic;
  c.turns = createTurns({ deliver: (text, why) => turnClosed(c, text, why), canSend: () => canSend(tabId) });
  c.vad = createVad({
    onStart: (id) => { if (call !== c) return; c.segments += 1; c.turns.speechStarted(id); hush(c); c.state = 'oyendo'; paintVoice(); },
    onSegment: (id, samples, { last }) => { if (call === c) onSegment(c, id, samples, last).catch(() => {}); },
    onEnd: (_id, silentMs) => { if (call !== c) return; c.turns.speechStopped(silentMs); c.state = c.talking ? 'hablando' : 'escuchando'; flushReplies(c); paintVoice(); },
  });
  c.ctx = new AudioContext({ sampleRate: RATE });
  // Si se cuelga mientras tanto, el contexto se cierra y esto falla: no es un error de esta llamada.
  await c.ctx.audioWorklet.addModule(new URL('./voice-pcm.js', import.meta.url)).catch((err) => { if (call === c) throw err; });
  if (call !== c) return;
  const source = c.ctx.createMediaStreamSource(mic);
  c.node = new AudioWorkletNode(c.ctx, 'voice-pcm');
  c.node.port.onmessage = (e) => { if (call === c) c.vad.push(e.data); };
  source.connect(c.node);
  c.node.connect(c.ctx.destination); // sin salida (silencio): solo para que el audio pase por él
  c.state = 'escuchando';
  c.clock = setInterval(paintVoice, 1000);
  const voice = spanishVoice();
  api.log(`voz: llamada abierta en «${c.name}» (${c.piper ? 'voz de Piper' : voice ? `voz ${voice.name}` : 'sin voz en español: solo subtítulos'})`);
  toast(c.piper || voice
    ? 'Llamada abierta: habla cuando quieras. Con auriculares no hay eco.'
    : 'Llamada abierta, pero Windows no tiene voz en español: las respuestas salen escritas bajo la barra. Añádela en Opciones › Conversación por voz.', 8000);
  paintVoice();
}

export function hangUp(message = 'Llamada colgada.') {
  if (!call) return;
  const was = call;
  call = null;
  if (screenAnswer) screenAnswer(); // el aviso de la pantalla se cierra sin guardar respuesta
  if (was.turns) was.turns.reset();
  clearInterval(was.clock);
  try { speechSynthesis.cancel(); } catch { /* sin voz */ }
  try { if (was.node) was.node.disconnect(); } catch { /* ya */ }
  if (was.ctx) was.ctx.close().catch(() => {});
  if (was.out) was.out.close().catch(() => {});
  if (mouth) mouth.stop();
  if (was.mic) for (const track of was.mic.getTracks()) track.stop();
  api.voiceEnd(was.tabId, was.token).catch(() => {});
  // El resumen, en el registro: cuánto ha durado, cuánto tardan Whisper y la decisión, y quién decide.
  const secs = Math.round((Date.now() - was.at) / 1000);
  if (was.segments) api.log(`voz: llamada de ${secs} s en «${was.name}»: ${was.segments} trozos de voz, ${was.sent} mensajes a Claude, Whisper ${median(was.whisperMs)} ms de mediana, decisión ${median(was.decideMs)} ms de mediana (${Object.entries(was.decidedBy).map(([k, v]) => `${k} ${v}`).join(', ') || 'sin decisiones'})`);
  if (message) toast(message);
  paintVoice();
}

export function toggleCall() {
  if (call) { hangUp(); return; }
  startCall().catch((err) => { hangUp(null); toast(`No se ha podido abrir la llamada: ${err.message}`, 10000); });
}

// Si se cierra la pestaña de la llamada o su sesión, se cuelga. Mientras se reinicia (view.stopping: al
// encender o apagar SuperPowers, también si lo pide el usuario a Amancio, o al cambiar el modelo), no: sigue
// la misma conversación y la llamada con ella.
export function checkVoiceTab() {
  if (!call || live(call.tabId)) return;
  const view = viewOf(call.tabId);
  if (view && view.stopping) return;
  hangUp('Se ha cerrado la sesión de la llamada: llamada colgada.');
}

// ── El botón y los subtítulos ──
const STATE_TEXT = { conectando: 'Conectando…', escuchando: 'Te escucha', oyendo: 'Hablas', hablando: 'Habla' };
const clock = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

export function paintVoice() {
  const button = $('#btn-voice');
  if (!button) return;
  button.hidden = !voiceOn || !live(S.activeId);
  const here = Boolean(call && call.tabId === S.activeId);
  button.dataset.state = call ? (here ? call.state : 'otra') : 'off';
  // En llamada, la boca de Amancio (voice-mouth.js); mientras conecta, el texto. El estado y el tiempo, en el título.
  const state = here ? `${STATE_TEXT[call.state] || 'En llamada'} · ${clock(Date.now() - call.at)}` : '';
  const connecting = here && call.state === 'conectando';
  const label = $('#btn-voice-label');
  label.textContent = connecting ? STATE_TEXT.conectando : '';
  label.hidden = !connecting;
  $('#btn-voice-mouth').hidden = !here || connecting;
  if (call) mouthOf().visible(here && !connecting); // detrás, no se pinta
  if (here && !connecting) mouthOf().listen(call.state === 'oyendo');
  button.disabled = Boolean(call && !here);
  button.title = here
    ? `Amancio: ${state}. Hablas con él en «${call.name}». Pulsa para colgar.${call.turns && call.turns.text ? ` Lleva dicho: «${call.turns.text.slice(0, 120)}»` : ''}`
    : call ? `Hay una llamada abierta en «${call.name}»: cuélgala allí.` : 'Hablar con Amancio, tu compañero de voz: te escucha, entiende lo que quieres y se lo pide a Claude por ti. Tu voz se pasa a texto en este equipo.';
  button.setAttribute('aria-label', here ? `Amancio: ${state}. Pulsa para colgar.` : 'Hablar con Amancio, el compañero de voz');
  button.setAttribute('aria-pressed', String(here));
  const cap = $('#voice-caption');
  cap.hidden = !here || !(call.caption || call.heardText);
  if (here) {
    $('#voice-caption-you').textContent = call.heardText ? `Tú: ${call.heardText.slice(-140)}` : '';
    $('#voice-caption-it').textContent = call.caption ? `Amancio: ${call.caption}` : '';
  }
}

// ── Preparar: dos tarjetas, la descarga (Whisper y la voz de Piper) y la voz en español ──
const PARTS = { programa: 'el reconocimiento de voz', modelo: 'el modelo del reconocimiento', voz: 'la voz del compañero' };
function paintSetup(status) {
  const ready = Boolean(status && status.installed); // Whisper: con él ya se puede llamar
  const piper = Boolean(status && status.voice);
  const all = ready && piper;
  const busy = !all && (Boolean(progress) || Boolean(status && status.installing));
  $('#vs-dl').hidden = all || busy;
  $('#vs-dl').textContent = ready ? 'Descargar la voz' : 'Descargar';
  $('#vs-dl-bar').hidden = !busy;
  if (busy && progress) {
    $('#vs-dl-bar').value = Math.floor((progress.got / (progress.total || 1)) * 100);
    $('#vs-dl-msg').textContent = `Descargando ${PARTS[progress.part] || 'lo necesario'}: ${Math.round(progress.got / 1048576)} de ${Math.round(progress.total / 1048576)} MB`;
  } else if (all) $('#vs-dl-msg').textContent = 'Listo: el reconocimiento de voz y la voz del compañero están en este equipo.';
  else if (ready && !busy && !downloadError) $('#vs-dl-msg').textContent = 'El reconocimiento de voz está listo; falta la voz del compañero (unos 85 MB). Sin ella, habla con la de Windows.';
  else if (!busy) $('#vs-dl-msg').textContent = downloadError;
  $('#vs-step1').dataset.done = String(all);
  const voice = spanishVoice();
  if (piper) $('#vs-voice-msg').textContent = `Lista: la voz natural del compañero (Piper, en el equipo).${voice ? ` De reserva, ${voice.name.replace(/\s*-\s*Spanish.*$/i, '')}.` : ''}`;
  else if (voice) $('#vs-voice-msg').textContent = `Lista: ${voice.name.replace(/\s*-\s*Spanish.*$/i, '')} (de Windows). La voz natural se descarga en el paso 1.`;
  else if (!voiceInstalling && !voiceNote) $('#vs-voice-msg').textContent = 'Windows no tiene ninguna voz en español: instálala con el botón (Windows te pedirá permiso de administrador; puedes cancelarlo) o desde sus ajustes. Hasta entonces, las respuestas se leen bajo la barra.';
  else if (voiceNote) $('#vs-voice-msg').textContent = voiceNote;
  $('#vs-voices').hidden = Boolean(voice);
  // El botón sale siempre: con la voz ya en Windows, deshabilitado y diciéndolo.
  $('#vs-voice-install').disabled = voiceInstalling || Boolean(voice);
  $('#vs-voice-install').textContent = voice ? 'Voz en español instalada' : voiceInstalling ? 'Instalando…' : 'Instalar la voz en español';
  $('#vs-step2').dataset.done = String(piper || Boolean(voice));
  $('#vs-go').disabled = !ready;
  $('#vs-screen').checked = Boolean(status && status.screen === true);
}

export async function openVoiceSetup() {
  paintSetup(await api.voiceCallStatus().catch(() => null));
  $('#dlg-voice-setup').showModal();
}

export function onVoiceProgress(p) {
  progress = p && typeof p === 'object' ? p : null;
  if ($('#dlg-voice-setup').open) paintSetup({ installed: false, installing: true });
}

// La voz en español: la instala Windows (pide permiso de administrador). Electron puede no verla hasta
// volver a abrir la app: entonces se dice.
async function installVoice() {
  voiceInstalling = true;
  voiceNote = 'Instalando… Windows te pedirá permiso de administrador para instalar la voz (si no ves el aviso, búscalo en la barra de tareas). Puede tardar un par de minutos.';
  paintSetup(await api.voiceCallStatus().catch(() => null));
  const res = await api.voiceInstallVoice().catch(() => ({ ok: false, error: 'No se ha podido instalar la voz.' }));
  voiceInstalling = false;
  voiceNote = res.ok ? (spanishVoice() ? '' : 'Instalada. Cierra ClaudHome y vuelve a abrirlo para que el compañero la use.') : res.error;
  paintSetup(await api.voiceCallStatus().catch(() => null));
}

async function download() {
  progress = { part: 'programa', got: 0, total: 1 };
  paintSetup({ installed: false, installing: true });
  downloadError = '';
  const res = await api.voiceInstall().catch(() => ({ ok: false, error: 'No se ha podido preparar el reconocimiento de voz.' }));
  progress = null;
  downloadError = res.ok ? '' : res.error;
  paintSetup(await api.voiceCallStatus().catch(() => null));
}

export function wireVoice() {
  $('#btn-voice').addEventListener('click', toggleCall);
  $('#vs-dl').addEventListener('click', () => { download().catch(() => {}); });
  $('#vs-voices').addEventListener('click', () => { api.voiceOpenVoices().catch(() => {}); });
  $('#vs-screen').addEventListener('change', () => { api.voiceAllowScreen($('#vs-screen').checked).catch(() => {}); });
  $('#vs-voice-install').addEventListener('click', () => { if (!voiceInstalling) installVoice().catch(() => {}); });
  $('#vs-close').addEventListener('click', () => $('#dlg-voice-setup').close());
  $('#vs-go').addEventListener('click', () => { $('#dlg-voice-setup').close(); if (!call) toggleCall(); });
  $('#voice-setup-btn').addEventListener('click', () => { openVoiceSetup().catch(() => {}); });
  if (typeof speechSynthesis !== 'undefined') speechSynthesis.addEventListener('voiceschanged', () => { if ($('#dlg-voice-setup').open) api.voiceCallStatus().then(paintSetup).catch(() => {}); });
  api.onVoiceSay(onVoiceSay);
  api.onVoiceNeeds(onVoiceNeeds);
  api.onVoiceSubmitted((tabId) => { if (call && call.tabId === tabId) call.held = false; });
  api.onVoiceProgress(onVoiceProgress);
  // Apagada, ni los cascos ni su opción en la rueda.
  $('#voice-setup-btn').hidden = true;
  api.voiceCallStatus().then((s) => { voiceOn = Boolean(s && s.enabled); $('#voice-setup-btn').hidden = !voiceOn; paintVoice(); }).catch(() => {});
  window.addEventListener('beforeunload', () => hangUp(null));
}
