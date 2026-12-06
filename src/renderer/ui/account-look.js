// El aspecto de cada cuenta de Claude: su inicial y su color, iguales en la lista de cuentas
// (ui/accounts.js) y en «Claude» de la barra inferior (ui/limits.js). El color va por el sitio de la
// cuenta en la lista: la principal, la primera, con el de Claude. Todos claros, con la letra oscura.
const COLORS = ['#E08A68', '#8DBBFA', '#7FD4A0', '#D69BF2', '#F2B866', '#5FC8D6'];

export const avatarColor = (index) => COLORS[Math.max(0, index || 0) % COLORS.length];

const PLANS = { max_20x: 'Max 20x', max_5x: 'Max 5x', max: 'Max', ultra: 'Ultra', pro: 'Pro', team: 'Team', enterprise: 'Enterprise', free: 'Free' };
// El nombre que da Anthropic, si se sabe (planLabel); si no, el del nivel de límites de Claude Code.
export const planName = (acc) => (acc && (acc.planLabel || (acc.plan ? PLANS[acc.plan] || acc.plan.replace(/_/g, ' ') : null))) || null;
export const initialOf = (email) => {
  const first = typeof email === 'string' ? email.trim().charAt(0) : '';
  return first ? first.toLocaleUpperCase('es') : '?';
};

// El último límite conocido de una cuenta: el porcentaje del anillo, su ventana y una frase.
// when: cómo se dice una fecha («el lunes 7 a las 13:42», whenText de ui/limits.js).
export function usageOf(acc, when, now = Date.now()) {
  const u = usageNow(acc, when, now);
  // La misma cuenta que otra tarjeta: lo que importa es quitarla (el uso es el de la otra).
  if (acc.repeated) u.text = `Repetida: es la misma que ${acc.twin === 'principal' ? 'la cuenta principal' : 'otra tarjeta'}. Quítala con ×`;
  return u;
}

function usageNow(acc, when, now) {
  // Sin sesión: con correo, se cerró (caducó o se cerró fuera); sin él, nunca llegó a entrar ninguna.
  if (!acc.loggedIn && !acc.principal) return { pct: null, label: '', text: acc.email ? 'Sesión cerrada: vuelve a entrar con esta cuenta' : 'No llegó a entrar ninguna cuenta: inicia sesión o quítala con ×' };
  const limits = acc.limits;
  const w = limits && (limits.seven_day || limits.five_hour);
  if (!w) return { pct: null, label: '', text: 'Sin datos de uso todavía: llegan con la primera respuesta' };
  const label = limits.seven_day ? 'semana' : '5 h';
  if (now >= w.resetsAt) return { pct: 0, label, text: 'Renovada: tiene todo su límite' };
  const pct = Math.max(0, Math.min(100, Math.round(w.pct)));
  return { pct, label, text: `${pct >= 100 ? 'Agotada · se renueva' : 'Se renueva'} ${when(w.resetsAt)}` };
}
