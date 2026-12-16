// Piezas de mentira para las pruebas de comportamiento: cada pieza es un objeto cuyos métodos apuntan la
// llamada (con una copia de sus datos) y devuelven lo que diga `answers` ('pieza.método' → valor o
// función). Las propiedades que no son métodos se dan aparte en `props` ('pieza.propiedad' → valor): así
// una propiedad sin dar no parece verdadera por error. Ninguna es una promesa (`then` no existe).
//
//   const f = fakes(['review', 'ptys'], { 'ptys.claim': true }, { 'review.enabled': false });
//   f.parts.ptys.claim('conv', 't1');   f.of('ptys.claim') → [['conv', 't1']]
const copy = (value) => {
  if (!value || typeof value !== 'object') return value;
  try { return structuredClone(value); } catch { return value; } // con funciones dentro, tal cual
};

function fakes(names, answers = {}, props = {}) {
  const calls = [];
  const part = (name) => new Proxy({}, {
    get: (_, key) => {
      if (typeof key !== 'string' || key === 'then') return undefined;
      const full = `${name}.${key}`;
      if (full in props) return props[full];
      return (...args) => {
        calls.push({ key: full, args: args.map(copy) });
        const answer = answers[full];
        return typeof answer === 'function' ? answer(...args) : answer;
      };
    },
    set: (_, key, value) => { props[`${name}.${String(key)}`] = value; return true; },
  });
  const parts = Object.fromEntries(names.map((name) => [name, part(name)]));
  // Las llamadas a ese método, con sus datos; order(): todas las llamadas, por orden.
  const of = (key) => calls.filter((c) => c.key === key).map((c) => c.args);
  const order = (prefixes = null) => calls.map((c) => c.key).filter((key) => !prefixes || prefixes.some((p) => key.startsWith(p)));
  return { calls, parts, of, order, props };
}

module.exports = { fakes, copy };
