// ── La boca de Amancio: la línea del botón de la llamada que se mueve cuando habla ──
// Sustituye al estado y al tiempo de la llamada, que pasan al título del botón (lo pidió el usuario el
// 2026-12-21: «una línea ecualizadora que cuando Amancio hable se mueva, como si fuera su boca»).
//   - Callado: una línea fina; mientras habla el usuario se ilumina (le está escuchando).
//   - Hablando: barras que se abren hacia arriba y hacia abajo desde el centro, más altas en el medio
//     (como unos labios), con el volumen de verdad de su voz: la de Piper pasa por un AnalyserNode
//     (voice-call.js playNext). La de Windows no deja oírla desde aquí: se mueve con un ritmo de sílabas
//     parecido. Con más volumen, más brillo.
//   - Solo se pinta mientras se mueve (a unos 30 fotogramas por segundo) y al volver a la línea se para:
//     pintar sin parar gasta CPU (ver slow-motion.js). Con «reducir animaciones», se abre sin moverse.
const BARS = 13;
const W = 64; // tamaño en la pantalla (px); el lienzo, por la densidad de píxeles
const H = 18;
const GAP = 2;
const FRAME_MS = 32;
const MID = (BARS - 1) / 2;
// Más abierta en el centro, como una boca: 1 en el medio y 0,3 en las puntas.
const SHAPE = Array.from({ length: BARS }, (_, i) => 0.3 + 0.7 * Math.cos(((i - MID) / (MID + 1)) * (Math.PI / 2)) ** 2);

// Lo que se ve de cada barra (0 a 1) con el volumen de la voz: el centro, con los graves de la voz (hasta
// unos 700 Hz), y hacia fuera, con los agudos. bins: los de getByteFrequencyData (0 a 255).
export function barsFromSpectrum(bins, rate = 22050) {
  const hz = rate / 2 / bins.length;
  const out = new Array(BARS).fill(0);
  for (let i = 0; i < BARS; i += 1) {
    const d = Math.abs(i - MID) / MID; // 0 en el centro, 1 en las puntas
    const from = Math.max(1, Math.floor((150 + d * 1800) / hz));
    const to = Math.max(from + 1, Math.floor((700 + d * 2600) / hz));
    let sum = 0;
    for (let b = from; b < to && b < bins.length; b += 1) sum += bins[b];
    // Con la curva, las sílabas fuertes la abren y lo demás la deja casi cerrada (con v * 1,6, medido en la
    // app, iba casi siempre abierta del todo).
    const v = Math.max(0, (sum / (to - from) / 255 - 0.15) / 0.85);
    out[i] = Math.min(1, SHAPE[i] * v ** 1.4 * 1.15);
  }
  return out;
}
// Sin oír la voz (la de Windows): sílabas de unos 9 por segundo que suben y bajan, con algo de variación.
export function barsFromRhythm(t) {
  const syllable = Math.abs(Math.sin(t * 9.2)) * (0.65 + 0.35 * Math.sin(t * 2.1));
  return SHAPE.map((s, i) => Math.min(1, s * (0.25 + 0.75 * syllable) * (0.85 + 0.15 * Math.sin(t * 17 + i * 1.7))));
}

export function createMouth(canvas, { raf = (f) => requestAnimationFrame(f), caf = (id) => cancelAnimationFrame(id), reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches } = {}) {
  const dpr = Math.max(1, Math.round(window.devicePixelRatio || 1));
  canvas.width = W * dpr;
  canvas.height = H * dpr;
  const ctx = canvas.getContext('2d');
  const level = new Array(BARS).fill(0);
  let analyser = null;
  let bins = null;
  let talking = false;
  let listening = false;
  let frame = 0;
  let last = 0;
  let started = 0;
  let shown = true; // con la pestaña de la llamada detrás, el botón no la enseña: no se pinta

  const color = () => getComputedStyle(canvas).color || 'rgb(127, 212, 160)';
  // El mismo color, más transparente (getComputedStyle lo da como «rgb(r, g, b)»).
  const faded = (c, a) => { const n = String(c).match(/[\d.]+/g) || ['127', '212', '160']; return `rgba(${n[0]}, ${n[1]}, ${n[2]}, ${a})`; };
  function line() {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.globalAlpha = listening ? 0.95 : 0.5;
    ctx.fillStyle = color();
    ctx.beginPath();
    ctx.roundRect(1, H / 2 - 1, W - 2, 2, 1);
    ctx.fill();
    ctx.globalAlpha = 1;
  }
  function bars() {
    const c = color();
    const bw = (W - GAP * (BARS - 1)) / BARS;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const loud = level.reduce((a, b) => a + b, 0) / BARS;
    ctx.shadowColor = c;
    ctx.shadowBlur = 2 + loud * 9; // más brillo con más volumen
    const grad = ctx.createLinearGradient(0, 0, W, 0);
    grad.addColorStop(0, faded(c, 0.45));
    grad.addColorStop(0.5, c);
    grad.addColorStop(1, faded(c, 0.45));
    ctx.fillStyle = grad;
    for (let i = 0; i < BARS; i += 1) {
      const h = Math.max(2, level[i] * (H - 2));
      ctx.beginPath();
      ctx.roundRect(i * (bw + GAP), (H - h) / 2, bw, h, Math.min(bw / 2, h / 2));
      ctx.fill();
    }
    ctx.shadowBlur = 0;
  }
  function tick(now) {
    frame = 0;
    if (now - last >= FRAME_MS) {
      last = now;
      let target;
      if (!talking) target = new Array(BARS).fill(0);
      else if (analyser) { analyser.getByteFrequencyData(bins); target = barsFromSpectrum(bins, analyser.context.sampleRate); }
      else target = barsFromRhythm((now - started) / 1000);
      // Se abre deprisa y se cierra más despacio, como una boca.
      for (let i = 0; i < BARS; i += 1) level[i] += (target[i] - level[i]) * (target[i] > level[i] ? 0.6 : 0.22);
      if (!talking && level.every((v) => v < 0.03)) { level.fill(0); line(); return; } // ya cerrada: se para
      bars();
    }
    frame = raf(tick);
  }
  const run = () => { if (!frame && shown) { last = 0; frame = raf(tick); } };
  const halt = () => { if (frame) caf(frame); frame = 0; };
  line();
  // Al cambiar entre día y noche, la línea quieta se vuelve a pintar con el color nuevo (lo vio Codex).
  if (typeof MutationObserver !== 'undefined') new MutationObserver(() => { if (!frame) { if (talking && reduced()) bars(); else line(); } }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  return {
    // Empieza o deja de hablar. source: su AnalyserNode (Piper) o null (la voz de Windows).
    talk(on, source = null) {
      talking = Boolean(on);
      if (talking) { analyser = source; bins = source ? new Uint8Array(source.frequencyBinCount) : null; started = performance.now(); }
      if (reduced()) { halt(); level.fill(0); if (talking) { SHAPE.forEach((s, i) => { level[i] = s * 0.6; }); bars(); } else line(); return; }
      run();
    },
    // El usuario está hablando: la línea se ilumina (mientras Amancio calla).
    listen(on) { if (listening === Boolean(on)) return; listening = Boolean(on); if (!frame && !talking) line(); },
    // Se ve o no (la pestaña de la llamada, delante): oculta, no se pinta, y al volver sigue donde va.
    visible(on) {
      shown = Boolean(on);
      if (!shown) { halt(); return; }
      if (reduced()) return;
      if (talking || level.some((v) => v > 0)) run();
      else line();
    },
    stop() { talking = false; analyser = null; halt(); level.fill(0); listening = false; line(); },
  };
}
