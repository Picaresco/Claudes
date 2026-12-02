// El medidor estructural de un proyecto: cómo de fácil es leer y mantener su código, medido por
// ClaudHome sin modelo (siempre igual, así que sirve para comparar dos versiones). Sobre los
// archivos de código que sigue git (growth.js decide qué es código) cuenta:
//   - repetidas: líneas dentro de bloques de WINDOW líneas con contenido que aparecen más de una
//     vez (en el mismo archivo o en otro). No cuentan las vacías, las de solo llaves o
//     paréntesis, los comentarios ni las de importar;
//   - archivos: líneas por encima de LONG_FILE en los archivos largos;
//   - funciones: líneas por encima de LONG_FUNCTION en las funciones largas (lenguajes con llaves
//     y Python; en los demás no se mide);
//   - anidadas: líneas con DEEP niveles de sangría o más;
// y una nota de 0 a 100. Son indicios, no verdades: lo que importa es que bajen sin que nada suba.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { runGit } = require('./git');
const { isCode, codeLines } = require('./growth');

const WINDOW = 6;
const LONG_FILE = 800;
const LONG_FUNCTION = 80;
const DEEP = 6;
const MAX_FILES = 5000;
const MAX_FILE_BYTES = 512 * 1024;
const MAX_TOTAL_BYTES = 64 * 1024 * 1024;
const SKIP_PATH = /(^|\/)(node_modules|vendor|dist|build|out|coverage|target|bin|obj|\.venv|venv|__pycache__)\//i;
const MINIFIED = /\.min\.[a-z]+$/i;
// Mejora estructural que cuenta: un 10 % menos y, además, al menos estas líneas.
const MIN_DROP = { repetidas: 30, archivos: 100, funciones: 40, anidadas: 20 };
const KINDS = Object.keys(MIN_DROP);
const NAMES = { repetidas: 'Líneas repetidas', archivos: 'Líneas de más en archivos largos', funciones: 'Líneas de más en funciones largas', anidadas: 'Líneas muy anidadas' };

const BRACES = /\.(js|mjs|cjs|jsx|ts|tsx|c|h|cc|cpp|hpp|cs|java|kt|go|rs|php|swift|scala|dart|vue|svelte)$/i;
// La cabecera de una función sin su llave (estilo con la llave en la línea siguiente).
const SIG_LINE = /\bfunction\b|=>\s*$|\b(?:func|fn)\s+\w|^\s*(?:(?:public|private|protected|internal|static|async|override|virtual|final|export|default|get|set)\s+)*[A-Za-z_$][\w$<>,\s[\]]*\s*\([^;{]*\)\s*(?::\s*[\w<>[\],\s|.?]+)?\s*(?:throws\s+[\w.,\s]+)?$/;
const FUNC_LINE = /\bfunction\b|=>\s*\{\s*$|\b(?:func|fn)\s+\w|^\s*(?:(?:public|private|protected|internal|static|async|override|virtual|final|export|default|get|set)\s+)*[A-Za-z_$][\w$<>,\s[\]]*\s*\([^;]*\)\s*(?::\s*[\w<>[\],\s|.?]+)?\s*(?:throws\s+[\w.,\s]+)?\{\s*$/;
const CONTROL = /^\s*(?:\}\s*)?(?:if|for|while|switch|catch|else|do|try|with|return|new)\b/;
const BORING = /^[\s{}()[\];,]*$/;
const COMMENT = /^(?:\/\/|\/\*|\*|#(?!include|define|if|endif)|--|<!--|'|REM\b)/i;
const IMPORT = /^(?:import\b|from\s+\S+\s+import\b|export\s+\*\s+from|(?:const|let|var)\s+[\w{},\s]+=\s*require\(|using\s+[\w.]+;|#include\b|package\s+[\w.]+;?$|require\s*\()/;

// Las líneas con contenido de un texto: [{ i (número de línea), key (normalizada) }].
function significant(text) {
  const out = [];
  text.split(/\r?\n/).forEach((line, i) => {
    const t = line.trim();
    if (!t || BORING.test(t) || COMMENT.test(t) || IMPORT.test(t)) return;
    out.push({ i, key: t.replace(/\s+/g, ' ') });
  });
  return out;
}

const gcd = (a, b) => (b ? gcd(b, a % b) : a);

// Niveles de sangría de cada línea con contenido. La unidad de sangría con espacios es el máximo
// común divisor de las sangrías más frecuentes del archivo (las que suman el 80 % de las líneas
// sangradas, para que unas pocas alineadas a mano no la estropeen), entre 2 y 8; un tabulador es
// un nivel.
function nested(text) {
  const lines = text.split(/\r?\n/);
  const spaces = lines.map((l) => /^( *)\S/.exec(l)).filter(Boolean).map((m) => m[1].length).filter((n) => n > 0);
  const counts = new Map();
  for (const n of spaces) counts.set(n, (counts.get(n) || 0) + 1);
  let covered = 0;
  let common = 0;
  for (const [n, c] of [...counts].sort((a, b) => b[1] - a[1])) {
    if (covered >= spaces.length * 0.8) break;
    common = gcd(common, n);
    covered += c;
  }
  const unit = Math.min(8, Math.max(2, common || 2));
  let deep = 0;
  for (const line of lines) {
    if (!line.trim() || COMMENT.test(line.trim())) continue;
    const lead = /^[ \t]*/.exec(line)[0];
    const level = (lead.match(/\t/g) || []).length + Math.floor(lead.replace(/\t/g, '').length / unit);
    if (level >= DEEP) deep += 1;
  }
  return deep;
}

// Sin cadenas ni comentarios de línea, para contar llaves (aproximado: basta para comparar).
const bare = (line) => line.replace(/\\./g, '').replace(/'[^']*'|"[^"]*"|`[^`]*`/g, '""').replace(/\/\/.*$/, '');

// Líneas de más en funciones largas. Cuentan las líneas propias de cada función: las de las
// funciones que lleva dentro son de esas (una función que solo agrupa otras, como las fábricas
// createX() de este proyecto, no es larga por eso).
function longFunctions(file, text) {
  const lines = text.split(/\r?\n/);
  const spans = []; // [inicio, fin] de cada función (líneas del cuerpo, sin las de abrir y cerrar)
  if (BRACES.test(file)) {
    const stack = [];
    let inComment = false;
    let pending = false; // la línea anterior era la cabecera de una función y su llave va en la siguiente
    lines.forEach((raw, i) => {
      let line = raw;
      if (inComment) { const end = line.indexOf('*/'); if (end < 0) return; line = line.slice(end + 2); inComment = false; }
      line = line.replace(/\/\*.*?\*\//g, '');
      const open = line.indexOf('/*');
      if (open >= 0) { line = line.slice(0, open); inComment = true; }
      const code = bare(line);
      const trimmed = code.trim();
      const isFunc = (FUNC_LINE.test(code) && !CONTROL.test(code)) || (pending && trimmed.startsWith('{'));
      if (trimmed) pending = !code.includes('{') && SIG_LINE.test(code) && !CONTROL.test(code);
      for (const ch of code) {
        if (ch === '{') stack.push({ start: i, func: isFunc });
        else if (ch === '}' && stack.length) {
          const block = stack.pop();
          if (block.func && i - block.start > 1) spans.push([block.start + 1, i - 1]);
        }
      }
    });
  } else if (/\.py$/i.test(file)) {
    const indent = (l) => /^[ \t]*/.exec(l)[0].replace(/\t/g, '    ').length;
    lines.forEach((line, i) => {
      if (!/^\s*(?:async\s+)?def\s/.test(line)) return;
      const own = indent(line);
      let end = i;
      for (let j = i + 1; j < lines.length; j += 1) {
        if (!lines[j].trim() || lines[j].trim().startsWith('#')) continue;
        if (indent(lines[j]) <= own) break;
        end = j;
      }
      if (end > i) spans.push([i + 1, end]);
    });
  }
  // Las líneas propias: las del cuerpo menos las de sus funciones de primer nivel por dentro.
  let extra = 0;
  for (const [start, end] of spans) {
    const inner = spans.filter(([s, e]) => s > start && e <= end && (s !== start || e !== end));
    const direct = inner.filter(([s, e]) => !inner.some(([s2, e2]) => s2 < s && e <= e2));
    const own = (end - start + 1) - direct.reduce((sum, [s, e]) => sum + (e - s + 3), 0);
    if (own > LONG_FUNCTION) extra += own - LONG_FUNCTION;
  }
  return extra;
}

// Mide unos archivos ya leídos: files = [{ name, text }].
// → { lineas, repetidas, archivos, largos, funciones, anidadas, nota, peores }
function measureTexts(files) {
  const windows = new Map(); // huella de WINDOW líneas → [[archivo, posición]]
  const sig = [];
  let lineas = 0;
  let archivos = 0;
  let largos = 0;
  let funciones = 0;
  let anidadas = 0;
  const per = [];
  files.forEach(({ name, text }, f) => {
    const lines = codeLines(name, text);
    lineas += lines;
    const overFile = Math.max(0, lines - LONG_FILE);
    archivos += overFile;
    if (overFile) largos += 1;
    const ownFunctions = longFunctions(name, text);
    funciones += ownFunctions;
    const ownNested = nested(text);
    anidadas += ownNested;
    const s = significant(text);
    sig.push(s);
    for (let k = 0; k + WINDOW <= s.length; k += 1) {
      const hash = crypto.createHash('sha1').update(s.slice(k, k + WINDOW).map((x) => x.key).join('\n')).digest('base64');
      const at = windows.get(hash);
      if (at) at.push([f, k]); else windows.set(hash, [[f, k]]);
    }
    per.push({ name, archivos: overFile, funciones: ownFunctions, anidadas: ownNested, repetidas: 0 });
  });
  const marked = sig.map((s) => new Uint8Array(s.length));
  for (const at of windows.values()) {
    if (at.length < 2) continue;
    for (const [f, k] of at) marked[f].fill(1, k, k + WINDOW);
  }
  let repetidas = 0;
  marked.forEach((m, f) => { const n = m.reduce((a, b) => a + b, 0); repetidas += n; per[f].repetidas = n; });
  const weight = 2 * repetidas + archivos + funciones + anidadas;
  const nota = lineas ? Math.max(0, Math.round(100 * (1 - weight / lineas))) : 100;
  const score = (p) => 2 * p.repetidas + p.archivos + p.funciones + p.anidadas;
  const peores = per.filter((p) => score(p) > 0).sort((a, b) => score(b) - score(a)).slice(0, 8);
  return { lineas, repetidas, archivos, largos, funciones, anidadas, nota, peores };
}

// Mide la carpeta de un repositorio: los archivos de código que sigue git (los de su último
// commit si `sha` se da; si no, los de la carpeta). → medida o { error }.
async function measureRepo(dir, { git = runGit } = {}) {
  const listed = await git(['ls-files', '-z', '--cached'], { cwd: dir, maxBuffer: 64 * 1024 * 1024 });
  if (!listed.ok) return { error: 'no es un repositorio de git' };
  const names = listed.stdout.split('\0').filter((n) => n && isCode(n) && !SKIP_PATH.test(n) && !MINIFIED.test(n)).slice(0, MAX_FILES);
  const files = [];
  let total = 0;
  for (const name of names) {
    const full = path.join(dir, name);
    let text;
    try {
      const st = await fs.promises.lstat(full);
      if (!st.isFile() || st.size > MAX_FILE_BYTES) continue;
      if (total + st.size > MAX_TOTAL_BYTES) break;
      text = await fs.promises.readFile(full, 'utf8');
      total += st.size;
    } catch { continue; }
    if (text.includes('\0')) continue;
    const lines = text.split('\n');
    if (lines.length && text.length / lines.length > 300) continue; // generado o minimizado
    files.push({ name, text });
  }
  return measureTexts(files);
}

// Compara la estructura de dos versiones: { gain, worse, rows }. gain: alguna medida baja lo
// bastante (un 10 % y MIN_DROP líneas); worse: alguna sube (más de un 2 % y 5 líneas).
function compareStructure(before, after) {
  const rows = KINDS.map((k) => {
    const a = before[k];
    const b = after[k];
    const drop = a > 0 ? (a - b) / a : (b > 0 ? -1 : 0);
    return { medida: k, nombre: NAMES[k], antes: a, despues: b, ganancia: drop };
  });
  const better = rows.filter((r) => r.ganancia >= 0.10 && r.antes - r.despues >= MIN_DROP[r.medida]);
  const worse = rows.filter((r) => r.despues - r.antes > Math.max(5, r.antes * 0.02));
  return { gain: better.length > 0, better, worse, rows, nota: { antes: before.nota, despues: after.nota } };
}

// El estado estructural en texto, para darle contexto a un modelo (Haiku, Sonnet).
const structureText = (s) => (s && !s.error
  ? [`Estado estructural (medidor de ClaudHome, nota ${s.nota}/100, ${s.lineas} líneas de código): ${s.repetidas} líneas repetidas, ${s.archivos} líneas de más en archivos largos, ${s.funciones} líneas de más en funciones largas, ${s.anidadas} líneas muy anidadas.`,
    ...(s.peores || []).slice(0, 6).map((p) => `- ${p.name}: ${p.repetidas} repetidas, ${p.archivos} de más en el archivo, ${p.funciones} de más en funciones, ${p.anidadas} muy anidadas`)].join('\n')
  : '');

module.exports = { structureText, measureTexts, measureRepo, compareStructure, significant, nested, longFunctions, KINDS, NAMES, MIN_DROP, WINDOW, LONG_FILE, LONG_FUNCTION, DEEP };
