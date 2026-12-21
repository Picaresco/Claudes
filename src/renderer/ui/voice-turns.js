// Conversación por voz: lo que dice el usuario, junto, y cuándo se cierra su turno (entonces Amancio, el
// compañero de voz, le manda a Claude el encargo que ha escrito: ui/voice-call.js).
// El detector de voz (voice-vad.js) avisa cuando empieza y deja de hablar, y Whisper da después el texto
// de cada trozo. Cada trozo tiene su sitio, en el orden en que se dijo, aunque las transcripciones lleguen
// desordenadas; lo que llega de un mensaje ya enviado o descartado se tira.
// Cuándo se cierra: lo decide el modelo de decisión con cada trozo (decided): si el usuario ha terminado
// y es para el asistente, enseguida (GRACE_MS, por si sigue); si va a seguir, se espera hasta LONG_MS; si
// no es para él, se descarta. Sin decisión (tarda o falla), la regla fija: QUIET_MS desde la última
// palabra. deliver(texto, why) dice por qué: «done», «quiet» o «long» (iba a seguir y se ha callado:
// entonces no sale ningún encargo).
// Si Claude está preguntando algo en la pantalla (canSend da false), se espera: nunca se escribe encima de
// un permiso. Sin dependencias de la ventana, para probarlo con relojes de mentira (voz-turnos.test.js).

export const QUIET_MS = 4500; // lo que pidió el usuario: «una pausa de 4 o 5 segundos»
export const GRACE_MS = 700; // ha terminado: lo que se espera por si aún sigue
export const LONG_MS = 8000; // va a seguir: lo que se espera como mucho
const LATE_MS = 400; // la transcripción llega tras el silencio: se espera a ella de poco en poco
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
  const gone = new Set(); // los trozos de mensajes ya enviados o descartados
  let speaking = false;
  let version = 0; // cambia con cada trozo: una decisión vieja no vale
  let turn = 0; // cambia con cada mensaje que sale o se descarta: los trozos con el mismo son del mismo turno
  let waited = 0;
  let timer = null;
  let why = 'quiet'; // por qué se cierra: «done» (ha terminado), «long» (iba a seguir) o «quiet» (sin decisión)

  const joined = () => cleanSpoken(parts.map((p) => p.text || '').join(' '));
  const arm = (ms) => { if (timer) clearTimer(timer); timer = setTimer(fire, Math.max(0, ms)); };
  const stop = () => { if (timer) clearTimer(timer); timer = null; };
  const forget = () => { for (const p of parts) if (p.id !== null) gone.add(p.id); parts = []; waited = 0; version += 1; turn += 1; };

  function fire() {
    timer = null;
    if (speaking) return; // ha vuelto a hablar: se espera a que pare
    if (parts.some((p) => p.text === null) && waited < LATE_MAX) { waited += LATE_MS; arm(LATE_MS); return; }
    const text = joined();
    if (!text) { forget(); return; }
    if (!canSend()) { arm(BLOCKED_MS); return; }
    forget();
    deliver(text, why);
  }

  return {
    // id: el del trozo (sin él, va al final).
    speechStarted(id = null) { speaking = true; if (!parts.some((p) => p.id !== null && p.id === id)) parts.push({ id, text: null }); version += 1; stop(); },
    // silentMs: lo que hace de su última palabra (el detector se da cuenta un poco después).
    speechStopped(silentMs = 0) { speaking = false; waited = 0; why = 'quiet'; arm(quietMs - silentMs); },
    // La transcripción de un trozo (vacía: no cuenta, p. ej. el eco del compañero).
    heard(id, text) {
      if (id !== null && gone.has(id)) return;
      const said = String(text || '').trim();
      const slot = parts.find((p) => p.id !== null && p.id === id) || parts.find((p) => p.text === null && p.id === null);
      if (slot) slot.text = said;
      else if (said) parts.push({ id, text: said });
      version += 1;
    },
    // Lo que se lleva dicho, con su versión (para pedir la decisión) y su turno.
    snapshot() { return { text: joined(), version, turn }; },
    // La decisión para esa versión: { done, forClaude } o null (entonces, la regla fija).
    decided(forVersion, verdict) {
      if (forVersion !== version || speaking || !verdict) return false;
      if (!verdict.forClaude) { stop(); forget(); return true; }
      why = verdict.done ? 'done' : 'long';
      arm(verdict.done ? GRACE_MS : LONG_MS);
      return true;
    },
    get text() { return joined(); },
    get speaking() { return speaking; },
    // Al colgar: lo que no ha salido se descarta.
    reset() { stop(); forget(); speaking = false; },
  };
}

// ¿Se dice lo que ha pensado el compañero? Solo si el modelo de decisión dice que has terminado y que es
// para Claude; si no, sigue escuchando o era otra conversación. Sin decisión (ha tardado o ha fallado), se
// habla: mejor contestar que quedarse callado.
export const mayAnswer = (verdict) => !verdict || (verdict.done === true && verdict.forClaude === true);

// ¿Es el eco del compañero? Su voz sale por el altavoz y puede volver al micrófono: si casi todo lo que se
// ha oído (el 70 % de las palabras, o todas si son pocas) lo acaba de decir el compañero, no se toma por
// algo del usuario. recent: lo que ha dicho en los últimos segundos.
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
// permiso, así que no se pulsa y el texto se queda escrito, a la vista. → llama a done(enviado, quedaEscrito).
// landed(): si lo pegado se ve donde escribe Claude. Si no (se lo ha quedado un panel que no se reconoce),
// no se pulsa Intro: done(false, false, 'unseen').
// Se mira hasta tres veces más (la terminal puede tardar en pintarlo).
export function sendSpoken({ text, paste, enter, stillOk, landed = () => true, done = () => {}, delay = 400, setTimer = setTimeout }) {
  if (!stillOk()) { done(false); return; }
  paste(text);
  let tries = 0;
  const check = () => {
    if (!stillOk()) { done(false, true); return; } // ya pegado: se queda escrito
    if (!landed()) {
      tries += 1;
      if (tries > 3) { done(false, false, 'unseen'); return; }
      setTimer(check, delay);
      return;
    }
    enter();
    done(true);
  };
  setTimer(check, delay);
}

// Lo que dice el compañero llega a trozos: se lee en voz alta por frases enteras, según se completan.
// → { push(delta) → las frases ya completas, end() → lo que quede }.
export function createSentences() {
  let buf = '';
  return {
    push(delta) {
      buf += String(delta || '');
      const out = [];
      const re = /[^.!?…]*[.!?…]+\s+/g;
      let m;
      let at = 0;
      while ((m = re.exec(buf))) { out.push(m[0].trim()); at = re.lastIndex; }
      buf = buf.slice(at);
      return out.filter(Boolean);
    },
    end() { const rest = buf.trim(); buf = ''; return rest ? [rest] : []; },
  };
}

// ¿Habla el usuario de lo que tiene en la pantalla? Entonces ClaudHome le pasa a Claude una captura (con
// su permiso). Palabras claras, para no hacer fotos de más: «pantalla», «captura», «mira esto», «fíjate
// en esto», «lo que ves / sale / se ve».
// Sin \b: no entiende las tildes («aquí» no acabaría en límite de palabra); se mira que no haya letras al lado.
const SCREEN_WORDS = /(?<!\p{L})(pantallas?|pantallazo|captura|f[ií]jate (en )?(esto|eso|aqu[ií]|lo que)|mira (esto|eso|aqu[ií]|lo que)|lo que (ves|veo|sale|se ve|tengo delante))(?!\p{L})/iu;
// «No mires mi pantalla», «no hagas una captura»: un «no» hasta tres palabras antes es no pedirla (lo vio
// Codex: con el permiso dado, se habría hecho la foto).
const SCREEN_NO = /(?<!\p{L})no\s+(?:\p{L}+\s+){0,3}?(pantallas?|pantallazo|captura|mires|veas|f[ií]jes)(?!\p{L})/iu;
export const wantsScreen = (text) => { const t = String(text || '').normalize('NFC'); return SCREEN_WORDS.test(t) && !SCREEN_NO.test(t); };

// ── Lo que Claude Code pone en la pantalla para que el usuario elija ──
// De las últimas líneas de la terminal: el título, la pregunta y las opciones numeradas, tal cual salen
// (con la descripción que llevan debajo). Visto con la 2.1.353: un permiso («Create file · prueba.txt ·
// Do you want to create prueba.txt? · ❯ 1. Yes · 2. Yes, and switch to accept edits… · 3. No») y una
// pregunta («Ask · Color botón · ¿De qué color…? · ❯ 1. Rojo / Botón de color rojo · … · 4. Type something
// else»). Solo vale si debajo está el pie de Claude Code («esc to cancel», «enter to select»…): una lista
// numerada de la salida de una orden no es una pregunta. → { title, question, options: [{ n, text,
// selected }] } o null si no hay opciones a la vista.
const OPTION = /^(\s*)(❯\s*)?(\d{1,2})\.\s+(.+?)\s*$/;
const RULE = /^[\s─━╌┄═│╭╮╰╯▎●⎿]*$/;
const FOOTER = /esc to cancel|enter to select|to navigate|tab to amend/i;
// «↑ 55 more lines»: el resto de un archivo largo que no cabe, entre las opciones y el pie (visto con la
// terminal estrecha, con el panel «Actividad» abierto). No es parte de ninguna opción.
const MORE = /^\s*[↑↓]\s*\d+\s+more\s+lines?\s*$/i;
export function screenChoices(lines) {
  const rows = (Array.isArray(lines) ? lines : []).slice(-60).map((l) => String(l || '').replace(/\s+$/, ''));
  // El último bloque que empieza por «1.» y sigue con «2.».
  let start = -1;
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const m = rows[i].match(OPTION);
    if (m && m[3] === '1' && rows.slice(i + 1).some((r) => { const o = r.match(OPTION); return o && o[3] === '2'; })) { start = i; break; }
  }
  if (start < 0) return null;
  const options = [];
  let indent = 0;
  let footer = false; // el pie de Claude Code («esc to cancel»…): sin él, es una lista cualquiera de la salida
  for (let i = start; i < rows.length; i += 1) {
    const row = rows[i];
    if (MORE.test(row)) continue;
    // Entre la última opción y el pie puede haber una fila en blanco (permisos de la 2.1.353, visto el
    // 2026-12-20 con Grep, Glob y PowerShell): se mira la siguiente con algo.
    if (!row.trim()) {
      let next = i + 1;
      while (next < rows.length && !rows[next].trim()) next += 1;
      footer = next < rows.length && FOOTER.test(rows[next]);
      break;
    }
    if (FOOTER.test(row)) { footer = true; break; }
    const m = row.match(OPTION);
    if (m && Number(m[3]) === options.length + 1) {
      indent = m[1].length + (m[2] ? m[2].length : 0);
      options.push({ n: options.length + 1, text: m[4], selected: Boolean(m[2]) });
    } else if (options.length && row.search(/\S/) > indent) {
      // Una descripción (con más sangría).
      options[options.length - 1].text += ` (${row.trim()})`;
    } else if (options.length && !OPTION.test(row)) {
      // El resto de una opción larga que la terminal ha partido.
      options[options.length - 1].text += ` ${row.trim()}`;
    } else break;
  }
  if (options.length < 2 || !footer) return null;
  // Encima: la pregunta y, más arriba, el título (lo que va a hacer), hasta una raya.
  const above = [];
  for (let i = start - 1; i >= 0 && above.length < 4; i -= 1) {
    const row = rows[i].trim();
    if (!row) continue;
    if (RULE.test(row) || /^[╌─]{3,}/.test(row)) break;
    above.unshift(row.replace(/^[│▎●⎿]\s*/, ''));
  }
  const question = above.length ? above[above.length - 1] : '';
  const title = above.slice(0, -1).join(' · ');
  return { title, question, options: options.map((o) => ({ ...o, text: o.text.slice(0, 200) })) };
}

// Lo que se le cuenta al compañero de esas opciones, en texto.
export function describeChoices(choices) {
  if (!choices) return '';
  const head = [choices.title, choices.question].filter(Boolean).join(' · ');
  const opts = choices.options.map((o) => `${o.n}) ${o.text}${o.selected ? ' [marcada]' : ''}`).join('; ');
  return `En la pantalla${head ? `: «${head}»` : ''}. Opciones (${choices.options.length}): ${opts}.`;
}

// ── Mientras Claude trabaja ──
// El contador que pone Claude Code debajo de lo que hace: «✽ Fiddle-faddling… (10s · ↓ 1.1k tokens)»
// (visto con la 2.1.353). → «10s · 1.1k tokens» o ''.
const SPINNER = /^\s*\S\s+[^()]{1,60}…\s*\(([^()]*\d+\s*[smh][^()]*)\)/u;
export function spinnerStatus(lines) {
  const rows = Array.isArray(lines) ? lines.slice(-30) : [];
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const m = String(rows[i] || '').match(SPINNER);
    if (m) return m[1].replace(/[↓↑]/g, '').replace(/\s+/g, ' ').replace(/\s*·\s*esc.*$/i, '').trim();
  }
  return '';
}


// El panel de /btw en la pantalla. Claude Code 2.1.353 lo pinta de dos formas (en las pruebas del 2026-12-20,
// en recuadro con la cuenta añadida y en línea con la principal; no se sabe de qué depende):
// - «en línea»: «/btw pregunta», «✽ Answering…» mientras piensa, la respuesta con sangría y el pie
//   «c to copy · f to fork · esc to close» («↑/↓ to scroll · …» si no cabe, con «↓» al final de la
//   última fila). Se cierra con Esc (Ctrl+X X no hace nada).
// - «recuadro»: a la derecha o debajo, tras un «│», con la pregunta tras «❯», la respuesta tras «●»,
//   «↑ 1 more · ↓ 64 more» si no cabe y su propia casilla «❯ Ask a side question ⏎», que se queda con lo
//   que se escribe: lo dicho después iría a parar ahí y no a Claude (pasó en la prueba del usuario del
//   2026-12-20). Pie: «esc to stop · ctrl+x x to close» mientras piensa y «esc to go back · …» con la
//   respuesta. Esc solo devuelve el cursor a Claude y deja el recuadro («ctrl+x tab to type here · /btw
//   to hide»); se cierra con Ctrl+X X. En las dos, Av Pág baja la respuesta.
// → { open, kind ('line' | 'box'), ready, answer (lo que se ve), more (queda más abajo), focused }.
const CLOSED = { open: false, kind: '', ready: false, answer: '', more: false, focused: false };
const RULE_ROW = /^[─━╌▔]{3,}$/;
const BOX_FOOTER = /esc to stop|esc to go back|ctrl\+x tab to type here|ctrl\+x x to close/i;
// El pie en línea cambia: «esc to close», «c to copy · f to fork · esc to close», con «↑/↓ to scroll · »
// delante si no cabe y, tras dos preguntas, «tab to browse · c to copy · f to fork · x to clear history · esc
// to close» (visto el 2026-12-20). Siempre «tecla to acción», separadas por «·», y acaba en «esc to close».
const LINE_FOOTER = /^\s*(?:[^·]{1,24} to [^·]{1,24} · ){0,8}esc to close\s*$/i;
const tidy = (rows) => rows.join(' ').replace(/\s+/g, ' ').trim().slice(0, 4000);
function btwBox(rows, input) {
  const at = rows[input].indexOf('Ask a side question');
  const col = rows[input].lastIndexOf('│', at);
  // Lo de cada fila tras el borde del recuadro (o null si la fila no es del recuadro). El borde puede
  // quedar una o dos posiciones antes si a la izquierda hay letras anchas.
  const inside = (row) => {
    if (col < 0) return row;
    let best = -1;
    for (let i = row.indexOf('│'); i >= 0; i = row.indexOf('│', i + 1)) if (Math.abs(i - col) <= 4 && (best < 0 || Math.abs(i - col) < Math.abs(best - col))) best = i;
    return best < 0 ? null : row.slice(best + 1).replace(/[\s│╮╯]+$/, '');
  };
  const footer = rows.slice(input + 1, input + 4).map((r) => inside(r) || '').join(' ');
  const known = BOX_FOOTER.test(footer);
  const body = [];
  let more = false;
  for (let i = input - 1; i >= 0; i -= 1) {
    const r = inside(rows[i]);
    if (r === null || /✕|╭/.test(r)) break;
    const t = r.trim();
    if (RULE_ROW.test(t)) continue;
    if (/^[↑↓]\s*\d+\s+more\b/.test(t)) { more = /↓\s*\d+\s+more/.test(t); continue; }
    body.unshift(t);
  }
  const thinking = /esc to stop/i.test(footer) || body.some((t) => /Answering(…|\.\.\.)/i.test(t));
  const dot = body.findIndex((t) => /^●\s/.test(t));
  // La respuesta empieza en el «●». Sin él: si se ve la pregunta («❯»), tras su primera fila en blanco (una
  // respuesta que empiece por una lista o una tabla puede no llevarlo: en la prueba del usuario del
  // 2026-12-20 una respuesta de 2,9 s no se vio en 60 s); si no se ve, ya se ha bajado y todo es respuesta.
  let from = dot;
  if (from < 0) {
    const ask = body.findIndex((t) => /^❯\s/.test(t));
    if (ask < 0) from = 0;
    else { const gap = body.slice(ask).findIndex((t) => !t); from = gap < 0 ? body.length : ask + gap; }
  }
  const lines = body.slice(from).map((t) => t.replace(/^●\s+/, ''));
  const answer = thinking ? '' : tidy(lines);
  // La forma del panel, sin su texto: para el registro si no se reconoce la respuesta.
  const shape = `${body.length} filas, ${dot >= 0 ? 'con' : 'sin'} «●», pie «${footer.replace(/\s+/g, ' ').trim().slice(0, 80)}»`;
  return { open: true, kind: 'box', ready: Boolean(answer), answer, more, focused: !/ctrl\+x tab to type here/i.test(footer), lines, known, shape };
}
export function btwPanel(lines) {
  const rows = (Array.isArray(lines) ? lines : []).slice(-60).map((l) => String(l || '').replace(/\s+$/, ''));
  // Solo cuenta lo que tiene forma de panel (la casilla tras su borde y un pie de los suyos; en línea, su
  // pie como última fila): si Claude escribe esas palabras al explicar /btw, no se le pulsa nada.
  // La casilla puede quedar lejos del final si Claude pide un permiso debajo (visto el 2026-12-20).
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    if (!/│\s*❯\s*Ask a side question/.test(rows[i])) continue;
    const box = btwBox(rows, i);
    if (box.known) { delete box.known; return box; }
  }
  const filledRows = rows.filter((r) => r.trim());
  if (!filledRows.length || !LINE_FOOTER.test(filledRows[filledRows.length - 1])) return CLOSED;
  let start = -1;
  // xterm marca la fila de «/btw» como continuación de la raya «▔▔▔» de encima (visto el 2026-12-20): si
  // alguien las junta, la raya va delante.
  for (let i = rows.length - 1; i >= 0; i -= 1) if (/^\s*(?:[▔─━]+\s*)?\/btw\s/.test(rows[i])) { start = i; break; }
  if (start < 0) return CLOSED;
  let footer = -1;
  for (let i = start + 1; i < rows.length; i += 1) if (/esc to close/i.test(rows[i])) { footer = i; break; }
  if (footer < 0) return CLOSED;
  // La pregunta puede ocupar más de una fila: la respuesta empieza tras la primera fila en blanco.
  let from = start + 1;
  const blank = rows.slice(start + 1, footer).findIndex((r) => !r.trim());
  if (blank >= 0) from = start + 1 + blank;
  const body = rows.slice(from, footer);
  if (body.some((r) => /Answering(…|\.\.\.)/i.test(r))) return { ...CLOSED, open: true, kind: 'line' };
  const filled = body.filter((r) => r.trim());
  const more = filled.length > 0 && /\s↓$/.test(filled[filled.length - 1]);
  const kept = body.map((r) => r.replace(/\s+[↑↓]$/, '').trim()).filter((t) => !RULE_ROW.test(t));
  const answer = tidy(kept);
  return { open: true, kind: 'line', ready: Boolean(answer), answer, more, focused: true, lines: kept };
}

// ¿Se ve lo pegado en las últimas filas? Basta el principio (sin contar espacios), o «[Pasted text…», que es
// como Claude Code enseña lo largo. Las filas, ya juntadas si la terminal las partió.
export function pastedVisible(lines, text) {
  const squash = (s) => String(s || '').replace(/\s+/g, '');
  const head = squash(text).slice(0, 16);
  if (!head) return true;
  const tail = (Array.isArray(lines) ? lines : []).slice(-15).map(squash).join('');
  return tail.includes(head) || /\[Pastedtext/i.test(tail);
}

// Lo que hay escrito en la casilla de Claude Code: las filas entre las dos últimas rayas «────» de abajo,
// sin el «❯». → { row, text } (row: la fila de la casilla, para mirar si es la sugerencia en gris), o
// null si no se ve la casilla. Hace falta tras parar a Claude: la 2.1.353 vuelve a poner ahí lo que se le
// había pedido y lo que se escribía detrás salía junto (prueba del usuario del 2026-12-21).
const BOX_RULE = /^\s*─{20,}\S*\s*$/;
export function promptBox(lines) {
  const rows = (Array.isArray(lines) ? lines : []).map((l) => String(l || '').replace(/\s+$/, ''));
  let bottom = -1;
  for (let i = rows.length - 1; i >= Math.max(0, rows.length - 12); i -= 1) if (BOX_RULE.test(rows[i])) { bottom = i; break; }
  if (bottom < 0) return null;
  let top = -1;
  for (let i = bottom - 1; i >= Math.max(0, bottom - 12); i -= 1) if (BOX_RULE.test(rows[i])) { top = i; break; }
  if (top < 0 || !/^\s*❯/.test(rows[top + 1] || '')) return null;
  const text = rows.slice(top + 1, bottom).join(' ').replace(/^\s*❯\s?/, '').replace(/\s+/g, ' ').trim();
  return { row: top + 1 - rows.length, text };
}

// Al bajar la respuesta con Av Pág, cada pantalla repite parte de la anterior (o ninguna): se juntan
// quitando lo repetido (lo más largo que acaba una y empieza la otra).
export function joinScrolled(prev, next) {
  const a = Array.isArray(prev) ? prev : [];
  const b = Array.isArray(next) ? next : [];
  for (let k = Math.min(a.length, b.length); k > 0; k -= 1) {
    let same = true;
    for (let j = 0; j < k && same; j += 1) same = a[a.length - k + j] === b[j];
    if (same && b.slice(0, k).some((t) => t)) return a.concat(b.slice(k));
  }
  return a.concat(b);
}
export const answerText = tidy;

// Lo de ClaudHome que Amancio puede manejar cuando el usuario se lo pide (accion «app»; la misma lista,
// en src/main/voice-companion.js APP_COMMANDS): el nombre → qué parte y si se enciende (o abre) o se
// apaga (o cierra). «day»: el modo día (true) o noche (false).
const APP = {
  superpowers_activar: ['superpowers', true], superpowers_desactivar: ['superpowers', false],
  flujo_abrir: ['workflow', true], flujo_cerrar: ['workflow', false],
  contexto_abrir: ['context', true], contexto_cerrar: ['context', false],
  actividad_abrir: ['activity', true], actividad_cerrar: ['activity', false],
  terminal_abrir: ['terminal', true], terminal_cerrar: ['terminal', false],
  modo_dia: ['day', true], modo_noche: ['day', false],
};
export const APP_NAMES = Object.keys(APP);
export function appCommand(name) {
  const hit = Object.prototype.hasOwnProperty.call(APP, name) ? APP[name] : null;
  return hit ? { what: hit[0], on: hit[1] } : null;
}
// Cómo está ahora, en palabras, para que Amancio sepa qué hay abierto antes de tocar nada.
export function appStateText(st) {
  if (!st) return '';
  const yes = (v, a, b) => (v ? a : b);
  return [
    `SuperPowers: ${yes(st.superpowers, 'activado', 'desactivado')}`,
    `el flujo (el mapa del proyecto): ${yes(st.workflow, st.workflowNote ? `abierto, ${st.workflowNote}` : 'abierto', 'cerrado')}`,
    `el panel Contexto: ${yes(st.context, 'abierto', 'cerrado')}`,
    `el panel Actividad: ${yes(st.activity, 'a la vista', 'oculto')}`,
    `la terminal: ${yes(st.terminal, 'abierta', 'cerrada')}`,
    `modo ${yes(st.day, 'día', 'noche')}`,
  ].join('; ') + '.';
}
