// ── Tareas programadas y temporizadores de una sesión: lo que cuenta Claude Code ──
// Para el reloj con número de cada pestaña (src/renderer/ui/cron-jobs.js lleva la cuenta). Visto el
// 2026-12-09 con Claude Code 2.1.339, en sesiones reales:
//   · CronCreate → tool_response { id, humanSchedule, recurring, nextFireAt (ms, con su desfase), maxAgeMs }.
//   · CronList → { jobs: [{ id, cron, prompt, recurring (falta si es de una vez), nextFireAt }] }.
//   · CronDelete → { id }.
//   · ScheduleWakeup → { scheduledFor (ms) }, sin número; con stop: true, { stopped: true }. Solo hay un
//     temporizador a la vez (otro lo sustituye) y por dentro es una tarea de una sola vez.
//   · Stop trae `session_crons`: [{ id, schedule, recurring, prompt }], todas las de la sesión (también
//     el temporizador), sin su próxima hora. Es la última clave del aviso, detrás de la respuesta.
// Las tareas son de la conversación: al retomarla (--resume), Claude Code las recupera con su número.

const MAX_JOBS = 50;
const TEXT = 300; // de cada orden, lo que cabe en la tarjeta

const text = (value) => (typeof value === 'string' ? value.trim().slice(0, TEXT) : '');
const when = (value) => (Number.isFinite(value) && value > 0 ? Math.round(value) : null);
const object = (value) => {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  if (typeof value !== 'string') return {};
  try { const parsed = JSON.parse(value); return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}; } catch { return {}; }
};

// Una tarea, con lo justo: { id, cron, prompt, recurring, nextAt } (null si no trae número).
function job(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id) return null;
  return {
    id: raw.id.slice(0, 80),
    cron: text(typeof raw.cron === 'string' ? raw.cron : raw.schedule).slice(0, 120),
    prompt: text(raw.prompt),
    recurring: raw.recurring === true,
    nextAt: when(raw.nextFireAt),
  };
}
const jobs = (list) => list.map(job).filter(Boolean).slice(0, MAX_JOBS);

// Lo que cambia con un aviso: null (nada), o
//   { op: 'add', job } · { op: 'remove', id } · { op: 'list', jobs } (la lista entera, con sus horas) ·
//   { op: 'wake', at, prompt, reason } · { op: 'wakeStop' } · { op: 'sync', jobs } (la lista entera, al pararse).
function cronChange(eventName, payload) {
  if (!payload || typeof payload !== 'object') return null;
  if (eventName === 'Stop') return Array.isArray(payload.session_crons) ? { op: 'sync', jobs: jobs(payload.session_crons) } : null;
  if (eventName !== 'PostToolUse') return null;
  const input = object(payload.tool_input);
  const out = object(payload.tool_response);
  switch (payload.tool_name) {
    case 'CronCreate': {
      const made = job({ ...out, cron: input.cron, prompt: input.prompt, recurring: typeof out.recurring === 'boolean' ? out.recurring : input.recurring !== false });
      return made ? { op: 'add', job: made } : null;
    }
    case 'CronDelete': {
      const id = typeof out.id === 'string' && out.id ? out.id : input.id;
      return typeof id === 'string' && id ? { op: 'remove', id: id.slice(0, 80) } : null;
    }
    case 'CronList':
      return Array.isArray(out.jobs) ? { op: 'list', jobs: jobs(out.jobs) } : null;
    case 'ScheduleWakeup': {
      if (input.stop === true || out.stopped === true) return { op: 'wakeStop' };
      const at = when(out.scheduledFor);
      return at ? { op: 'wake', at, prompt: text(input.prompt), reason: text(input.reason) } : null;
    }
    default:
      return null;
  }
}

// De un aviso de parada grande solo se guarda el principio, y `session_crons` va al final: se busca en
// la cola. Dentro de un texto, sus comillas irían escapadas (\"), así que la clave solo casa con la de
// verdad. → la lista, o undefined si no está entera en ese trozo.
function cronsInTail(tail, jsonField) {
  const at = tail.lastIndexOf('"session_crons":');
  if (at < 0) return undefined;
  const value = jsonField(tail.slice(at), 'session_crons');
  return Array.isArray(value) ? value : undefined;
}

module.exports = { cronChange, cronsInTail, MAX_JOBS };
