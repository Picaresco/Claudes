// La voz de Windows en español (src/main/windows-voice.js): cómo sabe si está, que la orden de instalarla
// es fija y pide permiso de administrador, y qué se dice si el usuario no lo acepta o Windows no puede.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { EventEmitter } = require('events');
const { PassThrough } = require('stream');
const { createWindowsVoice, spanishTokens, installArgs, windowsDir, CAPABILITY, DISM_ARGS } = require('../src/main/windows-voice');

const REG_EN = 'HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Speech_OneCore\\Voices\\Tokens\\MSTTS_V110_enUS_ZiraM\r\n';
const REG_ES = `${REG_EN}HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Speech_OneCore\\Voices\\Tokens\\MSTTS_V110_esES_HelenaM\r\n`;

// Windows de mentira: reg.exe dice qué voces hay; PowerShell «instala» (o no) y sale con su código.
function fakeWindows({ installs = true, code = 0, regFails = false } = {}) {
  const ran = [];
  let installed = false;
  const spawn = (file, args) => {
    ran.push({ exe: path.basename(file).toLowerCase(), args });
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.kill = () => {};
    setImmediate(() => {
      if (path.basename(file).toLowerCase() === 'reg.exe') child.stdout.end(installed ? REG_ES : REG_EN);
      else { if (installs) installed = true; child.stdout.end(''); }
      setImmediate(() => child.emit('close', path.basename(file).toLowerCase() === 'reg.exe' ? (regFails ? 1 : 0) : code));
    });
    return child;
  };
  return { spawn, ran };
}

test('las voces españolas se reconocen por su nombre en el registro', () => {
  assert.deepEqual(spanishTokens(REG_EN), []);
  assert.deepEqual(spanishTokens(REG_ES), ['MSTTS_V110_esES_HelenaM']);
});

test('la orden es fija: se eleva dism.exe de System32, solo para la voz en español', () => {
  const args = installArgs();
  const cmd = args[args.length - 1];
  assert.match(cmd, /-Verb RunAs/); // el aviso de permiso de Windows
  assert.match(cmd, /-FilePath 'C:\\Windows\\System32\\dism\.exe'/i); // por su ruta, y no un PowerShell con permisos
  assert.ok(!/Add-WindowsCapability/.test(cmd));
  assert.deepEqual(DISM_ARGS, ['/Online', '/Add-Capability', `/CapabilityName:${CAPABILITY}`, '/NoRestart', '/Quiet']);
  assert.equal(CAPABILITY, 'Language.TextToSpeech~~~es-ES~0.0.1.0');
  assert.match(cmd, /1223\) \{ exit 2/); // cancelar el aviso se distingue de un fallo
  assert.equal(installArgs()[3], cmd); // siempre la misma: nada viene de la ventana
});

test('la carpeta de Windows solo sale del entorno si es una ruta normal de una unidad', () => {
  assert.equal(windowsDir('D:\\Windows'), 'D:\\Windows');
  assert.equal(windowsDir('C:\\WINDOWS\\'), 'C:\\WINDOWS');
  for (const bad of ['\\\\servidor\\recurso', 'C:\\Users\\yo\\falso', 'Windows', '', undefined, 'C:\\Win"dows']) assert.equal(windowsDir(bad), 'C:\\Windows', String(bad));
});

test('instala la voz y lo comprueba en el registro; si ya estaba, no pide permiso', async () => {
  const w = fakeWindows();
  const v = createWindowsVoice({ spawn: w.spawn });
  assert.deepEqual(await v.installSpanish(), { ok: true, voices: ['MSTTS_V110_esES_HelenaM'] });
  assert.equal(w.ran.filter((r) => r.exe === 'powershell.exe').length, 1);
  assert.equal((await v.installSpanish()).ok, true);
  assert.equal(w.ran.filter((r) => r.exe === 'powershell.exe').length, 1); // la segunda vez, nada
});

test('si no se acepta el permiso o Windows no puede, se dice por qué y qué hacer', async () => {
  const no = await createWindowsVoice({ spawn: fakeWindows({ installs: false, code: 2 }).spawn }).installSpanish();
  assert.equal(no.ok, false);
  assert.match(no.error, /cancelado el aviso/);
  const cant = await createWindowsVoice({ spawn: fakeWindows({ installs: false, code: 1 }).spawn }).installSpanish();
  assert.equal(cant.ok, false);
  assert.match(cant.error, /ajustes de voz/);
});

test('si no se puede mirar el registro, no se pide permiso para nada', async () => {
  const w = fakeWindows({ regFails: true });
  const res = await createWindowsVoice({ spawn: w.spawn }).installSpanish();
  assert.equal(res.ok, false);
  assert.ok(!w.ran.some((r) => r.exe === 'powershell.exe'));
});
