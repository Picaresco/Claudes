// El permiso del micrófono para la conversación por voz (voice-call.js): solo audio, solo para la
// ventana de ClaudHome, su marco principal y su página local. La cámara y la pantalla (también
// display-capture), nunca. Lo demás sigue como antes: sin manejador, Electron lo concede todo, así que se
// concede igual (no es para esto).
// Electron pide los dos manejadores: el de las peticiones y el de las comprobaciones (aconsejado por
// Codex el 2026-12-20).
// @ts-check

const audioOnly = (types) => Array.isArray(types) && types.length > 0 && types.every((t) => t === 'audio');
const local = (url) => typeof url === 'string' && /^file:/i.test(url);

// ¿Se concede? permission: el nombre de Electron · ours: es la ventana de ClaudHome · url: la página
// que lo pide · details: lo de Electron (mediaTypes en la petición; mediaType en la comprobación).
function allowPermission({ permission, ours, url, details }) {
  if (permission === 'display-capture') return false;
  if (permission !== 'media') return true;
  const d = details || {};
  if (!ours || !local(url) || d.isMainFrame === false) return false;
  return Array.isArray(d.mediaTypes) ? audioOnly(d.mediaTypes) : d.mediaType === 'audio';
}

/**
 * @param {Pick<import('electron').Session, 'setPermissionRequestHandler' | 'setPermissionCheckHandler'>} ses
 * @param {(contents: any) => boolean} isOurs ¿es la ventana de ClaudHome?
 */
function applyPermissions(ses, isOurs) {
  ses.setPermissionRequestHandler((contents, permission, callback, details) => {
    callback(allowPermission({ permission, ours: isOurs(contents), url: details && details.requestingUrl, details }));
  });
  ses.setPermissionCheckHandler((contents, permission, origin, details) => (
    allowPermission({ permission, ours: Boolean(contents) && isOurs(contents), url: (details && details.requestingUrl) || origin, details })));
}

module.exports = { allowPermission, applyPermissions };
