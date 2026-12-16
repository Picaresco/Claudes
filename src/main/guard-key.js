// El token de OpenRouter de los «Agentes de seguridad» (el escudo, guard.js), guardado cifrado con
// safeStorage de Electron (DPAPI en Windows) en la carpeta de datos de la app: nunca en state.json ni en
// claro, y nunca vuelve a la interfaz. Lo aconsejaron Codex, DeepSeek y GLM (2026-12-16): un
// .openrouter\clave.env en claro lo lee cualquiera con un «type», también Codex en solo lectura.
// Lo que no evita: un programa que corra con tu usuario puede pedir a Windows que lo descifre; pero ya
// no basta con leer un archivo.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { readKey, KEY_FILE } = require('./guard');

// La forma de un token de OpenRouter, sin espacios, saltos de línea, «#» ni nulos (que, en un .env,
// meterían otra línea). No dice si el token vale: eso lo dirá OpenRouter.
const KEY_FORMAT = /^sk-or-[A-Za-z0-9_-]{10,200}$/;
const validKey = (token) => typeof token === 'string' && KEY_FORMAT.test(token.trim());

// safeStorage: el de Electron · file: dónde va cifrado · legacyFile: el .env en claro de antes.
function createGuardKey({ safeStorage, file, legacyFile = KEY_FILE }) {
  let cached; // undefined = sin leer todavía; null = no hay
  const canStore = () => { try { return Boolean(safeStorage && safeStorage.isEncryptionAvailable()); } catch { return false; } };

  function get() {
    if (cached !== undefined) return cached;
    cached = null;
    let data;
    try { data = fs.readFileSync(file); } catch { return null; }
    try {
      const token = safeStorage.decryptString(data);
      if (validKey(token)) cached = token.trim();
    } catch { /* de otro usuario o de otro equipo: como si no hubiera */ }
    return cached;
  }

  // Sustituye lo que hubiera (también un enlace puesto en su sitio, que no se sigue): se escribe en un
  // archivo nuevo de la misma carpeta y se cambia de nombre.
  function set(token) {
    if (!validKey(token)) throw new Error('El token no tiene la forma de los de OpenRouter (empieza por sk-or-).');
    if (!canStore()) throw new Error('Este equipo no permite cifrar el token, así que no se guarda.');
    const clean = token.trim();
    const data = safeStorage.encryptString(clean);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${crypto.randomBytes(6).toString('hex')}`);
    try {
      fs.writeFileSync(tmp, data, { flag: 'wx', mode: 0o600 });
      try { if (fs.lstatSync(file).isSymbolicLink()) fs.unlinkSync(file); } catch { /* no había nada */ }
      fs.renameSync(tmp, file);
    } catch (err) {
      try { fs.unlinkSync(tmp); } catch { /* ya no está */ }
      throw err;
    }
    cached = clean;
  }

  // Borrar: lo que ya no está no es un error; lo demás (un archivo en uso) se dice, para no darlo por
  // borrado y que reaparezca al reiniciar.
  const unlink = (target) => { try { fs.unlinkSync(target); } catch (err) { if (!err || err.code !== 'ENOENT') throw err; } };
  function clear() {
    unlink(file);
    cached = null;
  }

  // La clave de antes, en claro en .openrouter\clave.env (solo el archivo, no la variable de entorno).
  // Solo un archivo de verdad: un enlace no se lee (se podría borrar el enlace y quedar el original).
  const regular = () => { try { return fs.lstatSync(legacyFile).isFile(); } catch { return false; } };
  const legacy = () => { if (!regular()) return null; const k = readKey({ env: {}, file: legacyFile }); return validKey(k) ? k.trim() : null; };
  // Lo que ya no está no es un error; un enlace u otra cosa, o un permiso denegado, sí: no se da por borrado.
  function removeLegacy() {
    let st;
    try { st = fs.lstatSync(legacyFile); } catch (err) { if (err && err.code === 'ENOENT') return; throw err; }
    if (!st.isFile()) throw new Error('.openrouter\\clave.env no es un archivo normal (quizá un enlace): bórralo tú');
    unlink(legacyFile);
  }

  return { get, has: () => Boolean(get()), set, clear, canStore, legacy, removeLegacy };
}

module.exports = { createGuardKey, validKey, KEY_FORMAT };
