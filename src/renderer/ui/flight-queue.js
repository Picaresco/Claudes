// ── Qué vuela hacia Codex y cuándo ───────────────────────────────
// Cada cosa que una pestaña le pide a Codex hace un viaje de ida al empezar y uno de vuelta al
// acabar. Aquí solo se decide cuáles y cuándo; los dibuja codex-flight.js.
// Codex tarda minutos, y mientras tanto es normal estar mirando otra cosa: con la ventana tapada
// o minimizada, el vuelo no se vería. Se guarda y sale al volver a ella: la ida, si Codex sigue
// con ello; la vuelta, si acabó hace menos de un minuto.
// No vuela lo que la app le pide por su cuenta, en segundo plano (el mapa del Workflow o el visto
// bueno a una idea): eso solo lo enseña el indicador.

const RECENT = 60 * 1000;
const keyOf = (job) => `${job.kind}|${job.tabId}|${job.what}|${job.startedAt}`;

// ¿Lo ha pedido Claude con una herramienta? Solo las imágenes y las segundas opiniones: lo demás
// (las revisiones, las críticas de planes y lo de la propia app) lo pide ClaudHome.
export const isCall = (job) => !job.background && (job.kind === 'draw' || /^segunda opinión/.test(job.what));

// La línea de la terminal desde la que sale: la de la llamada a la herramienta, si la hay. Claude
// Code la resume con el nombre del servidor («Calling claudhome-codex…»), sin el de la herramienta.
export const callOf = (job) => (isCall(job) ? /claudhome-codex/ : null);

// visible(): ¿se ve la ventana? · go(trabajo) y back(trabajo): dibujan la ida y la vuelta.
export function createFlights({ visible, go, back, now = Date.now }) {
  let known = null; // los trabajos de la última vez: clave → trabajo
  const late = new Set(); // idas que esperan a que se vea la ventana
  let ended = []; // vueltas que esperan: { job, at }
  const recent = ({ at }) => now() - at < RECENT;

  // Con cada cambio del estado de Codex. Al arrancar no vuela lo que ya estaba en marcha.
  function update(jobs) {
    const current = new Map(jobs.filter((job) => job.tabId && !job.background).map((job) => [keyOf(job), job]));
    const before = known || current;
    known = current;
    for (const [key, job] of current) {
      if (before.has(key)) continue;
      if (visible()) go(job); else late.add(key);
    }
    for (const [key, job] of before) {
      if (current.has(key)) continue;
      late.delete(key);
      if (visible()) back(job); else ended = [...ended.filter(recent), { job, at: now() }];
    }
  }

  // La ventana se vuelve a ver.
  function shown() {
    if (!visible()) return;
    const waiting = [...late];
    const answers = ended.filter(recent);
    late.clear();
    ended = [];
    for (const key of waiting) go(known.get(key));
    for (const { job } of answers) back(job);
  }

  return { update, shown };
}
