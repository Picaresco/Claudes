// El token de OpenRouter de los «Agentes de seguridad» (el escudo, guard.js), y la clave de OpenAI de
// la conversación por voz (voice-call.js, con validate y sin legacyFile), guardados cifrados con
// safeStorage de Electron (DPAPI en Windows) en la carpeta de datos de la app: nunca en state.json ni en
// claro, y nunca vuelve a la interfaz. Lo aconsejaron Codex, DeepSeek y GLM (2026-12-16): un
// .openrouter\clave.env en claro lo lee cualquiera con un «type», también Codex en solo lectura.
// Lo que no evita: un programa que corra con tu usuario puede pedir a Windows que lo descifre; pero ya
// no basta con leer un archivo.
// @ts-check
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { readKey, KEY_FILE } = require('./guard');

// La forma de un token de OpenRouter, sin espacios, saltos de línea, «#» ni nulos (que, en un .env,
// meterían otra línea). No dice si el token vale: eso lo dirá OpenRouter.
const KEY_FORMAT = /^sk-or-[A-Za-z0-9_-]{10,200}$/;
const validKey = (token) => typeof token === 'string' && KEY_FORMAT.test(token.trim());

// safeStorage: el de Electron · file: dónde va cifrado · legacyFile: el .env en claro de antes (null:
// no hay) · validate y wrong: la forma del token y lo que se dice si no la tiene (de serie, OpenRouter).
// Con la forma asíncrona de safeStorage (la de antes está obsoleta desde Electron 45; lo cifrado con
// ella se descifra igual). El token se descifra una vez, al arrancar (ready): get() y has() contestan
// al momento con lo leído, y hasta entonces dicen que no hay (el escudo usa entonces la variable de
// entorno, si la hay). La rueda espera a ready antes de contestar.
/**
 * @param {object} o
 * @param {Pick<import('electron').SafeStorage, 'isAsyncEncryptionAvailable' | 'encryptStringAsync' | 'decryptStringAsync'>} o.safeStorage
 * @param {string} o.file
 * @param {string | null} [o.legacyFile]
 * @param {(token: string) => boolean} [o.validate]
 * @param {string} [o.wrong]
 */
function createGuardKey({ safeStorage, file, legacyFile = KEY_FILE, validate = validKey, wrong = 'El token no tiene la forma de los de OpenRouter (empieza por sk-or-).' }) {
  /** @type {string | null} */
  let cached = null; // el token, o null si no hay
  let available = false; // si este equipo puede cifrar (sabido en ready)
  let changes = 0; // set y clear: un descifrado empezado antes no pisa lo de después
  /** @type {Promise<string | null> | null} */
  let loading = null;

  // Sustituye lo que hubiera (también un enlace puesto en su sitio, que no se sigue): se escribe en un
  // archivo nuevo de la misma carpeta y se cambia de nombre.
  function write(data) {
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
  }

  async function load() {
    const mine = changes;
    try { available = Boolean(safeStorage && await safeStorage.isAsyncEncryptionAvailable()); } catch { available = false; }
    let data;
    // Solo un archivo de verdad: un enlace puesto en su sitio no se sigue.
    try { if (!fs.lstatSync(file).isFile()) return cached; data = fs.readFileSync(file); } catch { return cached; }
    try {
      const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(data);
      if (mine !== changes || !validate(result)) return cached;
      cached = result.trim();
      // Windows ha cambiado la clave con la que cifra: se guarda otra vez con la nueva.
      if (shouldReEncrypt) {
        const again = await safeStorage.encryptStringAsync(cached);
        if (mine === changes) write(again);
      }
    } catch { /* de otro usuario o de otro equipo: como si no hubiera */ }
    return cached;
  }
  // → el token leído (o null), cuando ya se sabe.
  const ready = () => { if (!loading) loading = load(); return loading; };

  const get = () => cached;
  const canStore = () => available;

  // → true si ha quedado guardado; false si, mientras tanto, se ha guardado otro o se ha quitado (manda
  // lo último). El turno se coge al pedirlo, antes de esperar a nada.
  async function set(token) {
    if (!validate(token)) throw new Error(wrong);
    changes += 1;
    const mine = changes;
    await ready();
    if (!available) throw new Error('Este equipo no permite cifrar el token, así que no se guarda.');
    if (mine !== changes) return false;
    const clean = token.trim();
    const data = await safeStorage.encryptStringAsync(clean);
    if (mine !== changes) return false;
    write(data);
    cached = clean;
    return true;
  }

  // Borrar: lo que ya no está no es un error; lo demás (un archivo en uso) se dice, para no darlo por
  // borrado y que reaparezca al reiniciar. Esta sesión lo deja de usar aunque falle.
  const unlink = (target) => { try { fs.unlinkSync(target); } catch (err) { if (!err || err.code !== 'ENOENT') throw err; } };
  function clear() {
    changes += 1;
    cached = null;
    unlink(file);
  }

  // La clave de antes, en claro en .openrouter\clave.env (solo el archivo, no la variable de entorno).
  // Solo un archivo de verdad: un enlace no se lee (se podría borrar el enlace y quedar el original).
  const regular = () => { if (!legacyFile) return false; try { return fs.lstatSync(legacyFile).isFile(); } catch { return false; } };
  const legacy = () => { if (!legacyFile || !regular()) return null; const k = readKey({ env: {}, file: legacyFile }); return k && validKey(k) ? k.trim() : null; };
  // Lo que ya no está no es un error; un enlace u otra cosa, o un permiso denegado, sí: no se da por borrado.
  function removeLegacy() {
    if (!legacyFile) return;
    let st;
    try { st = fs.lstatSync(legacyFile); } catch (err) { if (err && err.code === 'ENOENT') return; throw err; }
    if (!st.isFile()) throw new Error('.openrouter\\clave.env no es un archivo normal (quizá un enlace): bórralo tú');
    unlink(legacyFile);
  }

  return { ready, get, has: () => Boolean(get()), set, clear, canStore, legacy, removeLegacy };
}

module.exports = { createGuardKey, validKey, KEY_FORMAT };
