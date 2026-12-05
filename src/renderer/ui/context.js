// ── Contexto del proyecto ────────────────────────────────────────
// Cada pestaña puede tener una nota y una lista de documentos y carpetas que
// Claude tiene presentes en todas sus sesiones. Aquí se editan; el proceso
// principal (src/main/context.js) se los da a Claude.
import { SVG, colorHex } from './constants.js';
import { buttonOf, dropText, hintOf, leafOf, sheetsOf, textOf } from './context-look.js';
import { createWatch } from './context-watch.js';
import { api, $, el } from './dom.js';
import { buildGeneralStrip } from './instructions.js';
import { imageLabelCounts, learnImageLabels, formatSize } from './preview.js';
import { renderToolbar } from './render.js';
import { S, views, byId, save, toast } from './state.js';
import { joinPaths } from './terminals.js';
import { fitView, focusTerminal } from './views.js';

const MAX_CONTEXT_ITEMS = 100;
const emptyContext = () => ({ note: '', items: [] });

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
function webUrl(text) {
  try {
    const url = new URL(String(text).trim());
    return /^https?:$/.test(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

function ensureContext(tab) {
  if (!tab.context) tab.context = emptyContext();
  return tab.context;
}

// Las carpetas son del color de la pestaña (sin color, se quedan del suyo: ámbar).
function paintColor(node, color) {
  const hex = colorHex(color);
  if (hex) node.style.setProperty('--p', hex);
  else node.style.removeProperty('--p');
}

// ── El botón de la barra: una carpeta con lo que hay dentro ──

const button = { tab: null, count: 0, sheets: '', timer: null }; // lo que enseña

const watch = createWatch({
  ask: (items) => api.contextLook(items),
  changed(tab, moved) {
    if (button.tab === tab) paintContextButton(tab);
    // Si el panel está abierto, que diga lo mismo.
    const view = views.get(tab.id);
    if (moved && view && tab.contextOpen) renderContextItems(view);
  },
});

// Al volver a la ventana: puede que se haya movido o borrado algo.
export function recheckContext() {
  const tab = byId(S.activeId);
  if (tab) watch.look(tab);
}

// Se pinta con lo que se sabe; lo que falte (y todo lo activo, al cambiar de pestaña) se mira aparte.
export function paintContextButton(tab) {
  const ctx = tab.context || emptyContext();
  const look = buttonOf(ctx, ctx.items.map(watch.info));
  const same = button.tab === tab;
  const node = $('#btn-context');
  node.dataset.state = look.state;
  node.setAttribute('aria-pressed', String(Boolean(tab.contextOpen)));
  node.title = look.title;
  paintColor(node, tab.color);
  $('#ctx-count').hidden = look.count === 0;
  $('#ctx-count').textContent = String(look.count);
  $('#ctx-lost').hidden = look.lost === 0;
  // La barra se repinta a menudo: las hojas, solo si son otras.
  const sheets = look.sheets.join();
  if (sheets !== button.sheets) {
    $('#ctx-sheets').replaceChildren(...look.sheets.map((type) => {
      const sheet = el('i');
      sheet.dataset.type = type;
      return sheet;
    }));
  }
  // Al añadir o activar algo, las hojas salen de la carpeta.
  if (same && look.count > button.count) {
    node.classList.add('bump');
    clearTimeout(button.timer);
    button.timer = setTimeout(() => node.classList.remove('bump'), 1200);
  } else if (!same) node.classList.remove('bump');
  Object.assign(button, { tab, count: look.count, sheets });
  if (!same || watch.missing(tab)) watch.look(tab);
}

export function hasFiles(e) {
  return Boolean(e.dataTransfer) && [...e.dataTransfer.types].includes('Files');
}

export function droppedPaths(e) {
  return [...e.dataTransfer.files].map((file) => api.pathForFile(file)).filter(Boolean);
}

// Cuántas cosas se están arrastrando (un enlace cuenta como una).
function dragCount(e) {
  return Math.max(1, [...e.dataTransfer.items].filter((i) => i.kind === 'file').length);
}

// Un enlace arrastrado desde el navegador.
function hasLink(e) {
  return Boolean(e.dataTransfer) && [...e.dataTransfer.types].includes('text/uri-list');
}

function droppedLinks(e) {
  const list = (e.dataTransfer.getData('text/uri-list') || '').split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith('#'));
  const plain = (e.dataTransfer.getData('text/plain') || '').trim();
  return (list.length ? list : [plain]).map(webUrl).filter(Boolean);
}

const icon = (paths) => `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
const FILE_ICON = icon('<path d="M6 3h8l5 5v13H6z"/><path d="M14 3v5h5"/>');
const FOLDER_ICON = icon('<path d="M3 7.5a2 2 0 0 1 2-2h4l2 2.2h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>');
const LINK_ICON = icon('<path d="M10 14a4 4 0 0 0 6 .4l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-6-.4l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>');
const MISSING_ICON = '<svg width="22" height="22" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" aria-hidden="true"><circle cx="8" cy="8" r="6.2"/><path d="M8 4.8v3.8M8 11.1v.1"/></svg>';

// Las hojas que asoman de la carpeta: tipo (da el color), etiqueta, giro y cuánto suben. Al arrastrar
// se abren, para dejar sitio a lo nuevo.
const FAN = [['PDF', 'PDF', -40, -20], ['Word', 'DOC', -20, -28], ['imagen', 'JPG', 0, -32], ['texto', 'TXT', 20, -28], ['web', 'WEB', 40, -20]];
const FAN_OPEN = [['PDF', 'PDF', -42, -24], ['Word', 'DOC', -26, -34], ['texto', 'TXT', 26, -34], ['web', 'WEB', 42, -24]];

// La carpeta del proyecto: del color de la pestaña y con su nombre (paintContextTab).
function folderArt(view, fan, newSheet) {
  const art = el('div', 'ctx-folder');
  art.setAttribute('aria-hidden', 'true');
  const sheets = fan.map(([type, label, turn, up], i) => {
    const sheet = el('i', 'ctx-sheet', label);
    sheet.dataset.type = type;
    sheet.style.setProperty('--r', `${turn}deg`);
    sheet.style.setProperty('--y', `${up}px`);
    sheet.style.setProperty('--n', String(i));
    return sheet;
  });
  if (newSheet) sheets.push(newSheet);
  const front = el('div', 'ctx-folder-front');
  const name = el('span');
  front.append(name);
  view.ctxNames.push(name);
  art.append(el('div', 'ctx-folder-back'), ...sheets, front);
  return art;
}

// La misma carpeta, en pequeño, para la cabecera.
function tinyFolder(types) {
  const tiny = el('div', 'ctx-tiny');
  tiny.setAttribute('aria-hidden', 'true');
  types.forEach((type, i) => {
    const sheet = el('i');
    sheet.dataset.type = type;
    sheet.style.setProperty('--r', `${(i - (types.length - 1) / 2) * 26}deg`);
    tiny.append(sheet);
  });
  return tiny;
}

// El color y el nombre de la pestaña, en las carpetas de su panel.
export function paintContextTab(view) {
  if (!view.ctxEl) return;
  paintColor(view.ctxEl, view.tab.color);
  for (const name of view.ctxNames) name.textContent = view.tab.name;
}

function addButton(type, svg, text, hint) {
  const button = el('button', 'ctx-add-btn');
  button.type = 'button';
  button.dataset.type = type;
  button.innerHTML = svg;
  button.append(el('span', '', text));
  button.title = hint;
  button.setAttribute('aria-label', hint);
  return button;
}

export function buildContextPanel(view) {
  view.ctxNames = [];
  const panel = el('aside', 'ctx');
  panel.hidden = true;
  panel.setAttribute('aria-label', 'Contexto del proyecto');

  const head = el('div', 'ctx-head');
  const titles = el('div', 'ctx-titles');
  view.ctxTitle = el('h2', '', 'Contexto del proyecto');
  titles.append(view.ctxTitle, el('p', 'ctx-sub', 'Claude lo recuerda en cada sesión'));
  view.ctxTiny = tinyFolder([]);
  const close = el('button', 'icon-btn ctx-close');
  close.innerHTML = SVG.close;
  close.title = 'Cerrar el panel';
  close.setAttribute('aria-label', 'Cerrar el panel de contexto');
  close.addEventListener('click', () => toggleContext(view, false));
  head.append(view.ctxTiny, titles, close);

  const body = el('div', 'ctx-body');
  view.ctxBody = body;
  // Las instrucciones para todos los proyectos (se escriben en la rueda) y, debajo, las de este.
  const general = buildGeneralStrip();
  view.ctxGeneral = general;
  const noteLabel = el('label', 'ctx-label ctx-label-row');
  noteLabel.append(el('span', '', 'Instrucciones para este proyecto'), el('small', '', 'solo aquí'));
  view.ctxNote = el('textarea', 'ctx-note');
  view.ctxNote.id = `ctx-note-${view.tab.id}`;
  noteLabel.htmlFor = view.ctxNote.id;
  view.ctxNote.placeholder = 'De qué va el proyecto, sus normas, cómo quieres que responda…';
  const noteHint = el('p', 'ctx-hint', 'Si chocan con las de todos los proyectos, mandan estas.');
  view.ctxNote.maxLength = 8000;
  view.ctxNote.addEventListener('input', () => {
    ensureContext(view.tab).note = view.ctxNote.value;
    contextChanged(view, false);
  });
  view.ctxDocsLabel = el('div', 'ctx-label ctx-docs-label', 'Documentos y enlaces');
  view.ctxItems = el('div', 'ctx-items');
  // Sin nada todavía, los botones van con la carpeta en grande; después, siempre a la vista, al pie.
  const add = el('div', 'ctx-add');
  const row = el('div', 'ctx-adds');
  const addFiles = addButton('Word', FILE_ICON, 'Archivos', 'Añadir archivos');
  const addFolder = addButton('carpeta', FOLDER_ICON, 'Carpeta', 'Añadir una carpeta');
  const addLink = addButton('web', LINK_ICON, 'Enlace', 'Añadir un enlace a una página web');
  addFiles.addEventListener('click', async () => addToContext(view, await api.contextPick('files')));
  addFolder.addEventListener('click', async () => addToContext(view, await api.contextPick('folder')));
  row.append(addFiles, addFolder, addLink);
  // Campo para escribir o pegar la dirección de una página web.
  const linkForm = el('form', 'ctx-link-form');
  linkForm.hidden = true;
  linkForm.noValidate = true;
  const linkInput = el('input');
  linkInput.type = 'url';
  linkInput.placeholder = 'https://…';
  linkInput.spellcheck = false;
  linkInput.setAttribute('aria-label', 'Dirección de la página web');
  const linkOk = el('button', 'btn', 'Añadir');
  linkOk.type = 'submit';
  const linkCancel = el('button', 'btn', 'Cancelar');
  linkCancel.type = 'button';
  linkForm.append(linkInput, linkOk, linkCancel);
  const closeLinkForm = () => { linkForm.hidden = true; row.hidden = false; };
  addLink.addEventListener('click', () => {
    row.hidden = true;
    linkForm.hidden = false;
    linkInput.value = '';
    linkInput.focus();
  });
  linkCancel.addEventListener('click', closeLinkForm);
  linkInput.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); closeLinkForm(); } });
  linkForm.addEventListener('submit', (e) => {
    e.preventDefault();
    if (addLinks(view, linkInput.value.split(/\s+/).filter(Boolean))) closeLinkForm();
    else linkInput.focus();
  });
  const ask = el('div', 'ctx-ask');
  ask.append(folderArt(view, FAN), el('h3', '', '¿Qué debe saber Claude?'),
    el('p', '', 'Arrastra aquí documentos, carpetas o enlaces. También puedes elegirlos:'));
  add.append(ask, row, linkForm);
  body.append(general, noteLabel, view.ctxNote, noteHint, view.ctxDocsLabel, view.ctxItems, add);

  // Vista alternativa: el texto exacto que recibe Claude.
  const sent = el('div', 'ctx-body');
  sent.hidden = true;
  view.ctxPrompt = el('pre', 'ctx-prompt');
  sent.append(el('div', 'ctx-label', 'Así se lo cuenta ClaudHome a Claude'), view.ctxPrompt);
  view.ctxSent = sent;

  const foot = el('div', 'ctx-foot');
  const toggleSent = el('button', 'ctx-link', 'Ver lo que recibe Claude');
  toggleSent.addEventListener('click', () => {
    const showSent = sent.hidden;
    sent.hidden = !showSent;
    body.hidden = showSent;
    toggleSent.textContent = showSent ? 'Volver al contexto' : 'Ver lo que recibe Claude';
    view.ctxTitle.textContent = showSent ? 'Lo que recibe Claude' : 'Contexto del proyecto';
    if (showSent) refreshContextPrompt(view);
  });
  const when = 'Se aplica al empezar la sesión. Si lo cambias con la sesión abierta, Claude se entera con tu siguiente mensaje.';
  toggleSent.title = when; // en un panel bajo, el texto de al lado no se ve
  foot.append(toggleSent, el('span', '', when));

  // Mientras se arrastra algo, la carpeta se abre y tapa lo demás (sin quitarlo: no se pierde por
  // dónde iba la lista).
  const dropping = el('div', 'ctx-dropping');
  const newSheet = el('i', 'ctx-sheet new');
  const dropTitle = el('strong');
  const dropHint = el('span');
  dropping.append(folderArt(view, FAN_OPEN, newSheet), dropTitle, dropHint);

  const main = el('div', 'ctx-main');
  main.append(body, sent, foot, dropping);
  panel.append(head, main);

  // Soltar archivos, carpetas o enlaces (desde el navegador) sobre el panel los añade.
  let dragged = 0;
  let dragTimer = null;
  const showDrag = (count) => {
    clearTimeout(dragTimer);
    // Mientras se arrastra llegan avisos sin parar; si dejan de llegar, el ratón ya no está aquí.
    if (count) dragTimer = setTimeout(() => showDrag(0), 400);
    if (count === dragged) return;
    dragged = count;
    panel.classList.toggle('drag', count > 0);
    if (!count) return;
    const words = dropText(count);
    newSheet.textContent = words.sheet;
    dropTitle.textContent = words.title;
    dropHint.textContent = words.text;
  };
  panel.addEventListener('dragover', (e) => {
    if (!hasFiles(e) && !hasLink(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    showDrag(dragCount(e));
  });
  panel.addEventListener('dragleave', (e) => { if (!panel.contains(e.relatedTarget)) showDrag(0); });
  panel.addEventListener('drop', (e) => {
    if (!hasFiles(e) && !hasLink(e)) return;
    e.preventDefault();
    e.stopPropagation();
    showDrag(0);
    if (hasFiles(e)) addToContext(view, droppedPaths(e));
    else addLinks(view, droppedLinks(e));
  });
  return panel;
}

// Muestra u oculta el panel según la pestaña y, si se ve, lo rellena.
export function syncContextPanel(view) {
  view.ctxEl.hidden = !view.tab.contextOpen;
  if (!view.tab.contextOpen) return;
  paintContextTab(view);
  if (document.activeElement !== view.ctxNote) view.ctxNote.value = ensureContext(view.tab).note;
  renderContextItems(view);
  if (!view.ctxSent.hidden) refreshContextPrompt(view);
}

export function toggleContext(view = views.get(S.activeId), open) {
  if (!view) return;
  const wasOpen = Boolean(view.tab.contextOpen);
  view.tab.contextOpen = open === undefined ? !wasOpen : Boolean(open);
  syncContextPanel(view);
  if (view.tab.contextOpen && view.ctxPromptStale && !view.ctxSent.hidden) refreshContextPrompt(view);
  if (view.tab.contextOpen && !wasOpen) {
    // Las hojas salen de la carpeta solo al abrir el panel, no cada vez que se cambia de pestaña.
    view.ctxEl.classList.add('opening');
    clearTimeout(view.ctxOpening);
    view.ctxOpening = setTimeout(() => view.ctxEl.classList.remove('opening'), 1600);
  }
  renderToolbar();
  save();
  requestAnimationFrame(() => {
    fitView(view);
    if (!view.tab.contextOpen && view.tab.id === S.activeId) focusTerminal();
  });
}

async function refreshContextPrompt(view) {
  view.ctxPromptStale = false;
  let text = '';
  try { text = await api.contextPrompt(view.tab.id, view.tab.name, ensureContext(view.tab)); } catch { /* sin vista */ }
  view.ctxPrompt.textContent = text || 'Esta pestaña no tiene contexto: Claude no recibe nada adicional.';
}

// Al cambiar las instrucciones para todos los proyectos (rueda), lo que recibe Claude, si se está
// viendo; con el panel cerrado, al abrirlo (cada vista vuelve a mirar los documentos y carpetas).
window.addEventListener('claudhome:instructions', () => {
  for (const view of views.values()) {
    if (!view.ctxSent || view.ctxSent.hidden) continue;
    if (view.tab.contextOpen) refreshContextPrompt(view);
    else view.ctxPromptStale = true;
  }
});

const contextTimers = new Map();

// Algo ha cambiado: se guarda, se repinta y se avisa al proceso principal (que
// se lo dará a Claude en su siguiente mensaje si la sesión está abierta).
function contextChanged(view, listChanged = true) {
  save();
  renderToolbar();
  if (listChanged) renderContextItems(view);
  clearTimeout(contextTimers.get(view.tab.id));
  contextTimers.set(view.tab.id, setTimeout(() => {
    api.contextUpdate(view.tab.id, view.tab.name, ensureContext(view.tab)).catch(() => { /* se aplicará al reiniciar */ });
    if (!view.ctxSent.hidden) refreshContextPrompt(view);
  }, 400));
}

// Lo recién añadido: la próxima vez que se pinte la lista, entra con su animación.
function markFresh(view, items) {
  view.ctxFresh = new Set([...(view.ctxFresh || []), ...items]);
}

export function addToContext(view, paths) {
  const list = (paths || []).filter((p) => typeof p === 'string' && p);
  if (!list.length) return;
  const ctx = ensureContext(view.tab);
  const have = new Set(ctx.items.filter((i) => i.path).map((i) => i.path.toLowerCase()));
  const added = [];
  for (const p of list) {
    if (have.has(p.toLowerCase()) || ctx.items.length >= MAX_CONTEXT_ITEMS) continue;
    const item = { path: p, enabled: true };
    ctx.items.push(item);
    have.add(p.toLowerCase());
    added.push(item);
  }
  markFresh(view, added);
  contextChanged(view);
  if (!view.tab.contextOpen) toggleContext(view, true);
  toast(added.length === 0 ? 'Eso ya estaba en el contexto del proyecto.'
    : added.length === 1 ? 'Añadido al contexto del proyecto.' : `${added.length} elementos añadidos al contexto del proyecto.`);
}

// Añade enlaces web. Devuelve false si alguno no era una dirección válida.
export function addLinks(view, texts) {
  const ctx = ensureContext(view.tab);
  const have = new Set(ctx.items.filter((i) => i.url).map((i) => i.url));
  const added = [];
  let invalid = 0;
  for (const text of texts || []) {
    const url = webUrl(text);
    if (!url) { invalid += 1; continue; }
    if (have.has(url) || ctx.items.length >= MAX_CONTEXT_ITEMS) continue;
    const item = { url, title: null, warning: null, enabled: true };
    ctx.items.push(item);
    have.add(url);
    added.push(item);
  }
  if (!added.length) {
    toast(invalid ? 'Eso no es una dirección web: tiene que empezar por http:// o https://.' : 'Ese enlace ya estaba en el contexto del proyecto.');
    return invalid === 0;
  }
  markFresh(view, added);
  contextChanged(view);
  if (!view.tab.contextOpen) toggleContext(view, true);
  toast((added.length === 1 ? 'Enlace añadido al contexto del proyecto.' : `${added.length} enlaces añadidos al contexto del proyecto.`)
    + (invalid ? ` ${invalid === 1 ? 'Uno no era' : `${invalid} no eran`} una dirección web y no se ha añadido.` : ''));
  // Título de cada página y aviso si pide iniciar sesión (Claude no podría leerla).
  for (const item of added) {
    api.contextLink(item.url).then((info) => {
      if (!info) return;
      item.title = info.title || null;
      item.warning = info.login ? 'login' : info.ok ? null : 'error';
      contextChanged(view);
    }).catch(() => { /* sin título */ });
  }
  return invalid === 0;
}

async function renderContextItems(view) {
  const ctx = ensureContext(view.tab);
  const token = (view.ctxToken || 0) + 1;
  view.ctxToken = token;
  const empty = !ctx.items.length;
  view.ctxEl.classList.toggle('is-empty', empty);
  view.ctxDocsLabel.textContent = `Documentos y enlaces (${ctx.items.length})`;
  if (empty) {
    view.ctxItems.replaceChildren();
    return;
  }
  let infos = [];
  const turn = watch.turn();
  try { infos = await api.contextDescribe(ctx.items); } catch { /* se pinta sin datos */ }
  if (token !== view.ctxToken) return; // ya hay un repintado más nuevo
  // Si entretanto el botón ha visto otra cosa, esto es antiguo: con el panel abierto, se pregunta
  // otra vez (si está cerrado, se preguntará al abrirlo).
  const { old } = watch.learn(ctx.items, infos, turn);
  if (old) {
    if (view.tab.contextOpen) renderContextItems(view);
    return;
  }
  if (button.tab === view.tab) paintContextButton(view.tab); // el botón dice lo mismo que el panel
  const fresh = view.ctxFresh || new Set();
  view.ctxFresh = null;
  view.ctxItems.replaceChildren(...ctx.items.map((item, i) => {
    const card = contextCard(view, item, infos[i] || { path: item.path, name: item.path, exists: false });
    card.classList.toggle('fresh', fresh.has(item));
    return card;
  }));
  const tiny = tinyFolder(sheetsOf(ctx.items, infos));
  tiny.classList.toggle('bump', fresh.size > 0);
  view.ctxTiny.replaceWith(tiny);
  view.ctxTiny = tiny;
  if (fresh.size) view.ctxBody.scrollTop = view.ctxBody.scrollHeight; // lo nuevo va al final
}

function contextCard(view, item, info) {
  const on = item.enabled !== false;
  const target = item.url || item.path; // dirección web o ruta del archivo
  const card = el('div', 'ctx-item');
  card.classList.toggle('off', !on);
  card.title = hintOf(item, info);
  const { type, label } = leafOf(info);
  card.dataset.type = type;
  const leaf = el('div', 'ctx-leaf');
  leaf.setAttribute('aria-hidden', 'true');
  if (type === 'perdido') leaf.innerHTML = MISSING_ICON;
  else leaf.append(el('b', '', label));
  const meta = el('span', 'ctx-meta');
  const note = el('span', 'ctx-how');
  const body = el('div', 'ctx-info');
  body.append(el('strong', '', info.name || target), meta, note);
  const write = (data) => {
    const text = textOf(item, info, data);
    meta.textContent = text.meta;
    note.textContent = text.note;
    note.hidden = !text.note;
    card.classList.toggle('missing', text.warn);
  };

  if (!info.exists || info.isLink || info.isDir) {
    write();
  } else {
    const size = formatSize(info.size);
    write({ size });
    // Miniatura y datos de la vista previa (páginas de un PDF, tamaño de una imagen). Vale mientras
    // siga en su lista, aunque la pestaña no se vea: al arrancar se preparan todas a la vez.
    api.preview(item.path).then((data) => {
      if (!data || !view.ctxItems.contains(card)) return;
      if (data.image) {
        const img = el('img');
        img.alt = '';
        img.src = data.image;
        leaf.dataset.thumb = data.kind;
        leaf.prepend(img);
      }
      write({ size, pages: data.pages, width: data.width, height: data.height });
    }).catch(() => { /* sin miniatura */ });
  }

  const side = el('div', 'ctx-side');
  const toggle = el('button', 'ctx-switch');
  toggle.setAttribute('role', 'switch');
  toggle.setAttribute('aria-checked', String(on));
  toggle.setAttribute('aria-label', `${on ? 'Desactivar' : 'Activar'} ${info.name || target}`);
  toggle.title = on ? 'Activado: Claude lo recibe. Pulsa para desactivarlo sin quitarlo.' : 'Desactivado. Pulsa para activarlo.';
  toggle.addEventListener('click', () => { item.enabled = !on; contextChanged(view); });
  const remove = el('button', 'ctx-remove');
  remove.innerHTML = SVG.close;
  remove.title = 'Quitar del contexto';
  remove.setAttribute('aria-label', `Quitar ${info.name || target} del contexto`);
  remove.addEventListener('click', () => {
    const ctx = ensureContext(view.tab);
    ctx.items = ctx.items.filter((x) => x !== item);
    contextChanged(view);
  });
  side.append(toggle, remove);
  card.append(leaf, body, side);
  if (info.exists) card.addEventListener('dblclick', (e) => { if (!e.target.closest('button')) api.openPath(target); });
  return card;
}

// Soltar archivos sobre la sesión de Claude: elegir entre pegarlos en el mensaje
// (como siempre) o añadirlos al contexto del proyecto.
export function wireDropChoice(view, wrap) {
  const overlay = el('div', 'drop-choice');
  overlay.hidden = true;
  const zone = (title, text) => {
    const node = el('div', 'drop-zone');
    node.append(el('strong', '', title), el('span', '', text));
    return node;
  };
  const pasteZone = zone('Pegar en el mensaje', 'Como siempre: la ruta, la imagen o el enlace va en lo que estás escribiendo, solo para esta pregunta.');
  const ctxZone = zone('Añadir al contexto del proyecto', 'Se queda guardado en esta pestaña y Claude lo tendrá presente en todas las sesiones.');
  overlay.append(pasteZone, ctxZone);
  wrap.append(overlay);
  let hideTimer = null;
  wrap.addEventListener('dragover', (e) => {
    if (!hasFiles(e) && !hasLink(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    overlay.hidden = false;
    const target = e.target instanceof Element ? e.target.closest('.drop-zone') : null;
    pasteZone.classList.toggle('hot', target === pasteZone);
    ctxZone.classList.toggle('hot', target === ctxZone);
    // Mientras se arrastra llegan avisos sin parar; si dejan de llegar, el ratón ya no está aquí.
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => { overlay.hidden = true; }, 250);
  });
  wrap.addEventListener('drop', (e) => {
    if (!hasFiles(e) && !hasLink(e)) return;
    e.preventDefault();
    clearTimeout(hideTimer);
    overlay.hidden = true;
    const target = e.target instanceof Element ? e.target.closest('.drop-zone') : null;
    if (!hasFiles(e)) {
      // Un enlace arrastrado desde el navegador.
      const links = droppedLinks(e);
      if (!links.length) return;
      if (target === ctxZone) { addLinks(view, links); return; }
      view.term.paste(`${links.join(' ')} `);
      view.term.focus();
      return;
    }
    const files = droppedPaths(e);
    if (!files.length) return;
    if (target === ctxZone) { addToContext(view, files); return; }
    const before = imageLabelCounts(view.term);
    view.term.paste(joinPaths(files));
    view.term.focus();
    learnImageLabels(view, files, before);
  });
}
