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
//   - ciclos: archivos en dependencias circulares (el mapa de dependencias, más abajo);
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
const MANY_DEPS = 15; // dependencias internas de un archivo a partir de las cuales cuentan de más
const MAX_FILES = 5000;
const MAX_FILE_BYTES = 512 * 1024;
const MAX_TOTAL_BYTES = 64 * 1024 * 1024;
const SKIP_PATH = /(^|\/)(node_modules|vendor|dist|build|out|coverage|target|bin|obj|\.venv|venv|__pycache__)\//i;
const MINIFIED = /\.min\.[a-z]+$/i;
// Mejora estructural que cuenta: un 10 % menos y, además, al menos estas líneas.
// (los ciclos, en archivos: 2 menos en dependencias circulares).
const MIN_DROP = { repetidas: 30, archivos: 100, funciones: 40, anidadas: 20, ciclos: 2 };
const KINDS = Object.keys(MIN_DROP);
const NAMES = { repetidas: 'Líneas repetidas', archivos: 'Líneas de más en archivos largos', funciones: 'Líneas de más en funciones largas', anidadas: 'Líneas muy anidadas', ciclos: 'Archivos en dependencias circulares' };
const CYCLE_WEIGHT = 20; // en la nota, cada archivo en un ciclo pesa como 20 líneas problemáticas

const BRACES = /\.(js|mjs|cjs|jsx|ts|tsx|c|h|cc|cpp|hpp|cs|java|kt|go|rs|php|swift|scala|dart|vue|svelte)$/i;
// La cabecera de una función sin su llave (estilo con la llave en la línea siguiente).
const SIG_LINE = /\bfunction\b|=>\s*$|\b(?:func|fn)\s+\w|^\s*(?:(?:public|private|protected|internal|static|async|override|virtual|final|export|default|get|set)\s+)*[A-Za-z_$][\w$<>,\s[\]]*\s*\([^;{]*\)\s*(?::\s*[\w<>[\],\s|.?]+)?\s*(?:throws\s+[\w.,\s]+)?$/;
const FUNC_LINE = /\bfunction\b|=>\s*\{\s*$|\b(?:func|fn)\s+\w|^\s*(?:(?:public|private|protected|internal|static|async|override|virtual|final|export|default|get|set)\s+)*[A-Za-z_$][\w$<>,\s[\]]*\s*\([^;]*\)\s*(?::\s*[\w<>[\],\s|.?]+)?\s*(?:throws\s+[\w.,\s]+)?\{\s*$/;
const CONTROL = /^\s*(?:\}\s*)?(?:if|for|while|switch|catch|else|do|try|with|return|new)\b/;
const BORING = /^[\s{}()[\];,]*$/;
const COMMENT = /^(?:\/\/|\/\*|\*|#(?!include|define|if|endif)|--|<!--|'|REM\b)/i;
const IMPORT = /^(?:import\b|from\s+\S+\s+import\b|export\s+\*\s+from|(?:const|let|var)\s+[\w{},\s]+=\s*require\(|using\s+[\w.]+;|#include\b|package\s+[\w.]+;?$|require\s*\()/;

// En los lenguajes de llaves (JavaScript, C, Java…), una línea que empieza por una comilla, una
// almohadilla, dos guiones o un asterisco pegado a un nombre es código («'suma': …», «#total = 0;»,
// «--pendientes;», «*generador() {»): allí solo son comentarios «//», «/*» y las líneas de un bloque.
const COMMENT_BRACES = /^(?:\/\/|\/\*|\*(?:\s|\/|$)|<!--|#!)/;

// Las líneas con contenido de un texto: [{ i (número de línea), key (normalizada) }]. name: el
// archivo, para saber qué es un comentario en su lenguaje (sin él, lo que lo sea en alguno).
function significant(text, name = '') {
  const comment = BRACES.test(name) ? COMMENT_BRACES : COMMENT;
  const out = [];
  text.split(/\r?\n/).forEach((line, i) => {
    const t = line.trim();
    if (!t || BORING.test(t) || comment.test(t) || IMPORT.test(t)) return;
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

// ── El mapa de dependencias: quién importa a quién dentro del proyecto ──
// Sin modelo y aproximado (por el texto, sin ejecutar nada), en JavaScript/TypeScript y Python;
// en los demás lenguajes no se mide. Solo cuentan las importaciones que llevan a otro archivo
// del proyecto (las de paquetes instalados, no) y no las de solo tipos (`import type`).
//   - ciclos: archivos que forman parte de una dependencia circular (con las importaciones que
//     se cargan al cargar el archivo; las dinámicas, import(), no cuentan para los ciclos). Entra
//     en la nota y en el criterio: puede ser la ganancia y nunca puede salir un ciclo nuevo.
//   - dependencias: las internas de más (por encima de MANY_DEPS) de cada archivo. Solo es un
//     indicio para el modelo: un archivo que solo compone la app (main.js) depende de muchos por
//     naturaleza, y repartirlas en módulos que solo reexportan no lo haría más modular.
const JS_FILE = /\.(js|mjs|cjs|jsx|ts|tsx|mts|cts)$/i;
const JS_EXTS = ['.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.mts', '.cts'];
const JS_SPEC = /\brequire\s*\(\s*['"]([^'"\n]+)['"]\s*\)|\bimport\s*\(\s*['"]([^'"\n]+)['"]\s*\)|\b(?:import|export)\s+(?:[^'";]*?\s+from\s*)?['"]([^'"\n]+)['"]/g;
const PY_IMPORT = /^\s*import\s+([\w.]+(?:\s+as\s+\w+)?(?:\s*,\s*[\w.]+(?:\s+as\s+\w+)?)*)/;
const PY_FROM = /^\s*from\s+(\.*)([\w.]*)\s+import\s+\(?\s*([\w\s,*]+)/;

// Las líneas que son comentario, en blanco (para no leer importaciones comentadas).
const uncommented = (text, hash = false) => text.split(/\r?\n/).map((l) => {
  const t = l.trim();
  return t.startsWith('//') || t.startsWith('*') || t.startsWith('/*') || (hash && t.startsWith('#')) ? '' : l;
}).join('\n');

// → { all: todas (sin las de solo tipos), loaded: las que se cargan al cargar el archivo }
function jsDeps(name, text, names) {
  const all = new Set();
  const loaded = new Set();
  const dir = path.posix.dirname(name);
  for (const m of uncommented(text).matchAll(JS_SPEC)) {
    const spec = m[1] || m[2] || m[3];
    if (!spec || !(spec.startsWith('./') || spec.startsWith('../'))) continue;
    if (m[3] && /^(?:import|export)\s+type\b/.test(m[0])) continue; // solo tipos: no se carga
    const base = path.posix.normalize(path.posix.join(dir, spec.split(/[?#]/)[0]));
    const tries = [base, ...JS_EXTS.map((e) => base + e), ...JS_EXTS.map((e) => `${base}/index${e}`)];
    if (/\.[mc]?js$/i.test(base)) tries.push(...['.ts', '.tsx', '.mts', '.cts'].map((e) => base.replace(/\.[mc]?js$/i, e)));
    const hit = tries.find((t) => names.has(t));
    if (!hit || hit === name) continue;
    all.add(hit);
    if (!m[2]) loaded.add(hit);
  }
  return { all, loaded };
}

// Como jsDeps. Las importaciones sangradas (dentro de una función, de un `if TYPE_CHECKING:`…) no
// se cargan al cargar el archivo.
function pyDeps(name, text, names) {
  const all = new Set();
  const loaded = new Set();
  let top = true;
  const add = (base) => {
    for (const c of [`${base}.py`, `${base}/__init__.py`]) {
      if (names.has(c) && c !== name) { all.add(c); if (top) loaded.add(c); return true; }
    }
    return false;
  };
  const join = (...parts) => parts.filter(Boolean).join('/');
  for (const line of uncommented(text, true).split('\n')) {
    top = !/^\s/.test(line);
    let m = PY_IMPORT.exec(line);
    if (m) {
      for (const part of m[1].split(',')) {
        const mod = part.trim().split(/\s+/)[0].split('.').join('/');
        if (!add(mod)) add(join('src', mod));
      }
      continue;
    }
    m = PY_FROM.exec(line);
    if (!m) continue;
    const [, dots, mod, what] = m;
    const imported = what.split(',').map((w) => w.trim().split(/\s+/)[0]).filter((w) => w && w !== '*');
    let roots;
    if (dots) {
      let base = path.posix.dirname(name);
      for (let i = 1; i < dots.length; i += 1) base = path.posix.dirname(base);
      roots = [base === '.' ? '' : base];
    } else roots = ['', 'src'];
    for (const root of roots) {
      const modPath = join(root, mod.split('.').join('/'));
      const found = mod ? add(modPath) : false;
      // «from paquete import modulo»: el módulo puede ser un archivo del paquete.
      for (const w of imported) add(join(modPath, w));
      if (found) break;
    }
  }
  return { all, loaded };
}

// Los archivos que forman parte de alguna dependencia circular (Tarjan, sin recursión).
// graph: archivo → Set de los que carga. → Map archivo → número de su ciclo.
function inCycles(graph) {
  const index = new Map();
  const low = new Map();
  const onStack = new Set();
  const stack = [];
  const cyclic = new Map();
  let counter = 0;
  let components = 0;
  for (const start of graph.keys()) {
    if (index.has(start)) continue;
    const work = [[start, [...(graph.get(start) || [])], 0]];
    index.set(start, counter); low.set(start, counter); counter += 1;
    stack.push(start); onStack.add(start);
    while (work.length) {
      const frame = work[work.length - 1];
      const [v, next] = frame;
      if (frame[2] < next.length) {
        const w = next[frame[2]];
        frame[2] += 1;
        if (!graph.has(w)) continue;
        if (!index.has(w)) {
          index.set(w, counter); low.set(w, counter); counter += 1;
          stack.push(w); onStack.add(w);
          work.push([w, [...(graph.get(w) || [])], 0]);
        } else if (onStack.has(w)) low.set(v, Math.min(low.get(v), index.get(w)));
        continue;
      }
      work.pop();
      if (work.length) { const parent = work[work.length - 1][0]; low.set(parent, Math.min(low.get(parent), low.get(v))); }
      if (low.get(v) === index.get(v)) {
        const component = [];
        let w;
        do { w = stack.pop(); onStack.delete(w); component.push(w); } while (w !== v);
        if (component.length > 1) {
          components += 1;
          for (const c of component) cyclic.set(c, components);
        }
      }
    }
  }
  return cyclic;
}

// El mapa de unos archivos ya leídos. → { mapeados (archivos con mapa), ciclos (archivos en
// dependencias circulares), flechas (las importaciones que forman esos ciclos, «a → b»),
// dependencias (internas de más), por: { archivo → { ciclo, salientes, deMas } } }
function dependencyMap(files) {
  const names = new Set(files.map((f) => f.name));
  const deps = new Map();
  for (const { name, text } of files) {
    if (JS_FILE.test(name)) deps.set(name, jsDeps(name, text, names));
    else if (/\.py$/i.test(name)) deps.set(name, pyDeps(name, text, names));
  }
  const cyclic = inCycles(new Map([...deps].map(([name, d]) => [name, d.loaded])));
  const flechas = [];
  const por = {};
  let dependencias = 0;
  for (const [name, d] of deps) {
    const deMas = Math.max(0, d.all.size - MANY_DEPS);
    dependencias += deMas;
    por[name] = { ciclo: cyclic.has(name), salientes: d.all.size, deMas };
    for (const to of d.loaded) if (cyclic.has(name) && cyclic.get(name) === cyclic.get(to)) flechas.push(`${name} → ${to}`);
  }
  return { mapeados: deps.size, ciclos: cyclic.size, flechas: flechas.sort(), dependencias, por };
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
  // Un cuaderno vacío o dañado no se puede medir: no cuenta (y se quita antes, para no descolocar a los demás).
  const readable = files.filter(({ name, text }) => { try { codeLines(name, text); return true; } catch { return false; } });
  readable.forEach(({ name, text }, f) => {
    const lines = codeLines(name, text);
    lineas += lines;
    const overFile = Math.max(0, lines - LONG_FILE);
    archivos += overFile;
    if (overFile) largos += 1;
    const ownFunctions = longFunctions(name, text);
    funciones += ownFunctions;
    const ownNested = nested(text);
    anidadas += ownNested;
    const s = significant(text, name);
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
  const deps = dependencyMap(readable); // sin los que no se han podido medir: tampoco son dependencia de nadie
  const grupos = {};
  for (const p of per) {
    const d = deps.por[p.name];
    p.ciclo = Boolean(d && d.ciclo);
    if (d && d.ciclo) grupos[p.name] = d.ciclo;
  }
  const weight = 2 * repetidas + archivos + funciones + anidadas + CYCLE_WEIGHT * deps.ciclos;
  const nota = lineas ? Math.max(0, Math.round(100 * (1 - weight / lineas))) : 100;
  const score = (p) => 2 * p.repetidas + p.archivos + p.funciones + p.anidadas + (p.ciclo ? CYCLE_WEIGHT : 0);
  const peores = per.filter((p) => score(p) > 0).sort((a, b) => score(b) - score(a)).slice(0, 8);
  const muchas = Object.entries(deps.por).filter(([, d]) => d.deMas > 0).sort((a, b) => b[1].salientes - a[1].salientes).slice(0, 5).map(([name, d]) => ({ name, salientes: d.salientes }));
  return {
    lineas, repetidas, archivos, largos, funciones, anidadas, nota, peores,
    ciclos: deps.ciclos, flechas: deps.flechas, grupos, mapeados: deps.mapeados, dependencias: deps.dependencias, muchas,
  };
}

// Mide la carpeta de un repositorio: los archivos de código que sigue git (los de su último
// commit si `sha` se da; si no, los de la carpeta). → medida o { error }.
async function measureRepo(dir, { git = runGit } = {}) {
  const listed = await git(['ls-files', '-z', '--cached'], { cwd: dir, maxBuffer: 64 * 1024 * 1024 });
  if (!listed.ok) return { error: 'no es un repositorio de git' };
  const all = listed.stdout.split('\0').filter((n) => n && isCode(n) && !SKIP_PATH.test(n) && !MINIFIED.test(n));
  const names = all.slice(0, MAX_FILES);
  // Parcial: falta algún archivo de código (demasiados o muy grandes): el mapa de dependencias
  // puede no ver un ciclo, así que los ciclos no se comparan.
  let parcial = all.length > MAX_FILES;
  const files = [];
  let total = 0;
  for (const name of names) {
    const full = path.join(dir, name);
    let text;
    try {
      const st = await fs.promises.lstat(full);
      if (!st.isFile()) continue;
      if (st.size > MAX_FILE_BYTES) { parcial = true; continue; }
      if (total + st.size > MAX_TOTAL_BYTES) { parcial = true; break; }
      text = await fs.promises.readFile(full, 'utf8');
      total += st.size;
    } catch { continue; }
    if (text.includes('\0')) continue;
    const lines = text.split('\n');
    if (lines.length && text.length / lines.length > 300) continue; // generado o minimizado
    files.push({ name, text });
  }
  return { ...measureTexts(files), parcial };
}

// Compara la estructura de dos versiones: { gain, worse, rows }. gain: alguna medida baja lo
// bastante (un 10 % y MIN_DROP); worse: alguna sube (más de un 2 % y 5 líneas). Los ciclos, más
// estrictos: empeora cualquier importación de un ciclo que no una dos archivos que ya estaban en
// el mismo ciclo (un archivo que entra en un ciclo, dos ciclos que se juntan o uno nuevo, aunque
// otro desaparezca). renames: { nombre antes → nombre después } (git diff -M), para no tomar un
// archivo renombrado por uno nuevo. Si el mapa falta o es parcial, los ciclos no se comparan.
function compareStructure(before, after, { renames = {} } = {}) {
  const cycles = Number.isFinite(before.ciclos) && Number.isFinite(after.ciclos) && !before.parcial && !after.parcial && (before.mapeados || after.mapeados);
  const rows = KINDS.filter((k) => (k === 'ciclos' ? cycles : Number.isFinite(before[k]) && Number.isFinite(after[k]))).map((k) => {
    const a = before[k];
    const b = after[k];
    const drop = a > 0 ? (a - b) / a : (b > 0 ? -1 : 0);
    return { medida: k, nombre: NAMES[k], antes: a, despues: b, ganancia: drop };
  });
  const back = Object.fromEntries(Object.entries(renames).map(([from, to]) => [to, from]));
  const group = (name) => (before.grupos || {})[back[name] || name];
  const nuevas = cycles ? (after.flechas || []).filter((edge) => {
    const [from, to] = edge.split(' → ');
    return !(group(from) && group(from) === group(to));
  }) : [];
  const worse = rows.filter((r) => (r.medida === 'ciclos' ? nuevas.length > 0 : r.despues - r.antes > Math.max(5, r.antes * 0.02)));
  for (const r of worse) if (r.medida === 'ciclos') r.nuevas = nuevas.slice(0, 3);
  const better = rows.filter((r) => r.ganancia >= 0.10 && r.antes - r.despues >= MIN_DROP[r.medida] && !worse.includes(r));
  return { gain: better.length > 0, better, worse, rows, nota: { antes: before.nota, despues: after.nota } };
}

// El estado estructural en texto, para darle contexto a un modelo (Haiku, Sonnet).
function structureText(s) {
  if (!s || s.error) return '';
  const cycles = Number.isFinite(s.ciclos) && s.mapeados ? `, ${s.ciclos} archivos en dependencias circulares` : '';
  const out = [`Estado estructural (medidor de ClaudHome, nota ${s.nota}/100, ${s.lineas} líneas de código): ${s.repetidas} líneas repetidas, ${s.archivos} líneas de más en archivos largos, ${s.funciones} líneas de más en funciones largas, ${s.anidadas} líneas muy anidadas${cycles}.`];
  out.push(...(s.peores || []).slice(0, 6).map((p) => `- ${p.name}: ${p.repetidas} repetidas, ${p.archivos} de más en el archivo, ${p.funciones} de más en funciones, ${p.anidadas} muy anidadas${p.ciclo ? ', en un ciclo de dependencias' : ''}`));
  if (s.ciclos && (s.flechas || []).length) out.push(`Dependencias circulares (importaciones que forman ciclos), por ejemplo: ${s.flechas.slice(0, 6).join('; ')}.`);
  if ((s.muchas || []).length) out.push(`Archivos que dependen de muchos otros del proyecto (más de ${MANY_DEPS}; es normal en el que solo arranca y conecta la app): ${s.muchas.map((m) => `${m.name} (${m.salientes})`).join(', ')}.`);
  return out.join('\n');
}

module.exports = { structureText, measureTexts, measureRepo, compareStructure, significant, nested, longFunctions, dependencyMap, KINDS, NAMES, MIN_DROP, WINDOW, LONG_FILE, LONG_FUNCTION, DEEP, MANY_DEPS };
