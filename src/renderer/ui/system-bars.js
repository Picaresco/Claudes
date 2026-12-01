// ── CPU y memoria: las cuentas ───────────────────────────────────
// Lógica pura (con pruebas) de lo que pinta ui/system.js: los números, el aviso, los textos y las
// barritas.

export const SLOTS = 6; // las tomas que se ven: 2 minutos, una cada 20 segundos

export const average = (values) => (values.length ? Math.round(values.reduce((sum, v) => sum + v, 0) / values.length) : null);
export const latest = (values) => (values.length ? Math.round(values[values.length - 1]) : null);
const highest = (values) => Math.round(Math.max(...values));

// El número de la barra inferior, del que sale también su color. En la CPU es la media, porque un
// pico suelto no es un problema. En la memoria, la última toma: con la media, el aviso llegaría tarde.
export const numberOf = { cpu: average, memory: latest };

// De todo el equipo: hasta el 80 % es normal (sobre todo en la memoria); desde el 90 %, va justo.
export const levelOf = (pct) => (pct >= 90 ? 'high' : pct >= 80 ? 'mid' : 'low');

// «34 %», «⚠ 93 %» o, sin tomas todavía, «—».
export const pctText = (pct) => (pct === null ? '—' : `${levelOf(pct) === 'high' ? '⚠ ' : ''}${pct} %`);

// Dónde va cada barra. La última toma, siempre a la derecha: con menos de 6, los huecos quedan
// a la izquierda.
export function barBoxes(values, { step, height, base = height }) {
  const recent = values.slice(-SLOTS);
  return recent.map((value, i) => {
    const tall = (Math.max(0, Math.min(100, value)) * height) / 100;
    return { value, x: (SLOTS - recent.length + i) * step, y: base - tall, tall };
  });
}

// El dibujo (atributo «d» de un <path>) de todas las barras, con las esquinas de arriba redondeadas.
export function barsPath(values, { width, step, height, base = height, radius = 0 }) {
  const n = (value) => Math.round(value * 100) / 100;
  return barBoxes(values, { step, height, base }).filter((bar) => bar.tall > 0).map(({ x, y, tall }) => {
    const r = n(Math.min(radius, tall));
    const top = r ? `V${n(y + r)}q0 ${-r} ${r} ${-r}h${n(width - 2 * r)}q${r} 0 ${r} ${r}` : `V${n(y)}h${width}`;
    return `M${n(x)} ${base}${top}V${base}z`;
  }).join('');
}

// Las barras que llevan su número en el detalle: la última y, si es más alta, la mayor.
export function labelled(boxes) {
  if (!boxes.length) return [];
  const last = boxes[boxes.length - 1];
  const top = boxes.reduce((best, bar) => (bar.value >= best.value ? bar : best));
  return Math.round(top.value) > Math.round(last.value) ? [top, last] : [last];
}

// El resumen de cada una en el detalle, que empieza por el número de la barra inferior.
export function sumText(what, values) {
  if (!values.length) return 'todavía sin datos';
  return `${what === 'cpu' ? 'media' : 'ahora'} ${numberOf[what](values)} % · máxima ${highest(values)} %`;
}

// De dónde sale cada número de la barra inferior.
export function howText(count) {
  if (!count) return 'Una toma cada 20 segundos: la primera está a punto de llegar.';
  const soFar = count < SLOTS ? ` De momento ${count === 1 ? 'solo hay 1' : `hay ${count}`}.` : '';
  return `Una toma cada 20 segundos.${soFar} En la barra, la CPU es la media y la memoria, la última toma.`;
}

// Lo mismo que el detalle, con palabras, para los lectores de pantalla.
export function labelText({ cpu, memory }) {
  const say = (name, values) => (values.length
    ? `${name}: ahora ${latest(values)} %, media ${average(values)} %, máxima ${highest(values)} %`
    : `${name}: todavía sin datos`);
  return `Este equipo en los últimos 2 minutos. ${say('CPU', cpu)}. ${say('Memoria', memory)}.`;
}
