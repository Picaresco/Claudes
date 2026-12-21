// Lo común de las animaciones: si el sistema pide menos movimiento y dónde está el centro de algo.

export const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// El centro de un elemento en la ventana, o null si no se ve.
export function center(node) {
  const r = node.getBoundingClientRect();
  return r.width ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
}
