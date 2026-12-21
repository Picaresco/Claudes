// Textos pequeños que usan varias partes de la ventana, sin tocar la página.

// La hora, «09:05».
export const hhmm = (ms) => new Date(ms).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });

// «1 archivo», «3 archivos».
export const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
