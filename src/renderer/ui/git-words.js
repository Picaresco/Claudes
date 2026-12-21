// Lo que dice el panel «Git» (git-panel.js) en palabras: cómo está el proyecto, las etiquetas de cada commit
// y las fechas. Sin nada de la ventana, para poder probarlo (test/git-panel-textos.test.js).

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
