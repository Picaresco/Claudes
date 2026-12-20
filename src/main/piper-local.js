// La voz del compañero en el propio equipo, con Piper (voz neuronal, sin conexión): más natural que las
// voces de Windows. El usuario la eligió de oído el 2026-12-20 (davefx, frente a Helena y sharvard).
// Medido ese día en su equipo: arranca en 0,3 s y cada frase está lista en 0,13-0,5 s (unas 15 veces más
// rápido de lo que dura).
//   - Instalar: con la misma descarga que Whisper (las tarjetas de la voz), se baja una versión fijada del
//     programa (release 2023.11.14-2 de rhasspy/piper, MIT; el proyecto está archivado y no tendrá más
//     versiones para Windows) y la voz es_ES davefx medium (CC0) de rhasspy/piper-voices en el commit de
//     su v1.0.0: las voces de ahora usan un formato que ese programa no entiende («"aɪ" is not a single
//     codepoint»). Solo se usan si su huella SHA-256 es la de aquí. Del paquete se sacan solo el programa,
//     sus 4 DLL y los 6 datos del español de espeak-ng (comprobado: los mismos fonemas que con el paquete
//     entero, con números, fechas y palabras en inglés), y se comprueban también antes de cada arranque,
//     sin nada de más en su carpeta.
//   - Hablar: un proceso abierto mientras dura la llamada (--json-input): cada frase va en una línea y
//     Piper deja su WAV en una carpeta propia y dice su ruta. De una en una y con un tope de tiempo.
// @ts-check
const path = require('path');
const crypto = require('crypto');
const { spawn: nodeSpawn } = require('child_process');
const { removeTree, removeTreeAsync, disk } = require('./fs-tree');
const { sha256, download: fetchTo, runToEnd, onlyExpected } = require('./pinned-download');
const { killTree } = require('./haiku');

const RELEASE = '2023.11.14-2';
const BIN_URL = `https://github.com/rhasspy/piper/releases/download/${RELEASE}/piper_windows_amd64.zip`;
const BIN_SHA = 'f3c58906402b24f3a96d92145f58acba6d86c9b5db896d207f78dc80811efcea';
const BIN_BYTES = 22477236;
const VOICES_COMMIT = '375a0fe641dea077c2a47b4e9a056d6da521eed3'; // la v1.0.0 de rhasspy/piper-voices
const VOICE = 'es_ES-davefx-medium';
const VOICE_BASE = `https://huggingface.co/rhasspy/piper-voices/resolve/${VOICES_COMMIT}/es/es_ES/davefx/medium/${VOICE}`;
const MODEL_SHA = '6658b03b1a6c316ee4c265a9896abc1393353c2d9e1bca7d66c2c442e222a917';
const MODEL_BYTES = 63201294;
const CONFIG_SHA = '0e0dda87c732f6f38771ff274a6380d9252f327dca77aa2963d5fbdf9ec54842';
const CONFIG_BYTES = 4817;
// Lo único que se saca del paquete (dentro de «piper/»), con su huella.
const FILES = {
  'piper.exe': '96f3da3811151580073e40bb4dd20eb0fb8115f5f5f76e2fb54282b3edfa5c1f',
  'piper_phonemize.dll': '4b5f344b2f31204a8a94a0bf485f93e4971671e81188a0d67f326e113bfb0b2e',
  'espeak-ng.dll': '9588480f8197df62fd8461a8431f8eaec6e8e7749c5ffcbe7fee656fe40a2189',
  'onnxruntime.dll': 'a630f67f4a82b6689e4178bf81d362d945522dd907b2a92cb43cebf72c83a06f',
  'onnxruntime_providers_shared.dll': '71705b9bd76baced583eb37fe5ec2101946b4de50f1e9bdb156109f7e8082980',
  'espeak-ng-data/phontab': '886f3fa402cb0ba73d483aa8ad000af47a6b7cc06293c75a97913fba68a530f6',
  'espeak-ng-data/phonindex': '3ca7b8fa3b42624e4b0f152707e7a39245fce569aa99ea47c055d9e622fcf0c4',
  'espeak-ng-data/phondata': '4e0288957874029a8c3c9f41a8f517ad4bf18127046decbdd4b9d1d6807ce3a3',
  'espeak-ng-data/intonations': '3f8af65fd3eda9759a10f021d61361c120871f463515229c925995c7f90918cc',
  'espeak-ng-data/es_dict': '3fa93e251eab80838a2d6207ee58c9c847270a65fe3fae98850e0185b5a2186c',
  'espeak-ng-data/lang/roa/es': '966aa015ea5646d79f0ca4807cf5da7339aabd3782b55cfa5eb0d8c3fc8fc588',
};
const TAR = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
const SAY_MS = 15000; // una frase que no está en este tiempo se da por perdida
const TEXT_MAX = 600; // una frase del compañero; lo demás se corta

// Lo que se le pasa a Piper: una línea, sin caracteres de control y recortada.
const cleanText = (text) => String(text || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, TEXT_MAX);
// Cómo se arranca: la voz, su descripción y los datos del español, por su ruta.
const piperArgs = ({ model, config, data }) => ['-m', model, '-c', config, '--espeak_data', data, '--json-input'];

/**
 * @param {object} o
 * @param {() => string} o.root la carpeta donde se pone (la misma que Whisper)
 * @param {(line: string) => void} [o.log]
 * @param {typeof fetch} [o.fetch]
 * @param {typeof nodeSpawn} [o.spawn]
 * @param {string} [o.tar]
 * @param {(entry: { kind: string, target: string, detail?: string, dest: string, external?: boolean, size?: number }) => void} [o.netlog]
 * @param {{ files?: Record<string, string>, binSha?: string, modelSha?: string, modelBytes?: number, configSha?: string, configBytes?: number }} [o.pins] solo para las pruebas
 * @param {number} [o.sayMs] el tope de cada frase
 */
function createPiper({ root, log = () => {}, fetch: doFetch = globalThis.fetch, spawn = nodeSpawn, tar = TAR, netlog = () => {}, pins = {}, sayMs = SAY_MS }) {
  // Las huellas fijadas; las pruebas ponen otras para probar con archivos de mentira.
  const pin = { files: FILES, binSha: BIN_SHA, modelSha: MODEL_SHA, modelBytes: MODEL_BYTES, configSha: CONFIG_SHA, configBytes: CONFIG_BYTES, ...pins };
  const binDir = () => path.join(root(), `piper-${RELEASE}`);
  const modelFile = () => path.join(root(), 'voces', `${VOICE}.onnx`);
  const configFile = () => path.join(root(), 'voces', `${VOICE}.onnx.json`);
  /** @type {Promise<{ ok: boolean, error?: string }> | null} */
  let installing = null;
  /** @type {null | { child: import('child_process').ChildProcess, out: string, exited: boolean, n: number, buf: string, waiting: Array<{ file: string, resolve: (b: Buffer | null) => void, timer: any }> }} */
  let proc = null;
  /** @type {Promise<unknown>} */
  let queue = Promise.resolve();
  let wanted = false; // hay una llamada que la usa: si Piper se atasca y se para, se vuelve a arrancar
  const download = (url, file, max, onBytes) => fetchTo(doFetch, url, file, max, onBytes);

  // ¿Está todo puesto y con su huella? Todo se mira cada vez, también justo antes de arrancar (la voz, 63
  // MB, en unos 80 ms). Junto al programa no puede haber nada más: Windows busca allí las DLL que carga.
  async function check() {
    try {
      if (!onlyExpected(binDir(), pin.files)) return false;
      for (const [name, sha] of Object.entries(pin.files)) {
        const file = path.join(binDir(), ...name.split('/'));
        if (!disk.lstatSync(file).isFile() || (await sha256(file)) !== sha) return false;
      }
      if (!disk.lstatSync(configFile()).isFile() || (await sha256(configFile())) !== pin.configSha) return false;
      const st = disk.lstatSync(modelFile());
      if (!st.isFile() || st.size !== pin.modelBytes || (await sha256(modelFile())) !== pin.modelSha) return false;
    } catch { return false; }
    return true;
  }
  const status = async () => ({ installed: await check(), installing: Boolean(installing), bytes: pin.modelBytes + BIN_BYTES });

  // Instalar: progress({ part: 'voz', got, total }). → { ok, error }
  /** @param {(p: { part: string, got: number, total: number }) => void} [progress] @returns {Promise<{ ok: boolean, error?: string }>} */
  function install(progress = () => {}) {
    if (!installing) installing = doInstall(progress).finally(() => { installing = null; });
    return installing;
  }
  async function doInstall(progress) {
    if (await check()) return { ok: true };
    const work = path.join(root(), `.instalando-voz-${crypto.randomBytes(6).toString('hex')}`);
    const total = BIN_BYTES + pin.modelBytes;
    try {
      disk.mkdirSync(work, { recursive: true });
      // El programa: el paquete entero se comprueba antes de abrirlo.
      const zip = path.join(work, 'piper_windows_amd64.zip');
      netlog({ kind: 'descarga', target: BIN_URL, detail: 'Piper, la voz del compañero (el programa)', dest: 'GitHub', external: true });
      if ((await download(BIN_URL, zip, BIN_BYTES + 1, (got) => progress({ part: 'voz', got, total }))) !== pin.binSha) throw new Error('el programa de la voz no es el esperado (huella distinta)');
      const out = path.join(work, 'paquete');
      disk.mkdirSync(out);
      const members = Object.keys(pin.files).map((name) => `piper/${name}`);
      if ((await runToEnd(spawn, tar, ['-xf', zip, '-C', out, ...members])) !== 0) throw new Error('no se ha podido descomprimir el programa de la voz');
      const bin = binDir();
      removeTree(bin);
      for (const [name, sha] of Object.entries(pin.files)) {
        const from = path.join(out, 'piper', ...name.split('/'));
        if (!disk.lstatSync(from).isFile() || (await sha256(from)) !== sha) throw new Error(`${name} no es el esperado`);
        const to = path.join(bin, ...name.split('/'));
        disk.mkdirSync(path.dirname(to), { recursive: true });
        disk.copyFileSync(from, to);
      }
      // La voz y su descripción, si no están ya bien puestas.
      disk.mkdirSync(path.dirname(modelFile()), { recursive: true });
      const part = path.join(work, `${VOICE}.onnx.json`);
      if ((await download(`${VOICE_BASE}.onnx.json`, part, pin.configBytes + 1, () => {})) !== pin.configSha) throw new Error('la descripción de la voz no es la esperada (huella distinta)');
      try { disk.unlinkSync(configFile()); } catch { /* no había */ }
      disk.renameSync(part, configFile());
      let modelOk = false;
      try { modelOk = disk.statSync(modelFile()).size === pin.modelBytes && (await sha256(modelFile())) === pin.modelSha; } catch { /* no está */ }
      if (!modelOk) {
        const model = path.join(work, `${VOICE}.onnx`);
        netlog({ kind: 'descarga', target: `${VOICE_BASE}.onnx`, detail: 'Piper, la voz del compañero (davefx, 63 MB)', dest: 'Hugging Face', external: true });
        if ((await download(`${VOICE_BASE}.onnx`, model, pin.modelBytes + 1, (got) => progress({ part: 'voz', got: BIN_BYTES + got, total }))) !== pin.modelSha) throw new Error('la voz descargada no es la esperada (huella distinta)');
        try { disk.unlinkSync(modelFile()); } catch { /* no había */ }
        disk.renameSync(model, modelFile());
      }
      if (!(await check())) throw new Error('lo instalado no se ha podido comprobar');
      log(`voz: Piper instalado (${RELEASE}, ${VOICE})`);
      return { ok: true };
    } catch (err) {
      log(`voz: no se ha podido instalar Piper (${err && err.message})`);
      return { ok: false, error: `No se ha podido preparar la voz del compañero: ${err && err.message}.` };
    } finally {
      removeTreeAsync(work).catch(() => {});
    }
  }

  // Arrancar el proceso (uno; si ya está o se está arrancando, el mismo). → { ok, error }
  // Cada colgar sube la generación: un arranque que estaba comprobando los archivos cuando se colgó ya no
  // lanza Piper (lo vio Codex: quedaba un piper.exe sin dueño).
  let gen = 0;
  /** @type {Promise<{ ok: boolean, error?: string }> | null} */
  let starting = null;
  /** @returns {Promise<{ ok: boolean, error?: string }>} */
  function start() {
    wanted = true;
    if (proc && !proc.exited) return Promise.resolve({ ok: true });
    if (!starting) starting = doStart(gen).finally(() => { starting = null; });
    return starting;
  }
  /** @param {number} mine */
  async function doStart(mine) {
    if (!(await check())) return { ok: false, error: 'Falta preparar la voz del compañero.' };
    if (mine !== gen || !wanted) return { ok: false, error: 'La llamada se ha colgado.' };
    const out = path.join(root(), `.frases-${crypto.randomBytes(6).toString('hex')}`);
    disk.mkdirSync(out, { recursive: true });
    const bin = binDir();
    let child;
    try {
      child = spawn(path.join(bin, 'piper.exe'), piperArgs({ model: modelFile(), config: configFile(), data: path.join(bin, 'espeak-ng-data') }), { cwd: bin, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    } catch { removeTreeAsync(out).catch(() => {}); return { ok: false, error: 'La voz del compañero no ha arrancado.' }; }
    const me = { child, out, exited: false, n: 0, buf: '', waiting: /** @type {any[]} */ ([]) };
    const gone = () => {
      me.exited = true;
      for (const w of me.waiting.splice(0)) { clearTimeout(w.timer); w.resolve(null); }
      removeTreeAsync(out).catch(() => {});
    };
    child.on('exit', gone);
    child.on('error', gone);
    if (child.stdin) child.stdin.on('error', () => { /* se cerró */ });
    // Piper dice la ruta de cada WAV al terminarlo, en orden.
    if (child.stdout) child.stdout.on('data', (d) => {
      me.buf += d;
      let n;
      while ((n = me.buf.indexOf('\n')) >= 0) {
        const line = me.buf.slice(0, n).trim();
        me.buf = me.buf.slice(n + 1);
        const w = me.waiting.shift();
        if (!w) continue;
        clearTimeout(w.timer);
        /** @type {Buffer | null} */
        let wav = null;
        try { if (path.resolve(line) === path.resolve(w.file)) wav = disk.readFileSync(w.file); } catch { /* no está */ }
        try { disk.unlinkSync(w.file); } catch { /* ya no está */ }
        w.resolve(wav);
      }
    });
    proc = me;
    log('voz: Piper en marcha');
    return { ok: true };
  }

  // Una frase → su WAV (22 050 Hz, mono, 16 bits) o null. De una en una.
  /** @param {string} text @returns {Promise<Buffer | null>} */
  function say(text) {
    const clean = cleanText(text);
    const job = queue.then(async () => { if (wanted && (!proc || proc.exited)) await start(); }).then(() => new Promise((resolve) => {
      const me = proc;
      if (!clean || !me || me.exited || !me.child.stdin) { resolve(null); return; }
      if (me.waiting.length) { resolve(null); return; } // no debería: van de una en una
      me.n += 1;
      const file = path.join(me.out, `${me.n}.wav`);
      const timer = setTimeout(() => {
        // Se da por perdida: Piper ya no se sabe por qué frase va, así que se para (este, no otro) y se
        // vuelve a arrancar con la siguiente.
        log('voz: Piper no ha contestado a tiempo');
        if (proc === me) proc = null;
        killTree(me.child);
        resolve(null);
      }, sayMs);
      me.waiting.push({ file, resolve, timer });
      try { me.child.stdin.write(`${JSON.stringify({ text: clean, output_file: file })}\n`); } catch { clearTimeout(timer); me.waiting.pop(); resolve(null); }
    }));
    queue = job.catch(() => {});
    return job;
  }

  // Al colgar: se para y ya no se vuelve a arrancar solo (tampoco uno que se estuviera arrancando).
  function stop() {
    wanted = false;
    gen += 1;
    if (proc) { const me = proc; proc = null; killTree(me.child); log('voz: Piper parado'); }
  }

  return { status, install, start, say, stop };
}

module.exports = { createPiper, cleanText, piperArgs, FILES, BIN_URL, BIN_SHA, VOICE_BASE, MODEL_SHA, CONFIG_SHA, RELEASE, VOICES_COMMIT };
