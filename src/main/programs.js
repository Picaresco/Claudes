// Busca programas en el PATH, sin lanzar nada: lanzar where.exe bloqueaba la app unos 50 ms
// cada vez, también al abrirse, y sus rutas con tildes llegaban mal.
const fs = require('fs');
const path = require('path');

const pathDirs = () => (process.env.PATH || process.env.Path || '').split(path.delimiter).filter(Boolean);

// Un archivo (o un enlace a uno) que se puede abrir: las carpetas y los alias de la Tienda, no.
function isFile(file) {
  try { return fs.statSync(file).isFile(); } catch { return false; }
}

// Un programa con su nombre completo, solo en las carpetas con ruta completa del PATH (nunca en
// la de trabajo, que puede ser la de un proyecto). La ruta, o null.
function onPath(name) {
  return pathDirs().filter((dir) => path.isAbsolute(dir)).map((dir) => path.join(dir, name)).find(isFile) || null;
}

// Windows no cuenta los espacios ni los puntos del final de una carpeta; Node, sí. Un PATH escrito
// a mano puede llevarlos. Las carpetas «.» y «..» se quedan como están.
const tidy = (dir) => dir.replace(/ +$/, '').replace(/([^\\/ .])[ .]+$/, '$1');

// Las rutas de un programa sin su extensión, como las da where.exe: en la carpeta de trabajo de
// la app y en las del PATH, con las extensiones de PATHEXT y, en cada carpeta, por orden
// alfabético. Solo las que la app sabe lanzar.
function where(name) {
  const known = (process.env.PATHEXT || '').toLowerCase().split(';');
  const names = ['.bat', '.cmd', '.exe'].filter((ext) => known.includes(ext)).map((ext) => name + ext);
  return ['.', ...pathDirs()].flatMap((dir) => names.map((file) => path.resolve(tidy(dir), file))).filter(isFile);
}

// El programa que se lanza: el primer .exe o, si no hay, el primer .cmd o .bat (se lanzan a través
// del intérprete). `others`: rutas en las que mirar después del PATH. La ruta, o null.
function findProgram(name, others = []) {
  const found = [...where(name), ...others.filter(isFile)];
  return found.find((file) => /\.exe$/i.test(file)) || found[0] || null;
}

// ¿Es esa carpeta una de las del PATH (con ruta completa)?
function inPath(dir) {
  const wanted = path.resolve(dir).toLowerCase();
  return pathDirs().filter((d) => path.isAbsolute(d)).some((d) => path.resolve(tidy(d)).toLowerCase() === wanted);
}

module.exports = { findProgram, onPath, inPath };
