// Conversación por voz: el procesador de audio (AudioWorklet) que pasa a la ventana el sonido del
// micrófono tal cual, a la frecuencia de su AudioContext (16 kHz), en tramos de 20 ms. Lo carga
// ui/voice-call.js con audioWorklet.addModule; no es un módulo de la interfaz.
/* global AudioWorkletProcessor, registerProcessor */
const FRAME = 320;

class VoicePcm extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Float32Array(FRAME);
    this.at = 0;
  }

  process(inputs) {
    const input = inputs[0] && inputs[0][0];
    if (input) {
      for (let i = 0; i < input.length; i += 1) {
        this.buf[this.at] = input[i];
        this.at += 1;
        if (this.at === FRAME) { this.port.postMessage(this.buf.slice(0)); this.at = 0; }
      }
    }
    return true;
  }
}

registerProcessor('voice-pcm', VoicePcm);
