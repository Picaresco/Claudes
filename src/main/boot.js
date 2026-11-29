// Arranca la app y, si algo falla, lo dice y la cierra. Si no, se quedaría abierta sin ventana
// y, como solo puede haber una, tampoco dejaría abrir otra.
const fs = require('fs');
const path = require('path');

// El detalle, en un archivo aparte y en el acto: el registro normal se escribe poco a poco (y
// puede estar apagado), y la app se cierra enseguida. Devuelve el archivo, o '' si no se puede.
function saveDetails(err, logsDir) {
  try {
    const dir = logsDir();
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'fallo-al-arrancar.log');
    fs.writeFileSync(file, `${new Date().toString()}\n${(err && err.stack) || err}\n`);
    return file;
  } catch { return ''; }
}

async function boot(start, { app, dialog, logsDir }) {
  try {
    await start();
  } catch (err) {
    const file = saveDetails(err, logsDir);
    dialog.showErrorBox(
      'ClaudHome no ha podido abrirse',
      `${(err && err.message) || err}\n\nTus conversaciones están guardadas. Vuelve a abrir ClaudHome y, si sigue igual, reinicia el equipo.${file ? `\n\nLos detalles están en:\n${file}` : ''}`,
    );
    app.exit(1);
  }
}

module.exports = { boot };
