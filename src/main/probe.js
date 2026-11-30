// Mira si hay unos archivos sin acaparar los hilos de la app. Preguntar a una carpeta de red que no
// contesta ocupa un hilo (hay 4) hasta que Windows se rinde, aunque ya no se espere la respuesta. Por
// eso a cada unidad se le pregunta de uno en uno, y a dos a la vez como mucho. La unidad del usuario
// va aparte: así, lo suyo se sabe aunque las demás no contesten.
const fs = require('fs');
const os = require('os');
const path = require('path');

const MAX_UNITS = 2;

// Z:\datos\a.pdf → z: · \\NAS\datos\a.pdf → \\nas
function unitOf(file) {
  const found = /^(?:[a-z]:|[\\/]{2}[^\\/]+)/i.exec(file);
  return (found ? found[0] : path.parse(file).root).replace(/\//g, '\\').toLowerCase();
}

// probe(archivo, hasta): como fs.promises.stat, pero si en el momento `hasta` no hay respuesta (o no
// le ha tocado el turno), o ya se sabe que no le va a tocar, falla con { timeout: true }.
function createProbe({ stat = (file) => fs.promises.stat(file), home = unitOf(os.homedir()) } = {}) {
  const busy = new Map(); // unidad con una pregunta sin responder → si ya no se espera la respuesta
  let queue = []; // las preguntas que esperan su turno

  const others = (test) => [...busy].filter(([unit, late]) => unit !== home && test(late)).length;
  const canAsk = (unit) => !busy.has(unit) && (unit === home || others(() => true) < MAX_UNITS);
  const hopeless = (unit) => busy.get(unit) === true || (unit !== home && others((late) => late) >= MAX_UNITS);

  function next() {
    for (const job of [...queue]) {
      if (hopeless(job.unit)) job.quit();
      else if (canAsk(job.unit)) job.start();
    }
  }

  return (file, until) => new Promise((resolve, reject) => {
    const job = { unit: unitOf(file) };
    let timer = null;
    let asked = false;
    const leave = () => { queue = queue.filter((other) => other !== job); };
    job.quit = () => {
      leave();
      clearTimeout(timer);
      reject(Object.assign(new Error('no contesta'), { timeout: true }));
    };
    job.start = () => {
      leave();
      asked = true;
      busy.set(job.unit, false);
      stat(file).then(resolve, reject).finally(() => {
        clearTimeout(timer);
        busy.delete(job.unit);
        next();
      });
    };
    timer = setTimeout(() => {
      if (asked) busy.set(job.unit, true);
      job.quit();
      next();
    }, Math.max(0, until - Date.now()));
    queue.push(job);
    next();
  });
}

module.exports = { createProbe, unitOf };
