// Panel «Actividad»: lo hecho en cada tarea y en cada paso, con datos. De cada tarea (turno), lo
// pedido, cuándo empezó y acabó, y los archivos cambiados con sus líneas, las pruebas, capturas e
// imágenes; de cada línea, sus archivos, cambios, pruebas y agentes (facts). Y el trabajo de los
// agentes, plegado en el paso que los lanzó. Lo usa el narrador (narrator.js), que guarda el
// estado de cada pestaña (st): aquí solo se lee y se cambia.
const path = require('path');
const { clip, shortName } = require('./narrator-steps');

// now(): la hora · remember(mapa, clave, valor, máx): guarda y olvida lo más viejo ·
// trim(st): recorta las líneas de una pestaña a las que se guardan.
function createFacts({ now, remember, trim }) {
  const runView = (run) => ({ id: run.id, name: run.name, count: run.count, fails: run.fails, sub: run.sub.slice(), startedAt: run.startedAt, endedAt: run.endedAt });
  // Los datos de una línea para la interfaz (los agentes, con lo que llevan hecho ahora).
  function factsView(st, f) {
    if (!f) return null;
    const out = {};
    if (f.files && f.files.length) out.files = f.files.slice();
    if (f.diffs && f.diffs.length) out.diffs = f.diffs.map((d) => ({ ...d }));
    if (f.tests) out.tests = { ...f.tests };
    const agents = (f.agents || []).map((id) => st.agentRuns.get(id)).filter(Boolean).map(runView);
    if (agents.length) out.agents = agents;
    return Object.keys(out).length ? out : null;
  }
  const taskView = (st, t) => ({
    id: t.id, request: t.request, startedAt: t.startedAt, endedAt: t.endedAt, state: t.state,
    files: [...t.files.values()].map((f) => ({ ...f })), tests: t.tests ? { ...t.tests } : null,
    captures: t.captures, images: t.images, agents: [...st.agentRuns.values()].filter((r) => r.turn === t.id).length,
  });

  // ── Lo hecho en cada tarea y en cada paso ──
  const findEntry = (st, stepId) => (stepId ? st.entries.find((e) => e.steps && e.steps.includes(stepId)) : null);
  // Junta los datos de una línea con otros (al juntar pasos o cuando Haiku los cuenta).
  function mergeFacts(target, f) {
    if (!f) return;
    const out = target.facts || (target.facts = {});
    if (f.files) out.files = [...new Set([...(out.files || []), ...f.files])].slice(0, 8);
    if (f.diffs) {
      const list = out.diffs || (out.diffs = []);
      for (const d of f.diffs) {
        const same = list.find((x) => x.name === d.name);
        if (same) { same.add += d.add; same.del += d.del; } else if (list.length < 8) list.push({ ...d });
      }
    }
    if (f.tests) out.tests = { ...f.tests };
    if (f.agents) out.agents = [...new Set([...(out.agents || []), ...f.agents])];
  }
  // Una tarea termina: bien («done», también otra vez si Codex encontró algo y siguió), parada
  // por el usuario o por un error. El reloj se queda donde estaba.
  function closeTurn(st, state) {
    const t = st.turnInfo.get(st.turn);
    if (!t || (t.state !== 'running' && state !== 'done')) return;
    t.state = state;
    t.endedAt = now();
  }
  // Un cambio ya hecho: sus líneas, a la tarea y a la línea de su paso.
  function addDiff(st, turnId, tool, file, diff, ctx) {
    const full = path.resolve(ctx.cwd || ctx.folder || '.', file);
    const t = st.turnInfo.get(turnId);
    if (t) {
      const key = full.toLowerCase();
      const f = t.files.get(key) || { name: shortName(full, ctx.folder, ctx.cwd), add: 0, del: 0 };
      f.add += diff.add;
      f.del += diff.del;
      remember(t.files, key, f, 200);
    }
    const entry = tool ? findEntry(st, tool.stepId) : null;
    if (entry) mergeFacts(entry, { diffs: [{ name: path.basename(full), add: diff.add, del: diff.del }] });
  }
  // Lo que ha cambiado una orden de la terminal (shell-changes.js, con SuperPowers): también es un
  // archivo cambiado de la tarea, con sus líneas si se saben. shell: lo cambió una orden, no la
  // herramienta de edición (si hizo las dos cosas, constan sus ediciones y no lleva la marca).
  function addShell(st, turnId, file, diff, folder) {
    const t = st.turnInfo.get(turnId);
    if (!t || typeof file !== 'string' || !file || !folder) return;
    const full = path.resolve(folder, file);
    const key = full.toLowerCase();
    const count = (n) => (Number.isFinite(n) && n > 0 ? Math.round(n) : 0);
    const f = t.files.get(key) || { name: shortName(full, folder, folder), add: 0, del: 0, shell: true };
    f.add += count(diff && diff.add);
    f.del += count(diff && diff.del);
    remember(t.files, key, f, 200);
  }
  function addTests(st, turnId, tool, tests) {
    const t = st.turnInfo.get(turnId);
    if (t) t.tests = { pass: tests.pass, fail: tests.fail, at: now() };
    const entry = findEntry(st, tool.stepId);
    if (entry) mergeFacts(entry, { tests: { pass: tests.pass, fail: tests.fail } });
  }

  // ── Agentes: su trabajo, plegado en el paso que los lanzó ──
  // Una línea para el agente: la del paso que lo lanzó (aunque Haiku la haya contado con sus
  // palabras: hereda sus pasos) o, si no se sabe cuál fue, una propia.
  function attachRun(st, run) {
    let entry = run.stepId ? findEntry(st, run.stepId) : st.entries.find((e) => e.id === run.entryId);
    if (!entry) {
      st.seq += 1;
      entry = { id: `a${st.seq}-${now()}`, at: now(), kind: 'agent', text: `Agente «${run.name}»`, src: 'local', pending: false, steps: [], items: [], turn: run.turn };
      st.entries.push(entry);
      trim(st);
      run.stepId = null;
      run.entryId = entry.id;
    }
    mergeFacts(entry, { agents: [run.id] });
  }
  // El trabajo de un agente, empezado: se empareja con el paso que lo lanzó por su tipo y orden
  // (el más antiguo sin agente). Se crea con su primer paso: los agentes que no trabajan aquí
  // (los de algún plugin) no salen.
  function agentRun(st, agentId, name) {
    let run = st.agentRuns.get(agentId);
    if (run) return run;
    const type = String(name || '').toLowerCase();
    const launcher = st.launchers.find((l) => !l.claimed && now() - l.at < 30 * 60 * 1000 && (!l.type || l.type === type));
    if (launcher) launcher.claimed = true;
    run = {
      id: agentId, name: name || 'agente', turn: launcher ? launcher.turn : st.turn, stepId: launcher ? launcher.stepId : null, entryId: null,
      count: 0, fails: 0, sub: [], startedAt: (st.agentStarts && st.agentStarts.get(agentId)) || now(), endedAt: null,
    };
    remember(st.agentRuns, agentId, run, 30);
    return run;
  }
  function agentStep(st, run, text, failed = false) {
    if (failed) run.fails += 1; // un paso que ya contaba, que no ha salido
    else run.count += 1;
    run.sub = [...run.sub, clip(text, 90)].slice(-6);
    attachRun(st, run);
  }
  return { factsView, taskView, mergeFacts, closeTurn, addDiff, addShell, addTests, agentRun, agentStep };
}

module.exports = { createFacts };
