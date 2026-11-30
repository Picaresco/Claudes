// Algo que puede no acabar nunca (p. ej. preguntar por un archivo a una carpeta de red): si tarda más
// de `ms`, falla con { timeout: true }. Lo que se había pedido sigue, pero ya no se espera.
function within(promise, ms) {
  let timer;
  const limit = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error('no contesta'), { timeout: true })), ms);
  });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

module.exports = { within };
