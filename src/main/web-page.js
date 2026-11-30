// Páginas web que el usuario añade al contexto del proyecto: su título, si piden iniciar sesión y
// su texto. Las pide este equipo, sin cookies, con la red de Chromium (usa el proxy del sistema).
const { BlockList, isIP } = require('net');
const { decode } = require('./office-text');
const { isPublicHost } = require('./netlog');

const TITLE_BYTES = 400 * 1000; // el título está al principio
const PAGE_BYTES = 20 * 1024 * 1024; // lo que se lee como mucho para saber qué contiene
const PAGE_TIME = 20 * 1000; // ms para descargarla, con sus redirecciones
const MAX_HOPS = 8;

// Las direcciones que no son de internet: este equipo, la red local y las reservadas. Una IPv6 que
// lleva dentro una IPv4 (::ffff:10.0.0.1) cuenta como esa.
const INSIDE = new BlockList();
for (const range of [
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12', '192.0.0.0/24', '192.168.0.0/16', '198.18.0.0/15', '224.0.0.0/4', '240.0.0.0/4',
  '::/128', '::1/128', '64:ff9b:1::/48', 'fc00::/7', 'fe80::/10', 'fec0::/10', 'ff00::/8',
]) {
  const [ip, bits] = range.split('/');
  INSIDE.addSubnet(ip, Number(bits), `ipv${isIP(ip)}`);
}
const isInside = (ip) => INSIDE.check(ip, `ipv${isIP(ip)}`);

// Título de una página: og:title o <title>, sin entidades HTML.
function parseTitle(html) {
  const og = /<meta[^>]+property=["']og:title["'][^>]*content=["']([^"']+)["']/i.exec(html)
    || /<meta[^>]+content=["']([^"']+)["'][^>]*property=["']og:title["']/i.exec(html);
  const tag = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const raw = (og && og[1]) || (tag && tag[1]) || '';
  const title = decode(raw.replace(/&nbsp;/g, ' ')).replace(/\s+/g, ' ').trim();
  return title ? title.slice(0, 160) : null;
}

// Lo que se lee en una página, sin código, estilos ni etiquetas.
function pageText(html) {
  return decode(html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|template|svg|head)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<\/(p|div|section|article|li|tr|h[1-6]|table|ul|ol|header|footer|main)\s*>|<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' '))
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// El juego de caracteres que dice la página (o su servidor); si no, UTF-8.
function toText(body, type) {
  const said = /charset=["']?([\w-]+)/i.exec(type) || /<meta[^>]+charset=["']?([\w-]+)/i.exec(body.subarray(0, 2048).toString('latin1'));
  try { return new TextDecoder(said ? said[1] : 'utf-8').decode(body); } catch { return body.toString('utf8'); }
}

const hostOf = (url) => { try { return new URL(url).hostname.replace(/^\[|\]$/g, ''); } catch { return ''; } };

function createWeb({ net }) {
  // ¿Adónde lleva: a internet ('outside') o a este equipo o la red local ('inside')? Lo dicen su
  // nombre y el DNS (se le pregunta a Chromium, que usa la misma respuesta al conectar). 'unknown': el
  // nombre parece de internet, pero no se puede resolver (p. ej., porque lo hace un proxy).
  async function where(url) {
    const host = hostOf(url);
    if (isIP(host)) return isInside(host) ? 'inside' : 'outside';
    if (!isPublicHost(host)) return 'inside';
    try {
      const { endpoints } = await net.resolveHost(host);
      if (!endpoints.length) return 'unknown';
      return endpoints.some(({ address }) => isInside(address)) ? 'inside' : 'outside';
    } catch { return 'unknown'; }
  }

  // Una sola petición: { redirect } (adónde lleva), { error } o lo que contesta, hasta `max` bytes.
  function ask(url, max, ms) {
    return new Promise((resolve) => {
      let done = false;
      const request = net.request({ url, redirect: 'manual', useSessionCookies: false, credentials: 'omit' });
      const finish = (result) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(result);
        if (result.error || result.cut || result.redirect) request.abort();
      };
      const timer = setTimeout(() => finish({ error: 'La página no responde.' }), ms);
      request.on('redirect', (_status, _method, redirect) => finish({ redirect }));
      request.on('response', (response) => {
        const chunks = [];
        let size = 0;
        const type = [].concat(response.headers['content-type'] || '').join(';');
        const result = (cut) => ({ status: response.statusCode, type, body: Buffer.concat(chunks).subarray(0, max), cut });
        response.on('data', (chunk) => {
          chunks.push(chunk);
          size += chunk.length;
          if (size >= max) finish(result(true));
        });
        response.on('end', () => finish(result(false)));
        response.on('error', (err) => finish({ error: `No se ha podido leer (${err.message}).` }));
      });
      request.on('error', (err) => finish({ error: `No se ha podido abrir (${err.message}).` }));
      request.end();
    });
  }

  // Descarga una página siguiendo las redirecciones una a una: así se sabe dónde termina (net.fetch
  // de Electron no lo dice) y una web de internet no puede llevar a este equipo ni a otro de la red.
  // Si de la primera se sabe adónde lleva y de una siguiente no, esa no se sigue.
  async function download(url, max) {
    const end = Date.now() + PAGE_TIME;
    const start = await where(url);
    let finalUrl = url;
    for (let hops = 0; hops <= MAX_HOPS; hops += 1) {
      const result = await ask(finalUrl, max, Math.max(1, end - Date.now()));
      if (!result.redirect) return { ...result, finalUrl };
      const next = await where(result.redirect);
      const blocked = start !== 'inside' && (next === 'inside' || (start === 'outside' && next === 'unknown'));
      if (blocked || !/^https?:/i.test(result.redirect)) return { error: 'La página lleva a una dirección que no es de internet.' };
      finalUrl = result.redirect;
    }
    return { error: 'Demasiadas redirecciones.' };
  }

  // ¿Ha ido bien, o pide iniciar sesión? (en ese caso Claude no podrá leerla).
  function outcome(url, res) {
    const where = (() => { try { const u = new URL(res.finalUrl); return `${u.hostname}${u.pathname}`; } catch { return ''; } })();
    const movedToLogin = res.finalUrl !== url && /(login|signin|sign-in|logon|auth|sso|adfs|oauth)/i.test(where);
    const login = res.status === 401 || res.status === 403 || movedToLogin;
    return { login, ok: res.status >= 200 && res.status < 400 && !login };
  }

  // Al añadir un enlace: título de la página y si parece pedir iniciar sesión.
  async function linkInfo(url) {
    let target;
    try { target = new URL(String(url).trim()); } catch { return { ok: false, error: 'No es una dirección web válida.' }; }
    if (!/^https?:$/.test(target.protocol)) return { ok: false, error: 'Solo se admiten enlaces http:// o https://.' };
    const res = await download(target.href, TITLE_BYTES);
    if (res.error) return { ok: false, error: res.error };
    let title = null;
    if (/html/i.test(res.type)) title = parseTitle(toText(res.body, res.type));
    else if (/pdf/i.test(res.type)) title = decodeURIComponent(new URL(res.finalUrl).pathname.split('/').pop() || '') || null;
    const { ok, login } = outcome(target.href, res);
    // Con login o con error, el título sería el de la pantalla de acceso o de error: no sirve.
    return { ok, status: res.status, title: ok ? title : null, finalUrl: res.finalUrl, login };
  }

  // Para saber qué contiene: { text, cut } (su texto), { pdf } (sus bytes) o { error, again }
  // (again: puede que otro día sí).
  async function read(url) {
    const res = await download(url, PAGE_BYTES);
    if (res.error) return { error: 'no se ha podido abrir la página', again: true };
    const { ok, login } = outcome(url, res);
    if (login) return { error: 'la página pide iniciar sesión' };
    if (!ok) return { error: `la página responde con un error (${res.status})`, again: true };
    if (/pdf/i.test(res.type)) return res.cut ? { error: 'el PDF es demasiado grande' } : { pdf: res.body };
    if (!/html|^text\/|json|xml/i.test(res.type)) return { error: 'no es una página de texto' };
    const text = toText(res.body, res.type);
    if (!/html/i.test(res.type)) return { text, cut: res.cut };
    const title = parseTitle(text);
    const shown = pageText(text);
    // Casi vacía: la rellena un programa al abrirla en el navegador.
    if (shown.length < 200) return { error: 'la página casi no tiene texto al descargarla' };
    return { text: title ? `${title}\n\n${shown}` : shown, cut: res.cut };
  }

  return { linkInfo, read };
}

module.exports = { createWeb, parseTitle, pageText };
