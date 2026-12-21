// Ayudas de texto del proceso principal, sin dependencias: las usan módulos que no deben cargar
// nada más por tan poco.

// En una sola línea, sin espacios de sobra.
const oneLine = (text) => String(text || '').replace(/\s+/g, ' ').trim();

// En una línea y, si pasa de max caracteres, recortada con «…» (mide max como mucho).
function cutLine(text, max) {
  const line = oneLine(text);
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

// Solo el final (lo último es lo que cuenta en un registro o en una salida larga).
const keepTail = (text, max) => (text.length > max ? text.slice(-max) : text);

// Solo el principio, diciendo que falta el resto. Respeta los saltos de línea (cutLine no).
const clipText = (text, max) => (text.length > max ? `${text.slice(0, max)}\n[… recortado]` : text);

module.exports = { oneLine, cutLine, keepTail, clipText };
