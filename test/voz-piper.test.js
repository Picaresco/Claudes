// La voz del compañero con Piper (src/main/piper-local.js): que lo descargado solo se instala con su
// huella, que se vuelve a mirar antes de arrancar, y cómo se pide cada frase al proceso abierto.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { PassThrough, Readable } = require('stream');
const { createPiper, cleanText, piperArgs, FILES, BIN_URL, VOICE_BASE, RELEASE, VOICES_COMMIT } = require('../src/main/piper-local');
const { tempDir } = require('./helpers');

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const PINS = {
  files: { 'piper.exe': sha('piper'), 'espeak-ng-data/es_dict': sha('dict') },
  binSha: sha('zip'), modelSha: sha('voz'), modelBytes: 3, configSha: sha('{}'), configBytes: 2,
};

// Un Windows de mentira: tar saca los archivos (o uno cambiado) y piper.exe contesta con la ruta de cada
// WAV que escribe (o se calla si la frase es «calla»).
function fakeSystem(t, { tamper = false } = {}) {
  const root = tempDir(t);
  const ran = [];
  const spawn = (file, args) => {
    const exe = path.basename(file).toLowerCase();
    ran.push({ exe, args });
    const child = new EventEmitter();
    child.kill = () => { setImmediate(() => child.emit('exit', 0)); };
    child.pid = 0;
    if (args[0] === '-xf') {
      const out = path.join(args[3], 'piper');
      fs.mkdirSync(path.join(out, 'espeak-ng-data'), { recursive: true });
      fs.writeFileSync(path.join(out, 'piper.exe'), 'piper');
      fs.writeFileSync(path.join(out, 'espeak-ng-data', 'es_dict'), tamper ? 'otro' : 'dict');
      setImmediate(() => child.emit('close', 0));
      return child;
    }
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    let buf = '';
    child.stdin.on('data', (d) => {
      buf += d;
      let n;
      while ((n = buf.indexOf('\n')) >= 0) {
        const line = JSON.parse(buf.slice(0, n));
        buf = buf.slice(n + 1);
        if (line.text === 'calla') continue;
        fs.writeFileSync(line.output_file, Buffer.concat([Buffer.from('RIFF'), Buffer.from(line.text)]));
        child.stdout.write(`${line.output_file}\n`);
      }
    });
    return child;
  };
  const fetch = async (url) => {
    const body = url === BIN_URL ? 'zip' : url.endsWith('.onnx.json') ? '{}' : 'voz';
    return { ok: true, status: 200, url, body: Readable.from([Buffer.from(body)]) };
  };
  const make = (extra = {}) => createPiper({ root: () => root, fetch, spawn, pins: PINS, ...extra });
  return { root, ran, make };
}

test('la versión y las direcciones están fijadas: programa de 2023, voz davefx de la v1.0.0', () => {
  assert.equal(RELEASE, '2023.11.14-2');
  assert.match(BIN_URL, /^https:\/\/github\.com\/rhasspy\/piper\/releases\/download\/2023\.11\.14-2\/piper_windows_amd64\.zip$/);
  assert.match(VOICES_COMMIT, /^[0-9a-f]{40}$/); // un commit, no «main»
  assert.ok(VOICE_BASE.includes(`/resolve/${VOICES_COMMIT}/es/es_ES/davefx/medium/es_ES-davefx-medium`));
  assert.ok(FILES['piper.exe'] && FILES['espeak-ng-data/es_dict']);
  for (const h of Object.values(FILES)) assert.match(h, /^[0-9a-f]{64}$/);
});

test('lo que se le pasa a Piper va en una línea y recortado; se arranca con su voz y sus datos', () => {
  assert.equal(cleanText('Hola\n\u0007 ¿qué\ttal?  '), 'Hola ¿qué tal?');
  assert.equal(cleanText('a'.repeat(900)).length, 600);
  assert.deepEqual(piperArgs({ model: 'm', config: 'c', data: 'd' }), ['-m', 'm', '-c', 'c', '--espeak_data', 'd', '--json-input']);
});

test('se instala con sus huellas y habla frase a frase, en orden', async (t) => {
  const f = fakeSystem(t);
  const p = f.make();
  assert.equal((await p.status()).installed, false);
  assert.deepEqual(await p.install(), { ok: true });
  assert.equal((await p.status()).installed, true);
  assert.deepEqual(await p.start(), { ok: true });
  const [a, b] = await Promise.all([p.say('Hola.'), p.say('Adiós.')]);
  assert.equal(a.toString(), 'RIFFHola.');
  assert.equal(b.toString(), 'RIFFAdiós.');
  assert.equal(await p.say('  '), null); // nada que decir
  p.stop();
  assert.equal(await p.say('ya no'), null); // colgada: no se vuelve a arrancar sola
});

test('un archivo del paquete cambiado no se instala, y uno cambiado después no se ejecuta', async (t) => {
  const bad = fakeSystem(t, { tamper: true });
  const res = await bad.make().install();
  assert.equal(res.ok, false);
  assert.match(res.error, /es_dict no es el esperado/);
  const f = fakeSystem(t);
  const p = f.make();
  assert.equal((await p.install()).ok, true);
  fs.writeFileSync(path.join(f.root, `piper-${RELEASE}`, 'piper.exe'), 'cambiado'); // entre dos llamadas
  assert.equal((await p.start()).ok, false);
  assert.ok(!f.ran.some((r) => r.exe === 'piper.exe'));
});

test('si lo descargado no es lo fijado, no se abre ni se instala nada', async (t) => {
  const root = tempDir(t);
  const ran = [];
  const p = createPiper({ root: () => root, pins: PINS, spawn: (file) => { ran.push(file); throw new Error('no'); }, fetch: async () => ({ ok: true, status: 200, url: BIN_URL, body: Readable.from([Buffer.from('otra cosa')]) }) });
  const res = await p.install();
  assert.equal(res.ok, false);
  assert.match(res.error, /no es el esperado/);
  assert.deepEqual(ran, []); // ni tar
});

test('una frase que no llega a tiempo no deja a Piper atascado: se vuelve a arrancar para la siguiente', async (t) => {
  const f = fakeSystem(t);
  const p = f.make({ sayMs: 30 });
  await p.install();
  await p.start();
  assert.equal(await p.say('calla'), null);
  const again = await p.say('Sigo aquí.');
  assert.equal(again.toString(), 'RIFFSigo aquí.');
  assert.equal(f.ran.filter((r) => r.exe === 'piper.exe').length, 2); // arrancado otra vez
  p.stop();
});

test('una descarga que acaba en una dirección sin cifrar se corta', async (t) => {
  const root = tempDir(t);
  const p = createPiper({ root: () => root, pins: PINS, fetch: async () => ({ ok: true, status: 200, url: 'http://ejemplo.invalid/piper.zip', body: Readable.from([Buffer.from('zip')]) }) });
  const res = await p.install();
  assert.equal(res.ok, false);
  assert.match(res.error, /no va cifrada/);
});

test('colgar mientras Piper se arranca: no queda ningún piper.exe suelto', async (t) => {
  const f = fakeSystem(t);
  const p = f.make();
  await p.install();
  const starting = p.start(); // aún comprobando los archivos
  p.stop(); // cuelga
  assert.equal((await starting).ok, false);
  assert.ok(!f.ran.some((r) => r.exe === 'piper.exe'));
  assert.equal(await p.say('hola'), null);
});

test('un archivo de más junto al programa (una DLL puesta por otro) impide arrancar', async (t) => {
  const f = fakeSystem(t);
  const p = f.make();
  await p.install();
  fs.writeFileSync(path.join(f.root, `piper-${RELEASE}`, 'version.dll'), 'otra');
  assert.equal((await p.start()).ok, false);
  assert.ok(!f.ran.some((r) => r.exe === 'piper.exe'));
});

test('si el disco falla al guardar la descarga, se dice y la app sigue', async (t) => {
  const { download } = require('../src/main/pinned-download');
  const dir = tempDir(t);
  const file = path.join(dir, 'ya-esta.zip');
  fs.writeFileSync(file, 'antes'); // se abre con «wx»: si ya existe, el disco da error
  const fetch = async () => ({ ok: true, status: 200, url: 'https://ejemplo.invalid/a.zip', body: Readable.from([Buffer.from('zip'), Buffer.from('mas')]) });
  await assert.rejects(download(fetch, 'https://ejemplo.invalid/a.zip', file, 100, () => {}), /no se ha podido guardar la descarga \(EEXIST\)/);
  assert.equal(fs.readFileSync(file, 'utf8'), 'antes'); // no se pisa
});
