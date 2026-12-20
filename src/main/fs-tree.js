// Borrar una carpeta entera, también desde la app.
// Al confirmar, git deja de solo lectura los objetos que escribe (.git/objects/xx/…). En Windows,
// el fs.rmSync del Node de Electron no los borra: falla con EPERM y deja la carpeta a medias (el
// Node normal sí los borra, así que las pruebas no lo veían). Lo destapó la prueba real de
// «Optimiza» (2026-12-02): las copias de los proyectos, con sus dependencias, se quedaban en el
// disco. Si falla así, se quita la marca de solo lectura (sin seguir enlaces ni uniones) y se repite.
//
// `disk`: el fs sin el soporte de .asar de Electron, para las copias de los proyectos. Dentro de la
// app, el fs normal trata los .asar como carpetas (los de node_modules/electron en un proyecto de
// Electron) y copiar o borrar falla con «Invalid package»; pasó en la 0.41.0 ya publicada, con
// ClaudHome como proyecto. Fuera de Electron (las pruebas), es el fs normal.
const path = require('path');
const disk = (() => { try { return require('original-fs'); } catch { return require('fs'); } })();
const fs = disk;

function writable(dir) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) continue; // un enlace o una unión: lo de fuera no se toca
    if (entry.isDirectory()) writable(full);
    else {
      try { fs.chmodSync(full, 0o666); } catch { /* se verá al borrar */ }
    }
  }
}

// Como fs.rmSync(dir, { recursive: true, force: true }): si no se puede, lanza el error.
function removeTree(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (err) {
    if (err.code !== 'EPERM' && err.code !== 'EACCES') throw err;
    writable(dir);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// Lo mismo sin parar el proceso: para borrar mucho (las copias viejas de «Optimiza», con su
// node_modules) mientras la app atiende a la ventana y a Claude.
async function removeTreeAsync(dir) {
  try {
    await fs.promises.rm(dir, { recursive: true, force: true });
  } catch (err) {
    if (err.code !== 'EPERM' && err.code !== 'EACCES') throw err;
    writable(dir);
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
}

module.exports = { removeTree, removeTreeAsync, disk };
