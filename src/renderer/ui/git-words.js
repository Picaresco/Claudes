// Lo que dice el panel «Git» (git-panel.js) en palabras: cómo está el proyecto, las etiquetas de cada commit,
// las tarjetas de las ramas, su sitio en la principal y las fechas. Sin nada de la ventana, para poder probarlo (test/git-panel-textos.test.js).

// «hace 5 min», «hace 3 h», «ayer», «13 dic» o «13 dic 2025».
export function when(at, now = Date.now()) {
  if (!at) return '';
  const mins = Math.floor((now - at) / 60000);
  if (mins < 1) return 'ahora';
  if (mins < 60) return `hace ${mins} min`;
  if (mins < 24 * 60 && new Date(at).getDate() === new Date(now).getDate()) return `hace ${Math.floor(mins / 60)} h`;
  const day = new Date(at);
  const yesterday = new Date(now - 86400000);
  if (day.toDateString() === yesterday.toDateString()) return 'ayer';
  const text = day.toLocaleDateString('es-ES', { day: 'numeric', month: 'short' }).replace('.', '');
  return day.getFullYear() === new Date(now).getFullYear() ? text : `${text} ${day.getFullYear()}`;
}

// Las etiquetas de un commit, en palabras: la rama en la que estás, las demás ramas (con «también en origin»
// si su copia del servidor está en el mismo commit), las del servidor sin copia aquí y las versiones. El
// servidor puede ser GitHub u otro: se dice su nombre en git (origin…), sin suponerlo (lo vio Codex).
export function labels(commit, { branch = '', main = '' } = {}) {
  const refs = commit.refs || [];
  const remotes = new Set(refs.filter((r) => r.kind === 'remote').map((r) => r.name));
  const out = [];
  const used = new Set();
  for (const r of refs.filter((x) => x.kind === 'branch')) {
    const twin = [...remotes].find((n) => n.replace(/^[^/]+\//, '') === r.name);
    if (twin) used.add(twin);
    out.push({ kind: r.name === branch ? 'here' : r.name === main ? 'main' : 'branch', text: `${r.name}${r.name === branch ? ' · estás aquí' : ''}${twin ? ` · también en ${twin.split('/')[0]}` : ''}` });
  }
  for (const n of remotes) if (!used.has(n)) out.push({ kind: 'remote', text: `${n} (remota)` });
  for (const r of refs.filter((x) => x.kind === 'tag')) out.push({ kind: 'tag', text: r.name });
  if (!branch && refs.some((r) => r.kind === 'head')) out.unshift({ kind: 'here', text: 'estás aquí (sin rama)' });
  return out;
}

// La rama en la que estás, si aún no tiene ningún commit suyo (start de git-history.js): qué se dice de ella.
export function startText({ main = '', vsMain = null }) {
  return vsMain && vsMain.behind ? `Todo lo suyo ya está en ${main}` : `Rama nueva: aún sin commits, igual que ${main}`;
}

// Lo de arriba: cómo está el proyecto, en frases cortas. → [{ kind, text, title }]
export function chips(d) {
  const out = [];
  if (d.branch) out.push({ kind: 'here', text: `Estás en ${d.branch}` });
  else if (d.detached) out.push({ kind: 'warn', text: 'No estás en ninguna rama', title: 'Estás mirando un commit suelto: lo que guardes aquí no irá a ninguna rama.' });
  if (d.vsMain && d.main) out.push({ kind: 'info', text: `${d.vsMain.ahead} por delante de ${d.main} · ${d.vsMain.behind} por detrás`, title: `Por delante: commits de esta rama que ${d.main} no tiene (lo que entraría al unirla). Por detrás: los de ${d.main} que a esta rama le faltan.` });
  if (d.pending === null || d.pending === undefined) out.push({ kind: 'dim', text: 'Cambios pendientes: no se miran', title: d.pendingWhy === 'programs' ? 'El proyecto trae sus propios programas para git, y mirar sus cambios los pondría en marcha.' : 'No se han podido mirar.' });
  else if (d.pending > 0) out.push({ kind: 'warn', text: `${d.pending} ${d.pending === 1 ? 'archivo' : 'archivos'} con cambios pendientes`, title: 'Cambiados desde el último commit (pueden estar guardados en el disco, pero aún no en git).' });
  else out.push({ kind: 'ok', text: 'Sin cambios pendientes' });
  const mine = (d.branches || []).find((b) => b.current);
  // Solo lo que git sabe: con qué rama de un servidor (GitHub u otro) está enlazada y cómo va frente a ella.
  const sync = 'Según la última vez que se sincronizó con el servidor (ClaudHome no descarga nada para mirarlo).';
  if (mine && !mine.upstream) out.push({ kind: 'dim', text: 'Sin rama remota enlazada', title: 'No está enlazada con ninguna rama de un servidor (GitHub u otro). Puede que esté subida sin enlazar.' });
  else if (mine && mine.gone) out.push({ kind: 'warn', text: `Su rama remota (${mine.upstream}) ya no existe`, title: sync });
  else if (mine && (mine.ahead || mine.behind)) out.push({ kind: 'warn', text: [mine.ahead ? `${mine.ahead} por subir a ${mine.upstream}` : '', mine.behind ? `${mine.behind} por traer de ${mine.upstream}` : ''].filter(Boolean).join(' · '), title: sync });
  else if (mine) out.push({ kind: 'ok', text: `Al día con ${mine.upstream}`, title: sync });
  if (d.version) out.push({ kind: 'info', text: `Última versión con etiqueta: ${d.version}` });
  return out;
}

// ── Las ramas ──
const STILL = 30 * 86400000; // sin cambios desde hace más de esto: «parada»

// La tarjeta de una rama (lo que da git:branches), en palabras. state: 'main', 'open' (trae algo que la principal
// no tiene, o es la tuya), 'merged' (todo lo suyo está ya en la principal) o 'unknown' (no se ha podido comparar).
export function branchCard(b, main, now = Date.now()) {
  const tags = [];
  if (b.current) tags.push({ kind: 'here', text: 'estás aquí' });
  if (!b.local) tags.push({ kind: 'remote', text: `solo en ${b.name.split('/')[0]}` });
  const age = when(b.at, now);
  if (b.main) return { state: 'main', tags, about: 'La principal: donde acaba todo lo que se da por bueno.', full: '', facts: b.subject ? `Lo último, ${age}: ${b.subject}` : age, hint: 'Pulsa para ir a su último commit.' };
  if (b.ahead === null || !main) return { state: 'unknown', tags, about: b.subject, full: '', facts: age, hint: 'Pulsa para ir a su último commit.' };
  const missing = b.behind ? `le ${b.behind === 1 ? 'falta' : 'faltan'} ${b.behind} de ${main}` : '';
  const facts = (...parts) => parts.filter(Boolean).join(' · ');
  if (!b.ahead) {
    if (!b.behind) return { state: 'open', tags, about: `Aún no trae nada: está igual que ${main}.`, full: '', facts: age, hint: `Pulsa para ver dónde está en ${main}.` };
    return { state: b.current ? 'open' : 'merged', tags, about: `Todo lo suyo ya está en ${main}.`, full: '', facts: facts(missing, age), hint: `Pulsa para ver dónde se unió a ${main}.` };
  }
  if (!b.current && b.at && now - b.at > STILL) tags.push({ kind: 'still', text: 'parada' });
  const own = b.own.length ? b.own : [b.subject];
  return {
    state: 'open', tags,
    about: `Trae: ${own[0]}${b.ahead > 1 ? ` y ${b.ahead - 1} ${b.ahead === 2 ? 'commit' : 'commits'} más` : ''}`,
    full: own.map((s) => `· ${s}`).join('\n') + (b.ahead > own.length ? '\n· …' : ''),
    facts: facts(`${b.ahead} ${b.ahead === 1 ? 'commit' : 'commits'} por unir`, missing, b.gone ? 'su copia en el servidor ya no está' : '', age),
    hint: `Pulsa para ver dónde se separa de ${main}.`,
  };
}

// Dónde entró en la principal una rama ya unida: el primer commit de la principal (los lleva marcados con main)
// que la tiene dentro. '' si su punta no está entre los commits leídos.
export function joinPoint(commits, tip) {
  const byHash = new Map(commits.map((c) => [c.hash, c]));
  if (!byHash.has(tip)) return '';
  if (byHash.get(tip).main) return tip;
  const inside = new Set([tip]);
  // De lo más viejo a lo más nuevo: los padres van siempre debajo de sus hijos (--topo-order).
  for (let i = commits.length - 1; i >= 0; i -= 1) {
    const c = commits[i];
    if (!c.parents.some((p) => inside.has(p))) continue;
    if (c.main) return c.hash;
    inside.add(c.hash);
  }
  return '';
}

// Los commits propios de una rama entre los leídos: los que se alcanzan desde su punta y no desde `stop` (la punta
// de la principal o, si ya se unió, lo que había en la principal justo antes).
export function ownCommits(commits, tip, stop) {
  const byHash = new Map(commits.map((c) => [c.hash, c]));
  const reach = (from) => {
    const seen = new Set();
    const pending = [from];
    while (pending.length) { const h = pending.pop(); if (!byHash.has(h) || seen.has(h)) continue; seen.add(h); pending.push(...byHash.get(h).parents); }
    return seen;
  };
  const out = stop ? reach(stop) : new Set();
  return new Set([...reach(tip)].filter((h) => !out.has(h)));
}

// A dónde lleva la tarjeta de una rama, con lo leído hasta ahora: { target, own, text }. target es '' si su sitio
// no está entre los commits leídos (hay que cargar más).
export function branchPlace(b, commits, mainTip) {
  const has = (h) => commits.some((c) => c.hash === h);
  if (!has(b.hash)) return { target: '', own: new Set(), text: '' };
  if (b.main || b.ahead === null) return { target: b.hash, own: new Set(), text: '' };
  if (b.ahead) return { target: has(b.base) ? b.base : '', own: ownCommits(commits, b.hash, mainTip), text: `aquí se separa ${b.name}` };
  const join = joinPoint(commits, b.hash);
  if (join === b.hash) return { target: join, own: new Set(), text: `${b.name} se quedó aquí` };
  const at = commits.find((c) => c.hash === join);
  return { target: join, own: at ? ownCommits(commits, b.hash, at.parents[0]) : new Set(), text: `aquí se unió ${b.name}` };
}
