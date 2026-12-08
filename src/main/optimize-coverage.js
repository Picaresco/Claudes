// Qué parte de lo cambiado ejecutan las pruebas («Optimiza»). Una mejora solo vale si las pruebas
// pasan por lo que cambia: si no, «pruebas en verde» no dice nada de ese código (lo vimos al partir
// el main.js de ClaudHome, que ninguna prueba carga).
// Las pruebas y la comprobación de la versión nueva se lanzan con NODE_V8_COVERAGE: cada proceso
// de Node (también los hijos) deja en esa carpeta qué trozos de cada archivo ha ejecutado V8. Con el
// diff entre las dos versiones se mira qué líneas cambiadas se han ejecutado: de código de
// producción (sin pruebas ni guiones de medida) y con contenido (sin vacías, llaves, comentarios
// ni importaciones). Una línea cuenta entera si se ha ejecutado todo lo que lleva, y media si solo
// una parte (en «if (ok) guarda()», la condición sí y guarda() no).
// Solo JavaScript que Node ejecuta tal cual (.js, .mjs, .cjs). Un archivo cargado transformado
// (Jest, Babel, TypeScript: con mapa de fuentes o con otro largo) queda sin medir, como los de otros
// lenguajes. Si ninguna prueba ha cargado con Node ningún archivo del proyecto, no se sabe nada.
const { disk: fs } = require('./fs-tree'); // sin el soporte de .asar de Electron (fs-tree.js)
const path = require('path');
const { fileURLToPath } = require('url');
const { significant } = require('./structure');
const { isCode } = require('./growth');

const MIN_COVERED = 0.8; // parte de lo cambiado que tienen que ejecutar las pruebas
const MEASURABLE = /\.(js|mjs|cjs)$/i;
const TEST_PATH = /(^|\/)(tests?|__tests__|specs?|e2e)\/|\.(test|spec)\.[cm]?[jt]sx?$/i;
const MEASURE_DIR = '.claudhome-medida';
const MAX_FILES = 5000; // archivos de cobertura que se leen, como mucho
const MAX_BYTES = 1024 * 1024 * 1024; // y cuánto ocupan entre todos

// Las líneas añadidas o cambiadas (del lado nuevo, contando desde 1) de cada archivo, de un
// `git diff -U0 -M`. → Map nombre → Set de números de línea
function changedLines(diff) {
  const out = new Map();
  let current = null;
  let line = 0;
  for (const raw of String(diff || '').split('\n')) {
    if (raw.startsWith('+++ ')) {
      let name = raw.slice(4).trim();
      if (name.startsWith('"')) name = name.slice(1, -1).replace(/\\(["\\])/g, '$1');
      current = name === '/dev/null' ? null : name.replace(/^b\//, '');
      if (current && !out.has(current)) out.set(current, new Set());
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (hunk) { line = Number(hunk[1]); continue; }
    if (!current || raw.startsWith('---')) continue;
    if (raw.startsWith('+')) { out.get(current).add(line); line += 1; }
  }
  for (const [name, set] of out) if (!set.size) out.delete(name);
  return out;
}

// Dónde empieza cada línea de un texto (posiciones de JavaScript, como las de V8).
function lineStarts(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i += 1) if (text.charCodeAt(i) === 10) starts.push(i + 1);
  return starts;
}

// Los archivos de cobertura de una carpeta, con su texto (sin pasar de los límites).
function coverageFiles(dir) {
  let names;
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.json')); } catch { return { files: [], tooMuch: false }; }
  const files = [];
  let total = 0;
  for (const name of names.slice(0, MAX_FILES)) {
    const full = path.join(dir, name);
    try {
      const size = fs.statSync(full).size;
      if (total + size > MAX_BYTES) return { files, tooMuch: true };
      total += size;
      files.push(fs.readFileSync(full, 'utf8'));
    } catch { /* a medio escribir: se ignora */ }
  }
  return { files, tooMuch: names.length > MAX_FILES };
}

const inside = (root, file) => {
  const rel = path.relative(root, file);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel.split(path.sep).join('/') : null;
};
const urlPath = (url) => { try { return url.startsWith('file:') ? fileURLToPath(url) : null; } catch { return null; } };

// ¿Ha cargado alguna prueba, con Node, algún archivo del proyecto (no de sus dependencias)?
// Sirve para saber, antes de preparar nada, si se podrá medir.
function projectLoaded(coverageDir, dir) {
  const root = realOrSame(dir);
  const { files } = coverageFiles(coverageDir);
  return files.some((text) => {
    let data;
    try { data = JSON.parse(text); } catch { return false; }
    return (data.result || []).some((r) => { const p = urlPath(r.url || ''); const rel = p && inside(root, p); return rel && !rel.startsWith('node_modules/'); });
  });
}
function realOrSame(dir) { try { return fs.realpathSync.native(dir); } catch { return path.resolve(dir); } }

// Pinta qué se ha ejecutado de un archivo en un proceso: 2 ejecutado, 1 no, 0 fuera de todo
// rango. Los rangos de V8 van anidados: se pintan de mayor a menor y los de dentro mandan.
function paint(functions, length, shift) {
  const marks = new Uint8Array(length);
  const ranges = [];
  for (const fn of functions || []) for (const r of fn.ranges || []) ranges.push(r);
  ranges.sort((a, b) => (b.endOffset - b.startOffset) - (a.endOffset - a.startOffset));
  for (const r of ranges) marks.fill(r.count > 0 ? 2 : 1, Math.max(0, r.startOffset + shift), Math.min(length, r.endOffset + shift));
  return marks;
}

// La cobertura de lo cambiado. dir: la copia con la versión nueva · coverageDir: la carpeta de
// NODE_V8_COVERAGE · diff: `git diff -U0 -M base..nueva`. → {
//   medida (se ha podido medir), motivo (si no), lineas (las que cuentan), ejecutadas (las enteras
//   más la mitad de las parciales), parte (de 0 a 1), sinEjecutar (archivos cambiados de los que
//   no se ha ejecutado nada), sinMedir (archivos de código cambiados que no se pueden medir) }
function coverageOfChanges({ dir, coverageDir, diff }) {
  const root = realOrSame(dir);
  const sinMedir = [];
  const wanted = new Map(); // nombre → { text, lines: [números de línea con contenido, desde 0] }
  for (const [name, set] of changedLines(diff)) {
    if (!isCode(name) || TEST_PATH.test(name) || name.startsWith(`${MEASURE_DIR}/`)) continue;
    if (!MEASURABLE.test(name)) { sinMedir.push(name); continue; }
    let text;
    try { text = fs.readFileSync(path.join(dir, name), 'utf8'); } catch { continue; }
    const counted = new Set(significant(text, name).map((s) => s.i));
    const lines = [...set].map((n) => n - 1).filter((i) => counted.has(i));
    if (lines.length) wanted.set(name, { text, lines });
  }
  const none = (motivo) => ({ medida: false, motivo, lineas: 0, ejecutadas: 0, parte: null, sinEjecutar: [], sinMedir });
  if (!wanted.size) return none(sinMedir.length ? 'solo se mide en JavaScript que ejecuta Node' : 'no hay código de producción cambiado que medir');
  const { files, tooMuch } = coverageFiles(coverageDir);
  if (tooMuch) return none('las pruebas dejan demasiados datos de cobertura');
  // Por línea, lo mejor visto en cualquier proceso: 2 entera, 1 a medias, 0 nada.
  const best = new Map([...wanted.keys()].map((name) => [name, new Map()]));
  const transformed = new Set();
  let loaded = false;
  // Para no leer entero lo que no trae ningún archivo cambiado (con muchas pruebas, son cientos de MB).
  const needles = [...wanted.keys()].flatMap((n) => { const b = path.posix.basename(n); return [b, encodeURIComponent(b)]; });
  for (const text of files) {
    if (loaded && !needles.some((b) => text.includes(b))) continue;
    let data;
    try { data = JSON.parse(text); } catch { continue; }
    const maps = data['source-map-cache'] || {};
    for (const r of data.result || []) {
      const p = urlPath(r.url || '');
      const name = p && inside(root, p);
      if (!name) continue;
      if (!name.startsWith('node_modules/')) loaded = true;
      const want = wanted.get(name);
      if (!want) continue;
      if (maps[r.url]) { transformed.add(name); continue; }
      // El rango de primer nivel tiene que ir de 0 al final del texto: si no, Node no lo cargó
      // tal cual (un envoltorio o una transformación) y las posiciones no casan.
      const top = Math.max(...(r.functions || []).flatMap((fn) => (fn.ranges || []).filter((x) => x.startOffset === 0).map((x) => x.endOffset)), -1);
      const bom = want.text.charCodeAt(0) === 0xfeff;
      const shift = bom && top === want.text.length - 1 ? 1 : 0;
      if (top !== want.text.length - shift) { transformed.add(name); continue; }
      const marks = paint(r.functions, want.text.length, shift);
      const starts = want.starts || (want.starts = lineStarts(want.text));
      const seen = best.get(name);
      for (const i of want.lines) {
        const end = i + 1 < starts.length ? starts[i + 1] : want.text.length;
        let ran = 0;
        let all = 0;
        for (let k = starts[i]; k < end; k += 1) {
          const c = want.text.charCodeAt(k);
          if (c === 32 || c === 9 || c === 13 || c === 10) continue;
          all += 1;
          if (marks[k] === 2) ran += 1;
        }
        const state = !all ? 2 : ran === all ? 2 : ran ? 1 : 0;
        if (state > (seen.get(i) || 0)) seen.set(i, state);
      }
    }
  }
  if (!loaded) return none('las pruebas no cargan el proyecto con Node');
  for (const name of transformed) { wanted.delete(name); sinMedir.push(name); }
  if (!wanted.size) return none('los archivos cambiados se cargan transformados (Jest, Babel o TypeScript)');
  let lineas = 0;
  let ejecutadas = 0;
  const sinEjecutar = [];
  for (const [name, want] of wanted) {
    const seen = best.get(name);
    let own = 0;
    for (const i of want.lines) own += (seen.get(i) || 0) / 2;
    lineas += want.lines.length;
    ejecutadas += own;
    if (own === 0) sinEjecutar.push(name);
  }
  return { medida: true, motivo: null, lineas, ejecutadas, parte: lineas ? ejecutadas / lineas : 1, sinEjecutar, sinMedir };
}

module.exports = { coverageOfChanges, changedLines, projectLoaded, paint, MIN_COVERED, TEST_PATH };
