// Ficha «Ver detalle» del plan: los textos y las cuentas, sin tocar la página (los datos salen de
// src/main/plan-detail.js; los pinta plan-sheet.js). Lo que no se sabe es NONE: nunca se inventa.

export const NONE = '—';
export const STATE = { done: 'Hecho', work: 'En curso', todo: 'Pendiente' };
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

export function duration(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ${String(s % 60).padStart(2, '0')} s`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
}

// Cuánto se ha trabajado en un punto. elapsed: ms desde que se pidieron los datos (si está en
// marcha, sigue contando). De uno que ya había empezado al retomar, solo se sabe una parte.
export function timeText(step, elapsed = 0) {
  if (step.ms === null) return '';
  const text = duration(step.ms + (step.running ? Math.max(0, elapsed) : 0));
  return step.partial ? `al menos ${text}` : text;
}

// En qué está el plan del panel (ui/plan.js): none (no hay nada que enseñar), empty (sin plan en
// curso: solo lo pendiente de antes), done (terminado) u open. Al pasar de uno a otro, el panel
// vuelve a lo de siempre: desplegado mientras se trabaja, plegado al terminar.
export function planKind(plan) {
  if (!plan) return 'none';
  if (!plan.total) return 'empty';
  return plan.done === plan.total ? 'done' : 'open';
}
// ¿Es otro plan, o el mismo en otro momento? gen: el número de plan que da plan.js. Lo que se
// plegó a mano no pasa de un plan al siguiente.
export const planMoved = (before, now) => planKind(before) !== planKind(now) || Boolean(before && now && before.gen !== now.gen);

const doneCount = (steps) => steps.filter((s) => s.status === 'done').length;
// El título. removed: los puntos quitados con el plan ya empezado ({ names, total }).
export function titleText(steps, removed = null) {
  const gone = removed && removed.total ? ` · ${plural(removed.total, 'quitado', 'quitados')}` : '';
  return `Plan de la tarea · ${doneCount(steps)} de ${plural(steps.length, 'hecho', 'hechos')}${gone}`;
}
// Unos nombres: «a.js», «a.js y b.js», «a.js, b.js y 3 más».
export function namesText(names, more = 0) {
  const all = [...names, ...(more > 0 ? [`${more} más`] : [])];
  return all.length < 2 ? all.join('') : `${all.slice(0, -1).join(', ')} y ${all[all.length - 1]}`;
}

// Las pruebas que ha visto ClaudHome en un punto: { text, tone, title }. tone: ok (pasan y nada ha
// cambiado desde que empezaron), bad, warn (ha cambiado algo mientras el punto seguía abierto) o
// wait (no se sabe, o han cambiado cosas después de terminarlo). title: lo mismo, más largo.
export function testInfo(step) {
  const t = step.tests;
  if (!t) return { text: step.status === 'todo' ? 'pendiente' : 'sin pruebas vistas', tone: 'wait', title: '' };
  const said = (text, tone, more = '') => ({ text, tone, title: [`${t.command}: ${text}`, more].filter(Boolean).join('. ') });
  if (t.state === 'launched') return said('en segundo plano, sin resultado', 'wait');
  if (t.state === 'unclear') return said('resultado sin confirmar', 'wait');
  const figures = t.pass === null ? null : [plural(t.pass, 'pasa', 'pasan'), ...(t.fail ? [plural(t.fail, 'falla', 'fallan')] : [])].join(' · ');
  const what = namesText(t.changed, t.more);
  const passed = t.state === 'ok';
  if (t.fresh === 'no') return said(`${passed ? 'pasaron' : 'fallaron'}, pero después ha cambiado ${what}`, 'warn');
  if (!passed) return said(figures || 'han fallado', 'bad', t.fresh === 'then' ? `Después de terminar el punto ha cambiado ${what}` : '');
  if (t.fresh === 'then') return said(`pasaron al terminarlo; después ha cambiado ${what}`, 'wait');
  if (t.fresh === 'unknown') return said(`${figures || 'pasaron'}; no se sabe si después cambió algo`, 'wait', 'ClaudHome no ha podido comprobar que nada haya cambiado desde que empezaron');
  return said(figures || 'han pasado', 'ok', t.docs ? 'Desde que empezaron solo han cambiado documentos' : 'Nada ha cambiado desde que empezaron');
}

const KIND = { new: 'nuevo', gone: 'borrado', temp: 'creado y borrado', same: 'queda como estaba' };
// Los archivos de un punto, los cambiados primero: [{ name, add, del, note, kind } | { name, read } |
// { more }] (more: cuántos más hay, de los que no se guarda el nombre).
export function fileRows(step) {
  const more = (n, what) => (n > 0 ? [{ name: `y ${n} ${what}`, more: n }] : []);
  return [
    ...step.files.map((f) => ({
      name: f.name, add: f.add, del: f.del, kind: f.kind || '',
      note: [KIND[f.kind], plural(f.times, 'cambio', 'cambios'), f.cmd ? 'con una orden' : '', f.mixed ? 'también lo cambió otro punto' : ''].filter(Boolean).join(' · '),
    })),
    ...more(step.moreFiles || 0, 'archivos cambiados más'),
    ...step.reads.map((name) => ({ name, read: true })),
    ...more(step.moreReads || 0, 'archivos leídos más'),
  ];
}
// Sus nombres cortos, para el Resumen: los primeros y cuántos más.
export function fileChips(step, max = 4) {
  const all = [...new Set(fileRows(step).filter((f) => !f.more).map((f) => f.name.split('/').pop()))];
  const extra = (step.moreFiles || 0) + (step.moreReads || 0);
  return all.length + extra > max ? [...all.slice(0, max - 1), `y ${all.length - max + 1 + extra} más`] : all;
}

// Los cambios del propio plan con el trabajo empezado: [{ text, title }].
export function marks(step) {
  return [
    ...(step.added ? [{ text: 'Añadido', title: 'Se añadió con el plan ya empezado' }] : []),
    ...(step.was || step.changed ? [{ text: 'Cambiado', title: step.was ? `Antes: «${step.was}»` : 'Ha cambiado lo que se iba a hacer' }] : []),
    ...(step.reopened ? [{ text: 'Reabierto', title: 'Se dio por terminado y se volvió a abrir' }] : []),
  ];
}

const WATCH = {
  big: 'la carpeta tiene demasiados archivos para mirarla',
  slow: 'mirar la carpeta tardaba demasiado',
  git: 'git no ha podido decir qué archivos tiene',
  fail: 'no se ha podido mirar la carpeta',
  none: 'no se mira la carpeta',
};
// Lo que se dice al pie, de todo el plan: los archivos sin punto, y si no se ve todo.
export function planNotes(plan) {
  const notes = [];
  const loose = plan.loose || { names: [], total: 0 };
  if (loose.total) notes.push(`Sin punto claro: ${namesText(loose.names, loose.total - loose.names.length)}.`);
  // Lo que quedó sin terminar en planes anteriores: no es de este plan, pero sigue ahí.
  const parked = plan.parked || { names: [], total: 0 };
  if (parked.total) notes.push(`Pendiente de antes: ${namesText(parked.names.map((name) => `«${name}»`), parked.total - parked.names.length)}.`);
  const watch = plan.watch || {};
  if (watch.state === 'off' && WATCH[watch.why]) notes.push(`Solo se ven los cambios de las herramientas de edición: ${WATCH[watch.why]}.`);
  else if (watch.partial) notes.push('Hay carpetas dentro (enlaces u otros repositorios) que no se miran.');
  return notes.join(' ');
}

// Con muchos puntos: cuántas columnas y filas hacen falta para que quepan todos con la letra
// legible. Si ni así caben, per dice cuántos entran en cada página.
export function grid(count, width, height, { cell = 28, gap = 5, min = 170 } = {}) {
  const most = Math.max(1, Math.floor((width + gap) / (min + gap)));
  const rows = Math.max(1, Math.floor((height + gap) / (cell + gap)));
  for (let cols = 1; cols <= most; cols += 1) {
    if (cols * rows >= count) return { cols, rows: Math.ceil(count / cols), per: count };
  }
  return { cols: most, rows, per: most * rows };
}

// Una página de una lista, la que tenga el elemento `at`: { from, to, pages }.
export function pageOf(total, per, at = 0) {
  const size = Math.max(1, per);
  const from = Math.floor(Math.min(Math.max(0, at), Math.max(0, total - 1)) / size) * size;
  return { from, to: Math.min(total, from + size), pages: Math.max(1, Math.ceil(total / size)) };
}

// Las pestañas que caben, con la elegida en medio si se puede: { from, to }.
export function tabWindow(total, current, room) {
  const size = Math.max(1, Math.min(total, room));
  const from = Math.max(0, Math.min(total - size, current - Math.floor((size - 1) / 2)));
  return { from, to: from + size };
}

// El valor más alto entre low y high (en pasos de 0,01) con el que cabe, o null si con ninguno.
// fits(valor) lo prueba: si con uno no cabe, con uno mayor tampoco.
export function largest(low, high, fits) {
  let a = Math.round(low * 100);
  let b = Math.round(high * 100);
  if (!fits(a / 100)) return null;
  while (a < b) {
    const mid = Math.ceil((a + b) / 2);
    if (fits(mid / 100)) a = mid; else b = mid - 1;
  }
  return a / 100;
}

// ── Lo que cuesta actualizar el plan (medidor al pie del Resumen) ──
const SLOW_MS = 300; // de media, a partir de aquí se avisa en ámbar
const WAIT_LIMIT = '1,5 s'; // lo que espera Claude como mucho antes de cada orden (plan-files.js)
// «45 ms», «1,2 s».
export const msText = (n) => (n < 1000 ? `${Math.round(n)} ms` : `${(n / 1000).toLocaleString('es-ES', { maximumFractionDigits: 1 })} s`);
// meter: el de plan-detail.js (o null). Devuelve { text, short (para una ficha estrecha), title, tone }
// o null si aún no hay nada.
export function meterText(meter) {
  if (!meter || !meter.looks) return null;
  const waited = meter.waits ? ` · Claude ha esperado ${msText(meter.waited)}` : '';
  return {
    text: `Actualizar el plan: ${msText(meter.avg)} de media${waited}`,
    short: `Actualizar el plan: ${msText(meter.avg)}${meter.waits ? ` · espera ${msText(meter.waited)}` : ''}`,
    title: [
      `Para saber qué archivos cambia cada punto, ClaudHome mira la carpeta del proyecto, y antes de cada orden de Claude espera a haberla mirado (${WAIT_LIMIT} como mucho).`,
      `La ha mirado ${plural(meter.looks, 'vez', 'veces')}: ${msText(meter.avg)} de media, la más lenta ${msText(meter.max)} y la última ${msText(meter.last)}.`,
      `Claude ha esperado ${msText(meter.waited)} en total, en ${plural(meter.waits, 'orden', 'órdenes')}.`,
      ...(meter.timeouts ? [`${plural(meter.timeouts, 'vez', 'veces')} se agotó la espera de ${WAIT_LIMIT} y Claude siguió sin esperar más.`] : []),
    ].join('\n'),
    tone: meter.avg >= SLOW_MS || meter.timeouts > 0 ? 'warn' : '',
  };
}
