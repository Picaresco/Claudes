// ── Instrucciones para Claude ────────────────────────────────────
// Las de todos los proyectos se escriben aquí, en la rueda de opciones; las de cada proyecto, en su
// panel «Contexto» (context.js), que también enseña estas, de solo lectura. Las guarda el proceso
// principal (instructions.js) y ClaudHome se las da a Claude en cada pestaña; si cambian con la
// sesión abierta, se lo cuenta con su siguiente mensaje.
import { $, api, el } from './dom.js';
import { toast, views } from './state.js';
import { openSettings, closeSettings } from './settings.js';
import { focusTerminal } from './views.js';

let current = { text: '', isDefault: true, defaultText: '', max: 8000 };
let loaded = false; // hasta que llegan las guardadas no se puede guardar (el cuadro aún estaría vacío)
let opener = null; // desde dónde se abrió el editor, para devolverle el foco al guardar

// Cuántas hay: cada línea con algo escrito.
export const countInstructions = (text) => String(text || '').split('\n').filter((line) => line.trim()).length;
const plural = (n) => `${n} ${n === 1 ? 'instrucción' : 'instrucciones'}`;

const menu = () => $('#settings-menu');
const area = () => $('#instr-text');
const dirty = () => area().value !== current.text;
export const editingInstructions = () => menu().classList.contains('editing');

// Lo que se ve debajo de «Para todos los proyectos» y en la tira del panel «Contexto».
function paint() {
  const n = countInstructions(current.text);
  $('#instr-summary').textContent = n ? `${plural(n)} · se añaden a cada pestaña` : 'Ninguna · pulsa para escribirlas';
  paintStrips();
}
// Las de todas las pestañas, también las que no se están viendo (su panel no está en la página).
const paintStrips = () => { for (const view of views.values()) if (view.ctxGeneral) fillGeneralStrip(view.ctxGeneral); };

function apply(info) {
  if (!info || typeof info.text !== 'string') return;
  // Lo que se esté escribiendo no se pisa; si no, se ve lo guardado. Se mira contra lo que había
  // antes de que llegara esto (con el editor abierto antes de la carga, el cuadro vacío no es un cambio).
  const typed = loaded && editingInstructions() && dirty();
  const changed = info.text !== current.text;
  current = info;
  loaded = true;
  if (!typed) area().value = info.text;
  paint();
  editorState();
  // Para el panel «Contexto» abierto en «Ver lo que recibe Claude» (context.js); una vez por cambio
  // (al guardar llegan dos: la respuesta y el aviso a todas las ventanas).
  if (changed) window.dispatchEvent(new CustomEvent('claudhome:instructions'));
}

// Contador, aviso de cambios sin guardar y el botón para volver a las de partida.
function editorState() {
  const value = area().value;
  $('#instr-count').textContent = `${value.length.toLocaleString('es-ES')} / ${current.max.toLocaleString('es-ES')}`;
  $('#instr-state').textContent = dirty() ? 'Cambios sin guardar.' : 'Se aplican con el siguiente mensaje de cada pestaña.';
  $('#instr-state').classList.toggle('instr-dirty', dirty());
  $('#instr-default').hidden = !current.defaultText || value === current.defaultText;
  $('#instr-save').disabled = !loaded;
}

// Abre el editor dentro de la rueda (también desde el panel «Contexto»). Lo escrito sin guardar se
// conserva si la rueda se cerró sin querer.
export function openInstructions(e) {
  opener = e && e.currentTarget instanceof HTMLElement && e.currentTarget.closest('.ctx') ? e.currentTarget : null;
  if (menu().hidden) openSettings();
  area().maxLength = current.max;
  if (!dirty()) area().value = current.text;
  menu().classList.add('editing');
  $('#instr-editor').hidden = false;
  editorState();
  area().focus();
}

// Vuelve a la lista de opciones (Esc, «‹»). Devuelve si estaba abierto.
export function closeInstructions({ discard = false } = {}) {
  if (!editingInstructions()) return false;
  if (discard) area().value = current.text;
  menu().classList.remove('editing');
  $('#instr-editor').hidden = true;
  $('#instr-btn').focus();
  return true;
}

async function save() {
  if (!loaded) return;
  const text = area().value.replace(/\r\n?/g, '\n');
  const before = countInstructions(current.text);
  // Si coinciden con las de partida, se vuelve a ellas (y a sus mejoras en versiones nuevas).
  const info = text === current.defaultText ? await api.instructionsReset() : await api.instructionsSet(text);
  area().value = info.text;
  apply(info);
  closeInstructions();
  closeSettings();
  // El foco vuelve a donde estaba: «Editar en Opciones» del panel o, si no, la terminal.
  if (opener && opener.isConnected && opener.offsetParent) opener.focus();
  else focusTerminal();
  opener = null;
  const now = countInstructions(info.text);
  if (!now) toast(before ? 'Quitadas: Claude ya no las recibirá en ninguna pestaña.' : 'Sin instrucciones para todos los proyectos.');
  else toast('Guardadas: tus pestañas las tendrán con su siguiente mensaje.');
}

// La tira plegable del panel «Contexto»: las de todos los proyectos, de solo lectura.
let stripOpen = false;
export function buildGeneralStrip() {
  const strip = el('div', 'ctx-general');
  const toggle = el('button', 'ctx-general-toggle');
  toggle.innerHTML = '<svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 6h16M4 12h10M4 18h13"/></svg>';
  const label = el('span', 'ctx-general-label');
  const chev = el('span', 'ctx-general-chev');
  chev.innerHTML = '<svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 4.5 6 8l3.5-3.5"/></svg>';
  toggle.append(label, chev);
  const body = el('div', 'ctx-general-body');
  const text = el('p', 'ctx-general-text');
  const edit = el('button', 'ctx-link');
  edit.addEventListener('click', openInstructions);
  body.append(text, edit);
  toggle.addEventListener('click', () => {
    stripOpen = !stripOpen;
    paintStrips();
  });
  strip.append(toggle, body);
  fillGeneralStrip(strip);
  return strip;
}

function fillGeneralStrip(strip) {
  const n = countInstructions(current.text);
  const [toggle, body] = strip.children;
  const [label] = toggle.querySelectorAll('.ctx-general-label');
  label.innerHTML = '';
  label.append(el('b', '', 'Para todos los proyectos'), ` · ${n ? plural(n) : 'ninguna'}`);
  toggle.setAttribute('aria-expanded', String(stripOpen));
  toggle.title = stripOpen ? 'Ocultar las instrucciones para todos los proyectos' : 'Ver las instrucciones para todos los proyectos';
  body.hidden = !stripOpen;
  const [text, edit] = body.children;
  text.textContent = n ? current.text : 'No has escrito ninguna.';
  text.classList.toggle('empty', !n);
  edit.textContent = n ? 'Editar en Opciones (la rueda) ›' : 'Escribirlas en Opciones (la rueda) ›';
}

export async function wireInstructions() {
  $('#instr-btn').addEventListener('click', openInstructions);
  $('#instr-back').addEventListener('click', () => closeInstructions());
  $('#instr-cancel').addEventListener('click', () => closeInstructions({ discard: true }));
  $('#instr-save').addEventListener('click', () => { save().catch((err) => { api.log(`instrucciones: ${err.message}`); toast('No se han podido guardar las instrucciones.'); }); });
  $('#instr-default').addEventListener('click', () => { area().value = current.defaultText; editorState(); area().focus(); });
  area().addEventListener('input', editorState);
  // Ctrl+Intro guarda, como en otros cuadros de texto.
  area().addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.ctrlKey) { e.preventDefault(); $('#instr-save').click(); } });
  api.onInstructionsChanged(apply);
  apply(await api.instructionsGet());
}
