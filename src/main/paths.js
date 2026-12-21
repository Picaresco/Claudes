// Comparar rutas de carpetas y archivos (Windows no distingue mayúsculas).
const path = require('path');

// La clave con la que se apunta algo de una carpeta: su ruta entera, en minúsculas.
const folderKey = (folder) => path.resolve(folder).toLowerCase();

// ¿Son la misma ruta? Tal como vienen: sin resolverlas ni seguir enlaces.
const samePath = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);

module.exports = { folderKey, samePath };
