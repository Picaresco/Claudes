// CPU y memoria de todo el equipo, para la barra inferior: una toma cada 20 segundos, y se
// guardan las 6 últimas (2 minutos).
//
// - La CPU de cada toma es la media de sus 20 segundos: cuánto han estado ocupados todos los
//   núcleos desde la toma anterior. La memoria es la que está en uso en ese momento. Las dos las
//   da Node en menos de 1 ms, sin lanzar ningún programa.
// - Es tiempo ocupado. El Administrador de tareas cuenta además a qué velocidad va el
//   procesador, así que su porcentaje de CPU puede ser algo distinto.
// - Al volver de una suspensión (main.js llama a restart) se empieza de cero: las tomas que había
//   ya no son de los últimos 2 minutos. También si entre dos pasa mucho más tiempo del debido.
const os = require('os');

const EVERY = 20 * 1000;
const SAMPLES = 6;
const TOO_LONG = 3 * EVERY;

const percent = (part, whole) => Math.round(Math.max(0, Math.min(100, (100 * part) / whole)) * 10) / 10;

class SystemUsage {
  // system y now: para las pruebas.
  constructor({ send, system = os, now = Date.now }) {
    this.send = send;
    this.system = system;
    this.now = now;
    this.timer = null;
    this.reset();
  }

  reset() {
    this.cpu = []; // en %, de la más antigua a la última
    this.memory = [];
    this.at = this.now(); // cuándo fue la última toma
    this.last = this.read(); // para saber lo que ha trabajado la CPU desde entonces
  }

  start() {
    this.reset();
    this.timer = setInterval(() => this.sample(), EVERY);
  }

  stop() {
    clearInterval(this.timer);
  }

  restart() {
    this.stop();
    this.start();
    this.send('system:update', this.snapshot());
  }

  // Lo que lleva la CPU desde que se encendió el equipo: el tiempo parada y el total. El de
  // interrupciones (irq) no se suma: en Windows ya está dentro del de sistema (sys). Devuelve null
  // si no se sabe nada de los núcleos.
  read() {
    let idle = 0;
    let total = 0;
    for (const { times } of this.system.cpus()) {
      idle += times.idle;
      total += times.user + times.nice + times.sys + times.idle;
    }
    return total > 0 ? { idle, total } : null;
  }

  sample() {
    const gap = this.now() - this.at;
    if (gap < 0 || gap > TOO_LONG) this.reset();
    else {
      const before = this.last;
      this.at = this.now();
      this.last = this.read();
      const memory = this.system.totalmem();
      this.memory = [...this.memory, percent(memory - this.system.freemem(), memory)].slice(-SAMPLES);
      // Sin saber nada de los núcleos, mejor sin datos que con unos antiguos. La primera lectura
      // que vuelva solo sirve para comparar la siguiente con ella.
      if (!this.last) this.cpu = [];
      else if (before && this.last.total > before.total) {
        const total = this.last.total - before.total;
        this.cpu = [...this.cpu, percent(total - (this.last.idle - before.idle), total)].slice(-SAMPLES);
      }
    }
    this.send('system:update', this.snapshot());
  }

  snapshot() {
    return { cpu: this.cpu, memory: this.memory };
  }
}

module.exports = { SystemUsage, EVERY, SAMPLES };
