// Cómo se enseña cada elemento del panel «Contexto»: su hoja, lo que dice debajo de su nombre y las
// hojas que asoman de la carpeta; y el botón de la barra. Solo decide: lo dibuja context.js (los
// colores, en styles.css).

const OFFICE = ['Word', 'Excel', 'PowerPoint'];
const HOW = {
  ...Object.fromEntries(OFFICE.map((kind) => [kind, 'Pasado a texto; Claude lo lee cuando le hace falta'])),
  carpeta: 'Claude puede leer todo lo que hay dentro',
  PDF: 'Claude lo lee cuando le hace falta',
  imagen: 'Claude la mira cuando le hace falta',
  texto: 'Claude lo lee cuando le hace falta',
  archivo: 'Claude intentará abrirlo con sus herramientas',
  web: 'Claude la abre cuando le hace falta',
};
const SHORT = { JPEG: 'JPG', MARKDOWN: 'MD', DOCX: 'DOC' };

// El tipo da el color; la etiqueta, lo que pone en la hoja (nada si no cabe).
export function leafOf(info) {
  if (info.isLink) return { type: 'web', label: 'WEB' };
  if (!info.exists) return { type: 'perdido', label: '' };
  if (info.isDir) return { type: 'carpeta', label: info.files > 999 ? '999+' : String(info.files) };
  const ext = info.name.includes('.') ? info.name.split('.').pop().toUpperCase() : '';
  const label = SHORT[ext] || ext;
  return { type: info.kind, label: label.length > 4 ? '' : label };
}

// meta: sus datos, o que está desactivado. note: algo que conviene saber (warn: Claude no podrá leerlo).
// data: size (ya escrito) y, cuando llega la vista previa, pages, width y height.
export function textOf(item, info, data = {}) {
  const on = item.enabled !== false;
  if (!info.exists && !info.isLink) return { meta: 'No encontrado', note: '¿Se ha movido o borrado? Claude no puede leerlo.', warn: true };
  if (!on) return { meta: info.isDir ? 'Desactivada: Claude no la recibe' : 'Desactivado: Claude no lo recibe', note: '', warn: false };
  if (info.isLink) {
    const note = item.warning === 'login' ? 'Parece que pide iniciar sesión: Claude no podrá leerla.'
      : item.warning === 'error' ? 'No se ha podido abrir desde aquí; puede que Claude tampoco.' : '';
    return { meta: `Enlace a ${info.host}`, note, warn: Boolean(note) };
  }
  if (info.isDir) {
    const files = info.many ? 'más de 2000 archivos' : info.files === 1 ? '1 archivo' : `${info.files} archivos`;
    return { meta: `Carpeta con ${files}`, note: '', warn: false };
  }
  const parts = [data.size];
  if (OFFICE.includes(info.kind)) parts.push('pasado a texto');
  if (data.pages) parts.push(data.pages === 1 ? '1 página' : `${data.pages} páginas`);
  if (data.width && data.height) parts.push(`${data.width} × ${data.height}`);
  return { meta: parts.filter(Boolean).join(', '), note: info.kind === 'archivo' ? 'Claude intentará abrirlo con sus herramientas' : '', warn: false };
}

// Al pasar el ratón: dónde está, cómo lo usa Claude (si lo recibe y podrá leerlo) y cómo abrirlo.
export function hintOf(item, info) {
  const how = item.enabled !== false && !textOf(item, info).warn ? HOW[info.kind] : '';
  const open = !info.exists ? '' : item.url ? 'Doble clic para abrirla en el navegador' : 'Doble clic para abrirlo';
  return [item.url || item.path, how, open].filter(Boolean).join('\n');
}

// Las hojas de la carpeta de la cabecera: una por cada tipo que Claude recibe, tres como mucho.
export function sheetsOf(items, infos) {
  const types = items.map((item, i) => (item.enabled !== false && infos[i] && infos[i].exists ? leafOf(infos[i]).type : ''));
  return [...new Set(types.filter(Boolean))].slice(0, 3);
}

const MAX_SHEETS = 4;
const WORDS = {
  imagen: ['imagen', 'imágenes'], texto: ['texto', 'textos'], archivo: ['archivo', 'archivos'],
  carpeta: ['carpeta', 'carpetas'], web: ['enlace', 'enlaces'], elemento: ['elemento', 'elementos'],
};
function amount(type, count) {
  const [one, many] = WORDS[type] || [type, type];
  return `${count} ${count === 1 ? one : many}`;
}

// El botón «Contexto» de la barra, que es una carpeta. infos: lo que se sabe de cada elemento (nada,
// si aún no se ha mirado; slow: no contesta).
// state: 'empty' (vacío), 'off' (todo desactivado) u 'on' · count: lo que recibe Claude, con la nota ·
// sheets: las hojas que asoman, una por tipo (primero el que más hay) y la nota; cuatro como mucho ·
// lost: lo activo que Claude quizá no pueda leer · title: lo mismo, en palabras.
export function buttonOf({ note, items }, infos) {
  const hasNote = Boolean(note.trim());
  const types = new Map();
  let active = 0;
  let seen = 0;
  let lost = 0;
  items.forEach((item, i) => {
    if (item.enabled === false) return;
    active += 1;
    const info = infos[i];
    if (!info || info.slow) return;
    if (textOf(item, info).warn) lost += 1;
    const { type } = leafOf(info);
    if (type === 'perdido') return;
    seen += 1;
    types.set(type, (types.get(type) || 0) + 1);
  });
  const count = active + (hasNote ? 1 : 0);
  if (!count) {
    return items.length
      ? { state: 'off', count, lost, sheets: items.slice(0, 2).map(() => 'apagado'), title: 'Contexto del proyecto: está todo desactivado, así que Claude no lo recibe.' }
      : { state: 'empty', count, lost, sheets: [], title: 'Contexto del proyecto: las instrucciones y los documentos que Claude tiene presentes en todas las pestañas de esta carpeta' };
  }
  const most = [...types].sort((a, b) => b[1] - a[1]);
  const rest = active - seen; // no está, no contesta o aún no se ha mirado
  const parts = most.map(([type, n]) => amount(type, n));
  if (rest && !seen) parts.push(amount('elemento', rest));
  if (hasNote) parts.push('una nota');
  if (rest && seen) parts.push(`${rest} más`);
  const last = parts.pop();
  const what = parts.length ? `${parts.join(', ')} y ${last}` : last;
  const warning = !lost ? '' : `\nHay ${lost} que Claude quizá no pueda leer: ${lost === 1 ? 'está señalado' : 'están señalados'} en el panel.`;
  return {
    state: 'on', count, lost, sheets: [...most.map(([type]) => type), ...(hasNote ? ['nota'] : [])].slice(0, MAX_SHEETS),
    title: `Contexto del proyecto: ${what}.${warning}`,
  };
}

// Lo que se lee mientras se arrastra algo. El nombre no se sabe hasta soltarlo; cuántos son, sí.
export function dropText(count) {
  const many = count > 1;
  return {
    sheet: many ? `+${count}` : '+',
    title: many ? 'Suéltalos en la carpeta' : 'Suéltalo en la carpeta',
    text: `Claude ${many ? 'los tendrá presentes' : 'lo tendrá presente'} en todas las sesiones de esta pestaña.`,
  };
}
