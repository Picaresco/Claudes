// El permiso del micrófono para la conversación por voz (src/main/media-permission.js): solo audio, solo
// la ventana de ClaudHome y su página local; la cámara y la pantalla, nunca.
const test = require('node:test');
const assert = require('node:assert/strict');
const { allowPermission, applyPermissions } = require('../src/main/media-permission');

const PAGE = 'file:///C:/Program%20Files/ClaudHome/resources/app.asar/src/renderer/index.html';

test('el micrófono, solo para la ventana de la app, su página local y solo audio', () => {
  assert.equal(allowPermission({ permission: 'media', ours: true, url: PAGE, details: { mediaTypes: ['audio'] } }), true);
  assert.equal(allowPermission({ permission: 'media', ours: true, url: PAGE, details: { mediaTypes: ['video'] } }), false);
  assert.equal(allowPermission({ permission: 'media', ours: true, url: PAGE, details: { mediaTypes: ['audio', 'video'] } }), false);
  assert.equal(allowPermission({ permission: 'media', ours: true, url: PAGE, details: { mediaTypes: [] } }), false);
  assert.equal(allowPermission({ permission: 'media', ours: false, url: PAGE, details: { mediaTypes: ['audio'] } }), false); // otra ventana
  assert.equal(allowPermission({ permission: 'media', ours: true, url: 'https://ejemplo.com/', details: { mediaTypes: ['audio'] } }), false); // otra página
  assert.equal(allowPermission({ permission: 'media', ours: true, url: PAGE, details: { mediaType: 'audio' } }), true); // la comprobación
  assert.equal(allowPermission({ permission: 'media', ours: true, url: PAGE, details: { mediaType: 'video' } }), false);
  assert.equal(allowPermission({ permission: 'media', ours: true, url: PAGE, details: { mediaTypes: ['audio'], isMainFrame: false } }), false); // un marco de dentro
  assert.equal(allowPermission({ permission: 'display-capture', ours: true, url: PAGE, details: {} }), false); // la pantalla, nunca
  assert.equal(allowPermission({ permission: 'clipboard-sanitized-write', ours: true, url: PAGE, details: {} }), true); // lo demás, como antes
});

test('se ponen los dos manejadores de Electron y deciden con la ventana que pregunta', () => {
  const got = {};
  const ses = { setPermissionRequestHandler: (fn) => { got.request = fn; }, setPermissionCheckHandler: (fn) => { got.check = fn; } };
  const mine = { id: 1 };
  applyPermissions(ses, (c) => c === mine);
  const answers = [];
  got.request(mine, 'media', (ok) => answers.push(ok), { requestingUrl: PAGE, mediaTypes: ['audio'] });
  got.request({ id: 2 }, 'media', (ok) => answers.push(ok), { requestingUrl: PAGE, mediaTypes: ['audio'] });
  assert.deepEqual(answers, [true, false]);
  assert.equal(got.check(mine, 'media', 'file:///', { mediaType: 'audio', requestingUrl: PAGE }), true);
  assert.equal(got.check(null, 'media', 'file:///', { mediaType: 'audio' }), false);
});
