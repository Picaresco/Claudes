// Tareas que tardan y se pueden cruzar, de una en una y en orden. Cada `id` (una pestaña) tiene su
// cola: las demás no esperan. Devuelve inOrder(id, tarea) → su resultado; inOrder.ids() son los que
// tienen algo en marcha.
function createOrder() {
  const queues = new Map(); // id → lo último pedido
  function inOrder(id, task) {
    const result = (queues.get(id) || Promise.resolve()).then(() => task());
    const done = result.catch(() => { /* el fallo es de quien lo ha pedido; la cola sigue */ });
    queues.set(id, done);
    done.then(() => { if (queues.get(id) === done) queues.delete(id); });
    return result;
  }
  inOrder.ids = () => [...queues.keys()];
  return inOrder;
}

module.exports = { createOrder };
