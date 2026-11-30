// El texto de los documentos de Word, Excel y PowerPoint (.docx, .xlsx y .pptx), que Claude no sabe
// leer. Cada uno es un zip con archivos XML dentro.
const zlib = require('zlib');

const MAX_PART = 60 * 1024 * 1024; // lo que puede ocupar un XML ya descomprimido: un zip puede hincharse sin fin
const MAX_SHEET = 8 * 1024 * 1024; // caracteres que se miran de cada hoja de Excel
const MAX_TEXT = 4 * 1024 * 1024; // y del texto que sale
const CUT = '\n\n(Recortado por ClaudHome: el documento es demasiado largo.)';

// text(nombre): el texto de un archivo del zip, o null si no está.
function openZip(buffer) {
  const entries = new Map();
  let end = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65557); i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  }
  if (end >= 0) {
    let p = buffer.readUInt32LE(end + 16);
    for (let n = buffer.readUInt16LE(end + 10); n > 0 && p + 46 <= buffer.length && buffer.readUInt32LE(p) === 0x02014b50; n -= 1) {
      const nameLength = buffer.readUInt16LE(p + 28);
      // Algunos programas guardan las rutas internas con «\» en vez de «/».
      const name = buffer.toString('utf8', p + 46, p + 46 + nameLength).replace(/\\/g, '/');
      entries.set(name, { method: buffer.readUInt16LE(p + 10), size: buffer.readUInt32LE(p + 20), local: buffer.readUInt32LE(p + 42) });
      p += 46 + nameLength + buffer.readUInt16LE(p + 30) + buffer.readUInt16LE(p + 32);
    }
  }
  return {
    text(name) {
      const entry = entries.get(name);
      if (!entry || ![0, 8].includes(entry.method)) return null;
      const start = entry.local + 30 + buffer.readUInt16LE(entry.local + 26) + buffer.readUInt16LE(entry.local + 28);
      const data = buffer.subarray(start, start + entry.size);
      if (entry.method === 0) return data.toString('utf8');
      try {
        return zlib.inflateRawSync(data, { maxOutputLength: MAX_PART }).toString('utf8');
      } catch (err) {
        if (err.code === 'ERR_BUFFER_TOO_LARGE') throw new Error('el documento es demasiado grande', { cause: err });
        throw err;
      }
    },
  };
}

const decode = (text) => text
  .replace(/&#x([0-9a-f]{1,6});/gi, (m, hex) => { const n = parseInt(hex, 16); return n <= 0x10ffff ? String.fromCodePoint(n) : m; })
  .replace(/&#(\d{1,7});/g, (m, dec) => (Number(dec) <= 0x10ffff ? String.fromCodePoint(Number(dec)) : m))
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

const attribute = (tag, name) => { const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag); return m ? decode(m[1]) : null; };
const noPrefix = (xml) => xml.replace(/<(\/?)[A-Za-z]\w*:/g, '<$1'); // <x:row> → <row>

// Qué archivo hay detrás de cada referencia (r:id) de un documento: { rId1: 'xl/worksheets/sheet1.xml' }.
function relations(xml, folder) {
  return Object.fromEntries([...(xml || '').matchAll(/<(?:\w+:)?Relationship\s[^>]*>/g)].map(([tag]) => {
    const target = attribute(tag, 'Target') || '';
    return [attribute(tag, 'Id'), target.startsWith('/') ? target.slice(1) : `${folder}/${target}`];
  }));
}

function word(zip) {
  const xml = zip.text('word/document.xml');
  if (!xml) throw new Error('no parece un documento de Word');
  return decode(xml
    .replace(/<w:tab\/>/g, '\t')
    .replace(/<w:br[^>]*\/>/g, '\n')
    .replace(/<\/w:p>\s*<\/w:tc>/g, '</w:tc>') // una fila de tabla en una sola línea
    .replace(/<\/w:tc>/g, ' | ')
    .replace(/<\/w:(p|tr)>/g, '\n')
    .replace(/<[^>]+>/g, ''))
    .replace(/ \| \n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// Excel guarda las fechas como un número de días: lo que dice que es una fecha es el formato de la
// celda. Devuelve los estilos de celda que lo son.
function dateStyles(xml) {
  const custom = new Set([...xml.matchAll(/<numFmt\s[^>]*>/g)]
    .filter(([tag]) => /[dmyhs]/i.test((attribute(tag, 'formatCode') || '').replace(/"[^"]*"|\[[^\]]*\]|\\./g, '')))
    .map(([tag]) => Number(attribute(tag, 'numFmtId'))));
  const isDate = (id) => custom.has(id) || (id >= 14 && id <= 22) || (id >= 27 && id <= 36) || (id >= 45 && id <= 47) || (id >= 50 && id <= 58);
  const cells = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(xml);
  const out = new Set();
  if (cells) [...cells[1].matchAll(/<xf\s[^>]*>/g)].forEach(([tag], i) => { if (isDate(Number(attribute(tag, 'numFmtId')))) out.add(i); });
  return out;
}

function dateText(value, from1904) {
  let days = Number(value);
  if (!Number.isFinite(days) || days < 0 || days > 2958465) return value;
  const timeOnly = days < 1;
  // Excel cree que 1900 fue bisiesto: hasta el 28 de febrero de ese año cuenta un día menos.
  if (!from1904 && !timeOnly && days < 60) days += 1;
  const iso = new Date((from1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30)) + Math.round(days * 86400) * 1000).toISOString();
  if (timeOnly) return iso.slice(11, 16);
  return Number.isInteger(days) ? iso.slice(0, 10) : `${iso.slice(0, 10)} ${iso.slice(11, 16)}`;
}

function excel(zip) {
  const book = noPrefix(zip.text('xl/workbook.xml') || '');
  if (!book) throw new Error('no parece un libro de Excel');
  const files = relations(zip.text('xl/_rels/workbook.xml.rels'), 'xl');
  const pieces = (xml) => decode([...xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((m) => m[1]).join(''));
  const shared = [...noPrefix(zip.text('xl/sharedStrings.xml') || '').matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map((m) => pieces(m[1]));
  const dates = dateStyles(noPrefix(zip.text('xl/styles.xml') || ''));
  const from1904 = /<workbookPr\s[^>]*date1904="(?:1|true)"/.test(book);
  const cell = (tag, body) => {
    const type = attribute(tag, 't');
    const raw = (/<v\b[^>]*>([\s\S]*?)<\/v>/.exec(body) || ['', ''])[1];
    if (type === 'inlineStr') return pieces(body);
    if (type === 's') return shared[Number(raw)] || '';
    if (type === 'b') return raw === '1' ? 'VERDADERO' : 'FALSO';
    if (type === 'str' || type === 'e' || type === 'd') return decode(raw);
    return raw && dates.has(Number(attribute(tag, 's') || 0)) ? dateText(raw, from1904) : raw;
  };
  const out = [];
  let size = 0;
  for (const [tag] of book.matchAll(/<sheet\s[^>]*>/g)) {
    const xml = zip.text(files[attribute(tag, 'r:id')]);
    if (xml) {
      const lines = [`## Hoja «${attribute(tag, 'name')}»`];
      for (const [, row] of noPrefix(xml.slice(0, MAX_SHEET)).matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
        const cells = [...row.matchAll(/<c(\s[^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)]
          .map((m) => [attribute(m[1], 'r'), cell(m[1], m[2] || '').replace(/\s+/g, ' ').trim()])
          .filter(([, value]) => value)
          .map(([where, value]) => (where ? `${where}: ${value}` : value));
        if (cells.length) { lines.push(cells.join(' | ')); size += lines.at(-1).length; }
        if (size > MAX_TEXT) break;
      }
      out.push(lines.join('\n') + (xml.length > MAX_SHEET ? CUT : ''));
      if (size > MAX_TEXT) break;
    }
  }
  return out.join('\n\n');
}

function powerpoint(zip) {
  const deck = zip.text('ppt/presentation.xml');
  if (!deck) throw new Error('no parece una presentación de PowerPoint');
  const files = relations(zip.text('ppt/_rels/presentation.xml.rels'), 'ppt');
  const out = [];
  let size = 0;
  for (const [tag] of deck.matchAll(/<p:sldId\s[^>]*>/g)) {
    const xml = zip.text(files[attribute(tag, 'r:id')]) || '';
    const lines = [...xml.matchAll(/<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g)]
      .map((m) => decode([...m[1].matchAll(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g)].map((t) => t[1]).join('')).trim())
      .filter(Boolean);
    out.push([`## Diapositiva ${out.length + 1}`, ...lines].join('\n'));
    size += out.at(-1).length;
    if (size > MAX_TEXT) break;
  }
  return out.join('\n\n');
}

const READERS = { docx: word, xlsx: excel, pptx: powerpoint };

// El texto de un documento (sus bytes) según la extensión de su nombre.
function officeText(buffer, name) {
  const reader = READERS[String(name).split('.').pop().toLowerCase()];
  if (!reader) throw new Error('no es un documento de Office');
  const text = reader(openZip(buffer));
  return text.length > MAX_TEXT ? text.slice(0, MAX_TEXT) + CUT : text;
}

module.exports = { officeText, decode };
