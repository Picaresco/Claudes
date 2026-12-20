// Conversación por voz: lo que dice el usuario, junto y entregado a Claude con sus palabras tal cual.
// OpenAI avisa cuando empieza y deja de hablar y, un momento después, da la transcripción de cada trozo.
// Cada trozo tiene su sitio, en el orden en que se dijo (item_id), aunque las transcripciones lleguen
// desordenadas. Si el usuario hace una pausa corta y sigue, lo nuevo se suma al mismo mensaje; tras QUIET_MS de
// silencio (y con todo transcrito) se entrega. Si Claude está preguntando algo en la pantalla
// (canSend da false), se espera: nunca se escribe encima de un permiso. Sin dependencias de la
// ventana, para probarlo con relojes de mentira (voz-turnos.test.js).

export const QUIET_MS = 4500; // lo que pidió el usuario: «una pausa de 4 o 5 segundos»
const LATE_MS = 700; // la transcripción llega tras el silencio: se espera a ella de poco en poco
const LATE_MAX = 6000; // hasta aquí; lo que no llegue, no se espera más
const BLOCKED_MS = 2000; // con una pregunta en pantalla, se vuelve a mirar cada tanto
const MAX_CHARS = 4000;

// El texto que va a la sesión: una sola línea, sin caracteres de control y sin los signos con los que
// Claude Code empieza una orden (/ , ! o #): lo dicho siempre es un mensaje, nunca una orden.
export function cleanSpoken(text) {
  const flat = String(text || '').replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return flat.replace(/^[/!#\s]+/, '').slice(0, MAX_CHARS).trim();
}

export function createTurns({ deliver, canSend = () => true, quietMs = QUIET_MS, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let parts = []; // los trozos de este mensaje, en orden: { id, text } (text null: aún sin transcribir)
  let speaking = false;
  let waited = 0;
  let timer = null;

  const joined = () => cleanSpoken(parts.map((p) => p.text || '').join(' '));
  const arm = (ms) => { if (timer) clearTimer(timer); timer = setTimer(fire, ms); };
  const stop = () => { if (timer) clearTimer(timer); timer = null; };

  function fire() {
    timer = null;
    if (speaking) return; // ha vuelto a hablar: se espera a que pare
    if (parts.some((p) => p.text === null) && waited < LATE_MAX) { waited += LATE_MS; arm(LATE_MS); return; }
    const text = joined();
    if (!text) { parts = []; return; }
    if (!canSend()) { arm(BLOCKED_MS); return; }
    parts = [];
    waited = 0;
    deliver(text);
  }

  return {
    // id: el item_id de OpenAI de ese trozo (sin él, va al final).
    speechStarted(id = null) { speaking = true; parts.push({ id, text: null }); stop(); },
    speechStopped() { speaking = false; waited = 0; arm(quietMs); },
    // La transcripción de un trozo (vacía: no cuenta, p. ej. el eco del compañero). Si ya no habla y no
    // hay nada esperando, se cuenta desde aquí.
    heard(id, text) {
      const said = String(text || '').trim();
      const slot = parts.find((p) => p.id !== null && p.id === id) || parts.find((p) => p.text === null && p.id === null);
      if (slot) slot.text = said;
      else if (said) parts.push({ id, text: said });
      if (!speaking && !timer && parts.some((p) => p.text)) arm(quietMs);
    },
    // Lo que se lleva dicho y aún no ha salido (para enseñarlo).
    get text() { return joined(); },
    get speaking() { return speaking; },
    // Al colgar: lo que no ha salido se descarta.
    reset() { stop(); parts = []; waited = 0; speaking = false; },
  };
}

// ¿Es el eco del compañero? Su voz sale por el altavoz y puede volver al micrófono aunque la ventana
// cancele el eco: si casi todo lo que se ha oído (el 70 % de las palabras, o todas si son pocas) lo acaba
// de decir el compañero, no se toma por algo del usuario. recent: lo que ha dicho en los últimos segundos.
const words = (text) => String(text || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/[^a-z0-9ñ\s]/g, ' ').split(/\s+/).filter(Boolean);
export function isEcho(heard, recent) {
  const said = words(heard);
  if (!said.length) return false;
  const spoken = new Set(recent.flatMap(words));
  if (!spoken.size) return false;
  const found = said.filter((w) => spoken.has(w)).length;
  return said.length <= 3 ? found === said.length && said.length >= 2 : found / said.length >= 0.7;
}

// Escribir lo dicho en la sesión: pegarlo y, un momento después, Intro. Justo antes de Intro se vuelve a
// mirar (stillOk): si mientras tanto Claude ha sacado un permiso o se ha colgado, ese Intro aceptaría el
// permiso, así que no se pulsa y el texto se queda escrito, a la vista. → llama a done(enviado).
export function sendSpoken({ text, paste, enter, stillOk, done = () => {}, delay = 400, setTimer = setTimeout }) {
  if (!stillOk()) { done(false); return; }
  paste(text);
  setTimer(() => {
    if (!stillOk()) { done(false); return; }
    enter();
    done(true);
  }, delay);
}

// Lo gastado en una llamada, de lo que cuenta OpenAI en cada respuesta (response.done → usage). Precios de
// gpt-realtime-2.1 en dólares por millón de tokens, de la página de precios de OpenAI (2026-12-20).
export const PRICES = { audioIn: 32, audioCached: 0.4, audioOut: 64, textIn: 4, textCached: 0.4, textOut: 24 };
export function addUsage(total, usage) {
  const t = total || { audioIn: 0, audioCached: 0, audioOut: 0, textIn: 0, textCached: 0, textOut: 0 };
  if (!usage || typeof usage !== 'object') return t;
  const n = (v) => (Number.isFinite(v) && v > 0 ? v : 0);
  const inp = usage.input_token_details || {};
  const cached = inp.cached_tokens_details || {};
  const out = usage.output_token_details || {};
  const audioCached = n(cached.audio_tokens);
  const textCached = n(cached.text_tokens);
  return {
    audioIn: t.audioIn + Math.max(0, n(inp.audio_tokens) - audioCached),
    audioCached: t.audioCached + audioCached,
    audioOut: t.audioOut + n(out.audio_tokens),
    textIn: t.textIn + Math.max(0, n(inp.text_tokens) - textCached),
    textCached: t.textCached + textCached,
    textOut: t.textOut + n(out.text_tokens),
  };
}
// → dólares (aproximado: no cuenta la transcripción, que OpenAI cobra aparte y por minuto).
export const usageCost = (u) => (u ? Object.keys(PRICES).reduce((sum, k) => sum + (u[k] || 0) * PRICES[k], 0) / 1e6 : 0);
