// La captura de la pantalla para la conversación por voz: cuando el usuario dice «mira mi pantalla» o
// «esto sale mal», ClaudHome hace una foto de cada pantalla y la ventana la pega delante de sus palabras,
// como una imagen pegada (clipboard.js), así que Claude la recibe adjunta sin tener que leer un archivo.
// La pidió el usuario el 2026-12-20: Claude Code es quien arregla, así que es quien la ve (el compañero
// no tiene herramientas). Solo con su permiso, que se pide la primera vez y se recuerda (voice-call.js).
// Cada pantalla, como mucho a MAX_SIDE píxeles de lado: Claude las reduce igualmente y así pesan menos.
// @ts-check
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_SIDE = 1600;

/**
 * @param {object} o
 * @param {Pick<import('electron').DesktopCapturer, 'getSources'>} o.desktopCapturer
 * @param {Pick<import('electron').Screen, 'getAllDisplays'>} o.screen
 * @param {() => string} o.dir la carpeta de las imágenes pegadas (se borran a la semana)
 * @param {() => string} o.stamp la fecha y la hora para el nombre
 */
function createScreenCapture({ desktopCapturer, screen, dir, stamp }) {
  // El tamaño de la foto: el de la pantalla más grande, con su escala, recortado a MAX_SIDE.
  function size() {
    let width = 0;
    let height = 0;
    for (const d of screen.getAllDisplays()) {
      const w = Math.round(d.size.width * (d.scaleFactor || 1));
      const h = Math.round(d.size.height * (d.scaleFactor || 1));
      if (w * h > width * height) { width = w; height = h; }
    }
    const k = Math.min(1, MAX_SIDE / Math.max(width || 1, height || 1));
    return { width: Math.max(1, Math.round((width || 1920) * k)), height: Math.max(1, Math.round((height || 1080) * k)) };
  }

  // → las rutas de las fotos (una por pantalla), o [] si no se ha podido.
  /** @returns {Promise<string[]>} */
  async function capture() {
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: size() });
    const files = [];
    fs.mkdirSync(dir(), { recursive: true });
    // Con un trozo al azar: dos capturas en el mismo segundo no se pisan (y «wx» no pisa nada).
    const base = `pantalla-${stamp()}-${crypto.randomBytes(3).toString('hex')}`;
    try {
      sources.forEach((source, i) => {
        if (!source.thumbnail || source.thumbnail.isEmpty()) return;
        const file = path.join(dir(), `${base}${sources.length > 1 ? `-${i + 1}` : ''}.png`);
        fs.writeFileSync(file, source.thumbnail.toPNG(), { flag: 'wx' });
        files.push(file);
      });
    } catch (err) {
      for (const f of files) { try { fs.unlinkSync(f); } catch { /* ya no está */ } }
      throw err;
    }
    return files;
  }

  return { capture };
}

module.exports = { createScreenCapture, MAX_SIDE };
