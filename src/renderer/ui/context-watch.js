// Lo último que se sabe de los elementos de «Contexto» (si están, qué son…), para el botón de la barra.
// Preguntan dos: el botón, que solo mira lo activo, y el panel, que lo mira todo y puede tardar más
// (cuenta lo que hay en las carpetas). Cada pregunta coge su turno: una respuesta antigua no pisa a
// otra más reciente.
// ask(elementos): lo que se sabe de cada uno (slow: no contesta) · changed(pestaña, si algo ha
// aparecido o desaparecido): se ha terminado de mirar.
export function createWatch({ ask, changed }) {
  const known = new WeakMap(); // elemento → { info (null: se ha mirado y no se sabe), turn }
  const looking = new Map(); // pestaña que se está mirando → si hay que repetirlo al acabar
  let turns = 0;

  const turn = () => { turns += 1; return turns; };
  const active = (tab) => (tab.context ? tab.context.items : []).filter((item) => item.enabled !== false);

  // Guarda lo que se ha contestado a la pregunta del turno `when`. De lo que no contesta, vale lo de
  // antes. moved: algo ha aparecido o desaparecido · old: de algo se sabe otra cosa más reciente.
  function learn(items, infos, when) {
    let moved = false;
    let old = false;
    items.forEach((item, i) => {
      const before = known.get(item) || { info: null, turn: 0 };
      const info = infos[i] && !infos[i].slow ? infos[i] : null;
      const differs = Boolean(info && before.info && info.exists !== before.info.exists);
      const late = before.turn > when;
      if (differs && late) old = true;
      if (differs && !late) moved = true;
      known.set(item, info && !late ? { info, turn: when } : before);
    });
    return { moved, old };
  }

  // Mira lo activo de una pestaña. Si ya se está mirando, se repite una vez al acabar: lo que se está
  // preguntando puede ser de antes del cambio.
  async function look(tab) {
    if (looking.has(tab)) { looking.set(tab, true); return; }
    try {
      do {
        const items = active(tab);
        if (!items.length) return;
        looking.set(tab, false);
        const when = turn();
        let infos = null;
        try { infos = await ask(items); } catch { /* se queda con lo que se sabía */ }
        changed(tab, learn(items, infos || [], when).moved);
      } while (looking.get(tab));
    } finally {
      looking.delete(tab);
    }
  }

  return {
    turn, learn, look,
    info: (item) => (known.get(item) || { info: null }).info,
    missing: (tab) => active(tab).some((item) => !known.has(item)), // hay algo activo sin mirar
  };
}
