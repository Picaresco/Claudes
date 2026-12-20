// Whisper en el propio equipo (whisper.cpp): pasa a texto lo que dice el usuario en la conversación por
// voz sin enviar el audio fuera. Medido el 2026-12-20 en el equipo del usuario: con el modelo cargado,
// unos 1,35 s por frase (la primera, unos 2,3 s, por eso se calienta al arrancar).
//   - Instalar: con permiso del usuario (las tarjetas de la voz), se descarga una versión fijada del
//     programa (release b5907 de ggml-org/whisper.cpp) y del modelo (huggingface, commit fijado), y solo
//     se usan si su huella SHA-256 es la de aquí. Del paquete se sacan solo el servidor y sus DLL (con
//     tar.exe de Windows), y se comprueban también una vez puestos y antes de cada arranque.
//   - Arrancar: el servidor solo escucha en 127.0.0.1, en un puerto libre, y todas sus direcciones van
//     detrás de una ruta secreta nueva en cada arranque (--request-path): sin ella, otra página u otro
//     programa no pueden usarlo ni cambiarle el modelo (/load). Solo mientras dura la llamada.
//   - Transcribir: a 127.0.0.1, sin seguir redirecciones y de una en una; lo que Whisper se inventa con
//     el silencio o el ruido («Subtítulos realizados por…») se tira.
// Lo aconsejó Codex el 2026-12-20; la idea de un Whisper local en 127.0.0.1, también Freefall.
// @ts-check
const os = require('os');
const net = require('net');
const path = require('path');
const crypto = require('crypto');
const { spawn: nodeSpawn } = require('child_process');
const { removeTree, removeTreeAsync, disk } = require('./fs-tree');
const { killTree } = require('./haiku');

const RELEASE = 'b5907';
const BIN_URL = `https://github.com/ggml-org/whisper.cpp/releases/download/${RELEASE}/whisper-bin-x64.zip`;
const BIN_SHA = 'ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b';
const BIN_MAX = 30 * 1024 * 1024;
const MODEL_NAME = 'ggml-small-q5_1.bin';
const MODEL_URL = `https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/${MODEL_NAME}`;
const MODEL_SHA = 'ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb';
const MODEL_BYTES = 190085487;
// Lo único que se saca del paquete (dentro de «Release/»), con su huella: el servidor y lo que carga.
const FILES = {
  'whisper-server.exe': '214418f6705775f8a10fa21f9e4c76f1cd64b3446253cb4d6d9ce0d7c54e9292',
  'whisper.dll': '9b97c86cc0980bf630c673916b2ab7a3f8f591bc8ed59361210d21d111b61e79',
  'ggml.dll': '854b3c776bf7b5dfe12dc64206a81fece241582d49adff87346b934e1f006361',
  'ggml-base.dll': '8d39c07aa87336605b9f635a620dca54717a05ee469a0a8360a98548c13f79f0',
  'ggml-cpu-alderlake.dll': 'ad8f82b0844638d32ae3430164253c2959c6ced3df91dfe537bf4a4659a78192',
  'ggml-cpu-cannonlake.dll': 'ee77279108cabd969f343d59e1b276cd4865e253fd9a95ff2964a3ffc8deb1e1',
  'ggml-cpu-cascadelake.dll': '5fc36128c3fd4bdd9695a15a6fb107f0ddae8dfdfff5ebeb2c164cb86fab6c44',
  'ggml-cpu-haswell.dll': '4f73242546d21ac9d969d7f0b65b59425b6735f200a282217e4bcdb1241b7412',
  'ggml-cpu-icelake.dll': '0c81fb0c1eb667d16704db6769746452204765948e0acccf5a4ac0c24d48de87',
  'ggml-cpu-sandybridge.dll': '7359322839c10611644a5f4905ae2bf94727f0d75199f7952c0156bbc07428a4',
  'ggml-cpu-skylakex.dll': '1677c24c9dfc47e78af1a23151c39d7275198bc6195c6d3c6b303ab845527d48',
  'ggml-cpu-sse42.dll': '12750ca1f363f89aac65897eec07e263f529fd4935d0ee12922663c7904b95e2',
  'ggml-cpu-x64.dll': 'c693e520294a5c4c664676d32a5adbd4dd4afc737abd7f722299833d46807ad1',
};
const TAR = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
const READY_MS = 40000; // lo que puede tardar en cargar el modelo
const TRANSCRIBE_MS = 20000;
const WAV_MAX = 2 * 1024 * 1024; // unos 60 s a 16 kHz: un trozo nunca debería pasar de 18 s

// Lo que Whisper suele inventarse en español con el silencio, la respiración o el ruido (sale de los
// subtítulos con los que aprendió). Si eso es todo lo transcrito, no se ha dicho nada.
const HALLUCINATIONS = [
  /subt[ií]tulos? (realizad|hech)os? por/i, /amara\.org/i, /gracias por ver el v[ií]deo/i, /suscr[ií]bete/i,
  /^\s*(m[uú]sica|aplausos|risas)[.!¡]*\s*$/i, /^\s*[[(][^\])]{0,40}[\])]\s*$/, /^\s*\.{2,}\s*$/,
];
function cleanTranscript(text) {
  const flat = String(text || '').replace(/\s+/g, ' ').trim();
  if (!flat || HALLUCINATIONS.some((re) => re.test(flat))) return '';
  return flat.replace(/[[(](m[uú]sica|risas|aplausos|ruido)[\])]/gi, '').replace(/\s+/g, ' ').trim();
}

// La huella SHA-256 de un archivo, por trozos (el modelo pesa 190 MB).
function sha256(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    disk.createReadStream(file).on('error', reject).on('data', (d) => hash.update(d)).on('end', () => resolve(hash.digest('hex')));
  });
}

// Un puerto libre de 127.0.0.1 (el servidor lo coge enseguida; si otro se adelanta, no arranca y se
// prueba con otro).
const freePort = () => new Promise((resolve, reject) => {
  const srv = net.createServer();
  srv.unref();
  srv.on('error', reject);
  srv.listen(0, '127.0.0.1', () => { const { port } = /** @type {net.AddressInfo} */ (srv.address()); srv.close(() => resolve(port)); });
});

// Cómo se arranca el servidor: solo en 127.0.0.1, en español, sin reintentar a otra temperatura (-nf: más
// rápido) y con todas sus direcciones detrás de la ruta secreta.
const serverArgs = ({ model, threads, port, secret }) => ['-m', model, '-t', String(threads), '--host', '127.0.0.1', '--port', String(port), '-l', 'es', '-nf', '--request-path', secret];

// Un WAV de silencio (16 kHz, mono, 16 bits) para calentar el modelo al arrancar.
function silentWav(seconds = 1) {
  const samples = 16000 * seconds;
  const b = Buffer.alloc(44 + samples * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + samples * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(16000, 24);
  b.writeUInt32LE(32000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(samples * 2, 40);
  return b;
}

// La lista de palabras que se le da a Whisper con cada trozo (su «prompt»): los nombres que se equivoca
// sin ella. Medido el 2026-12-20 con 8 frases en español (voz Helena) y el modelo small: los fallos bajan
// del 13,5 % al 4,6 % (con ruido, del 17 % al 13 %) y tarda unos 0,3 s más; sin ella salían «Cloud»,
// «ap», «HitHub»… El nombre del proyecto va recortado y sin caracteres raros.
const VOCABULARY = 'Conversación por voz con Claude en ClaudHome: una app, Codex, MCP, Windows, GitHub, los permisos, las pruebas, la rama.';
/** @param {string} [project] */
function vocabulary(project) {
  const name = String(project || '').replace(/[^\p{L}\p{N} ._-]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
  return name ? `${VOCABULARY} Proyecto: ${name}.` : VOCABULARY;
}
// Con silencio o ruido, Whisper a veces devuelve la propia lista: eso no lo ha dicho nadie.
const norm = (t) => String(t).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9ñ ]+/g, ' ').replace(/\s+/g, ' ').trim();
const echoesPrompt = (text, prompt) => { const t = norm(text); return t.split(' ').length >= 2 && norm(prompt).includes(t); };

/**
 * @param {object} o
 * @param {() => string} o.root la carpeta donde se pone (fuera de OneDrive: %LOCALAPPDATA%\Claudes-voz)
 * @param {(line: string) => void} [o.log]
 * @param {typeof fetch} [o.fetch]
 * @param {typeof nodeSpawn} [o.spawn]
 * @param {string} [o.tar]
 * @param {(entry: { kind: string, target: string, detail?: string, dest: string, external?: boolean, size?: number }) => void} [o.netlog]
 * @param {{ files?: Record<string, string>, binSha?: string, modelSha?: string, modelBytes?: number }} [o.pins] solo para las pruebas
 */
function createWhisper({ root, log = () => {}, fetch: doFetch = globalThis.fetch, spawn = nodeSpawn, tar = TAR, netlog = () => {}, pins = {} }) {
  // Las huellas fijadas; las pruebas ponen otras para probar con archivos de mentira.
  const pin = { files: FILES, binSha: BIN_SHA, modelSha: MODEL_SHA, modelBytes: MODEL_BYTES, ...pins };
  const binDir = () => path.join(root(), `whisper-${RELEASE}`);
  const modelFile = () => path.join(root(), 'models', MODEL_NAME);
  let modelVerified = false; // el modelo (190 MB) se comprueba una vez por sesión
  /** @type {Promise<{ ok: boolean, error?: string }> | null} */
  let installing = null;
  /** @type {null | { child: import('child_process').ChildProcess, base: string, exited: boolean }} */
  let server = null;
  /** @type {Promise<{ ok: boolean, error?: string }> | null} */
  let starting = null;
  /** @type {Promise<unknown>} */
  let queue = Promise.resolve();

  // ¿Está todo puesto y con su huella? El programa y sus DLL (unos 10 MB, unos 50 ms) se miran cada vez,
  // también justo antes de arrancar: si alguien los cambia entre dos llamadas, no se ejecutan. El modelo
  // solo es un dato que lee el programa y tarda en leerse: una vez por sesión.
  async function check() {
    try {
      for (const [name, sha] of Object.entries(pin.files)) {
        const file = path.join(binDir(), name);
        if (!disk.lstatSync(file).isFile() || (await sha256(file)) !== sha) return false;
      }
      const st = disk.lstatSync(modelFile());
      if (!st.isFile() || st.size !== pin.modelBytes) return false;
      if (!modelVerified && (await sha256(modelFile())) !== pin.modelSha) return false;
    } catch { return false; }
    modelVerified = true;
    return true;
  }
  const status = async () => ({ installed: await check(), installing: Boolean(installing), bytes: pin.modelBytes + 9168428, running: Boolean(server && !server.exited) });

  // Descarga a un archivo, con un tope y avisando de cuánto lleva. → la huella de lo descargado.
  async function download(url, file, max, onBytes) {
    const res = await doFetch(url, { redirect: 'follow', signal: AbortSignal.timeout(30 * 60 * 1000) });
    if (!res.ok || !res.body) throw new Error(`la descarga ha fallado (${res.status})`);
    if (res.url && !/^https:\/\//.test(res.url)) throw new Error('la descarga no va cifrada');
    const hash = crypto.createHash('sha256');
    const out = disk.createWriteStream(file, { flags: 'wx' });
    let got = 0;
    try {
      for await (const chunk of /** @type {any} */ (res.body)) {
        got += chunk.length;
        if (got > max) throw new Error('la descarga es más grande de lo esperado');
        hash.update(chunk);
        if (!out.write(chunk)) await new Promise((r) => { out.once('drain', () => r(null)); });
        onBytes(got);
      }
    } finally {
      await new Promise((r) => { out.end(() => r(null)); });
    }
    return hash.digest('hex');
  }

  const run = (file, args, opts) => new Promise((resolve) => {
    let child;
    try { child = spawn(file, args, { windowsHide: true, ...opts }); } catch { resolve(-1); return; }
    child.on('error', () => resolve(-1));
    child.on('close', (code) => resolve(code));
  });

  // Instalar: progress({ part: 'programa' | 'modelo', got, total }). → { ok, error }
  /** @param {(p: { part: string, got: number, total: number }) => void} [progress] @returns {Promise<{ ok: boolean, error?: string }>} */
  function install(progress = () => {}) {
    if (!installing) installing = doInstall(progress).finally(() => { installing = null; });
    return installing;
  }
  async function doInstall(progress) {
    if (await check()) return { ok: true };
    const work = path.join(root(), `.instalando-${crypto.randomBytes(6).toString('hex')}`);
    try {
      disk.mkdirSync(work, { recursive: true });
      // El programa: el paquete entero se comprueba antes de abrirlo.
      const zip = path.join(work, 'whisper-bin-x64.zip');
      netlog({ kind: 'descarga', target: BIN_URL, detail: 'Whisper local para la conversación por voz (el programa)', dest: 'GitHub', external: true });
      if ((await download(BIN_URL, zip, BIN_MAX, (got) => progress({ part: 'programa', got, total: 9168428 }))) !== pin.binSha) throw new Error('el programa descargado no es el esperado (huella distinta)');
      const out = path.join(work, 'paquete');
      disk.mkdirSync(out);
      const members = Object.keys(pin.files).map((name) => `Release/${name}`);
      if ((await run(tar, ['-xf', zip, '-C', out, ...members], {})) !== 0) throw new Error('no se ha podido descomprimir el programa');
      const bin = binDir();
      removeTree(bin);
      disk.mkdirSync(bin, { recursive: true });
      for (const [name, sha] of Object.entries(pin.files)) {
        const from = path.join(out, 'Release', name);
        if (!disk.lstatSync(from).isFile() || (await sha256(from)) !== sha) throw new Error(`${name} no es el esperado`);
        disk.copyFileSync(from, path.join(bin, name));
      }
      // El modelo, si no está ya bien puesto.
      const model = modelFile();
      let modelOk = false;
      try { modelOk = disk.statSync(model).size === pin.modelBytes && (await sha256(model)) === pin.modelSha; } catch { /* no está */ }
      if (!modelOk) {
        const part = path.join(work, MODEL_NAME);
        netlog({ kind: 'descarga', target: MODEL_URL, detail: 'Whisper local para la conversación por voz (el modelo, 190 MB)', dest: 'Hugging Face', external: true });
        if ((await download(MODEL_URL, part, pin.modelBytes + 1, (got) => progress({ part: 'modelo', got, total: pin.modelBytes }))) !== pin.modelSha) throw new Error('el modelo descargado no es el esperado (huella distinta)');
        disk.mkdirSync(path.dirname(model), { recursive: true });
        try { disk.unlinkSync(model); } catch { /* no había */ }
        disk.renameSync(part, model);
      }
      modelVerified = false;
      if (!(await check())) throw new Error('lo instalado no se ha podido comprobar');
      log(`voz: Whisper local instalado (${RELEASE}, ${MODEL_NAME})`);
      return { ok: true };
    } catch (err) {
      log(`voz: no se ha podido instalar Whisper local (${err && err.message})`);
      return { ok: false, error: `No se ha podido preparar el reconocimiento de voz: ${err && err.message}.` };
    } finally {
      removeTreeAsync(work).catch(() => {});
    }
  }

  // Arrancar el servidor (una vez; si ya está, el mismo). → { ok, error }
  /** @returns {Promise<{ ok: boolean, error?: string }>} */
  function start() {
    if (server && !server.exited) return Promise.resolve({ ok: true });
    if (!starting) starting = doStart().finally(() => { starting = null; });
    return starting;
  }
  async function doStart() {
    if (!(await check())) return { ok: false, error: 'Falta preparar el reconocimiento de voz.' };
    const threads = String(Math.max(2, Math.min(8, Math.floor(os.cpus().length / 2))));
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const port = await freePort();
      const secret = `/${crypto.randomBytes(32).toString('hex')}`;
      const child = spawn(path.join(binDir(), 'whisper-server.exe'), serverArgs({ model: modelFile(), threads, port, secret }), { cwd: binDir(), windowsHide: true, stdio: 'ignore' });
      const me = { child, base: `http://127.0.0.1:${port}${secret}`, exited: false };
      child.on('exit', () => { me.exited = true; });
      child.on('error', () => { me.exited = true; });
      const end = Date.now() + READY_MS;
      while (!me.exited && Date.now() < end) {
        try {
          const res = await doFetch(`${me.base}/health`, { redirect: 'error', signal: AbortSignal.timeout(2000) });
          if (res.ok && !me.exited) { server = me; break; }
        } catch { /* aún no escucha */ }
        await new Promise((r) => setTimeout(r, 300));
      }
      if (server === me) {
        log(`voz: Whisper local escuchando en 127.0.0.1 (${threads} hilos)`);
        await post(silentWav(1)).catch(() => null); // la primera transcripción es la lenta
        return { ok: true };
      }
      killTree(child);
    }
    log('voz: Whisper local no ha arrancado');
    return { ok: false, error: 'El reconocimiento de voz no ha arrancado.' };
  }

  async function post(wav, prompt = '') {
    if (!server || server.exited) throw new Error('no está en marcha');
    const form = new FormData();
    form.set('file', new Blob([wav], { type: 'audio/wav' }), 'voz.wav');
    form.set('response_format', 'json');
    form.set('temperature', '0');
    if (prompt) form.set('prompt', prompt);
    const res = await doFetch(`${server.base}/inference`, { method: 'POST', body: form, redirect: 'error', signal: AbortSignal.timeout(TRANSCRIBE_MS) });
    if (!res.ok) throw new Error(`respuesta ${res.status}`);
    const j = await res.json();
    return typeof j.text === 'string' ? j.text : '';
  }

  // Un trozo de voz (WAV de 16 kHz, mono, 16 bits) → { ok, text, ms }. De uno en uno. prompt: la lista
  // de palabras (vocabulary).
  /** @param {Buffer} wav @param {string} [prompt] */
  function transcribe(wav, prompt = '') {
    const job = queue.then(async () => {
      if (!Buffer.isBuffer(wav) || wav.length < 44 || wav.length > WAV_MAX || wav.toString('ascii', 0, 4) !== 'RIFF') return { ok: false, text: '', ms: 0 };
      const t = Date.now();
      try {
        const text = cleanTranscript(await post(wav, prompt));
        return { ok: true, text: prompt && echoesPrompt(text, prompt) ? '' : text, ms: Date.now() - t };
      } catch (err) {
        log(`voz: Whisper no ha podido transcribir (${err && err.message})`);
        return { ok: false, text: '', ms: Date.now() - t };
      }
    });
    queue = job.catch(() => {});
    return job;
  }

  function stop() {
    if (server) { killTree(server.child); server = null; log('voz: Whisper local parado'); }
  }

  return { status, install, start, transcribe, stop };
}

module.exports = { createWhisper, cleanTranscript, vocabulary, echoesPrompt, silentWav, serverArgs, FILES, BIN_SHA, MODEL_SHA, BIN_URL, MODEL_URL, RELEASE };
