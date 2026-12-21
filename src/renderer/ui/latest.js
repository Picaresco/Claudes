// Cuando se pide lo mismo varias veces, que solo cuente la última: una respuesta que llega tarde no
// pisa a una más nueva.

// const ask = createLatest(); const newest = ask(); …esperar… ; if (newest()) pintar.
export function createLatest() {
  let last = 0;
  return () => {
    const mine = last += 1;
    return () => mine === last;
  };
}
