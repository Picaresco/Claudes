// Lee un elemento del contexto del proyecto (un documento, una carpeta o un enlace) para preparar
// su ficha (context-cards.js): lo convierte en los bloques del mensaje que recibirá Haiku. Haiku no
// tiene herramientas: solo ve lo que sale de aquí.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { kindOf, OFFICE } = require('./context-kinds');
const { officeText } = require('./office-text');
const { decodeText, isEnvFile, maskSecrets } = require('./secrets');

const LIMITS = {
  file: 20 * 1024 * 1024, // lo que puede ocupar un documento
  image: 3.5 * 1024 * 1024, // y una imagen tal como se envía
  text: 400 * 1000, // caracteres de texto que se envían
  wholePdf: 100, // páginas de un PDF que se envía entero; de uno más largo, el texto que lee Windows
  pdfPages: 300, // páginas que lee Windows
  files: 2000, // archivos que se miran en una carpeta
  names: 400, // cuántos se nombran
  open: 20, // cuántos se abren
  each: 10 * 1000, // caracteres de cada uno
  folderPdfPages: 5, // páginas de cada PDF de una carpeta
  folderPdfs: 6, // cuántos PDF se abren en ella
  folderTime: 15 * 1000, // ms para recorrerla
};
const ONE_READER = 40; // páginas que lee un solo proceso; si son más, se las reparten varios
const MEDIA = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
const SKIP_DIRS = new Set(['node_modules', '$recycle.bin', 'system volume information', '__pycache__', 'venv']);
const KEY_FILE = /(?:\.(?:pem|key|pfx|p12|ppk|jks|keystore|kdbx|ovpn|tfstate|tfvars)|^(?:id_(?:rsa|dsa|ecdsa|ed25519)|\.npmrc|\.netrc|\.git-credentials|credentials(?:\.json)?))$/i;
const FIRST = /^(?:readme|l[eé]eme|index|[ií]ndice)\b/i;
const ORDER = ['Word', 'PDF', 'PowerPoint', 'Excel'];

// Archivos que suelen guardar claves: no se envían.
const isKeyFile = (file) => isEnvFile(file) || KEY_FILE.test(path.basename(file));

const textBlock = (text) => ({ type: 'text', text });
const fileBlock = (type, media, data) => ({ type, source: { type: 'base64', media_type: media, data: data.toString('base64') } });

// Un texto largo: su principio y trozos repartidos por el resto (también del final).
function excerpt(text, max) {
  if (text.length <= max) return { text, partial: false };
  const slices = 8;
  const head = Math.round(max * 0.6);
  const each = Math.floor((max - head) / slices);
  const step = (text.length - head - each) / (slices - 1);
  const parts = [text.slice(0, head)];
  for (let i = 0; i < slices; i += 1) {
    const start = Math.round(head + step * i);
    parts.push(text.slice(start, start + each));
  }
  return { text: parts.join('\n[…]\n'), partial: true };
}

// Lo que lee Windows de un PDF: { total, pages } (páginas que tiene y texto de las primeras `max`),
// o null si no puede (protegido, dañado…). De un PDF largo, varios procesos (`readers`) leen a la vez
// sus páginas, salteadas. Al cerrar la app, stop() corta lo que esté en marcha.
function windowsPdf(run = execFile, readers = Math.min(3, Math.max(1, Math.floor(os.availableParallelism() / 2)))) {
  // El PowerShell de Windows y en su carpeta: ni uno que haya en otro sitio, ni un proceso que deje
  // ocupada la carpeta de la app (no se podría actualizar).
  const system = process.env.SystemRoot || 'C:\\Windows';
  const exe = path.join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const running = new Set();
  let command = null;
  const readSome = (file, max, start, step) => new Promise((resolve) => {
    // Se lanza como comando codificado: así no depende de la política de ejecución de scripts.
    if (!command) command = Buffer.from(fs.readFileSync(path.join(__dirname, 'pdf-text.ps1'), 'utf8'), 'utf16le').toString('base64');
    const job = {};
    running.add(job);
    job.child = run(exe, ['-NoProfile', '-NonInteractive', '-EncodedCommand', command], {
      env: { ...process.env, CLAUDES_PDF: file, CLAUDES_PDF_PAGES: String(max), CLAUDES_PDF_START: String(start), CLAUDES_PDF_STEP: String(step) },
      cwd: system, windowsHide: true, timeout: max ? 4 * 60 * 1000 : 30 * 1000, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8',
    }, (err, stdout) => {
      running.delete(job);
      try {
        const { total, pages } = JSON.parse(stdout);
        resolve(err || !Number.isInteger(total) ? null : { total, pages: [].concat(pages || []) });
      } catch { resolve(null); }
    });
  });
  const read = async (file, max) => {
    const step = max > ONE_READER ? readers : 1;
    const parts = await Promise.all(Array.from({ length: step }, (_, start) => readSome(file, max, start, step)));
    if (parts.includes(null)) return null;
    const pages = [];
    parts.forEach((part, start) => part.pages.forEach((text, i) => { pages[start + i * step] = text; }));
    return { total: parts[0].total, pages };
  };
  read.stop = () => { for (const { child } of running) child.kill(); };
  return read;
}

// Una imagen grande, reducida: para saber qué es no hace falta más, y así cabe. null: se queda como
// está (es pequeña o Electron no sabe abrirla). La transparencia se conserva si no pesa mucho.
const IMAGE_SIDE = 2000;
const shrinkWith = (nativeImage) => (data) => {
  const image = nativeImage.createFromBuffer(data);
  const { width, height } = image.getSize();
  if (Math.max(width, height) <= IMAGE_SIDE) return null; // si no sabe abrirla, mide 0 × 0
  const small = image.resize({ ...(width >= height ? { width: IMAGE_SIDE } : { height: IMAGE_SIDE }), quality: 'good' });
  const png = data.subarray(1, 4).toString('latin1') === 'PNG' ? small.toPNG() : null;
  return png && png.length <= LIMITS.image ? { data: png, media: 'image/png' } : { data: small.toJPEG(85), media: 'image/jpeg' };
};

// pdf(archivo, páginas): como windowsPdf · shrink(bytes): una imagen grande, reducida a { data, media },
// o null · web.read(url): como en web-page.js.
function createReader({ pdf = windowsPdf(), shrink = () => null, web, limits = {} }) {
  const max = { ...LIMITS, ...limits };

  const numbered = (pages) => pages.map((text, i) => `[Página ${i + 1}]\n${text}`).join('\n\n');

  async function pdfBlocks(file, data) {
    const size = data ? data.length : (await fs.promises.stat(file)).size;
    const count = file ? await pdf(file, 0) : null;
    if (size <= max.file && (!count || count.total <= max.wholePdf)) {
      return { blocks: [fileBlock('document', 'application/pdf', data || await fs.promises.readFile(file))], partial: false };
    }
    const read = count ? await pdf(file, max.pdfPages) : null;
    if (!read || !read.pages.some((text) => text.trim())) return { fail: size > max.file ? 'es demasiado grande' : 'Windows no ha podido leer su texto' };
    const { text, partial } = excerpt(maskSecrets(numbered(read.pages)), max.text);
    return { blocks: [textBlock(text)], partial: partial || read.pages.length < read.total };
  }

  function imageBlocks(file, data) {
    const media = MEDIA[path.extname(file).slice(1).toLowerCase()];
    const small = shrink(data);
    const image = small || { data, media };
    return image.data.length > max.image ? { fail: 'es demasiado grande' } : { blocks: [fileBlock('image', image.media, image.data)], partial: false };
  }

  // El texto de un archivo que no es PDF ni imagen (null si no tiene).
  async function plainText(file, kind) {
    const data = await fs.promises.readFile(file);
    return OFFICE.has(kind) ? officeText(data, file) : decodeText(data);
  }

  async function readFile(file) {
    // Un enlace a otro archivo vale por ese. En algunas unidades no se puede saber adónde lleva una
    // ruta: un archivo normal se lee igualmente, y un enlace, no.
    const real = await fs.promises.realpath(file).catch(async () => ((await fs.promises.lstat(file)).isSymbolicLink() ? null : file));
    if (isKeyFile(file) || (real && isKeyFile(real))) return { fail: 'puede guardar claves' };
    if (!real) return { fail: 'no se sabe a qué archivo lleva' };
    const kind = kindOf(file);
    const { size } = await fs.promises.stat(file);
    if (kind === 'PDF') return pdfBlocks(file);
    if (kind === 'archivo') return { fail: 'ClaudHome no sabe leer este tipo de archivo' };
    if (size > max.file) return { fail: 'es demasiado grande' };
    if (kind === 'imagen') return imageBlocks(file, await fs.promises.readFile(file));
    let text;
    try { text = await plainText(file, kind); } catch (err) { return { fail: OFFICE.has(kind) ? err.message : 'no se ha podido leer' }; }
    if (text === null) return { fail: 'ClaudHome no sabe leer este tipo de archivo' };
    if (!text.trim()) return { fail: 'está vacío' };
    const cut = excerpt(maskSecrets(text), max.text);
    return { blocks: [textBlock(cut.text)], partial: cut.partial };
  }

  // Los archivos de una carpeta, sin lo oculto, lo que se instala solo ni lo que hay detrás de un
  // enlace: { files: [{ rel, size, time }] (por orden alfabético), more }. null si tarda demasiado.
  async function list(dir) {
    const end = Date.now() + max.folderTime;
    const found = [];
    const pending = [''];
    let more = false;
    while (pending.length && !more) {
      const sub = pending.shift();
      let entries;
      try { entries = await fs.promises.readdir(path.join(dir, sub), { withFileTypes: true }); } catch (err) {
        if (!sub) throw err;
        continue;
      }
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
        if (Date.now() > end) return null;
        if (entry.name.startsWith('.') || SKIP_DIRS.has(entry.name.toLowerCase()) || /\.asar$/i.test(entry.name)) continue;
        const rel = path.join(sub, entry.name);
        if (entry.isDirectory()) pending.push(rel);
        else if (entry.isFile()) {
          if (found.length >= max.files) { more = true; break; }
          try {
            const st = await fs.promises.stat(path.join(dir, rel));
            found.push({ rel, size: st.size, time: st.mtimeMs });
          } catch { /* ha desaparecido o no se puede leer */ }
        }
      }
    }
    return { files: found.sort((a, b) => a.rel.localeCompare(b.rel)), more };
  }

  // De una carpeta: los nombres de sus archivos y el principio de los principales.
  async function readFolder(dir) {
    const listing = await list(dir);
    if (!listing) return { fail: 'la carpeta tarda demasiado en responder', again: true };
    const { files, more } = listing;
    if (!files.length) return { fail: 'no tiene archivos que ClaudHome pueda leer' };
    const rank = ({ rel }) => {
      const kind = ORDER.indexOf(kindOf(rel));
      return (FIRST.test(path.basename(rel)) ? 0 : 100) + rel.split(path.sep).length * 10 + (kind >= 0 ? kind : /\.(md|markdown|txt)$/i.test(rel) ? 4 : 8);
    };
    const readable = files.filter((f) => !isKeyFile(f.rel) && !['archivo', 'imagen'].includes(kindOf(f.rel)));
    const parts = [];
    const opened = [];
    let pdfs = 0;
    let cut = false;
    for (const f of [...readable].sort((a, b) => rank(a) - rank(b) || a.rel.localeCompare(b.rel))) {
      if (opened.length >= max.open) break;
      if (f.size > max.file) continue;
      const full = path.join(dir, f.rel);
      const kind = kindOf(f.rel);
      let text = null;
      try {
        if (kind !== 'PDF') text = await plainText(full, kind);
        else if (pdfs < max.folderPdfs) {
          pdfs += 1;
          const read = await pdf(full, max.folderPdfPages);
          if (read) { text = numbered(read.pages); if (read.total > read.pages.length) cut = true; }
        }
      } catch { /* dañado: cuenta como no leído */ }
      if (text && text.trim()) {
        const piece = excerpt(maskSecrets(text), max.each);
        if (piece.partial) cut = true;
        opened.push(f.rel);
        parts.push(`Archivo «${f.rel}»:\n${piece.text}`);
      }
    }
    const names = files.slice(0, max.names).map((f) => f.rel);
    const total = more ? `más de ${max.files}` : String(files.length);
    return {
      blocks: [textBlock(`Es una carpeta con ${total} archivos.${files.length > names.length ? ` Estos son los ${names.length} primeros:` : ' Son estos:'}\n${names.join('\n')}\n\n${parts.join('\n\n')}`)],
      partial: more || cut || opened.length < files.length,
      names: opened,
    };
  }

  async function readLink(url) {
    const page = await web.read(url);
    if (page.error) return { fail: page.error, again: Boolean(page.again) };
    const version = crypto.createHash('sha1').update(page.pdf || page.text).digest('hex');
    if (page.pdf) return { ...await pdfBlocks(null, page.pdf), version };
    const cut = excerpt(maskSecrets(page.text), max.text);
    return { blocks: [textBlock(cut.text)], partial: cut.partial || Boolean(page.cut), version };
  }

  // Lo que distingue a un documento o una carpeta de como era antes. La fecha de cambio (ctime) la
  // pone Windows: se nota también al restaurar una versión con la misma fecha y el mismo tamaño.
  // null: es un enlace (se sabe al leerlo). Si no se puede mirar, falla.
  async function version(item) {
    if (item.url) return null;
    const st = await fs.promises.stat(item.path);
    if (!st.isDirectory()) return `${st.size} ${st.mtimeMs} ${st.ctimeMs}`;
    const listing = await list(item.path);
    if (!listing) throw Object.assign(new Error('la carpeta tarda demasiado en responder'), { slow: true });
    return crypto.createHash('sha1').update(JSON.stringify(listing)).digest('hex');
  }

  // { blocks, partial (no está todo), names (los archivos abiertos de una carpeta), version (solo
  // los enlaces) } o { fail (por qué no se puede), again (puede que más tarde sí) }.
  async function read(item) {
    if (item.url) return readLink(item.url);
    const st = await fs.promises.stat(item.path);
    return st.isDirectory() ? readFolder(item.path) : readFile(item.path);
  }

  return { version, read };
}

module.exports = { createReader, windowsPdf, shrinkWith, excerpt, isKeyFile };
