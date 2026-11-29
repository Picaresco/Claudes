// Abrir con su programa lo que el usuario pide desde la app: Ctrl+clic en una ruta de la terminal,
// una tarjeta del contexto, un enlace de «Actividad»… En Windows, abrir un .bat, un .js, un .py o un
// acceso directo lo ejecuta, y la ruta puede venir del proyecto o de lo que escribe el modelo. Por
// eso solo se abren tipos conocidos que no ejecutan nada por sí mismos; lo demás se enseña,
// seleccionado, en el Explorador, y ahí decide el usuario.
const fs = require('fs');
const path = require('path');

const SAFE = new Set([
  // Documentos (sin los que pueden llevar macros: .docm y .xlsm, y los de formato antiguo u OpenDocument)
  'pdf', 'txt', 'md', 'markdown', 'rst', 'rtf', 'csv', 'tsv', 'log', 'docx', 'xlsx', 'pptx', 'epub',
  // Imágenes, audio y vídeo
  'png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp', 'avif', 'ico', 'tif', 'tiff', 'heic', 'svg',
  'mp3', 'wav', 'ogg', 'm4a', 'flac', 'mp4', 'webm', 'mov', 'avi', 'mkv',
  // Páginas (en el navegador) y comprimidos (en su visor)
  'html', 'htm', 'xhtml', 'zip', '7z', 'rar',
  // Datos, configuración y código que Windows no ejecuta
  'json', 'jsonc', 'yaml', 'yml', 'toml', 'xml', 'ini', 'cfg', 'conf', 'sql', 'diff', 'patch',
  'css', 'scss', 'sass', 'less', 'ts', 'tsx', 'jsx', 'vue', 'svelte', 'astro',
  'c', 'h', 'cpp', 'hpp', 'cs', 'java', 'kt', 'go', 'rs', 'swift', 'dart', 'scala', 'graphql', 'proto', 'tex', 'bib',
]);
const extension = (file) => path.extname(file).slice(1).toLowerCase();

// Qué se puede hacer con una ruta: 'open' (abrirla con su programa; una carpeta, en el
// Explorador), 'show' (solo enseñarla en su carpeta) o null (no existe o no es una ruta completa).
function openAction(target) {
  if (typeof target !== 'string' || !path.isAbsolute(target) || target.includes('\0')) return null;
  // Tras la letra de la unidad, «:» es otro contenido escondido dentro del archivo.
  if (target.slice(2).includes(':')) return null;
  let real;
  let st;
  try { real = fs.realpathSync.native(target); st = fs.statSync(real); } catch { return null; }
  // Windows abre como otra cosa una carpeta llamada «nombre.{identificador}».
  if (st.isDirectory()) return /\.\{[0-9a-f-]+\}[. ]*$/i.test(target) || /\.\{[0-9a-f-]+\}$/i.test(real) ? 'show' : 'open';
  // Un enlace se juzga por su nombre y por el archivo al que lleva.
  return st.isFile() && SAFE.has(extension(target)) && SAFE.has(extension(real)) ? 'open' : 'show';
}

// Una pieza del mapa «Workflow» (ruta relativa al proyecto): lo que se enseña, seleccionado, en el
// Explorador, siempre dentro del proyecto. Si ya no existe, su carpeta; si tampoco, null. Se enseña
// y no se abre: con «x.bat/y», que no existe, su «carpeta» sería el .bat.
function revealTarget(folder, rel) {
  if (typeof folder !== 'string' || !folder || typeof rel !== 'string' || !rel.trim()) return null;
  if (path.isAbsolute(rel.trim()) || /^[\\/]/.test(rel.trim())) return null;
  const root = path.resolve(folder);
  const full = path.resolve(root, rel.trim());
  const within = (file) => file === root || file.startsWith(root + path.sep);
  return [full, path.dirname(full)].find((file) => within(file) && fs.existsSync(file)) || null;
}

// ¿Es una carpeta que existe? Sin parar la app: una carpeta de red puede tardar en contestar.
async function isFolder(target) {
  try { return (await fs.promises.stat(target)).isDirectory(); } catch { return false; }
}

module.exports = { openAction, revealTarget, isFolder };
