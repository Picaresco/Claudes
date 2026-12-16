// La lista «Dónde está cada cosa» del README frente a los archivos de src/main: que no falte
// ninguno ni quede uno que ya no existe. La usa scripts/check.mjs (npm test), para que la lista
// no se quede vieja sin que nadie lo vea.
import fs from 'node:fs';
import path from 'node:path';

// El nombre (o los nombres, separados por comas) con que empieza una fila; lo que sigue es la
// descripción, aunque la separe un solo espacio y nombre otros archivos.
const NAMES = /^[\w.-]+\.\w+(?:,\s*[\w.-]+\.\w+)*(?=\s|$)/;

// Los archivos de src/main que tienen que salir en la lista: todos, sean del tipo que sean.
export function mainFiles(root) {
  return fs.readdirSync(path.join(root, 'src', 'main'), { withFileTypes: true })
    .filter((entry) => entry.isFile()).map((entry) => entry.name).sort();
}

// Los nombres que da la lista para src/main: el principio de las líneas con sangría que siguen
// a «src/main/», hasta la siguiente carpeta sin sangría.
function listed(readme) {
  const start = readme.indexOf('### Dónde está cada cosa');
  if (start < 0) return null;
  const open = readme.indexOf('```', start);
  const close = open < 0 ? -1 : readme.indexOf('```', open + 3);
  if (close < 0) return null;
  const names = new Set();
  let inMain = false;
  for (const line of readme.slice(open + 3, close).split('\n')) {
    if (/^\S/.test(line)) { inMain = line.startsWith('src/main/'); continue; }
    if (!inMain) continue;
    const head = line.trim().match(NAMES);
    if (head) for (const name of head[0].split(/,\s*/)) names.add(name);
  }
  return names;
}

export function mapProblems(readme, files) {
  const names = listed(readme);
  if (!names) return ['README.md no tiene la lista «### Dónde está cada cosa» con su bloque de código'];
  const problems = [];
  for (const file of files) if (!names.has(file)) problems.push(`src/main/${file} no sale en «Dónde está cada cosa» del README: añádelo con una línea que diga para qué sirve`);
  for (const name of names) if (!files.includes(name)) problems.push(`«Dónde está cada cosa» del README nombra src/main/${name}, que no existe: quítalo o corrige el nombre`);
  return problems;
}
