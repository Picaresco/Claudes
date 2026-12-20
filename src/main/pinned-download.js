// Lo que comparten Whisper local (whisper-local.js) y la voz de Piper (piper-local.js) para traer y
// comprobar sus programas: la huella SHA-256 de un archivo, una descarga con tope que solo acepta https y
// lanzar un programa esperando a que acabe. Lo descargado solo se usa si su huella es la fijada en el
// código de cada pieza.
// @ts-check
const crypto = require('crypto');
const { disk } = require('./fs-tree');

// La huella SHA-256 de un archivo, por trozos (los modelos pesan cientos de MB).
/** @param {string} file @returns {Promise<string>} */
function sha256(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    disk.createReadStream(file).on('error', reject).on('data', (d) => hash.update(d)).on('end', () => resolve(hash.digest('hex')));
  });
}

// Descarga a un archivo nuevo (no pisa uno que ya esté), con un tope y avisando de cuánto lleva. Sigue
// las redirecciones de GitHub y Hugging Face, pero el destino final tiene que ir cifrado.
// → la huella de lo descargado.
/**
 * @param {typeof fetch} doFetch
 * @param {string} url @param {string} file @param {number} max @param {(got: number) => void} onBytes
 * @returns {Promise<string>}
 */
async function download(doFetch, url, file, max, onBytes) {
  const res = await doFetch(url, { redirect: 'follow', signal: AbortSignal.timeout(30 * 60 * 1000) });
  if (!res.ok || !res.body) throw new Error(`la descarga ha fallado (${res.status})`);
  if (res.url && !/^https:\/\//.test(res.url)) throw new Error('la descarga no va cifrada');
  const hash = crypto.createHash('sha256');
  const out = disk.createWriteStream(file, { flags: 'wx' });
  // Un fallo del disco (lleno, sin permiso) llega como evento: sin escucharlo, tumbaría la app.
  /** @type {Error | null} */
  let failed = null;
  out.on('error', (err) => { failed = err; });
  let got = 0;
  try {
    for await (const chunk of /** @type {any} */ (res.body)) {
      if (failed) throw failed;
      got += chunk.length;
      if (got > max) throw new Error('la descarga es más grande de lo esperado');
      hash.update(chunk);
      if (!out.write(chunk)) await new Promise((resolve, reject) => { out.once('drain', () => resolve(null)); out.once('error', reject); });
      onBytes(got);
    }
  } finally {
    await new Promise((r) => { if (failed || out.destroyed) r(null); else out.end(() => r(null)); });
  }
  if (failed) throw new Error(`no se ha podido guardar la descarga (${/** @type {any} */ (failed).code || 'error del disco'})`);
  return hash.digest('hex');
}

// Lanza un programa sin ventana y espera a que acabe, como mucho ms. → su código de salida (-1 si no se
// pudo lanzar o se pasó de tiempo).
/** @param {typeof import('child_process').spawn} spawn @param {string} file @param {string[]} args @param {object} [opts] @param {number} [ms] @returns {Promise<number>} */
function runToEnd(spawn, file, args, opts = {}, ms = 2 * 60 * 1000) {
  return new Promise((resolve) => {
    let child;
    try { child = spawn(file, args, { windowsHide: true, ...opts }); } catch { resolve(-1); return; }
    const timer = setTimeout(() => { try { child.kill(); } catch { /* ya */ } resolve(-1); }, ms);
    child.on('error', () => { clearTimeout(timer); resolve(-1); });
    child.on('close', (code) => { clearTimeout(timer); resolve(typeof code === 'number' ? code : -1); });
  });
}

// ¿En la carpeta del programa solo está lo esperado? Windows busca junto al .exe las DLL que carga: un
// archivo de más ahí podría ejecutarse con él. files: rutas relativas con «/» (las carpetas, por su primer
// tramo). Las carpetas y los enlaces no esperados también cuentan.
/** @param {string} dir @param {Record<string, string>} files @returns {boolean} */
function onlyExpected(dir, files) {
  const top = new Set(Object.keys(files).map((name) => name.split('/')[0].toLowerCase()));
  const dirs = new Set(Object.keys(files).filter((n) => n.includes('/')).map((n) => n.split('/')[0].toLowerCase()));
  for (const entry of disk.readdirSync(dir, { withFileTypes: true })) {
    const name = entry.name.toLowerCase();
    if (!top.has(name)) return false;
    if (entry.isSymbolicLink()) return false;
    if (entry.isDirectory() !== dirs.has(name)) return false;
  }
  return true;
}

module.exports = { sha256, download, runToEnd, onlyExpected };
