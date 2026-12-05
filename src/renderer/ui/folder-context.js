// ── El contexto del proyecto, por carpeta ────────────────────────
// Las instrucciones para el proyecto y sus documentos son de la carpeta, no de la pestaña: todas las
// pestañas abiertas en ella comparten el mismo objeto, y cerrarlas no lo borra. Se guarda en el estado
// de ClaudHome (state.json, `contexts`), en este equipo: nunca dentro del proyecto ni en GitHub.
// Lógica pura (sin DOM), para poder probarla.

const MAX_NOTE = 8000;

export const MAX_CONTEXT_ITEMS = 100;
export const emptyContext = () => ({ note: '', items: [] });

export function cleanContext(raw) {
  const ctx = emptyContext();
  if (!raw || typeof raw !== 'object') return ctx;
  ctx.note = typeof raw.note === 'string' ? raw.note.slice(0, 8000) : '';
  const seen = new Set();
  for (const item of Array.isArray(raw.items) ? raw.items : []) {
    if (!item) continue;
    if (typeof item.url === 'string') {
      // Enlace web: { url, title, warning, enabled }.
      const url = webUrl(item.url);
      if (!url || seen.has(url)) continue;
      seen.add(url);
      ctx.items.push({
        url,
        title: typeof item.title === 'string' ? item.title.slice(0, 160) : null,
        warning: item.warning === 'login' || item.warning === 'error' ? item.warning : null,
        enabled: item.enabled !== false,
      });
    } else if (typeof item.path === 'string' && item.path && !seen.has(item.path.toLowerCase())) {
      seen.add(item.path.toLowerCase());
      ctx.items.push({ path: item.path, enabled: item.enabled !== false });
    }
    if (ctx.items.length >= MAX_CONTEXT_ITEMS) break;
  }
  return ctx;
}

// La dirección normalizada si es un enlace http(s); si no, null.
export function webUrl(text) {
  try {
    const url = new URL(String(text).trim());
    return /^https?:$/.test(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

// La misma carpeta escrita de otra forma es la misma clave: mayúsculas (Windows no las distingue), / o
// \, separadores repetidos, «.» y «..» y la barra final.
export function folderKey(cwd) {
  const raw = String(cwd || '').trim().replace(/\//g, '\\');
  const unc = raw.startsWith('\\\\');
  const parts = [];
  for (const part of raw.split('\\')) {
    if (!part || part === '.') continue;
    if (part === '..') { if (parts.length > (unc ? 2 : 1)) parts.pop(); continue; }
    parts.push(part);
  }
  return `${unc ? '\\\\' : ''}${parts.join('\\')}`.toLowerCase();
}

export const isEmptyContext = (ctx) => !ctx || (!ctx.note && !(ctx.items && ctx.items.length));

const itemKey = (item) => (typeof item.url === 'string' ? item.url : String(item.path || '').toLowerCase());

// Junta en `into` (que se cambia) lo de `from`: la nota, si no estaba ya entera (seen: las notas ya
// juntadas), va detrás; los documentos y enlaces que no tenga, al final. Lo que no cabe (más de 8000
// caracteres o de max elementos) se devuelve, para no perderlo. → { note, items } de lo que sobra.
export function mergeInto(into, from, max = MAX_CONTEXT_ITEMS, seen = new Set([(into.note || '').trim()])) {
  const left = { note: '', items: [] };
  if (isEmptyContext(from)) return left;
  const note = (from.note || '').trim();
  if (note && !seen.has(note)) {
    seen.add(note);
    const joined = into.note ? `${into.note}\n\n${from.note}` : from.note;
    into.note = joined.slice(0, MAX_NOTE);
    if (joined.length > MAX_NOTE) left.note = from.note;
  }
  const have = new Set(into.items.map(itemKey));
  for (const item of from.items || []) {
    if (have.has(itemKey(item))) continue;
    have.add(itemKey(item));
    if (into.items.length < max) into.items.push(item);
    else left.items.push(item);
  }
  return left;
}

// El mapa carpeta → contexto. clean(raw): el de context.js (valida lo guardado).
export function createFolderContexts(clean = cleanContext) {
  const all = new Map();
  const notes = new Map(); // carpeta → notas ya juntadas enteras (no se repiten)
  let leftover = []; // lo que no cupo al juntar las de varias pestañas: se guarda aparte, no se pierde
  const empty = () => clean(null);
  return {
    // El de una carpeta (el mismo objeto siempre: lo comparten sus pestañas).
    of(cwd) {
      const key = folderKey(cwd);
      if (!all.has(key)) all.set(key, empty());
      return all.get(key);
    },
    // Lo guardado: el mapa nuevo y, de versiones anteriores, el de cada pestaña o reciente.
    adopt(cwd, raw) {
      const ctx = clean(raw);
      if (isEmptyContext(ctx)) return;
      const key = folderKey(cwd);
      const into = this.of(cwd);
      if (!notes.has(key)) notes.set(key, new Set([(into.note || '').trim()]));
      const left = mergeInto(into, ctx, MAX_CONTEXT_ITEMS, notes.get(key));
      if (left.note || left.items.length) leftover.push({ folder: String(cwd), ...left });
    },
    load(saved, savedLeftover) {
      if (Array.isArray(savedLeftover)) leftover = savedLeftover.filter((x) => x && typeof x === 'object').slice(0, 200);
      if (!saved || typeof saved !== 'object') return;
      for (const [cwd, raw] of Object.entries(saved)) this.adopt(cwd, raw);
    },
    // Para guardar: solo las carpetas con algo.
    toJSON() {
      const out = {};
      for (const [key, ctx] of all) if (!isEmptyContext(ctx)) out[key] = ctx;
      return out;
    },
    leftover: () => leftover,
    keys: () => [...all.keys()],
  };
}
