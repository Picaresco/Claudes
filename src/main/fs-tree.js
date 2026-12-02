// Borrar una carpeta entera, también desde la app.
// Al confirmar, git deja de solo lectura los objetos que escribe (.git/objects/xx/…). En Windows,
// el fs.rmSync del Node de Electron no los borra: falla con EPERM y deja la carpeta a medias (el
// Node normal sí los borra, así que las pruebas no lo veían). Lo destapó la prueba real de
// «Optimiza» (2026-12-02): las copias de los proyectos, con sus dependencias, se quedaban en el
// disco. Si falla así, se quita la marca de solo lectura (sin seguir enlaces ni uniones) y se repite.
const fs = require('fs');
const path = require('path');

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

module.exports = { removeTree };
