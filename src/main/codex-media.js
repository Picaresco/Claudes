// «entender_medio»: Claude no oye, y de un vídeo solo vería fotogramas sueltos si alguien se los saca.
// Codex (gpt-6.3-astra) entiende audio de forma nativa. Así que, cuando Claude lo pide:
//   · ClaudHome prepara el archivo sin instalar nada, con el Chromium de Electron, en una ventana
//     oculta sin red ni node: el sonido en WAV (16 kHz, mono) y, si es un vídeo, lo recorre hasta 4
//     veces por segundo y se queda con cada imagen en la que cambia algo (hasta 120), con su segundo;
//     así no se pierde lo que sale un instante. (GPT-6.3 Astra ve vídeo de forma nativa con su
//     herramienta video_read, pero Codex aún no la ofrece: cuando lo haga, se usará eso.)
//   · se lo da a Codex por su servidor (codex-api.js), como audio e imágenes de verdad;
//   · Codex contesta lo que se oye y se ve, y eso es lo que recibe Claude.
// El archivo sale hacia OpenAI con la cuenta de ChatGPT del usuario: queda en el «Log».
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { CODEX_EFFORT } = require('./models');
const { AT_ONCE } = require('./mcp');

const MAX_BYTES = 200 * 1024 * 1024;
const MAX_SECONDS = 20 * 60;
const MAX_FRAMES = 120;
const FRAME_WIDTH = 640;
const ASK_TIMEOUT = 10 * 60 * 1000;
const PREPARE_TIMEOUT = 3 * 60 * 1000;
const AUDIO = /\.(wav|mp3|m4a|aac|ogg|oga|opus|flac|weba)$/i;
const VIDEO = /\.(mp4|m4v|mov|webm|mkv|ogv)$/i;

const MEDIA_TOOL = {
  name: 'entender_medio',
  description: 'Pide a Codex (OpenAI) lo que se oye y se ve en un archivo de audio o de vídeo de este equipo: transcribe la voz palabra por palabra, '
    + 'describe lo que pasa en cada momento o contesta a tu pregunta sobre él. Tú no puedes oír audio; úsala siempre que necesites saber qué hay en un audio '
    + 'o en un vídeo (una grabación, una nota de voz, una reunión, un tutorial, una grabación de pantalla). ClaudHome recorre el vídeo hasta 4 veces por segundo '
    + 'y le pasa cada imagen en la que cambia algo (hasta 120), con su sonido entero. Formatos: wav, mp3, m4a, aac, ogg, opus, flac, mp4, mov, m4v, webm, mkv; hasta 200 MB y 20 minutos. '
    + 'El archivo se envía a OpenAI con la suscripción de ChatGPT del usuario y queda en el «Log»: no la uses con un archivo que el usuario no quiera compartir. '
    + 'Tarda unos segundos (un vídeo largo, más).',
  annotations: AT_ONCE,
  inputSchema: {
    type: 'object',
    properties: {
      archivo: { type: 'string', description: 'Ruta del archivo de audio o vídeo (completa, o relativa a la carpeta del proyecto).' },
      pregunta: { type: 'string', description: 'Qué quieres saber. Si no dices nada, Codex describe lo que se ve en cada momento y transcribe lo que se dice.' },
    },
    required: ['archivo'],
  },
};

// 'audio', 'video' o null, por la extensión.
const mediaKind = (name) => (AUDIO.test(name) ? 'audio' : VIDEO.test(name) ? 'video' : null);

// En qué segundos se mira el vídeo: 4 veces por segundo y, en uno largo, menos (como mucho 1200
// veces en total: uno de 20 minutos, una vez por segundo). Cada una en el centro de su tramo.
function sampleTimes(duration) {
  if (!Number.isFinite(duration) || duration <= 0) return [];
  const fps = Math.min(4, 1200 / duration);
  const n = Math.max(1, Math.floor(duration * fps));
  const step = duration / n;
  return Array.from({ length: n }, (_x, i) => Math.round((i + 0.5) * step * 100) / 100);
}
// Cuántos píxeles han cambiado de verdad entre dos imágenes pequeñas (RGBA del mismo tamaño): los
// que difieren en más de 40 en algún color. El ruido de la compresión no llega.
function changedPixels(a, b) {
  let n = 0;
  for (let i = 0; i < a.length; i += 4) {
    if (Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2])) > 40) n += 1;
  }
  return n;
}
// Si hay más imágenes de las que caben, se quedan las de los cambios mayores (la primera, siempre),
// en orden.
function pickFrames(frames, cap) {
  if (frames.length <= cap) return frames;
  const kept = new Set([...frames].sort((x, y) => y.score - x.score).slice(0, cap));
  return frames.filter((f) => kept.has(f));
}

const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const secs = (t) => `${String(t).replace('.', ',')} s`;
function mediaPrompt({ name, kind, duration, times, audio, question }) {
  return [
    `Eres los oídos y los ojos de Claude, otro asistente que no puede oír audio. Te paso ${kind === 'video' ? `un vídeo de ${clock(duration)}` : `un audio de ${clock(duration)}`}, «${name}».`,
    kind === 'video' ? `Van ${times.length} fotogramas en orden, elegidos donde cambia la imagen (el vídeo se ha mirado hasta 4 veces por segundo, así que entre dos fotogramas seguidos no cambia nada que se vea), de los segundos ${times.map(secs).join(', ')}${audio ? ', y su sonido entero' : '. El vídeo no tiene sonido'}.` : 'Va el audio entero.',
    question ? `Lo que quiere saber Claude: ${String(question).trim().slice(0, 4000)}` : `Describe ${kind === 'video' ? 'lo que se ve en cada momento (con sus segundos aproximados) y ' : ''}lo que se oye, y transcribe la voz palabra por palabra en su idioma, con tiempos aproximados.`,
    'No inventes: si algo no se ve o no se entiende, dilo. Contesta en español, salvo las transcripciones, que van tal cual.',
  ].join('\n\n');
}

// Un WAV de 16 bits y un canal con estas muestras (de -1 a 1).
function wavBytes(samples, rate) {
  const data = samples.length * 2;
  const buf = new ArrayBuffer(44 + data);
  const v = new DataView(buf);
  const str = (at, s) => { for (let i = 0; i < s.length; i += 1) v.setUint8(at + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + data, true); str(8, 'WAVE'); str(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, 'data'); v.setUint32(40, data, true);
  for (let i = 0; i < samples.length; i += 1) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, Math.round(s * 32767), true);
  }
  return new Uint8Array(buf);
}

// ── La preparación, con Electron ────────────────────────────────────
// Una ventana oculta en una sesión propia y efímera, sin node, en su zona protegida, sin red: solo
// contesta https://claudhome-media.invalid/ (la página y el archivo, que se sirve por trozos para
// poder saltar a cada segundo). Allí se saca el sonido y los fotogramas, y se devuelven.
const HOST = 'https://claudhome-media.invalid';
const PAGE = '<!doctype html><meta charset=utf-8><video id=v muted preload=auto></video><canvas id=c></canvas>';
function pageScript({ kind, maxSeconds, width }) {
  return `(async () => {
    const out = { frames: [], wav: null, duration: 0, video: false, error: null };
    try {
      const v = document.getElementById('v');
      v.src = '${HOST}/media';
      await new Promise((ok, ko) => { v.onloadedmetadata = ok; v.onerror = () => ko(new Error('formato')); });
      // Las grabaciones de pantalla o de navegador (MediaRecorder) no dicen cuánto duran hasta leerlas
      // enteras: se salta al final y entonces lo saben.
      if (v.duration === Infinity) {
        v.currentTime = 1e9;
        await new Promise((ok) => { v.onseeked = ok; setTimeout(ok, 15000); });
        v.currentTime = 0;
        await new Promise((ok) => { v.onseeked = ok; setTimeout(ok, 5000); });
      }
      out.duration = v.duration;
      out.video = v.videoWidth > 0;
      if (!Number.isFinite(v.duration) || v.duration <= 0) throw new Error('formato');
      if (v.duration > ${maxSeconds}) throw new Error('largo');
      if (out.video && ${kind === 'video'}) {
        // Se mira hasta 4 veces por segundo y se guarda cada imagen en la que cambia algo respecto a
        // la última guardada (y, aunque no cambie, una de vez en cuando).
        const times = (${sampleTimes.toString()})(v.duration);
        const changedPixels = ${changedPixels.toString()};
        const c = document.getElementById('c');
        const scale = Math.min(1, ${width} / v.videoWidth);
        c.width = Math.round(v.videoWidth * scale); c.height = Math.round(v.videoHeight * scale);
        const g = c.getContext('2d');
        const s = document.createElement('canvas'); s.width = 160; s.height = 90;
        const sg = s.getContext('2d', { willReadFrequently: true });
        const gap = Math.max(2, v.duration / 40);
        let last = null;
        let lastAt = -Infinity;
        const found = [];
        for (const t of times) {
          v.currentTime = Math.min(t, Math.max(0, v.duration - 0.01));
          await new Promise((ok) => { v.onseeked = ok; });
          sg.drawImage(v, 0, 0, 160, 90);
          const px = sg.getImageData(0, 0, 160, 90).data;
          const n = last ? changedPixels(last, px) : Infinity;
          if (n >= 20 || t - lastAt >= gap) {
            g.drawImage(v, 0, 0, c.width, c.height);
            found.push({ t, score: n >= 20 ? n : 0.5, data: c.toDataURL('image/jpeg', 0.75).split(',')[1] });
            last = px;
            lastAt = t;
          }
        }
        out.frames = (${pickFrames.toString()})(found, ${MAX_FRAMES}).map((f) => ({ t: f.t, data: f.data }));
      }
      try {
        const bytes = await (await fetch('${HOST}/media')).arrayBuffer();
        const audio = await new OfflineAudioContext(1, 1, 16000).decodeAudioData(bytes);
        const mono = new Float32Array(audio.length);
        for (let ch = 0; ch < audio.numberOfChannels; ch += 1) { const d = audio.getChannelData(ch); for (let i = 0; i < d.length; i += 1) mono[i] += d[i] / audio.numberOfChannels; }
        const wav = (${wavBytes.toString()})(mono, 16000);
        let bin = ''; for (let i = 0; i < wav.length; i += 0x8000) bin += String.fromCharCode.apply(null, wav.subarray(i, i + 0x8000));
        out.wav = btoa(bin);
      } catch { out.wav = null; } // sin pista de sonido
    } catch (err) { out.error = String(err && err.message || err); }
    return out;
  })()`;
}

// Sirve un trozo del archivo (Range), para que el vídeo pueda saltar sin leerlo entero cada vez.
function serveFile(file, request) {
  const size = fs.statSync(file).size;
  const m = /bytes=(\d*)-(\d*)/.exec(request.headers.get('range') || '');
  let start = 0;
  let end = size - 1;
  if (m) {
    if (m[1]) start = Number(m[1]);
    if (m[2]) end = Math.min(Number(m[2]), size - 1);
    if (!m[1] && m[2]) { start = Math.max(0, size - Number(m[2])); end = size - 1; }
  }
  if (start > end || start >= size) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
  const { Readable } = require('stream');
  const body = Readable.toWeb(fs.createReadStream(file, { start, end }));
  return new Response(body, {
    status: m ? 206 : 200,
    headers: { 'Content-Length': String(end - start + 1), 'Accept-Ranges': 'bytes', ...(m ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}), 'Content-Type': 'application/octet-stream' },
  });
}

// prepare(file, outDir, { kind, signal }) → { kind, duration, frames: [{ t, path }], audio: ruta o null }.
function electronPrepare({ BrowserWindow, session }) {
  return async (file, outDir, { kind, signal = null } = {}) => {
    const ses = session.fromPartition(`claudhome-media-${crypto.randomBytes(6).toString('hex')}`, { cache: false });
    await ses.protocol.handle('https', (request) => {
      const url = new URL(request.url);
      if (url.origin !== HOST) return new Response('', { status: 403 }); // nada de red
      if (url.pathname === '/') return new Response(PAGE, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
      if (url.pathname === '/media') return serveFile(file, request);
      return new Response('', { status: 404 });
    });
    for (const scheme of ['http', 'ws', 'wss', 'file']) ses.protocol.handle(scheme, () => new Response('', { status: 403 }));
    const win = new BrowserWindow({ show: false, webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, offscreen: false } });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (e) => e.preventDefault());
    const close = () => { if (!win.isDestroyed()) win.destroy(); };
    const onAbort = () => close();
    if (signal) signal.addEventListener('abort', onAbort);
    let timer = null;
    try {
      await win.loadURL(`${HOST}/`);
      const result = await Promise.race([
        win.webContents.executeJavaScript(pageScript({ kind, maxSeconds: MAX_SECONDS, width: FRAME_WIDTH }), true),
        new Promise((_ok, ko) => { timer = setTimeout(() => ko(new Error('ha tardado demasiado en prepararse')), PREPARE_TIMEOUT); }),
      ]);
      if (signal && signal.aborted) throw new Error('cancelado');
      if (result.error === 'largo') throw new Error(`Dura ${Math.round(result.duration / 60)} minutos: como mucho se pueden mandar 20 minutos. Corta el archivo y vuelve a pedirlo.`);
      if (result.error) throw new Error(`No se ha podido abrir el archivo (${result.error === 'formato' ? 'formato que no se puede leer' : result.error}).`);
      fs.mkdirSync(outDir, { recursive: true });
      const frames = result.frames.map((f, i) => {
        const p = path.join(outDir, `fotograma-${String(i + 1).padStart(2, '0')}.jpg`);
        fs.writeFileSync(p, Buffer.from(f.data, 'base64'));
        return { t: f.t, path: p };
      });
      let audio = null;
      if (result.wav) { audio = path.join(outDir, 'sonido.wav'); fs.writeFileSync(audio, Buffer.from(result.wav, 'base64')); }
      return { kind: frames.length ? 'video' : 'audio', duration: result.duration, frames, audio };
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      close();
      try { await ses.clearStorageData(); } catch { /* da igual */ }
    }
  };
}

// ── La herramienta ──────────────────────────────────────────────────
// prepare: la de arriba · server(): el Codex compartido · model(): el modelo para audio (o null) ·
// enabled(): «Codex asesora» encendido · tabs: la tabla de pestañas · busy(±1, tabId, qué): el
// indicador de Codex · record(entrada): el «Log» · tempRoot(): dónde se prepara.
function createCodexMedia({ prepare, server, model, enabled, tabs, busy = () => {}, record = () => {}, log = () => {}, tempRoot }) {
  // Lo que quedara de una vez anterior (la app se cerró a mitad), fuera.
  try { fs.rmSync(tempRoot(), { recursive: true, force: true }); } catch { /* da igual */ }
  async function understand(tabId, args = {}, signal = null) {
    const tab = tabs.get(tabId);
    if (!tab || !tab.folder) throw new Error('Esta sesión ya no está abierta en ClaudHome.');
    if (!enabled()) throw new Error('«Codex asesora» está apagado: el usuario lo enciende en la rueda de opciones de ClaudHome. Díselo.');
    const asked = typeof args.archivo === 'string' ? args.archivo.trim() : '';
    if (!asked) throw new Error('Falta el archivo (campo «archivo»).');
    const file = path.resolve(tab.folder, asked);
    let stat = null;
    try { stat = fs.statSync(file); } catch { /* no está */ }
    if (!stat || !stat.isFile()) throw new Error(`No encuentro el archivo ${file}.`);
    const kind = mediaKind(file);
    if (!kind) throw new Error(`${path.basename(file)} no es un audio ni un vídeo que se pueda mandar (wav, mp3, m4a, aac, ogg, opus, flac, mp4, mov, m4v, webm, mkv).`);
    if (stat.size > MAX_BYTES) throw new Error(`${path.basename(file)} es demasiado grande (${Math.round(stat.size / 1048576)} MB; como mucho, 200 MB).`);
    const which = model();
    if (!which) throw new Error('Codex no tiene ningún modelo de Codex que entienda audio con la cuenta del usuario (hace falta uno reciente, como GPT-6.3-Astra). Díselo.');
    const codex = server();
    if (!codex) throw new Error('Ahora mismo no se puede usar Codex para esto. Díselo al usuario.');
    const out = path.join(tempRoot(), crypto.randomBytes(6).toString('hex'));
    const name = path.basename(file);
    busy(1, tabId, 'audio o vídeo');
    const start = Date.now();
    try {
      const media = await prepare(file, out, { kind, signal });
      if (!media.audio && !media.frames.length) throw new Error(`${name} no tiene ni imagen ni sonido que se pueda leer.`);
      // Preparar puede tardar: si mientras tanto se ha apagado «Codex asesora», ya no se manda.
      if (!enabled()) throw new Error('«Codex asesora» se ha apagado mientras se preparaba el archivo: no se ha enviado nada.');
      const times = media.frames.map((f) => f.t);
      record({ tabId, kind: 'medio', target: `${name} (${media.kind === 'video' ? `vídeo: ${times.length} fotogramas${media.audio ? ' y su sonido' : ''}` : 'audio'})`, detail: `${which} · ${CODEX_EFFORT}`, dest: 'OpenAI (Codex)', external: true });
      log(`Codex: ${tabId} pide lo que hay en ${name} (${media.kind}, ${Math.round(media.duration)} s, ${times.length} fotogramas${media.audio ? ', con sonido' : ''})`);
      const result = await codex.ask({
        cwd: out, model: which, effort: CODEX_EFFORT, signal, timeout: ASK_TIMEOUT,
        prompt: mediaPrompt({ name, kind: media.kind, duration: media.duration, times, audio: Boolean(media.audio), question: args.pregunta }),
        images: media.frames.map((f) => f.path), audios: media.audio ? [media.audio] : [],
      });
      if (result.unavailable) throw new Error('Ahora mismo no se puede usar Codex para esto. Díselo al usuario.');
      if (result.aborted) throw new Error('Se ha cancelado.');
      if (result.timedOut) throw new Error('Codex ha tardado demasiado y se ha parado. Si el archivo es largo, prueba con un trozo.');
      if (!result.ok || !result.message) throw new Error(`Codex no ha podido contestar${result.failure ? `: ${result.failure}` : '.'}`);
      log(`Codex: ${name} entendido en ${Math.round((Date.now() - start) / 1000)} s`);
      const seen = media.kind === 'video' ? `ha visto y escuchado ${name} (${times.length} fotogramas, elegidos donde cambia la imagen mirándolo hasta 4 veces por segundo${media.audio ? ', y su sonido' : ', sin sonido'})` : `ha escuchado ${name}`;
      return `Codex (${which}, razonamiento ${CODEX_EFFORT}, ${result.seconds} s) ${seen}:\n\n${result.message}`;
    } finally {
      busy(-1, tabId, 'audio o vídeo');
      try { fs.rmSync(out, { recursive: true, force: true }); } catch { /* se borrará con la carpeta temporal */ }
    }
  }
  return { understand };
}

module.exports = { MEDIA_TOOL, mediaKind, sampleTimes, changedPixels, pickFrames, MAX_FRAMES, mediaPrompt, wavBytes, electronPrepare, createCodexMedia, MAX_BYTES, MAX_SECONDS };
