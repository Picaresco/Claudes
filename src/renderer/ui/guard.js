// ── «Agentes de seguridad» (el escudo) ───────────────────────────────
// Un interruptor en la rueda de opciones: DeepSeek y GLM revisan la seguridad por OpenRouter cuando la
// consulta es de seguridad o cuando Codex no hace la revisión. Al encenderlo sin token, se abre un cuadro
// para pegarlo. El token va al proceso principal una sola vez (se vacía el cuadro al enviarlo), se guarda
// cifrado y nunca vuelve a la interfaz: aquí solo se sabe si hay uno (hasKey).
import { api, $ } from './dom.js';
import { toast } from './state.js';
import { openSettings, closeSettings, focusAfterToggle } from './settings.js';

let info = { enabled: false, hasKey: false, stored: false, legacy: false, legacySame: false, canStore: true };
const menu = () => $('#settings-menu');
const input = () => $('#guard-token');
const editing = () => !$('#guard-editor').hidden;

export function renderGuard(next) {
  if (next && typeof next === 'object') info = { ...info, ...next };
  const button = $('#guard-btn');
  button.hidden = false;
  button.setAttribute('aria-checked', String(Boolean(info.enabled)));
  button.title = info.enabled
    ? 'Agentes de seguridad: encendidos. En las consultas de seguridad, y cuando Codex no hace la revisión, DeepSeek y GLM la hacen por OpenRouter (verás el escudo con llamas junto a Codex). Les llegan la pregunta, los archivos del proyecto que señale Claude y los cambios del código, sin lo que parezca una clave. Pulsa para apagarlos.'
    : 'Agentes de seguridad: apagados. No se envía nada a OpenRouter. Pulsa para encenderlos: si no has puesto tu token de OpenRouter, te lo pedirá.';
  const key = $('#guard-key-btn');
  key.hidden = !info.hasKey;
  $('#guard-key-desc').textContent = info.stored ? 'Guardado y cifrado en este equipo' : info.hasKey ? 'De la variable OPENROUTER_API_KEY' : '';
}

function say(text, bad = false) {
  const msg = $('#guard-msg');
  msg.textContent = text;
  msg.classList.toggle('guard-bad', bad);
  input().setAttribute('aria-invalid', String(bad));
}

// Abre el cuadro del token dentro de la rueda.
export function openGuardEditor() {
  if (menu().hidden) openSettings();
  menu().classList.add('guarding');
  $('#guard-editor').hidden = false;
  input().value = '';
  $('#guard-import').hidden = !info.legacy;
  $('#guard-clear').hidden = !info.stored;
  $('#guard-save').textContent = info.stored ? 'Cambiar el token' : 'Guardar y encender';
  $('#guard-save').disabled = !info.canStore;
  if (!info.canStore) say('Este equipo no permite cifrar el token, así que no se puede guardar.', true);
  else say('Se guarda cifrado en este equipo y no se vuelve a enseñar. Codex no lo recibe.');
  input().focus();
}

// Vuelve a la lista de opciones (Esc, «‹», Cancelar). Devuelve si estaba abierto.
export function closeGuardEditor() {
  if (!editing()) return false;
  input().value = ''; // lo escrito no se queda en la ventana
  menu().classList.remove('guarding');
  $('#guard-editor').hidden = true;
  $('#guard-btn').focus();
  return true;
}

// Si queda la copia en claro de antes y es el mismo token que el guardado, se ofrece borrarla (Codex
// podría leerla). Si es otro, no: borrarla perdería una clave que ClaudHome no tiene.
async function offerRemoveLegacy() {
  if (!info.legacySame) return;
  const choice = await api.choose({
    message: '¿Borro la copia sin cifrar de tu token?',
    detail: 'Sigue en el archivo .openrouter\\clave.env de tu carpeta personal, sin cifrar: cualquier programa (también Codex) podría leerlo. ClaudHome ya tiene el token guardado y cifrado.',
    buttons: ['Borrarla', 'Dejarla'],
    defaultId: 1, // con Intro (o Esc) no se borra nada
  });
  if (choice !== 0) return;
  const res = await api.guardRemoveLegacy();
  renderGuard(res);
  toast(res.ok ? 'Copia sin cifrar borrada.' : res.error, res.ok ? undefined : 12000);
}

async function save() {
  const token = input().value;
  input().value = ''; // se vacía en cuanto se envía
  if (!token.trim()) { say('Pega primero el token (empieza por sk-or-).', true); input().focus(); return; }
  const res = await api.guardSetKey(token);
  renderGuard(res);
  if (!res.ok) { say(`${res.error || 'No se ha podido guardar.'} Vuelve a pegarlo.`, true); input().focus(); return; }
  closeGuardEditor();
  closeSettings();
  toast(res.enabled
    ? 'Token guardado. Agentes de seguridad encendidos: en las consultas de seguridad, y cuando Codex no haga la revisión, revisarán DeepSeek y GLM.'
    : 'Token cambiado. Los agentes de seguridad siguen apagados.');
  warnUnsaved(res);
  await offerRemoveLegacy();
}

async function importLegacy() {
  const res = await api.guardImportLegacy();
  renderGuard(res);
  if (!res.ok) { say(res.error || 'No se ha podido importar.', true); return; }
  closeGuardEditor();
  closeSettings();
  toast('Agentes de seguridad encendidos con el token que ya tenías, ahora guardado y cifrado.');
  warnUnsaved(res);
  await offerRemoveLegacy();
}

async function clearKey() {
  const choice = await api.choose({
    message: '¿Quito el token de OpenRouter?',
    detail: 'Los agentes de seguridad se apagarán y no se enviará nada más a OpenRouter. Para volver a usarlos tendrás que pegar el token otra vez.',
    buttons: ['Quitarlo', 'Cancelar'],
    defaultId: 1,
  });
  if (choice !== 0) return;
  const res = await api.guardClearKey();
  renderGuard(res);
  closeGuardEditor();
  toast(res.ok ? 'Token quitado: los agentes de seguridad están apagados.' : res.error, res.ok ? undefined : 12000);
  warnUnsaved(res);
}

// Si lo cambiado no se ha podido guardar en disco, vale para esta sesión: se dice.
function warnUnsaved(res) {
  if (res && res.saveError) toast('Ojo: no se ha podido guardar en disco. Vale para esta sesión, pero al reiniciar ClaudHome podría volver lo de antes.', 15000);
}

export async function toggleGuard() {
  if (info.enabled) {
    const off = await api.guardSet(false);
    renderGuard(off);
    toast('Agentes de seguridad apagados: no se envía nada a OpenRouter.');
    warnUnsaved(off);
    focusAfterToggle($('#guard-btn'));
    return;
  }
  const res = await api.guardSet(true);
  renderGuard(res);
  if (res.needsKey) { openGuardEditor(); return; }
  toast('Agentes de seguridad encendidos: en las consultas de seguridad, y cuando Codex no haga la revisión, revisarán DeepSeek y GLM.');
  warnUnsaved(res);
  focusAfterToggle($('#guard-btn'));
}

const report = (what) => (err) => { api.log(`agentes de seguridad: ${what}: ${err.message}`); toast('No se ha podido cambiar: inténtalo otra vez.'); };

export async function wireGuard() {
  $('#guard-btn').addEventListener('click', () => { toggleGuard().catch(report('interruptor')); });
  $('#guard-key-btn').addEventListener('click', openGuardEditor);
  $('#guard-back').addEventListener('click', () => closeGuardEditor());
  $('#guard-cancel').addEventListener('click', () => closeGuardEditor());
  $('#guard-save').addEventListener('click', () => { save().catch(report('guardar')); });
  $('#guard-import').addEventListener('click', () => { importLegacy().catch(report('importar')); });
  $('#guard-clear').addEventListener('click', () => { clearKey().catch(report('quitar')); });
  input().addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#guard-save').click(); } });
  renderGuard(await api.guardGet());
}
