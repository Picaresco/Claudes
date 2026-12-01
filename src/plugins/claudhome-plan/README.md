# El plan, sin la lista en la conversación

Extensión de Claude Code (un módulo de hooks) que ClaudHome carga con `--plugin-dir` en las
sesiones en las que le pide a Claude que lleve su lista de tareas. El plan ya se ve en el panel
«Actividad», así que en la conversación solo ocupa sitio.

## Por qué hace falta

Cada vez que Claude usa TaskCreate o TaskUpdate, Claude Code despliega su lista. Ctrl+T la pliega,
pero se vuelve a abrir con el siguiente cambio, y no hay ningún ajuste que lo evite (2.1.333).

## Cómo funciona

- Cuando la llamada ya está permitida y va a ejecutarse (`tool.run`), la hace la extensión con
  `$.tool.call`. Es la misma herramienta: Claude Code guarda la tarea, con su número de siempre, y
  todo lo demás sigue igual (retomar, resumir la conversación, TaskList, los recordatorios y el
  texto de la línea de trabajo). Lo único que no llega es la orden de desplegar la lista.
- Se usa `tool.run` y no `tool.call` porque las reglas que prohíben herramientas no se aplican a lo
  que llama una extensión: así la llamada de Claude ya ha pasado sus permisos.
- Al empezar una conversación, y 5 segundos después de terminar todas las tareas, Claude Code pliega
  la lista él solo. Con Ctrl+T se puede abrir, y se queda abierta hasta entonces.
- Las tareas de los agentes no se tocan.

## Si algo falla

- Si la extensión no se puede cargar, todo sigue como sin ella, con la lista desplegada.
- Una vez hecha la llamada, nunca se repite: la tarea saldría dos veces. Si no se sabe si se ha
  guardado, a Claude se le dice que lo compruebe, y la extensión deja de intervenir en esa sesión.

## Qué tener en cuenta

- Los hooks de la sesión (PreToolUse y PostToolUse) saltan dos veces: por la llamada de la extensión
  (su `tool_use_id` empieza por `toolu_plugin_`) y por la de Claude. En «Actividad» solo se cuenta la
  de Claude; el plan mira las dos, porque la primera ya demuestra que la tarea está guardada
  (`relayed`, en src/main/hooks.js). Los hooks propios del usuario también saltan dos veces.
- Una conversación con tareas a medias se retoma con la lista abierta si así quedó la última vez.
- Claude Code vigila la carpeta de la extensión y escribe en ella `tsconfig.json` y
  `.claude-plugin/types/`. Es la copia que ClaudHome hace en su carpeta de datos, no esta.
- Las extensiones son una función nueva de Claude Code y pueden cambiar. Probada con la 2.1.331 y la
  2.1.333. Para revisarla: `claude plugin validate src/plugins/claudhome-plan`. Las pruebas están en
  test/extension-plan.test.js.
