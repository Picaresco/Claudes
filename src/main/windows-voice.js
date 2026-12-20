// La voz de Windows en español para la conversación por voz: saber si está y, si el usuario lo pide con
// el botón de su tarjeta, instalarla (la característica «Language.TextToSpeech~~~es-ES», con Helena, Laura
// y Pablo). Instalarla pide permiso de administrador: Windows enseña su aviso y el usuario lo acepta o no.
// Medido el 2026-12-20 en el equipo del usuario (Windows 11): se instaló en menos de un minuto, sin
// reiniciar, y las voces quedan en HKLM\SOFTWARE\Microsoft\Speech_OneCore\Voices\Tokens (MSTTS_V110_esES_*),
// que es lo que ve Electron.
// Lo que se eleva es dism.exe de System32 con argumentos fijos: nada viene de la ventana, y no hay un
// PowerShell con permisos de administrador que cargue módulos de carpetas del usuario (lo vio Codex). La
// carpeta de Windows sale de SystemRoot solo si es una ruta normal de una unidad (no de red).
// @ts-check
const path = require('path');
const { spawn: nodeSpawn } = require('child_process');

const CAPABILITY = 'Language.TextToSpeech~~~es-ES~0.0.1.0';
const TOKENS = 'HKLM\\SOFTWARE\\Microsoft\\Speech_OneCore\\Voices\\Tokens';
const INSTALL_MS = 15 * 60 * 1000; // la descarga de Windows puede tardar con una conexión lenta

/** @param {string | undefined} root */
const windowsDir = (root) => (typeof root === 'string' && /^[A-Za-z]:\\[^\\/:*?"<>|]+\\?$/.test(root) ? root.replace(/\\$/, '') : 'C:\\Windows');
const system32 = () => path.win32.join(windowsDir(process.env.SystemRoot), 'System32');
const POWERSHELL = () => path.win32.join(system32(), 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const DISM = () => path.win32.join(system32(), 'dism.exe');

// PowerShell (sin permisos) pide a Windows que abra dism.exe como administrador (el aviso) y espera su
// resultado. Sale con el de dism (0, o 3010 si pide reiniciar), con 2 si el usuario dice que no (error
// 1223 de Windows) y con 3 si Windows no lo ha podido lanzar. Lo que cuenta al final es el registro.
const DISM_ARGS = ['/Online', '/Add-Capability', `/CapabilityName:${CAPABILITY}`, '/NoRestart', '/Quiet'];
const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
const outer = () => `try { $p = Start-Process -FilePath ${q(DISM())} -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList ${DISM_ARGS.map(q).join(',')} -ErrorAction Stop; if ($null -eq $p.ExitCode) { exit 4 }; exit $p.ExitCode } catch { $e = $_.Exception; while ($e) { if ($e.NativeErrorCode -eq 1223) { exit 2 }; $e = $e.InnerException }; exit 3 }`;
const installArgs = () => ['-NoProfile', '-NonInteractive', '-Command', outer()];

// Las voces españolas instaladas, por el registro (salida de reg query).
const spanishTokens = (text) => String(text || '').split(/\r?\n/).map((l) => l.trim().split('\\').pop() || '').filter((n) => /_esES_/i.test(n));

/**
 * @param {object} [o]
 * @param {typeof nodeSpawn} [o.spawn]
 * @param {(line: string) => void} [o.log]
 * @param {(ms: number) => Promise<void>} [o.sleep]
 */
function createWindowsVoice({ spawn = nodeSpawn, log = () => {}, sleep = (ms) => new Promise((r) => { setTimeout(r, ms); }) } = {}) {
  /** @type {Promise<{ ok: boolean, voices?: string[], error?: string }> | null} */
  let installing = null;

  // Lanza un programa y espera su salida. → { code, out } (code -1: no se pudo o se acabó el tiempo)
  const run = (file, args, ms) => new Promise((resolve) => {
    let child;
    try { child = spawn(file, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }); } catch { resolve({ code: -1, out: '' }); return; }
    let out = '';
    const timer = setTimeout(() => { try { child.kill(); } catch { /* ya no está */ } resolve({ code: -1, out }); }, ms);
    if (child.stdout) child.stdout.on('data', (d) => { if (out.length < 65536) out += d; });
    child.on('error', () => { clearTimeout(timer); resolve({ code: -1, out }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, out }); });
  });

  // Las voces españolas, o null si no se ha podido mirar.
  /** @returns {Promise<string[] | null>} */
  async function spanish() {
    const res = await run(path.win32.join(system32(), 'reg.exe'), ['query', TOKENS, '/reg:64'], 10000);
    return res.code === 0 ? spanishTokens(res.out) : null;
  }

  /** @returns {Promise<{ ok: boolean, voices?: string[], error?: string }>} */
  function installSpanish() {
    if (!installing) installing = doInstall().finally(() => { installing = null; });
    return installing;
  }
  async function doInstall() {
    const had = await spanish();
    if (had === null) return { ok: false, error: 'No se ha podido ver qué voces tiene Windows. Prueba desde los ajustes de voz de Windows.' };
    if (had.length) return { ok: true, voices: had };
    log('voz: se instala la voz de Windows en español (pide permiso de administrador)');
    const res = await run(POWERSHELL(), installArgs(), INSTALL_MS);
    let now = await spanish();
    if (!(now && now.length) && (res.code === 0 || res.code === 3010 || res.code === 4)) { await sleep(1500); now = await spanish(); } // el registro puede tardar un poco
    if (now && now.length) { log(`voz: voz en español instalada (${now.length} voces)`); return { ok: true, voices: now }; }
    log(`voz: no se ha instalado la voz en español (código ${res.code})`);
    if (res.code === 2) return { ok: false, error: 'No se ha instalado: se ha cancelado el aviso de permiso de Windows. Pulsa otra vez si quieres instalarla.' };
    if (res.code === -1) return { ok: false, error: 'Windows tarda en instalar la voz y puede que siga con ello: vuelve a abrir esta ventana dentro de un rato.' };
    return { ok: false, error: 'Windows no ha podido instalar la voz en español (puede que tu equipo no lo permita). Prueba desde los ajustes de voz de Windows.' };
  }

  return { spanish, installSpanish };
}

module.exports = { createWindowsVoice, spanishTokens, installArgs, windowsDir, CAPABILITY, DISM_ARGS };
