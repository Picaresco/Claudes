# Cambios

Lo que trae cada versión de ClaudHome (antes, Claudes). Al pulsar «Actualizar»,
la app muestra las secciones de las versiones posteriores a la instalada. Cada
sección empieza con `## X.Y.Z — AAAA-MM-DD` y lleva un punto (`- `) por cambio.

## 0.63.0 — 2027-01-02
- Ahora puedes tener hasta 10 proyectos abiertos a la vez (antes, 6).
- Las pestañas se ajustan mejor al sitio que hay: con muchas abiertas se leen más letras de cada nombre y, en una ventana muy pequeña, quedan en su icono con su color. El nombre entero sale al pasar el ratón.

## 0.62.2 — 2026-12-30
- En las opciones de cada pestaña, «Cerrar pestaña» es ahora un botón rojo con relieve, más fácil de ver.
- Los dibujos que Claude pide a Codex los hace el Codex que ClaudHome ya tiene abierto, varios a la vez y con menos fallos. Si no puede, se hacen como antes.

## 0.62.1 — 2026-12-29
- En el panel «Git», la línea azul de la rama principal llega hasta arriba, al lado de las demás ramas. Va a trazos mientras no tiene nada nuevo.
- Los nombres de las ramas ya no se quedan en «m…» cuando el texto del commit es largo.

## 0.62.0 — 2026-12-28
- En el panel «Git», cada rama va en su propia columna y con su color desde el principio, aunque aún no esté unida. Antes iba en la misma línea que la principal y no se notaba hasta unirla.
- La primera columna es solo de la rama principal, y la línea de cada rama llega hasta el punto exacto del que sale.
- Si acabas de crear una rama y aún no tiene commits, sale arriba en su propia fila, con «estás aquí».

## 0.61.2 — 2026-12-27
- Cuando Claude pide varias cosas a Codex en el mismo mensaje (cuatro dibujos, por ejemplo), salen todas a la vez. Antes se quedaban en cola y se hacían de una en una.
- En modo planificación, Claude te sigue preguntando antes de pedir un dibujo, porque la imagen se guarda en la carpeta del proyecto.

## 0.61.1 — 2026-12-25
- En la rueda de opciones, la explicación de «Depuración» dice bien dónde ver los registros: en su carpeta, y no con el botón derecho sobre una pestaña.

## 0.61.0 — 2026-12-25
- Cada pestaña tiene un botón «⋯» que abre sus opciones: el modelo, el color, el nombre, cerrarla… Está siempre a la vista en la elegida y, en las demás, al pasar el ratón. El botón derecho sigue haciendo lo mismo.
- La primera vez, una ayuda señala ese botón y cuenta para qué sirve. Al pulsar «Entendido» o abrir las opciones, no vuelve a salir.
- Con muchas pestañas abiertas, la elegida queda algo más ancha para que se lea parte de su nombre.

## 0.60.0 — 2026-12-25
- La tarjeta que sale con el botón derecho sobre una pestaña cabe entera en la ventana, sin barra de desplazamiento: ahora va en dos columnas.
- Con la ventana pequeña, esa tarjeta se reparte sola en pestañas: Acciones, Modelo, Autocompactar y SuperPowers.
- Las explicaciones largas de la tarjeta están en un botón «i», y «Aplicar» queda siempre a la vista.
- Si cambias el tamaño de la ventana con la tarjeta abierta, se recoloca y conserva lo que habías elegido.
- En Workflow, si cierras el mapa justo cuando le toca el turno, ya no se dibuja ni gasta de tu plan.

## 0.59.0 — 2026-12-22
- El panel «Git» tiene en el lateral una tarjeta por rama activa: qué trae, cuántos commits lleva por unir, cuántos le faltan de la principal y si está parada.
- Al pulsar una rama, la lista va al punto de la principal donde se separa y resalta sus commits. Las que ya están unidas quedan plegadas debajo y llevan a donde se unieron.
- Con la ventana estrecha, el panel «Git» vuelve a enseñar la lista de commits y la X se queda en su esquina.
- Los avisos ya no tapan las últimas opciones de la rueda, y sus filas dejan de tocarse cuando no caben todas.
- En modo día se leen mejor los textos de Codex de la barra inferior, y la terminal extra ya no enseña un recuadro de otro color.
- La explicación de arriba en Workflow se lee en dos líneas en vez de cortarse.

## 0.58.2 — 2026-12-22
- En el panel «Contexto», al cambiar algo con «Ver lo que recibe Claude» a la vista, el texto se prepara una sola vez en lugar de dos, y siempre ves lo último aunque una carpeta tarde en contestar.
- Por dentro, el código queda más limpio: fuera los restos de Optimiza, estilos que ya no se usaban y piezas repetidas.

## 0.58.1 — 2026-12-22
- Opus 5.6 y Sonnet 5.6 sustituyen a Opus 5.5 y Sonnet 5.5 al elegir el modelo de una pestaña. Las pestañas que tenían «Opus» o «Sonnet» pasan solas al nuevo; para verlos hace falta Claude Code 2.1.354 o posterior, que se actualiza solo.

## 0.58.0 — 2026-12-21
- Nuevo botón «Git», al lado de Workflow: enseña de un vistazo la historia del proyecto, con la lista de commits y, a la izquierda, el árbol de ramas, la principal en azul y cada rama de su color.
- Arriba ves en qué rama estás, cuántos commits lleva frente a la principal, cuántos archivos tienen cambios pendientes, cómo va frente a su rama remota y la última versión con etiqueta.
- Al elegir un commit ves lo que dice y los archivos que cambió, con lo añadido y lo quitado. Puedes ver todas las ramas, solo la principal o solo la tuya, buscar por texto, nombre o hash y cargar commits anteriores.
- El panel solo enseña: para unir ramas, subir a GitHub o crear una pull request, pídeselo a Claude.
- La conversación por voz que llegó en la 0.57.0 era solo una prueba y se quita del todo.

## 0.56.3 — 2026-12-20
- «Optimiza» desaparece: ya no pide permiso ni prepara mejoras en segundo plano, así que tampoco gasta de tu plan. En 17 días no llegó a ofrecer ninguna, porque necesitaba que el proyecto tuviera pruebas que pasaran en una copia aparte.
- Si aplicaste una mejora de Optimiza, Opciones › «Deshacer la última mejora» sigue ahí para deshacerla. Los commits «Estado antes de optimizar» se quedan como están.
- ClaudHome borra las copias de proyectos que dejó Optimiza, sin frenar la app mientras lo hace: recuperas ese espacio en el disco.
- La pasada final de SuperPowers propone primero mejoras del código que se ha tocado (algo repetido, una función demasiado larga, algo lento) o una prueba que falte.
- Por dentro, el código está más ordenado y se comprueba mejor antes de publicar, para que se cuelen menos fallos.

## 0.56.2 — 2026-12-17
- Las cuentas de Claude añadidas vuelven a seguir tus instrucciones generales (el CLAUDE.md de tu cuenta principal y sus reglas). Desde Claude Code 2.1.347 las ignoraban sin avisar. Si una cuenta tiene sus propias instrucciones, no se tocan.
- Más seguro: la app usa Electron 45.8.1, con los arreglos de seguridad de Chromium y Node.js de las últimas semanas.
- El token de OpenRouter se guarda con la forma de cifrar nueva de Electron (la anterior va a desaparecer). El que ya tenías se sigue leyendo; si Windows cambia su clave, se vuelve a cifrar solo, y un token que quitas ya no puede volver aunque lo quites mientras se guarda.

## 0.56.1 — 2026-12-16
- «Agentes de seguridad» en la rueda de opciones (sección Codex): enciende o apaga el escudo (DeepSeek y GLM). Viene apagado. Al encenderlo por primera vez pide tu token de OpenRouter, con los pasos para crearlo; si ya lo tenías en .openrouter\clave.env, ofrece usarlo y borrar esa copia sin cifrar. Apagado, no se envía nada a OpenRouter.
- El token se guarda cifrado con el sistema de Windows, nunca en claro ni en el registro, y no se vuelve a enseñar. Antes estaba en un archivo de texto que cualquier programa podía leer.
- Más seguro: Codex ya no recibe la clave de OpenRouter ni otras credenciales que tengas en el entorno (de GitHub, AWS, npm…). Lo encontró la revisión de seguridad que hicieron Codex, DeepSeek y GLM sobre el propio ClaudHome.
- Si apagas el escudo a mitad de una consulta, se corta al momento y la respuesta de Codex sigue llegando. En las preguntas que borran algo, Intro elige la opción que no borra.
- Arreglados los cuatro fallos que encontró la revisión de seguridad de ClaudHome: un byte nulo en un archivo ya no le esconde una clave al aviso de claves (antes ese archivo se daba por binario y no se miraba); a Codex ya no se le pueden señalar archivos de fuera del proyecto; lo que contestan DeepSeek y GLM le llega a Claude marcado como datos, para que no pueda darle órdenes, y lo que se les envía va separado de las instrucciones; y lo que sale hacia OpenRouter se mira con todos los patrones (también un «password: x» en una nota).
- El README ya no promete que los proveedores «no guardan» los datos: se les pide y se comprometen, pero ClaudHome no puede comprobarlo.

## 0.56.0 — 2026-12-16
- El escudo: cuando Codex no hace lo que se le pide en temas de seguridad, ClaudHome ya no lo da por bueno. Desde el modelo nuevo de Codex (GPT-6.3 Astra), a veces el filtro de OpenAI bloquea la petición o el modelo se niega con buenas palabras, y en la revisión del código callaba los fallos de seguridad sin avisar. Ahora ClaudHome lo reconoce y se lo dice a Claude, y una revisión así ya no cuenta como «sin problemas».
- Lo de seguridad (la revisión del código al terminar y la segunda opinión de seguridad) va con GPT-6.2 Astra mientras Codex lo ofrezca: en las pruebas encontró todos los fallos que 6.3 callaba. Tarda unos 20 segundos más.
- Con una clave de OpenRouter, la seguridad se delega además en DeepSeek y GLM: en cada segunda opinión de seguridad y cuando Codex no hace el trabajo. Mientras lo hacen, junto al logo de Codex arde un escudo con llamas, y al pasar el ratón dice por qué. Solo reciben la pregunta y los archivos del proyecto que señale Claude, o los cambios del código, sin nada que parezca una clave y por proveedores que no guardan los datos; queda en el «Log». Cuesta menos de un céntimo cada vez. Para activarlo, pon tu clave en el archivo .openrouter\clave.env de tu carpeta personal (lo explica el README).

## 0.55.3 — 2026-12-14
- El aviso de claves ya no deja pasar un token que parece de verdad: un prefijo como «ghp_» seguido de 36 letras al azar se tomaba por una etiqueta de texto. Los nombres largos de verdad (como «paymentrequestupdateevent_handler») y lo que es claramente de relleno (el abecedario seguido, una letra repetida) siguen sin avisar.
- La ventanita de SuperPowers explica mejor lo que hace: la pasada final es para las tareas que cambian algo (más ligera en un cambio pequeño), las capturas solo si cambia algo que se ve, las pruebas nuevas solo para la lógica, y Codex revisa cuando Claude termina la pasada.
- En modo día, el botón «SuperPowers» encendido ya se lee: tenía la letra blanca sobre el fondo claro.
- Por dentro, lo que se decide cuando Claude va a terminar (pasada, pruebas, revisión) está en una pieza aparte y con sus propias pruebas. No cambia nada de lo que ves.

## 0.55.2 — 2026-12-14
- SuperPowers: Codex revisa el código cuando Claude ha terminado la pasada final, no a la vez. Así Claude ya no puede cambiar lo que ClaudHome acaba de comprobar antes de enviarlo a OpenAI (que no lleve claves ni contraseñas) mientras Codex lo lee. Cada tarea tarda un poco más (lo que tarde Codex). Si Codex encuentra algo y Claude corrige el código, revisa otra vez al terminar, como antes: dos veces como mucho.
- Si antes de revisar se le pide a Claude que no deje escrita una clave, la pestaña ya no se da por terminada mientras la quita, y eso no cuenta como una de las dos revisiones.
- Con eso, la pestaña ya no se da por terminada (ni se reinicia para aplicar un cambio pendiente, como encender o apagar SuperPowers) mientras Claude sigue con la pasada, y la tarjeta de la pasada ya no se queda en «Codex revisa».
- Si apagas «Actividad» justo al acabar una tarea, a Haiku ya no le llega su respuesta para contrastarla.
- Un archivo que Claude escribe fuera del proyecto (una vista previa en su carpeta temporal) ya no pide la pasada final ni capturas. Y si una orden cambia más de 50 archivos, todos cuentan para la revisión y las pruebas, no solo los 50 primeros.

## 0.55.1 — 2026-12-13
- Al pulsar «En segundo plano», cada acción dice qué hace en una frase sencilla (por ejemplo, «Pasa las pruebas del proyecto cada vez que cambia un archivo»), en vez de la orden técnica, que queda al pasar el ratón. ClaudHome le pide a Claude que, en las órdenes que puedan tardar, escriba esa frase en español y en 30 palabras como mucho. Vale para las pestañas que se abran o se vuelvan a abrir.

## 0.55.0 — 2026-12-13
- Modo día: el botón del sol y la luna, en la barra de arriba junto a la rueda de opciones, pasa la app a fondo blanco con letra oscura, para cuando hay mucha luz y no se lee bien. Al pulsarlo otra vez vuelve el modo noche de siempre. Cambia todo al momento (también las terminales) y se recuerda al volver a abrir ClaudHome.
- En modo día, las pestañas que se abren o se vuelven a abrir ponen a Claude Code con sus colores claros, sin tocar tu configuración. Las que ya estaban abiertas mantienen los suyos hasta que se vuelven a abrir; mientras tanto su texto gris se oscurece lo justo para leerse sobre blanco.

## 0.54.3 — 2026-12-12
- Con la vista dividida, el chip pequeño de «En segundo plano» de cada lado también abre al pulsarlo la lista de lo que sigue en esa pestaña, cada acción con sus minutos, aunque ese lado no sea el activo. Antes solo se veía al pasar el ratón.
- Con la vista dividida y un lado estrecho, lo que no cabe en su cabecera (el estado de la sesión, por ejemplo) ya no se mete en la cabecera del otro lado.

## 0.54.2 — 2026-12-12
- El aviso «En segundo plano» de la cabecera es mucho más corto: dice cuántas acciones siguen trabajando y los minutos que lleva la más antigua, en vez de la orden entera. Al pulsarlo sale la lista de todas, cada una con sus minutos; se cierra al pulsar fuera, con Esc o pulsándolo otra vez. Con la ventana estrecha ya no se mete debajo de los botones de la derecha.

## 0.54.1 — 2026-12-12
- Cuando Codex mira un vídeo para Claude, ya no se pierde lo que sale un instante. Antes le llegaban 24 imágenes repartidas; ahora ClaudHome recorre el vídeo hasta 4 veces por segundo y le pasa cada imagen en la que cambia algo (hasta 120). Probado con un texto que salía 0,3 segundos en un vídeo de 90: Codex lo vio y dijo en qué segundo, en 12 segundos en total.

## 0.54.0 — 2026-12-12
- Codex contesta antes: ClaudHome deja un solo Codex abierto para todas las pestañas, con tu suscripción de ChatGPT como siempre, en vez de arrancar uno en cada consulta (eso eran 4-5 segundos cada vez). Las segundas opiniones, la crítica de planes, la revisión del código, el mapa «Workflow», las ideas y los límites de uso van por él. Queda aislado como antes y, si algo falla, se usa el camino de antes.
- Claude puede pedir a Codex lo que se oye y se ve en un audio o un vídeo de tu equipo: lo transcribe, lo describe o contesta a una pregunta sobre él. Por ejemplo: «¿qué se dice en esta nota de voz?» o «resúmeme este vídeo». ClaudHome prepara el archivo sin instalar nada y Codex lo escucha de verdad (unos 5 segundos en un archivo corto). Hace falta «Codex asesora» encendido; el archivo sale hacia OpenAI y queda en el «Log».

## 0.53.1 — 2026-12-12
- Las imágenes que Claude pide a Codex también usan razonamiento medio, como todo lo demás. Antes usaban el de la configuración de tu Codex.
- La actualización automática de Codex es más segura en dos casos raros: si tu npm tiene apagados los lanzadores (`bin-links=false`), ya no puede dejar Codex sin su `codex.cmd`; y si Windows no deja cortar una instalación que se alarga, ClaudHome espera a que termine antes de hacer nada más con Codex.

## 0.53.0 — 2026-12-12
- ClaudHome mantiene Codex al día. Hasta ahora preguntaba a Codex en cada arranque qué modelos ofrecía, pero no lo actualizaba, y un Codex antiguo no enseña los modelos nuevos: por eso no aparecía GPT-6.3-Astra. Ahora, al abrir y cada 6 horas, mira si hay una versión estable más nueva de Codex y la instala sola; después pasa al modelo nuevo y te lo dice con un aviso. Solo toca el Codex instalado con npm, nunca mientras está en uso (espera a que termine), y comprueba que arranca: si algo falla, vuelve a la versión que tenías, y si ClaudHome se cierra a media instalación, la repara al volver a abrirlo.
- Codex razona siempre con esfuerzo medio («medium») en todo lo que ClaudHome le pide: revisiones, crítica de planes, segundas opiniones, el mapa «Workflow» y las ideas. Antes iba de bajo a muy alto según el trabajo. Las consultas son más rápidas y gastan menos de tu plan de ChatGPT; las revisiones de seguridad y de cambios grandes razonan menos que antes. Claude ya no elige la «profundidad» de una segunda opinión.
- Al pasar el ratón por el indicador «Codex» se ve su versión, además de sus modelos.

## 0.52.5 — 2026-12-11
- Con una cuenta de Claude añadida, Claude Code ya no te pregunta («Do you want to make this edit to …?») cada vez que guarda una nota de la memoria del proyecto. Pasaba porque la memoria se comparte con la cuenta principal por una carpeta enlazada y Claude Code la tomaba por una carpeta ajena; ahora ClaudHome le dice cuál es la carpeta de verdad al abrir cada pestaña, y la memoria sigue siendo la misma con todas las cuentas. En modo planificación, con una cuenta añadida, Claude Code sigue preguntando al escribir el archivo del plan.

## 0.52.4 — 2026-12-11
- Un plan a medias ya no sale partido cuando, tras contestarle tú a algo, Claude apunta primero una tarea nueva y después sigue con los pasos que tenía: el plan vuelve entero, con lo ya terminado, y la tarea nueva queda al final. Pasa si el plan había quedado abierto de verdad: Claude acabó preguntándote algo, se le paró, dejó un paso «Trabajando» o le quedaban varios.
- Un último paso que se dejó para otro día sigue sin pegar su plan al siguiente. Si se retoma en otro encargo, pasa al plan de ahora, lo haga Claude antes o después de apuntar lo nuevo.
- Si el plan actual se queda sin pasos, lo «Pendiente de antes» se sigue viendo: el panel se queda con «nada en curso» y esa lista, también al volver a abrir ClaudHome.

## 0.52.3 — 2026-12-11
- Con la columna «Actividad» estrecha, la cuenta del plan ya no sale cortada («0 d…», «Terminado …»). Cuando no cabe, el botón «Ver detalle» se queda solo con su icono y, si aun así falta sitio, la cuenta sale sin la palabra «Terminado» (sigue en verde). Con sitio de sobra, todo se ve como antes.

## 0.52.2 — 2026-12-11
- El plan de la derecha ya no crece sin parar cuando un paso se queda sin hacer. Antes, si Claude dejaba un paso pendiente (por ejemplo, «para la versión siguiente»), todos los planes de después se sumaban al mismo: la numeración seguía subiendo y, al llegar a 60, los pasos nuevos ya ni aparecían. Ahora cada encargo tiene su propio plan, numerado desde 1. En una pestaña que ya tuviera el plan alargado, se arregla con el siguiente encargo.
- Lo que quedó sin terminar no se pierde: sale al pie del plan, en «Pendiente de antes», sin número y sin contar en «x de y» (con «A medias» si Claude lo dejó empezado). Si Claude lo retoma, vuelve al plan. «Ver detalle» también lo dice.
- Al cerrar y volver a abrir ClaudHome, el plan sale como estaba: ya no vuelven los pasos terminados de encargos anteriores.

## 0.52.1 — 2026-12-10
- Una conversación ya no se queda atascada «en segundo plano». Si en una sesión pulsabas la flecha izquierda con el cuadro de escribir vacío (o escribías `/background`), Claude Code se llevaba la conversación a su servicio de segundo plano. Después, al cambiar de cuenta, al dormirse la pestaña o al volver a abrir ClaudHome, no se podía retomar: salía en inglés «That session is running in the background» y volver a intentarlo fallaba siempre. Ahora las sesiones de ClaudHome arrancan con ese traspaso apagado, así que ya no puede pasar. Lo demás sigue igual: los agentes, las tareas programadas y las órdenes en segundo plano.
- Si una conversación ya estaba allí (de antes de actualizar, o por usar `claude --bg` fuera de ClaudHome), la pestaña te lo explica en vez de dar un error: con Intro la cierra allí y la trae a la pestaña con todo su historial, y con N empieza una nueva y deja aquella como está. Si en ese momento estaba trabajando, te avisa de que traerla interrumpe lo que esté haciendo.
- Si cambiabas el tamaño de la ventana mientras una pestaña esperaba tu respuesta para arrancar (tras un aviso o un error al iniciar), Claude se pintaba con el ancho de antes, con las líneas montadas, hasta el siguiente cambio de tamaño. Ahora arranca con el ancho que tiene la pestaña en ese momento.

## 0.52.0 — 2026-12-10
- SuperPowers comprueba mejor lo que Claude entrega, tras repasarlo con los datos de uso real. Lo que Claude cambia con una orden de la terminal (un `sed`, un guion, un formateador) ya tiene su pasada final y su revisión de Codex, cuenta para el recordatorio de pruebas y sale en la tarjeta «Hecho» de la tarea. Antes, esas tareas pasaban como si no hubieran cambiado nada.
- Si después de la pasada final Claude vuelve a cambiar código o pruebas, se le recuerda una vez pasar las pruebas de nuevo: lo último ya no se queda sin comprobar.
- «Lo que dice, a fondo» deja de dar falsas alarmas. Marcaba algo en casi todas las tareas porque no veía las órdenes que Claude había ejecutado (el lint, un guion, una prueba a mano) ni que las capturas ya las ve al hacerlas. Ahora las tiene en cuenta y solo señala lo claro; y si la única comprobación que hizo acabó con error (abrir el navegador y que falle), no la da por buena.
- La tarjeta del proyecto cuenta con más cuidado lo que aporta SuperPowers: ya no llama «corregir» a cualquier cambio tras la pasada (distingue código y pruebas), no da por probada una tarea en la que no se pasó ninguna prueba y avisa de que no es una comparación exacta, porque tú eliges en qué tareas lo enciendes.
- Un «cambio pequeño» (el de la pasada ligera) lo es también por su tamaño: hasta 80 líneas entre añadidas y quitadas. Reescribir un módulo entero de una sola vez ya recibe la pasada completa.
- La revisión visual solo sale como hecha si hay capturas de los tres tamaños (móvil, tableta y escritorio) después del último cambio. Si falta alguno, la tarjeta dice cuál.
- Los componentes (`.jsx`, `.tsx`, `.vue`, `.svelte`) cuentan como algo que se ve y como lógica: la pasada pide capturas y pruebas.
- El aviso de «reproduce el fallo antes de arreglarlo» reconoce más formas de contarlo («se cierra al guardar», «sale en blanco», «calcula mal») y ya no salta cuando solo hablas de errores («documenta los errores», «añade un mensaje de error»).

## 0.51.0 — 2026-12-09
- Las tareas programadas de Claude ya se ven. Cuando Claude deja en una sesión una tarea que se repite («comprueba el despliegue cada 5 minutos»), un recordatorio de una sola vez o un temporizador para seguir él solo más tarde, su pestaña lleva un reloj pequeño con el número, a la derecha del nombre. Sin ninguna, no sale nada.
- Al pasar el ratón por ese reloj (o al llegar con el tabulador) sale una tarjeta con lo que hace cada tarea, cada cuánto se repite y cuándo le toca la siguiente.
- Una sesión con tareas programadas ya no se duerme: solo saltan con la sesión abierta. Antes, tras cerrar y abrir ClaudHome, podía dormirse y dejar de avisarte.

## 0.50.5 — 2026-12-08
- Al pedir imágenes a Codex desde dos pestañas a la vez, cada pestaña recibe la suya. Antes, si Codex no decía dónde había dejado la imagen, ClaudHome cogía la más reciente de todas, que podía ser la de la otra pestaña (y la daba por buena aunque la petición hubiera fallado). Ahora solo vale la imagen de esa petición; si no se puede saber de cuál es, se dice que no hay imagen y se vuelve a pedir.

## 0.50.4 — 2026-12-08
- La ficha del plan ya no da por «nuevos» archivos que llevaban tiempo en la carpeta. Pasaba cuando, a mitad de un punto, se creaba el git del proyecto o se cambiaba un .gitignore: ClaudHome empezaba a mirar carpetas que antes no miraba (.vscode, .github, out…) y apuntaba todo lo que encontraba como creado en ese punto. Lo que se crea, se copia, se renombra o se mueve de verdad sigue saliendo como nuevo.

## 0.50.3 — 2026-12-08
- Si Claude cambia algo en una carpeta que quedó fuera del git local por su nombre («dist», «build», «coverage»), ClaudHome te lo recuerda en ese momento: Codex no revisará ese cambio. Lo dice una vez por pestaña y carpeta, y solo en los git que creó ClaudHome.

## 0.50.2 — 2026-12-08
- Al crear el git local para que Codex pueda revisar, ClaudHome dice ahora qué carpetas se han quedado fuera solo por su nombre («dist», «build», «coverage»). Suelen ser resultados generados, pero a veces guardan código (por ejemplo, «scripts/build»): así sabes que Codex no revisará lo que cambie en ellas. No se nombran las que tu proyecto ya ignora ni las de dependencias (node_modules y parecidas).

## 0.50.1 — 2026-12-08
- El porcentaje del límite de Claude de la barra inferior ya no se queda más alto que el real hasta la renovación. Antes, dentro del mismo periodo solo podía subir; ahora ClaudHome distingue un dato recién leído de uno que una sesión parada repite, y con uno recién leído también baja (por ejemplo, tras un cambio de plan o al entrar con otra cuenta).
- La barra dice de cuándo es ese porcentaje: al pasar el ratón, siempre («Dato leído hoy a las 16:50»), y en la propia barra si tiene más de una hora («dato de hoy 13:52»). Llega con cada respuesta de Claude en ClaudHome, así que entre una y otra no incluye lo que uses en claude.ai o en otro equipo.
- Lo que manda una pestaña que acabas de cerrar ya no se apunta al límite de la cuenta en uso, que puede ser otra.
- Si al cerrar una pestaña su Claude no llega a cerrarse, ClaudHome ya no lo da por cerrado sin más: sigue intentándolo medio minuto y, si sigue abierto, te lo dice y te explica cómo terminarlo. Mientras tanto no deja retomar esa conversación (dos Claude escribirían en ella) ni quitar su cuenta.
- Una misma conversación ya no puede abrirse en dos pestañas a la vez, tampoco si las abres casi al mismo tiempo.
- Pruebas: unas que terminan bien sin haber ejecutado ninguna («0 pasadas, 0 fallos») ya no cuentan como pasadas; «pytest -m …» cuenta como una parte de la batería, no como la batería entera; y con dos baterías seguidas, el fallo de la primera ya no lo borra el resumen de la segunda.
- Revisión de Codex: «no he encontrado problemas en la interfaz» (o «la interfaz está bien») ya no tapa un hallazgo que venga después sobre otra parte del cambio. Y el mismo hallazgo repetido en una ronda se cuenta una vez.
- «Optimiza» rechaza también una comprobación negada entre paréntesis («(! npm test)»), y un cuaderno de Jupyter que no se puede leer ya no cuenta como dependencia de otro archivo.
- Al tapar una clave en lo que se manda a Codex, se tapa también donde aparece repetida suelta (en un comentario o un ejemplo), si es lo bastante larga para no confundirla con una palabra corriente.
- «Continuar» retoma también una conversación cuyo archivo mide justo el tope de lectura.

## 0.50.0 — 2026-12-08
- ClaudHome ya no da por pasadas unas pruebas que no ha visto pasar. Si Claude las lanza tapando su resultado (con la salida a un archivo, con «; echo» detrás, cortando la salida…), antes contaban como pasadas; ahora solo valen si se ve su resumen de éxito y, si no, se le pide que las pase. Tampoco cuentan unas que dicen «ninguna prueba encontrada».
- La tarjeta de la pasada final de SuperPowers distingue tres casos que antes salían como «Pruebas: pasadas»: la batería entera, «solo ha pasado una parte» (un archivo o un caso concretos) y «lanzadas en segundo plano; no se ha visto cómo acaban».
- Un fallo de las pruebas ya no se borra porque después pase otra parte distinta o se relancen en segundo plano: solo se da por resuelto al verlas pasar (la batería entera, o la misma parte que falló).
- «Codex ha revisado y no ha encontrado problemas» ya no sale cuando Codex dice que no ha podido ver los cambios, que el cambio está mal o señala algo sin su etiqueta de prioridad. En esos casos se avisa de que no ha podido revisar, o se le pasan los hallazgos a Claude.
- «Optimiza» ya no ofrece como comprobada una mejora que cambia a la vez el código y sus propias pruebas (o la orden que las lanza): ahora pasa también las pruebas de antes sobre el código nuevo. Tampoco una mejora solo de orden cuando parte del cambio no se puede medir, ni un manifiesto con órdenes que siempre terminan bien («|| true», «| tail»).
- «Optimiza» ya no se queda colgado si una orden deja algo en marcha: el plazo y «Parar» cortan igual. Y la copia de trabajo donde se prepara la mejora ya no guarda el camino a tu proyecto.
- El aviso de claves y contraseñas ve muchas más formas corrientes (TOKEN="…", DB_PASS, cadenas de conexión, tokens de GitLab, npm y Hugging Face, contraseñas con espacios, claves PGP) y ya no salta con nombres de campos, selectores o rutas. Así no se envían claves a Codex ni se salta su revisión por un texto inocente.
- El aviso «dices que las pruebas pasan, pero…» entiende las frases corrientes («Las 923 pruebas pasan», «Los tests pasan», «sin fallos») y ya no salta con una pregunta («¿Las pruebas pasan?»).
- El contador de pruebas de «Actividad» ya no sale en verde cuando hay errores de pytest, pruebas canceladas o archivos de pruebas que no cargan.
- La estadística de SuperPowers de cada proyecto mide la tarea cuando termina de verdad (no a mitad de la pasada final), no cuenta como corrección un guion de comprobación fuera del proyecto y no suma dos veces el mismo hallazgo de Codex.
- En la ficha del plan, lo que cambias tú a mano mientras Claude trabaja ya no se apunta al punto en curso.
- Si el archivo de estado de ClaudHome aparece vacío y hay una copia buena con tus pestañas, se recupera la copia en vez de pisarla.
- «Continuar» ya no retoma la conversación de otra carpeta de nombre casi igual («mi-app» y «mi.app»).

## 0.49.2 — 2026-12-08
- Una pestaña ya no se queda sin cambiar de cuenta, ni con «En segundo plano» para siempre, por la vigilancia de páginas publicadas que Claude Code pone por su cuenta («live updates for artifacts»: espera comentarios). No es trabajo y no termina nunca, pero ClaudHome la contaba como tal: la pestaña no cambiaba de cuenta ni de modelo, no se dormía y avisaba al cerrar. Ahora no cuenta.

## 0.49.1 — 2026-12-08
- Al cambiar de cuenta, ClaudHome ya no pregunta «¿conversaciones nuevas o una copia?» cuando no hace falta. La 0.49.0 preguntaba también por conversaciones que Claude Code deja seguir sin más (las empezadas antes de que vigilara de qué cuenta es cada una, o las que ya son de la cuenta a la que pasas), y si elegías «Empezar conversaciones nuevas» dejabas aparcada una conversación que podías seguir. Ahora mira lo que Claude Code tiene apuntado en cada conversación y pregunta solo por las que de verdad no dejará seguir.

## 0.49.0 — 2026-12-08
- Al cambiar de cuenta de Claude, ClaudHome te pregunta una vez, en español, qué hacer con las conversaciones abiertas. Claude Code ya no deja seguir con una cuenta una conversación empezada con otra, y lo preguntaba en inglés en cada terminal. Ahora eliges antes: «Empezar conversaciones nuevas» (lo que sale con Intro), «Seguir con una copia» o «Cancelar». Con «nuevas», la conversación de antes no se borra: si vuelves a la otra cuenta sin haber escrito, cada pestaña retoma la suya. Con «copia», Claude Code te lo sigue preguntando en la terminal: se elige «Copy to … and continue» y después «Continue». Solo pregunta si hay alguna conversación de otra cuenta.
- Mientras ese aviso de Claude Code está en la terminal, la pestaña dice «Te necesita» y explica qué hacer. Antes decía «Activa, esperando tu mensaje», como si no pasara nada.
- «Actividad» cuenta lo que hace cada pestaña con la cuenta con la que lo hizo. Antes, si cambiabas de cuenta mientras una sesión trabajaba, sus resúmenes salían con la cuenta nueva. Lo mismo las ideas de SuperPowers: lo que pediste con una cuenta ya no se usa para pensar una idea con otra.
- «Guardar estado y cerrar» ya no pierde tiempo si la ventana de ClaudHome está tapada o minimizada. Tras dejar su resumen, Claude tiene que cerrarse solo; con la ventana fuera de la vista no lo conseguía, y ClaudHome esperaba unos 10 segundos y acababa cerrándolo a la fuerza. Ahora se cierra solo en unos 3 segundos, se vea o no la ventana. Pasaba al cerrar, y también al actualizar con Claude trabajando.

## 0.48.1 — 2026-12-07
- Debajo de «Codex», en la barra de arriba, ahora se lee su modelo («6.2-Astra»): el que tiene activo para revisar y asesorar o, mientras dibuja el mapa «Workflow», el que está usando. Al pasar el ratón salen los nombres enteros.

## 0.48.0 — 2026-12-07
- ClaudHome se pone al día solo con los modelos nuevos. Cada vez que arranca pregunta a Claude Code y a Codex qué modelos ofrecen (tarda menos de un segundo, no gasta de tus planes y no toca ninguna contraseña) y se ajusta sin esperar a una actualización de ClaudHome.
- Claude: la tarjeta de la pestaña enseña los modelos que hay ahora, y las pestañas siguen a su familia (Opus, Sonnet, Haiku, Fable): cuando salga el siguiente Opus, las que usan Opus pasarán a él solas. Una pestaña que dejaste a propósito en un modelo más antiguo no se toca.
- Codex: el revisor, el asesor y el mapa «Workflow» usan el modelo más nuevo de la familia con la que trabajan. Si OpenAI retira uno, se usa el que recomienda en su lugar.
- Cuando algo cambia, un aviso te dice qué modelos son nuevos y a cuáles sustituyen; también queda en el registro. Si Claude Code o Codex no contestan, se sigue con lo último que se supo.

## 0.47.0 — 2026-12-06
- ClaudHome gasta mucha menos CPU mientras está a la vista. Las animaciones que no paran (la rueda de «trabajando», el rayo y las brasas de SuperPowers, el chip «En segundo plano», los puntos que laten y el cursor del terminal) obligaban a pintar la ventana 60 veces por segundo; ahora avanzan 8 veces por segundo. Medido: trabajando con SuperPowers y Codex, del 52 % al 15 % de un núcleo; con SuperPowers encendido y Claude parado, del 26 % al 4 %. Se ven igual, algo menos suaves; las animaciones cortas (cambiar de pestaña, los vuelos hacia Codex) siguen como estaban.
- Codex ya no se queda sin revisar en silencio. En un proyecto sin git, Codex no puede revisar los cambios: antes solo lo decía un aviso que se iba solo. Ahora sale una tarjeta con «Crear git aquí» (un git solo en tu equipo, sin subir nada y sin lo que parezca llevar claves), «Ahora no» (vuelve a salir pasada una semana) y «No avisar aquí».
- El mapa «Workflow» se hace cuando lo abres, no cada vez que entras en un proyecto: así no gasta de Codex ni de tu plan en mapas que no miras. El mapa guardado sale al momento y se pone al día mientras lo tienes abierto; la primera vez tarda uno o dos minutos en dibujarse.
- El mapa tampoco se pide en una carpeta que aún no tiene nada que dibujar, y si el modelo no supo hacerlo no se vuelve a pedir hasta que el proyecto cambie o pulses «Rehacer».
- «Optimiza»: si una mejora no llegó a prepararse por un fallo de ClaudHome (no porque no hubiera mejora), ya no cuenta como intento: se vuelve a probar al día siguiente en vez de esperar una semana.

## 0.46.1 — 2026-12-06
- Lo que trabaja en segundo plano está protegido: solo lo corta salir de ClaudHome (o cerrar su pestaña). Al hacerlo, ClaudHome pregunta aunque Claude esté parado, y con «Guardar estado y cerrar» Claude para esas órdenes y deja anotado en qué punto iban y cómo volver a lanzarlas, para seguir cuando vuelvas.
- Mientras algo sigue en segundo plano no se puede empezar una conversación nueva en esa pestaña, y los cambios de modelo, de cuenta o de SuperPowers esperan a que termine.

## 0.46.0 — 2026-12-06
- Tu mensaje ya no espera a una orden larga: si escribes mientras Claude ejecuta una orden (un script, unas pruebas…), ClaudHome la pasa a segundo plano por ti, como al pulsar Ctrl+B, y Claude te contesta enseguida. La orden sigue trabajando y Claude te avisa cuando termine. Solo pasa con lo que escribes tú, y solo si Claude Code ofrece esa opción en la pantalla.
- Mientras algo sigue en segundo plano, la cabecera de la sesión lo dice: «En segundo plano», la orden y el tiempo que lleva, con dos puntos que giran y se van pasando los colores. Al pasar el ratón ves todo lo que sigue en marcha, y al terminar desaparece.
- Una sesión con algo en segundo plano no se reinicia (por cambiar de modelo o de cuenta) ni se cierra sin preguntar: esperaría a que termine.

## 0.45.1 — 2026-12-06
- Cuentas de Claude: ya no se puede añadir dos veces la misma cuenta. Antes se colaba si se añadía nada más abrir ClaudHome, cuando aún no sabía el correo de la cuenta principal.
- Si ya tenías una cuenta repetida, su tarjeta lo dice («Repetida: es la misma que la cuenta principal») y se quita con su ×, aunque sea la que estás usando: se pasa a la otra tarjeta, que es la misma cuenta, y las sesiones siguen su conversación. Si alguna está trabajando, la tarjeta se quita cuando termine.
- En el asistente, si escribes el correo de una cuenta que ya está, te lo dice; si esa cuenta tenía la sesión cerrada, vuelve a entrar en su tarjeta en vez de crear otra.

## 0.45.0 — 2026-12-05
- Cuentas de Claude: «Añadir otra cuenta» abre un asistente que te guía paso a paso (correo, ventana privada, código, autorizar y listo), con un dibujo de la página que resalta lo que hay que pulsar. Cuando autorizas, pasa solo al último paso y desde ahí puedes usar la cuenta.
- Mientras espera, el asistente dice cuánto queda. Esc, la × o «Cancelar» cancelan el inicio de sesión y cierran la ventana de Claude Code.
- Al pulsar una cuenta con la sesión cerrada (también la que estás usando) se abre el mismo asistente para volver a entrar, con su correo ya escrito.
- Panel «Contexto»: las instrucciones y los documentos son ahora de la carpeta del proyecto, no de la pestaña. Todas las pestañas abiertas en esa carpeta los comparten, y no se pierden al cerrarlas. Lo que ya tenías se conserva; si había varias pestañas de la misma carpeta con notas distintas, se juntan.

## 0.44.2 — 2026-12-05
- Cuentas de Claude: cada tarjeta muestra el plan con el nombre que da Anthropic (por ejemplo, «Ultra»). Antes salía «Max 20x» en las cuentas Ultra, porque Claude Code solo informa del nivel de límites.

## 0.44.1 — 2026-12-05
- Cuentas de Claude: si una cuenta se queda sin sesión, su tarjeta sigue mostrando su correo con «Sesión cerrada», y al pulsarla la página de inicio de sesión viene con ese correo. Antes, si fallaba el reintento, ClaudHome olvidaba de quién era.
- Una cuenta que nunca llegó a entrar (por ejemplo, de un intento con la 0.42.0) sale como «Cuenta sin terminar de añadir», con la × para quitarla siempre a la vista.

## 0.44.0 — 2026-12-05
- Instrucciones para todos los proyectos: en la rueda de opciones, «Instrucciones para Claude › Para todos los proyectos» abre un cuadro con lo que Claude debe tener en cuenta en todas tus pestañas. De serie traen unas pautas para que lo que construya sea fácil de usar: guiar con tarjetas de ayuda horizontales cuando haya dos pasos o más, pedirte solo lo imprescindible, instaladores con los menos clics y palabras sencillas. Puedes cambiarlas, vaciarlas o volver a las de partida.
- En el panel «Contexto», la nota pasa a llamarse «Instrucciones para este proyecto». Encima, plegadas, puedes leer las de todos los proyectos e ir a cambiarlas. Si chocan, mandan las del proyecto.
- Si cambias las instrucciones con sesiones abiertas, cada una se entera con su siguiente mensaje.
- La rueda de opciones se puede desplazar cuando no cabe en la ventana.

## 0.43.0 — 2026-12-05
- Autocompactar: de serie, «Automático». Lo decide Claude Code, que hoy resume la conversación hacia los 400 000 tokens en las sesiones de 1 M. Antes ClaudHome ponía el 85 % (unos 830 000), así que cada mensaje de una conversación larga llevaba casi el doble de historia y gastaba más de tu límite semanal. En la tarjeta del proyecto puedes seguir eligiendo 50, 70, 85 o 95 %; las pestañas con un porcentaje propio lo conservan.
- Al parar a Claude con Esc, o al rechazar un permiso, la pestaña deja de estar «Trabajando» al momento: ClaudHome usa el aviso nuevo de Claude Code (desde su versión 2.1.335). Con versiones anteriores sigue funcionando como antes.
- Si quien para a Claude no eres tú (el sistema u otra sesión), el panel «Actividad» dice «Se ha parado» en vez de «Lo has parado». Un agente parado ya no da por terminado el trabajo principal.
- El llenado de la conversación se calcula con los tokens: Claude Code cambió en su 2.1.336 el porcentaje que da.
- Las órdenes de Claude Code que lanza ClaudHome por su cuenta (versión, cuentas) ya no se ejecutan desde la carpeta de un proyecto.

## 0.42.1 — 2026-12-04
- Arreglado: «Añadir otra cuenta» no abría nada y se quedaba esperando. Ahora se abre la página de Anthropic en una ventana InPrivate de Edge, para que no entre sola la cuenta que ya tengas abierta en el navegador, y una ventana de Claude Code que se cierra sola al terminar.
- Si entras con una cuenta que ya está en ClaudHome, se cierra esa sesión repetida y te dice cómo entrar con la otra.
- Las cuentas con plan Ultra salen como «Ultra» (antes, «Max 20x»).

## 0.42.0 — 2026-12-04
- Varias cuentas de Claude: al pulsar «Claude» en la barra inferior eliges con qué cuenta trabajar. Cada cuenta sale en una tarjeta con su inicial, su plan, cuándo se renueva y un anillo con lo gastado de su límite semanal; la que usas brilla con «En uso». Al cambiar, las sesiones paradas se reinician con la otra cuenta y siguen la misma conversación, y las que están trabajando cambian al terminar. Útil cuando una cuenta ha agotado su límite de la semana.
- «Añadir otra cuenta» abre el inicio de sesión de Claude Code en la página de Anthropic: ClaudHome nunca ve ni guarda tus claves. Las conversaciones, las habilidades, los plugins, los ajustes y los servidores MCP son los mismos con todas las cuentas.
- Arreglado: con la ventana estrecha, la barra inferior tapaba los paneles que se abren hacia arriba desde ella, como el del tamaño del texto.

## 0.41.2 — 2026-12-03
- Arreglado: una sesión se dormía (se cerraba para liberar memoria) aunque Claude tuviera una orden larga trabajando en segundo plano, si había sido Claude Code quien la pasaba ahí al llegar a su límite de 10 minutos. Al dormirse, esa orden se perdía. Ahora no se duerme mientras algo siga en marcha.

## 0.41.1 — 2026-12-02
- Arreglado: «Optimiza» no podía preparar mejoras en proyectos de Electron (como el propio ClaudHome). Al copiar sus dependencias fallaba con «Invalid package» y la preparación se descartaba a los pocos segundos, sin tocar tu proyecto.

## 0.41.0 — 2026-12-02
- «Optimiza» solo aparece cuando hay una mejora ya hecha, probada y medida, y te dice lo ganado. Antes salía cuando el código parecía mejorable y era Claude, en tu pestaña, quien lo intentaba, ganara algo o no.
- Cuenta tanto la velocidad como la estructura del código: un medidor de ClaudHome mira las líneas repetidas, los archivos y funciones demasiado largos y el anidamiento profundo, con una nota de 0 a 100. Una mejora puede ser más rápida o más clara de leer, para ti o para cualquier agente, sin empeorar de forma apreciable nada de lo que se mide (pruebas, velocidad y estructura).
- La primera vez que hay algo que mejorar en un proyecto, ClaudHome te pregunta si puede prepararlo en segundo plano. Con tu permiso, trabaja en una copia aparte (tu carpeta no se edita hasta que la apliques), pasa las pruebas, mide las dos versiones alternándolas y pide una revisión independiente (Codex, si lo tienes). Si no gana, no te avisa de nada. Mientras prepara, se ve en la cabecera y se puede parar. La copia no es un entorno aislado: las pruebas y las órdenes de medida se ejecutan con tus permisos.
- «Aplicar» une la mejora a tu rama solo si nada ha cambiado desde que se comprobó; si el proyecto ha avanzado, ClaudHome la vuelve a comprobar sobre lo nuevo. El permiso se quita en Opciones › Mejoras en segundo plano.
- Si hay cambios sin guardar en git, la tarjeta lo dice y, con el botón «Guardar el estado y preparar», ClaudHome los guarda en un commit «Estado antes de optimizar» y prepara la mejora desde ahí. Si el proyecto no usa git, «Activar git y preparar» crea un historial solo en tu equipo. Si algo parece una clave, no guarda nada y te dice qué archivo es. El commit es exactamente lo revisado y solo se hace si el proyecto sigue como decía la tarjeta (la misma rama y los mismos cambios). Si el proyecto no se puede preparar (por ejemplo, sin git en el equipo o en una carpeta de red), no pregunta ni gasta nada.
- «Deshacer la última mejora» (en Opciones, hasta que se aplique la siguiente) deja los archivos como estaban antes de la mejora, con un commit nuevo que la deshace: el historial se conserva y vale aunque la hayas subido o hayas hecho cambios después. Si esos cambios chocan con la mejora, o si deshacerla pisaría un archivo tuyo que git ignora, no toca nada y te lo dice.
- Una mejora solo se ofrece si las pruebas pasan por lo que cambia: ClaudHome mide qué parte de lo cambiado ejecutan las pruebas y la comprobación, y hace falta el 80 %. Si no, «pruebas en verde» no diría nada de ese código. En la oferta lo ves, por ejemplo «las pruebas y la comprobación pasan por el 100 % (12 líneas)». Se mide en proyectos de JavaScript con Node; en los demás solo se ofrecen mejoras de velocidad, no de estructura.
- El medidor estructural también mira si hay archivos que dependen unos de otros en círculo (de A se pasa a B y de B vuelve a A): enredan el código y lo hacen difícil de cambiar por partes. Cuenta en la nota, puede ser lo que mejora y una mejora nunca puede crear un círculo nuevo. A Haiku y a Sonnet también se les dice qué archivos dependen de demasiados otros.
- Arreglado: si Haiku no respondía, «Optimiza» salía igual, solo porque había muchos cambios.
- Arreglado (probado en la app de verdad): las copias de los proyectos, con sus dependencias, no se borraban del disco cuando la mejora ya tenía algún commit, y por eso también fallaba volver a comprobar una mejora si el proyecto había avanzado.
- Arreglado: con un commit tuyo a mitad de la preparación, la mejora salía como lista y al pulsar «Aplicar» decía que el proyecto había cambiado. Ahora se vuelve a comprobar sola sobre lo nuevo antes de ofrecértela.
- Arreglado: tras «Parar», el siguiente cambio de Claude la volvía a poner en marcha. Ahora espera unos días y cambios, como cuando una mejora no sale. Cerrar la app no cuenta: se retoma al volver a abrirla.

## 0.40.0 — 2026-12-02
- Al pie del Resumen de la ficha del plan, un medidor dice lo que tarda actualizar el plan (mirar la carpeta del proyecto) y lo que ha esperado Claude por ello, por ejemplo «Actualizar el plan: 11 ms de media · Claude ha esperado 57 ms». Al pasar el ratón, cuántas veces se ha mirado, la más lenta y si alguna vez se agotó la espera de 1,5 s. Sale en ámbar si de media pasa de 300 ms o se ha agotado la espera: en una carpeta grande o de red se nota enseguida.
- Por dentro, limpieza sin cambios en lo que hace la app: código que no se usaba, funciones repetidas en un solo sitio y colores con su variable.

## 0.39.0 — 2026-12-02
- El plan tiene ficha: el botón azul «Ver detalle» de la cabecera del plan la abre, crece desde él y ocupa el 80 % de la ventana. En «Resumen», una fila por punto con su estado, su tiempo, sus archivos, para qué es, qué hace y cómo se comprueba; al pulsarla, se abre en «Detallado», una tarjeta por punto que pasas con las flechas, las teclas, las pestañas numeradas o deslizando. Se actualiza sola, nunca tiene barra de desplazamiento y, con muchos puntos, usa varias columnas o páginas. Se cierra con la X, con Esc o pulsando fuera.
- Los textos de cada punto los escribe Claude: ClaudHome le pide que en cada tarea diga para qué es, qué hace, cómo se comprobará y, si lo hay, un riesgo, y al terminarla, el resultado. Los tiempos, los archivos, las pruebas y las capturas son lo que ha visto ClaudHome. Lo que no se sabe sale con «—»: nunca se inventa.
- La ficha ve también lo que Claude cambia con órdenes o guiones, no solo con sus herramientas de edición: compara la carpeta del proyecto antes y después de cada orden. De cada archivo dice las líneas que añade y quita, si es nuevo, si se ha borrado o si ha vuelto a quedar como estaba, y de qué punto es. Si a la vez trabajaba otro punto, otro agente u otro programa, no se lo asigna a ninguno: sale al pie como «Sin punto claro». No guarda el contenido de tus archivos, solo una huella, y no sale de la carpeta.
- Las pruebas de un punto solo salen en verde si han pasado y no ha cambiado nada desde que empezaron. Si después cambia algo, lo dice («pasaron, pero después ha cambiado iva.js»); si no se puede comprobar, también («no se sabe si después cambió algo»).
- La ficha señala los cambios del propio plan con el trabajo ya empezado: puntos añadidos, cambiados (con lo que decían antes), reabiertos y quitados.

## 0.38.0 — 2026-12-01
- Si Claude dice que las pruebas pasan y la última vez que las pasó fallaron, ClaudHome no le deja terminar así: le pide que lo compruebe o que cuente bien qué falla. Si no cuadra de otra forma (no se le han visto pasar, las lanzó en segundo plano o cambió algo después), el panel «Actividad» te avisa con un «Ojo».
- Si la misma orden falla tres veces seguidas sin cambiar nada entre medias, ClaudHome le pide a Claude que pare, piense qué puede fallar y pruebe otra cosa, pida una segunda opinión a Codex o te lo cuente, en vez de seguir repitiéndola. El panel «Actividad» lo dice.
- Con SuperPowers, si lo que pides parece un fallo, Claude lo reproduce antes de arreglarlo: una prueba que falla y, después del arreglo, pasa. Si no se puede reproducir, lo dice. La tarjeta de la pasada final indica si el fallo se reprodujo.
- Con SuperPowers, al terminar, Haiku compara lo que dice Claude en su respuesta con lo que se ha visto hacer (pruebas, archivos cambiados, capturas). La tarjeta de la pasada final muestra lo que no tiene respaldo, o que todo cuadra.
- En el panel «Actividad», cada tipo de paso tiene su color: mirar (azul), buscar (turquesa), cambiar (violeta), pruebas (ámbar), fallos (rojo), hecho (verde) y agentes (rosa). Antes casi todo salía azul.

## 0.37.0 — 2026-12-01
- El panel «Actividad» cuenta cada tarea con datos, no solo con frases. Arriba, una tarjeta con lo que pediste y el tiempo que lleva. Las tareas anteriores se pliegan en una línea con su resultado y se despliegan al pulsarlas. El plan sigue abajo, como antes.
- Cada paso cuelga de una línea de tiempo, con su icono en un círculo del color de su tipo: lo que mira, lo que cambia, las pruebas, los fallos y los agentes.
- Los archivos que lee Claude salen como etiquetas, cada cambio con las líneas que añade y quita, y las pruebas con una barra de las que pasan y las que fallan.
- Lo que hace un agente ya no llena el panel de líneas: va dentro del paso que lo lanzó, con los pasos que lleva y lo que tarda, y se despliega al pulsarlo. Haiku solo cuenta cuándo empieza y qué informa, así que gasta menos.
- Al terminar una tarea, una tarjeta resume los archivos cambiados con sus líneas, las pruebas, las capturas, las imágenes y los agentes.
- Cuando Claude o un agente mira una imagen de tu equipo (png, jpg, gif o webp) o hace una captura de pantalla, sale en el panel con su miniatura. Al pulsarla, se abre.

## 0.36.0 — 2026-12-01
- El plan ya no sale dos veces. Se sigue viendo en el panel «Actividad», pero en la conversación no se despliega la lista de tareas de Claude Code, así que queda más sitio. Mientras Claude trabaja, ahí solo se ven la tarea en curso y la siguiente. Con Ctrl+T abres la lista y, si la cierras, ya no se vuelve a abrir sola. Si al actualizar retomas una conversación con tareas a medias y sale abierta, ciérrala una vez con Ctrl+T.
- Si cierras ClaudHome a mitad de un plan, el panel «Actividad» lo recupera al retomar la conversación. Antes salía vacío.

## 0.35.2 — 2026-12-01
- Entre las sesiones y el modelo, la barra inferior muestra la CPU y la memoria de todo tu equipo en los últimos 2 minutos, con una barrita por cada toma de 20 segundos. El número de la CPU es la media, para que no avise un pico suelto; el de la memoria, la última toma. Pasan a ámbar desde el 80 % y a rojo con «⚠» desde el 90 %. Al pasar el ratón, o al llegar con el tabulador, sale el detalle. Si la ventana es estrecha, quedan solo los números o, si no hay sitio, nada; para hacerles hueco, pueden ocultarse el esfuerzo del modelo o las fechas de renovación, que siguen al pasar el ratón.
- Arreglado: al cambiar el nombre de la pestaña elegida, no se veía lo que escribías.
- Arreglado: los atajos de ClaudHome (F2, Ctrl+Tab, Ctrl+1…9, Ctrl+Mayús+T…) no funcionaban mientras escribías en la terminal y algunos hacían otra cosa. Ctrl+3 enviaba un Esc, que puede interrumpir a Claude, y Ctrl+Mayús+Tab llegaba como Mayús+Tab, que cambia su modo de permisos. Ahora hacen lo suyo; los de Claude Code, como Ctrl+T, Ctrl+R y Ctrl+O, le siguen llegando.

## 0.35.1 — 2026-12-01
- ClaudHome se abre más rápido: en las pruebas, alrededor de un 25 % menos de tiempo.
- Al abrirse, contar los tokens de tus conversaciones gasta menos de la mitad de procesador, sobre todo si tienes muchas. El recuento es el mismo.
- La descarga ocupa unos 4 MB menos: ya no lleva archivos que la app no usa.
- Arreglado: si Claude Code o Codex están en una carpeta con tildes o eñes en el nombre (por ejemplo, la de un usuario que se llama «José»), ClaudHome ya los encuentra. Antes podía decir que no estaban instalados.

## 0.35.0 — 2026-12-01
- El botón «Contexto» ahora es una carpeta del color de la pestaña. Asoma una hoja por cada tipo de lo que recibe Claude (cuatro como mucho) y el número dice cuántos elementos son. Si está vacío o todo desactivado, se ve gris hasta que abres el panel.
- En el botón «Contexto» aparece «!» si hay algo activado que Claude quizá no pueda leer, por ejemplo, un archivo que se ha movido o borrado; en el panel está señalado cuál es. Se revisa al cambiar de pestaña o la lista, y al volver a ClaudHome. Al pasar el ratón por el botón, dice qué hay dentro.
- Todas las pestañas tienen el mismo ancho. Si no caben, se estrechan por igual; el nombre entero se ve al pasar el ratón. Cuando Codex hace una tarea, ya no cambian de tamaño (si hace varias a la vez, todavía pueden estrecharse).
- La pestaña elegida está arriba y las demás, un poco más abajo. Al elegir otra, una sube y la otra baja con una animación suave, también al abrir y cerrar pestañas. Con la vista dividida, sube la del lado en el que estás. Si en Windows tienes desactivados los efectos de animación, el cambio es inmediato.
- Arreglado: al cambiar el nombre de una pestaña, el cuadro para escribir era más alto de la cuenta y, si había poco sitio, se salía de ella.

## 0.34.0 — 2026-11-30
- **Antes de actualizar:** desde esta versión, ClaudHome envía a Anthropic (Haiku) el contenido de lo que tengas activado en «Contexto», aunque Claude no llegue a usarlo: al añadirlo, cuando ve que ha cambiado y, lo que ya tenías, al abrir su pestaña. Si hay algo que no deba enviarse (por ejemplo, datos personales o confidenciales), desactívalo o quítalo antes, también si está dentro de una carpeta. Los PDF de hasta 100 páginas y las imágenes que añades se envían sin tapar nada; en los textos se tapa lo que parece una clave. Cada envío queda en el «Log», y el README lo explica con detalle.
- Claude sabe desde el principio qué contiene cada documento, carpeta o enlace de «Contexto», gracias a una ficha que prepara Haiku. Cuando necesita un dato, y siempre antes de buscar fuera, se le pide que abra el original. La primera vez, la sesión puede esperar hasta 45 segundos a que estén las fichas; si un documento muy largo tarda más, Claude la recibe con un mensaje posterior.
- «Contexto» también entiende los Excel, los PowerPoint y los PDF escaneados o muy largos. De los documentos muy largos y las carpetas grandes, la ficha puede no recogerlo todo, y Claude lo sabe.
- Si añades o quitas algo con la sesión abierta, Claude se entera con el siguiente mensaje. Si cambia lo que dice un documento, puede tardar un par de mensajes; si cambia lo que hay en una carpeta, se entera al reiniciar la sesión o al cambiar el contexto; las páginas web se revisan una vez al día. Lo sigue sabiendo si lo paras con «Esc», al resumirse la conversación, con «/clear» y al volver a abrirla.
- Una carpeta de red que no responde ya no debería dejar la sesión esperando sin fin por el contexto.
- Privacidad: las claves privadas que ClaudHome encuentra en los textos que prepara se tapan enteras (antes, solo el principio). No envía a Haiku los archivos que suelen guardar claves (.env, .pem…), y a Claude se le pide que los abra solo si se lo dices. Al leer un enlace de internet, bloquea las redirecciones que llevan a tu equipo o a tu red.
- El panel «Contexto» estrena diseño: una carpeta del color de la pestaña, con su nombre, de la que salen hojas de colores. Cada documento, carpeta o enlace lleva una hoja del color de su tipo (PDF, Word, Excel, PowerPoint, imagen, texto, web…), con su miniatura si la tiene.
- Al arrastrar archivos, carpetas o enlaces sobre el panel, la carpeta se abre y te dice cuántos vas a añadir. Lo nuevo entra en la lista con una animación y queda a la vista. El resto del tiempo no se mueve nada, y si en Windows tienes desactivados los efectos de animación, tampoco ahí.
- Los botones «Archivos», «Carpeta» y «Enlace» están siempre a la vista, aunque la lista sea larga o la ventana, pequeña.
- Cada elemento enseña solo lo importante: sus datos, si está desactivado o si Claude no podrá leerlo. Cómo lo usa Claude se ve al pasar el ratón.
- Las actualizaciones ya no fallan con «EBUSY: resource busy or locked» si otra se quedó a medias, y puedes reintentarlas sin cerrar ClaudHome. Si ya te sale, esta versión no puede instalarse sola: cierra ClaudHome del todo, borra solo la carpeta %LOCALAPPDATA%\Claudes-update, ábrelo y actualiza.
- Arreglado: si al abrir ClaudHome una pestaña que no estaba a la vista tenía abierto el panel «Contexto», sus documentos se quedaban sin miniatura, sin número de páginas o sin el tamaño de la imagen.

## 0.33.4 — 2026-11-29
- Las segundas opiniones largas ya no se cortan a los 5 minutos. Codex tiene hasta 20 y, si no acaba, Claude te dice por qué. `Esc` la sigue cancelando durante los 2 primeros minutos; después, dile a Claude que la pare.
- Si una segunda opinión o una imagen pasa de 2 minutos, puedes seguir escribiendo a Claude. La pestaña dice «Esperando a Codex» en vez de «Ha terminado» y, en cuanto llega, Claude continúa solo.
- Mientras tanto, nada corta a Codex por sorpresa, aunque Claude dé un error o lo pares en otro mensaje: la sesión no se duerme, los cambios de modelo o de SuperPowers esperan a que conteste y, si vas a cerrar la pestaña o ClaudHome, te pregunta antes. Al cerrar la pestaña o empezar otra conversación, también te avisa de que su respuesta se perdería.
- Si escribes a Claude mientras espera a Codex y te contesta cuando no estás mirando la pestaña, te llega un aviso.
- ClaudHome ya no limita a 10 minutos las herramientas de tus demás servidores MCP.

## 0.33.3 — 2026-11-29
- **Antes de actualizar:** si guardas archivos tuyos en la carpeta del programa (o en la que está a su lado y acaba en `.anterior`), cópialos a otra carpeta. Esta actualización la instala la versión que tienes ahora, que borra la carpeta `.anterior`. Desde esta versión, tus archivos se conservan en cada actualización.
- Seguridad: abrir un proyecto de otra persona ya no puede ejecutar programas ocultos en su carpeta `.git`. Si el proyecto o sus submódulos los traen, Codex no lo revisa y te dice cuáles son. El git que usa Codex lleva las mismas protecciones, y para eso la revisión necesita Git 2.31 o posterior.
- Seguridad: al pulsar una ruta o un enlace a un archivo, ClaudHome solo abre lo que no puede ejecutar nada (documentos, imágenes, páginas, texto…). Lo demás, también los documentos que pueden llevar macros (`.doc`, `.xls`, `.odt`…), te lo enseña en su carpeta, y tú decides.
- Seguridad: las capturas de pantalla ya no pueden leer archivos con claves (`.env`, `.git`, `*.pem`…), tampoco a través de un servidor de tu equipo, y la página capturada ya no puede enviar datos a internet por vías que el filtro no veía.
- Seguridad: la primera foto del git automático de SuperPowers solo incluye archivos revisados uno a uno. Si algo no cuadra, no se guarda nada.
- La animación de Codex ya no se pierde. Si otra ventana tapa ClaudHome, la petición vuela al volver, si Codex sigue con ella, y la respuesta también, si llegó hace menos de un minuto. El paquete vuelve a salir de la línea de la llamada («Calling claudhome-codex…»).
- El indicador de Codex enseña siempre lo que hace: la lista cuando critica un plan (salía el bocadillo si se lo pedía Claude) y, por primera vez, un icono cuando hace el mapa del «Workflow» y el bocadillo cuando da su visto bueno a una idea.
- El «Log» tapa muchas más claves (nombres como `DB_PASSWORD`, datos en JSON, `mysql -p…`, `docker login -p…`, claves de más servicios) y ya no deja ver un trozo de las que quedaban cortadas. Los registros viejos se borran también con la app abierta.
- Tus pestañas, notas y recientes ya no se pierden si `state.json` falta, se daña o está ocupado: ClaudHome recupera la última copia, nunca guarda encima de un archivo que no ha podido leer y te avisa.
- Si Claude no consigue retomar una conversación, la pestaña ya no pasa a otra: `Intro` lo vuelve a intentar y `N` empieza una nueva, sin perder la anterior.
- Al parar a Claude con `Esc`, aunque aún no haya empezado a responder, la pestaña y «Actividad» dejan de decir que está trabajando. Si Codex estaba revisando a la vez, también se para. Tampoco se quedan en «revisando» cuando Codex ya no va a revisar.
- «Guardar estado y cerrar» ya no da por bueno un resumen que ha fallado, que has parado con `Esc` o que Claude no ha terminado porque se ha cerrado: te pregunta qué hacer.
- Ya no puede haber dos Claude a la vez en la misma pestaña, aunque se crucen dos reinicios.
- El mapa «Workflow» ya no congela la app en proyectos grandes o en carpetas de red lentas.
- Contexto: dos documentos de Word con el mismo nombre ya no se mezclan y, si cambias uno, Claude recibe la versión nueva. Si haces varios cambios seguidos, vale siempre el último.
- Si ClaudHome no puede arrancar, te dice por qué en lugar de quedarse abierto sin ventana. Si falla su ventana, se recarga sola y las sesiones retoman su conversación.
- Al cerrar ClaudHome o cancelar una imagen, Codex deja de trabajar en ella.
- Arreglados el espacio que faltaba entre el modelo y el esfuerzo y tres botones demasiado pequeños.
- El README explica el aviso de Windows al instalar, cómo desinstalar y qué se envía y a quién.

## 0.33.2 — 2026-11-28
- «Crear git aquí»: si una pestaña se abre con SuperPowers ya encendido en una carpeta sin git, la ventanita de SuperPowers lo avisa con un botón que crea el git local al momento, sin reiniciar la sesión ni tener que apagarlo y volver a encenderlo. Al crearlo sale el gas verde de Codex y el botón se queda en brasas. Solo aparece cuando hace falta: con git en la carpeta, sin Codex o con SuperPowers apagado, no está.
- Mientras Claude trabaja, «Crear git aquí» espera a que termine, para que la foto de partida no se lleve sus cambios a medias.
- En una ventana baja, la ventanita de SuperPowers ya no se sale por abajo: la lista de lo que hace se recoge y se desplaza, y el aviso y los botones quedan siempre a la vista.

## 0.33.1 — 2026-11-28
- SuperPowers al máximo, con Codex: al encenderlo con Codex listo, de las letras de «Codex» sale una estela de gas verde que baja hasta el botón y lo envuelve unos segundos. Después, mientras siga encendido con Codex, el botón se queda en brasas: chispas verdes que suben del borde y un brillo que va y viene. Sin Codex se enciende con la luz de siempre, y con «reducir animaciones» no hay estela ni gas.
- Al encender SuperPowers con Codex en una carpeta sin git, ClaudHome crea un repositorio git local con una foto del proyecto tal como está, para que Codex pueda revisar lo que cambie Claude (Codex compara con lo confirmado). No tiene remoto, así que no se sube a ningún sitio, y no añade ningún `.gitignore` al proyecto: lo pesado (node_modules, dist…), los `.env`, las claves y los archivos que parecen llevar una clave se quedan fuera de la foto.
- Ese git no se crea en la carpeta del usuario ni en sus carpetas generales (Escritorio, Documentos, Descargas…), en carpetas del sistema, de red o de OneDrive, si dentro hay otro repositorio o si la foto pasaría de 5 000 archivos o 200 MB. En esos casos, un aviso dice por qué Codex no podrá revisar, y el botón no se queda en brasas.

## 0.33.0 — 2026-11-28
- SuperPowers: un botón nuevo en la barra de cada sesión para que Claude trabaje más a fondo en esa pestaña. Gasta más de tu plan y tarda más, así que va apagado: al pulsarlo te explica qué hace y lo que cuesta, con «Activar». Encendido, el botón lleva un borde violeta, rosa y oro que gira mientras Claude trabaja, y la pestaña, un rayo. Encender o apagar reinicia la sesión de esa pestaña y sigue con la misma conversación.
- Con SuperPowers, al empezar una tarea Claude apunta lo que pides y lo que darías por hecho aunque no lo digas (los usos evidentes, los casos límite, las entradas no válidas o malintencionadas) y trabaja contra esa lista.
- Cuando Claude va a terminar una tarea que ha cambiado algo, ClaudHome le pide una pasada final: pasar las pruebas (y añadir las que falten para la lógica cambiada), repasar punto por punto lo que pediste y lo que darías por hecho y, si cambió algo que se ve, revisarlo con capturas de pantalla. Termina diciendo qué ha comprobado, qué queda pendiente y, solo si merecen la pena, hasta tres mejoras propuestas sin aplicarlas. En un cambio pequeño la pasada es ligera: sin pruebas nuevas para lo que solo cambia cómo se ve y sin montar páginas de vista previa aparte.
- Con SuperPowers revisa Codex (si lo tienes), aunque «Codex asesora» esté apagado, y lo hace a la vez que la pasada final, así que Claude no espera sin hacer nada. Si en la pasada Claude cambia código, Codex le da una segunda vuelta con eso incluido mientras Claude corrige lo de la primera. Si no se puede revisar porque lo que ha escrito Claude lleva algo con pinta de clave (una clave de mentira en una prueba, por ejemplo), se le pide que no la deje escrita tal cual, y entonces revisa Codex.
- La pasada final sale en «Actividad» como una tarjeta con lo que ha visto ClaudHome, no con lo que diga Claude: cómo han quedado las pruebas, cuántas capturas ha mirado y qué ha dicho Codex.
- Revisión por capturas: una herramienta nueva para Claude que abre una página del proyecto (o la de su servidor en este equipo) a 390, 1024 y 1440 px y le devuelve las imágenes, con aviso de desbordes y errores. Carga archivos del proyecto, direcciones de este equipo y, de los CDN públicos conocidos (jsDelivr, unpkg, cdnjs, Google Fonts, Bootstrap…), solo estilos, fuentes, guiones e imágenes, para que se vea como la página real; queda anotado en el «Log». Nada más de internet.
- También trae esfuerzo alto como mínimo, métodos probados (depurar buscando la causa, pruebas primero sin borrar nunca código que funciona, verificar antes de dar algo por hecho; basados en obra/superpowers, MIT) y hasta dos agentes de apoyo que comprueban en paralelo mientras Claude sigue (solo miran; edita uno solo).
- Ideas para el proyecto: de vez en cuando (como mucho una vez al día), un modelo aparte mira el proyecto y, si encuentra una mejora visual o funcional que de verdad merezca la pena, te la enseña encima de la terminal, sin interrumpir: «Pruébalo en una rama aparte», «Más tarde» o «No me interesa» (no vuelve ni nada parecido). Lo que se envía queda en el «Log».
- La tarjeta del proyecto cuenta lo que aporta SuperPowers en ese proyecto: tareas con y sin él, lo que tardan, en cuántas la pasada final corrigió algo, las pruebas en verde al terminar y lo que encontró Codex.
- Arreglado: el informe de un agente que trabajaba en segundo plano ya no cuenta como un mensaje tuyo nuevo, así que ya no se pierde lo que el turno llevaba hecho (las pruebas pendientes o la revisión de Codex).

## 0.31.6 — 2026-11-28
- Workflow: lo que pide una credencial (una sesión iniciada, un token, una clave) se dibuja con una llave y en turquesa, no con una ✕ roja: es un requisito, no un error. La ✕ roja queda para lo que bloquea o prohíbe (solo lectura, cortafuegos, accesos denegados). Los mapas ya hechos se ponen al día solos la próxima vez que entres en cada proyecto.
- Workflow: tres símbolos más para orientarse. «▶ Empieza aquí», en verde y latiendo, en el bloque por el que arranca todo; un escudo violeta donde hay datos sensibles (datos personales, contraseñas, claves); y una flecha lila punteada, con puntos que avanzan despacio, para lo que trabaja en segundo plano sin hacerte esperar.
- Workflow: cada símbolo tiene su sitio reservado y nada pisa a nada en ningún nivel de zoom: el hueco entre columnas crece con su etiqueta y las etiquetas no crecen más que su hueco. La leyenda solo enseña los símbolos que tiene cada mapa.
- Arreglado: al actualizar un mapa del Workflow, las reglas de los bloques ya no se pierden.

## 0.31.5 — 2026-11-28
- Arreglado: el «Log» ya no guarda en memoria lo que ha salido de su lista (con mucha actividad, la memoria crecía sin límite).
- Arreglado: las respuestas de Codex (segundas opiniones, planes, revisiones, imágenes y el mapa del «Workflow») se leen línea a línea y ya no se guardan enteras en memoria; del registro de Codex solo se conserva lo último.

## 0.31.4 — 2026-11-27
- Cuando Claude le pide algo a Codex (una segunda opinión, la crítica de un plan, una revisión o una imagen), un paquete de datos sale del final de la línea en la terminal y vuela hasta el indicador «Codex» de la barra superior, que destella al recibirlo. Al responder, vuelve uno más pequeño. El mapa del «Workflow» no lo lanza, y si Windows tiene las animaciones desactivadas no se ve.

## 0.31.3 — 2026-11-27
- Las pestañas ya no llevan la × de cerrar: se cierran desde sus opciones (botón derecho sobre la pestaña → «Cerrar la pestaña»), con `Ctrl+Mayús+W` o con el botón central del ratón. Al pasar el ratón por la pestaña se recuerda.
- La columna «Actividad» se ensancha o se estrecha arrastrando su borde izquierdo (hasta un 20 % en cada sentido; con doble clic vuelve a su tamaño). El texto se recoloca solo y el ancho se recuerda.
- Las barras de desplazamiento de las ventanas, finas y del color de la app; «Nueva sesión» más compacta.
- Arreglado: al reiniciar ClaudHome, cada pestaña recuerda su autocompactar (volvía al 85 %).

## 0.31.2 — 2026-11-26
- Tarjeta del proyecto: los porcentajes rápidos del autocompactar, centrados; fuera «Ver el registro de esta sesión» y «Abrir la carpeta de registros»; cuatro colores más para las pestañas (violeta, rojo, turquesa y lima).

## 0.31.1 — 2026-11-26
- El texto de la conversación ya no sale montado (el final de una línea pegado al principio de la siguiente), ni al abrir la app ni al subir con la rueda y volver a bajar. Al abrir una pestaña, su terminal cambia de ancho mientras arranca Claude (por ejemplo, al aparecer la columna «Actividad»), y ese cambio se perdía: Claude Code se quedaba creyendo que la terminal era más ancha. Ahora el último tamaño se guarda y se usa al lanzarlo.

## 0.31.0 — 2026-11-26
- El panel «Actividad» enseña el plan de la tarea abajo, en un cuarto de la columna o más si tiene más pasos (hasta tres cuartos, para que se vean todos): cada paso con su estado (Terminado, Trabajando o Pendiente) y una barra de avance; el paso en curso siempre a la vista. Al terminar se pliega a su cabecera. ClaudHome enciende la lista de tareas de Claude Code (que viene apagada con los modelos nuevos) y le pide a Claude que la use en los trabajos de tres pasos o más.
- El botón derecho sobre una pestaña abre la tarjeta del proyecto: nombre, carpeta y estado; un botón para copiar la dirección del proyecto en GitHub y compartirla; lo que ocupa y lo gastado en la conversación; el modelo y el esfuerzo; el autocompactar, y las acciones de siempre (cambiar nombre, color, nueva conversación, carpeta, registros y cerrar).
- Autocompactar: la conversación se resume sola al llegar al 85 % de su contexto en todos los proyectos. En la tarjeta se elige otro porcentaje para cada pestaña.
- El modelo y el esfuerzo se cambian ahora en la tarjeta del proyecto, junto con el autocompactar, con un solo reinicio. La barra de abajo solo los muestra.

## 0.30.0 — 2026-11-26
- Icono nuevo: una casa con el símbolo de la terminal dentro, en azul y violeta.
- Con todas las pestañas cerradas, la pantalla de inicio muestra una ilustración: una casa hecha de ventanas, con la puerta abierta.
- Mientras se dibuja el primer mapa del «Workflow», se ve una ilustración de bloques que se van uniendo, en vez de solo el círculo que gira.
- El README de GitHub estrena cabecera.
- Las ilustraciones y el icono se hicieron con la generación de imágenes de Codex.

## 0.29.2 — 2026-11-25
- En el «Workflow», ningún texto se sale de su tarjeta o de su bloque: se mide ya dibujado y, si no cabe, se corta con «…». El texto entero se ve al pasar el ratón.

## 0.29.1 — 2026-11-25
- La ventana «Actualizar» vuelve a tener una sola barra de desplazamiento, la de la lista de cambios: si no cabe, la lista encoge y los botones se siguen viendo.

## 0.29.0 — 2026-11-25
- En el «Workflow», al pasar el ratón por un bloque se iluminan sus conexiones y los bloques a los que llega, y lo demás se atenúa; dentro de un bloque, lo mismo con cada pieza. Así se sigue el flujo de una parte sin perderse.
- De cerca (nivel de detalle), pulsar una pieza enseña su archivo principal en el Explorador, ya seleccionado. No lo abre con su programa: en Windows, abrir un .js o un .bat lo ejecutaría.
- «Pruebas antes de terminar» reconoce también las pruebas lanzadas con Start-Process (con la salida a un archivo), con «$p = Start-Process …» y con «cmd //c» desde Git Bash: ya no pide pasarlas cuando ya se han pasado. El resultado lo saca de lo que se ve de su salida.

## 0.28.2 — 2026-11-25
- En el «Workflow», las líneas ya no van casi pegadas: las flechas que pasan por debajo de los bloques llevan sus tramos verticales bien separados y encajados unos dentro de otros, sin cruzarse, y dentro de cada bloque el pasillo entre piezas es más ancho y cada conexión va por su carril y a su propia altura, para seguirla con la vista.
- El botón «Stack Tecnológico» pasa a la esquina del mapa, en violeta para que se vea, y su recuadro se abre justo debajo.

## 0.28.1 — 2026-11-25
- Los mapas del «Workflow» hechos con una versión anterior se completan solos al entrar en el proyecto o abrir la ventana, con el modelo rápido y sin rehacerlos desde cero: así aparece el botón «Stack Tecnológico» también en los proyectos que ya tenían mapa.
- Cada tarea del «Workflow» usa su modelo: el primer mapa y «Rehacer», el de calidad (Codex con razonamiento medio o Sonnet); las actualizaciones, el rápido (Codex con razonamiento bajo o Haiku).
- Al actualizar un mapa ya no se pierden las reglas y bucles de sus piezas.
- Al entrar en un bloque del «Workflow», sus piezas salen del centro y se separan hasta su sitio, con un pasillo entre columnas por el que cada conexión interna va por su propio carril: ya no se pisan las líneas.
- Con Codex, el mapa lo hace gpt-6.2-sol (el más completo en una prueba de 5 modelos y esfuerzos): razonamiento medio para el primero, en segundo plano, y bajo para actualizarlo. Si tu cuenta no tiene ese modelo, usa el de Codex por defecto.

## 0.28.0 — 2026-11-25
- El mapa del «Workflow» se prepara solo al entrar en un proyecto (al abrir su pestaña o cambiar a ella): al pulsar «Workflow» ya está, sin esperar. Cada vez que vuelves a entrar se actualiza si el proyecto ha cambiado; con la ventana abierta, cada 5 minutos si hay cambios. Varios proyectos se hacen de uno en uno, sin tocar tu sesión de Claude.
- Sin Codex y con tu plan de Claude al 80 % o más, no se prepara solo: se hace al pulsar «Workflow».
- Botón «Stack Tecnológico» en el «Workflow»: abre un recuadro con qué está hecho el proyecto, su versión y para qué se usa cada pieza. Va cerrado de entrada para dejar todo el espacio al mapa; se cierra al pulsar fuera o con Esc.

## 0.27.1 — 2026-11-25
- El zoom del «Workflow» tiene cinco niveles: vista general, bloques, piezas, detalle y detalle ampliado. Cada pulsación de + o − va exactamente un nivel, los puntos de arriba dicen en cuál estás, y + y − se apagan al llegar al último y al primero. La rueda y el pellizco tampoco pasan de esos límites.

## 0.27.0 — 2026-11-25
- Botón «Workflow»: cómo funciona tu proyecto, en un mapa que cabe en una pantalla. De lejos ves los bloques y cómo se conectan; al acercarte, las piezas de cada uno; más cerca, qué hace cada pieza, lo que se repite solo (↻) y las reglas que niegan o condicionan la comunicación (✕). Rueda o pellizco para acercar, arrastra para moverte y pulsa un bloque para entrar.
- El mapa lo dibuja un modelo aparte, sin tocar tu sesión de Claude ni llenar su conversación: Codex si lo tienes (no gasta de tu plan de Claude) o, si no, Claude en un proceso propio. Se le envía un extracto del proyecto sin archivos .env, sin claves y con lo que parezca una contraseña tapado; queda en el «Log».
- Con la ventana abierta, cada 5 minutos se mira si el proyecto ha cambiado y solo entonces se actualiza el mapa. Sin Codex y con tu plan de Claude al 80 % o más, no se actualiza solo para no quitarle margen a tu trabajo.
- El «Log» pasa a la rueda de opciones, con su número de entradas.

## 0.26.0 — 2026-11-24
- ClaudHome trae de serie el plugin «frontend-design» de Anthropic, el más instalado de Claude Code: cuando pides una web, una app o una pantalla, Claude lo usa solo para darle un diseño pensado para lo que estás haciendo, en vez del aspecto genérico de una plantilla. No hay que instalar ni activar nada. Si ya lo tenías en tu Claude Code, se usa el tuyo.

## 0.25.3 — 2026-11-24
- El panel «Actividad» ya no se queda a medias: siempre ves lo último que llega, también cuando aparece la miniatura de una imagen, cuando sale abajo la línea de lo que está haciendo ahora o cuando la lista pasa de 150 líneas. Si subes a leer, no se te mueve; al volver abajo del todo, sigue otra vez solo.

## 0.25.2 — 2026-11-24
- En el panel del modelo, la casilla «Usar también en las sesiones nuevas» se queda marcada si la aplicaste (la pestaña sigue ese predeterminado), y debajo se ve cuál es el predeterminado de ahora («Ahora, en las sesiones nuevas: Opus 5.5 · esfuerzo muy alto»). Así se sabe que se ha guardado.

## 0.25.1 — 2026-11-24
- Pulsando el modelo de la barra inferior se elige el modelo (Opus, Sonnet, Haiku o Fable) y el esfuerzo (de bajo a máximo) de la pestaña. Se aplica reiniciando su sesión, que sigue con la misma conversación, y la pestaña lo recuerda. Solo cambia esa pestaña, salvo que marques «Usar también en las sesiones nuevas», que lo guarda como predeterminado de Claude Code. Si Claude está trabajando, se aplica cuando termine.

## 0.25.0 — 2026-11-24
- La barra inferior dice el modelo y el esfuerzo de razonamiento de la pestaña que estás viendo («Opus 5.5 · esfuerzo muy alto»), tal como los tiene su sesión; al pasar el ratón, el detalle y cómo cambiarlos (/model).
- Las fechas de los recuadros de Claude y Codex ya no llevan «se renueva»: con la fecha basta («Claude 50 % · viernes 27 a las 21:00»). Al pasar el ratón se sigue explicando.

## 0.24.9 — 2026-11-24
- La vista previa al pasar el ratón por una ruta tiene siempre el mismo tamaño (400 × 260, menos si la ventana es pequeña), sea una imagen ancha o alta, la página de un PDF o un texto: ni grande ni pequeña, y la imagen se ve entera.
- En el panel «Actividad», si ya se ve la miniatura, pasar el ratón por «aquí» o por ella no abre además la vista grande (sí la abre lo que no tiene miniatura, como una página). En la terminal, la vista previa al pasar el ratón sigue igual.

## 0.24.8 — 2026-11-24
- La barra inferior distingue a simple vista el gasto de cada uno: Claude en un recuadro terracota y Codex en uno verde agua, cada uno con su nombre, su barra de su color, el porcentaje y cuándo se renueva. Cerca del límite, el porcentaje pasa a ámbar y, muy cerca, a rojo con «⚠».
- Cuando Claude te enseña algo (una imagen, un PDF, una página o una web), el panel «Actividad» lo dice con «Pincha aquí para verlo»: «aquí» lo abre y, al pasar el ratón por encima, lo ves en grande. Solo archivos que existen, una vez cada uno; las webs, solo las de su respuesta final (no las que cita mientras trabaja).
- Debajo de «Pincha aquí», una miniatura de la imagen (o de la primera página del PDF): pulsándola se abre y, al pasar el ratón, se ve en grande.
- La vista previa también enseña las imágenes SVG.

## 0.24.7 — 2026-11-23
- «Codex asesora» no se olvida a mitad de trabajo: el aviso que le dice a Claude cuándo pedir a Codex una segunda opinión se vuelve a dar tras /clear (conversación nueva), cuando la conversación se resume (/compact o al llenarse) y, en conversaciones largas, cada 30 mensajes. Antes solo se daba al abrir la sesión.
- El panel «Actividad» cuenta cuando Claude resume la conversación para hacer sitio.
- La barra inferior solo muestra el uso semanal de Claude y de Codex, con barras más grandes para ver el gasto de un vistazo. El llenado de cada conversación ya se ve en la barrita de su pestaña, y sus tokens, al pasar el ratón por ella.

## 0.24.6 — 2026-11-23
- La barra inferior es más clara: el uso del plan y de la conversación se ven solo con su porcentaje (y cuándo se renueva), sin el número de tokens, y las barritas son más largas. Los tokens siguen al pasar el ratón por cada dato.

## 0.24.5 — 2026-11-23
- «Codex asesora» ahora entra cuando hace falta: con el interruptor encendido, ClaudHome le dice a cada sesión, con su primer mensaje, cuándo pedirle a Codex una segunda opinión por su cuenta (decisiones de arquitectura, seguridad, infraestructura, planes grandes y problemas que se resisten), y si lo apagas, que ya no lo haga. Antes Claude no lo veía si tenías muchos servidores MCP (sus herramientas se cargan bajo demanda): en una prueba real, ante una decisión de contraseñas y arquitectura, no consultaba a Codex; ahora sí.
- Codex razona lo que haga falta en vez de siempre al máximo: la revisión del código va a fondo en cambios de seguridad, despliegue o datos y en cambios grandes, y más ligera en cambios pequeños; la crítica de un plan, a fondo si el plan es largo; y en la segunda opinión, Claude elige la profundidad («rápida», «normal» o «a fondo») según la pregunta. Así las consultas sencillas tardan menos y gastan menos de tu plan de ChatGPT.
- Mientras Codex trabaja (asesora, critica un plan, revisa el código o dibuja), el punto verde y el nombre «Codex» de la barra superior laten, para que se note de un vistazo.

## 0.24.4 — 2026-11-23
- Las pestañas siempre caben en la barra superior: si al salir «Actualizar» (o con muchas pestañas o la ventana estrecha) no hay sitio, la barra se compacta poco a poco hasta que quepan: «Actualizar a vX» pasa a «Actualizar», desaparece el número de versión, las pestañas se estrechan más y, si hace falta, «Actualizar» y «Codex» se quedan solo con su icono y el nombre de la app se quita. Todo sigue diciendo lo suyo al pasar el ratón.
- La vista previa al pasar el ratón por una imagen o un archivo enseña solo lo que hay dentro, más grande y entero: la imagen completa (hasta 960 × 720, sin recortar), la primera página de un PDF o las primeras líneas de un texto, sin el nombre, el tamaño ni las medidas. Los archivos que no tienen nada que ver (solo el icono de su tipo) ya no sacan tarjeta. Ctrl+clic sigue abriéndolos.

## 0.24.3 — 2026-11-23
- El «100 %» de la barra inferior (tamaño del texto de la pestaña) ahora se cambia al pulsarlo: se abre un panel pequeño con «−» y «+» que lo bajan o suben de 10 en 10 % (de 60 a 240 %) y «Volver al 100 %». También vale la rueda del ratón sobre el número, además de Ctrl + y Ctrl −.

## 0.24.2 — 2026-11-23
- Las pestañas ya no quedan tapadas cuando aparece el botón «Actualizar» (ni con muchas pestañas abiertas): se estrechan para caber en el hueco que queda, acortando el nombre con «…» (entero al pasar el ratón). Solo en una ventana muy estrecha la fila se desplaza, siempre con la pestaña activa a la vista.

## 0.24.1 — 2026-11-23
- La actividad se activa o desactiva en la rueda de opciones («Actividad», activada de serie). Desactivada, Haiku no cuenta nada y no gasta.
- Ya no hay botón en la cabecera: con la actividad activada, una pestaña vertical en el borde derecho muestra u oculta la columna. Oculta, Haiku sigue contando (así, al volver a mostrarla, está todo), y un punto verde en la pestaña te dice que Claude está trabajando.

## 0.24.0 — 2026-11-23
- Nuevo panel «Actividad», a la derecha: te va contando, como lo haría un compañero y en palabras sencillas, lo que hace Claude en la pestaña. Qué archivos mira, qué cambia o crea, qué busca en internet, a qué agentes llama y qué le dicen, cuándo pasa las pruebas, qué le ha fallado y qué prueba en su lugar, y al final cómo ha quedado («Listo: …»). Cada línea ocupa como mucho dos renglones.
- Cada paso aparece al momento en gris y, a los pocos segundos, Haiku lo cuenta con sus palabras. Abajo ves lo que está haciendo ahora mismo y cuánto lleva («Pasando las pruebas · 12 s», «Esperando tu permiso», «Esperando al agente…»). Lo que pides queda como separador entre una tarea y otra.
- Se abre y se cierra con el botón «Actividad» de la cabecera (o con la X del panel). Mientras está abierto, Haiku gasta muy poco de tu plan; cerrado, no gasta nada y la app solo apunta los pasos con sus palabras fijas. Haiku siempre va con tu cuenta de Claude, nunca con una clave de API (que se cobraría aparte), y lo que parezca una clave o contraseña no se le pasa.

## 0.23.0 — 2026-11-23
- El botón «Optimiza» ya no está siempre a la vista: solo aparece cuando ClaudHome recomienda optimizar el proyecto, con el motivo al pasar el ratón.
- Recomendaciones más afinadas: cuando las señales de siempre (muchos cambios, archivos grandes, un mes sin optimizar) lo sugieren, Haiku lee los archivos que más han cambiado y dice si de verdad hace falta y por qué («calc.js repite el cálculo del IVA en tres sitios»). Si el código está limpio, no te molesta.
- Haiku solo se consulta de vez en cuando (una vez entre optimizaciones y, si dice que no, como mucho una vez por semana), sin herramientas y sin tocar nada; gasta muy poco de tu plan. No se le envían los archivos que llevan claves, y lo que lee queda en el «Log». Si no se le puede preguntar, valen las señales de siempre.

## 0.22.0 — 2026-11-23
- ClaudHome te avisa cuando conviene optimizar un proyecto: el botón «Optimiza» se pone en verde con la etiqueta «recomendado» y, la primera vez, te lo dice con un mensaje. Al pasar el ratón ves por qué. Nunca se lanza solo: lo pulsas tú cuando quieras, o en cualquier momento por tu cuenta.
- Lo recomienda tras muchos cambios de código (150) desde la última optimización, cuando un archivo de código pasa de 800 líneas o cuando hace un mes de la última y ha habido cambios. Lo calcula la app sola, sin gastar nada de tu plan.
- Si no te viene bien, «Ahora no» deja de recomendarlo durante 7 días. Al optimizar, la cuenta vuelve a cero, y lo que cambia la propia optimización no cuenta.

## 0.21.0 — 2026-11-23
- Nuevo botón «Optimiza» en la cabecera de cada sesión: Claude revisa todo el proyecto y lo mejora sin cambiar lo que hace (limpieza, orden, eficiencia y coherencia visual), solo y sin preguntarte nada hasta el final.
- Trabaja con red de seguridad: en una rama aparte de git (tu rama no se toca y no se sube nada), mide antes y después, pasa las pruebas tras cada cambio y deshace lo que falle, y al final pide una revisión independiente (a Codex, si lo tienes). Te deja un informe con las cifras de antes y después y la rama para que decidas si la unes.
- Antes de empezar te dice qué va a pasar y te pide confirmación. Si el proyecto no usa git, Claude lo activa primero; si tienes cambios sin confirmar, se guardan tal cual como punto de partida.

## 0.20.0 — 2026-11-23
- ClaudHome ocupa menos: la descarga de cada versión baja de 165 a 152 MB y el programa instalado, de 369 a 322 MB. Se han quitado los textos de Chromium en 53 idiomas que la app no usa; quedan el español y el inglés.
- Colores más coherentes: el verde de «activo o detectado», el ámbar de «ojo» y el azul de la app son el mismo en todos los sitios.
- Por dentro, el código está más ordenado para que sea más fácil de mantener y probar: el proceso principal se ha repartido en piezas más pequeñas, sobran menos líneas de estilos que ya no se usaban y hay pruebas nuevas para el indicador de Codex. Lo que hace la app no cambia.

## 0.19.1 — 2026-11-22
- El indicador de Codex ya no usa un reloj: cada cosa que hace tiene su propio icono animado, con el tiempo que lleva. El símbolo de código cuando revisa lo que ha cambiado Claude, una lista que se va marcando cuando critica un plan, un bocadillo cuando da una segunda opinión (un escudo si es de seguridad) y un pincel cuando genera una imagen.

## 0.19.0 — 2026-11-22
- Junto a la rueda de opciones aparece «Codex»: en verde si está detectado en este equipo con tu cuenta de ChatGPT, en gris si no está instalado y en ámbar si está instalado pero le falta iniciar sesión. Al pasar el ratón te dice cómo está; al pulsarlo abre sus opciones o, si no se puede usar, vuelve a comprobarlo.
- Mientras Codex trabaja se ve en qué: un reloj con las agujas girando cuando está asesorando a Claude (una segunda opinión, la crítica de un plan o una revisión) y un pincel pintando cuando genera una imagen. Junto a cada uno va el tiempo que lleva, y al pasar el ratón te dice para qué proyecto trabaja. Sustituye al punto verde de la rueda.
- Si Codex se acerca a su límite de uso (80 % o más), el nombre se pone en ámbar con el porcentaje al lado; si lo agota, en rojo. Así lo ves antes de que deje de asesorar.

## 0.18.0 — 2026-11-22
- Nueva buena práctica en todos tus proyectos: si Claude cambia código y el proyecto tiene pruebas, antes de terminar se le pide que las pase si no lo ha hecho después de su último cambio. Si fallan por su cambio, lo corrige; si fallan por otra cosa, te lo cuenta en vez de tocarlo; si su cambio no puede afectar a nada de lo que prueban, lo dice y termina.
- «Ha terminado» ya no esconde unas pruebas que fallan. La app sabe si las pruebas han pasado o han fallado: si fallan y Claude va a dar el trabajo por terminado, se le pide una vez que lo corrija o que te explique con claridad qué falla. Y si el turno acaba con las pruebas sin pasar, ClaudHome te lo avisa en pantalla.
- Reconoce las pruebas de proyectos de Node (npm, yarn, pnpm o bun), Python (pytest), Go, Rust, .NET, Maven, Gradle, Make, PHP y PowerShell (Pester), también en monorepos. Cada aviso sale como mucho una vez por turno, y con «Codex asesora» encendido, Codex revisa después de las pruebas.
- Arreglado: con el uso de Claude, el de Codex y el de la conversación, la barra inferior ocupaba dos o tres líneas. Ahora se queda siempre en una: si no cabe todo, primero quita la pista de atajos de teclado, después abrevia las fechas («renueva vie 27 21:00») y, en ventanas estrechas, deja solo los porcentajes; si aun así no cabe, recorta la parte izquierda antes que saltar de línea. El detalle completo sigue al pasar el ratón.

## 0.17.1 — 2026-11-22
- Si Codex no puede leer el proyecto (en Windows, cuando le falta configurar su zona protegida), ClaudHome te avisa y te dice cómo arreglarlo, en vez de dar por buena una revisión o una crítica que no ha podido mirar el código. A Claude también se le dice que esa segunda opinión no ha visto el código.
- La rueda de opciones avisa bajo «Codex asesora» si a Codex le falta esa configuración, y también al encenderlo.
- Fuera del modo planificación, cuando Claude prepara un plan para una tarea grande, le pide a Codex una segunda opinión antes de empezar. La crítica automática sigue siendo la de los planes que Claude presenta en modo planificación (Mayús+Tab).

## 0.17.0 — 2026-11-22
- La barra inferior muestra si hay Codex en este equipo y, con tu cuenta de ChatGPT, cuánto llevas gastado de su límite semanal y cuándo se renueva, junto al de Claude. Se actualiza al abrir la app, cada 10 minutos y justo después de cada consulta a Codex, sin gastar nada.
- Si Codex no está instalado, no tiene sesión o usa una clave de API, la barra inferior también lo dice.
- Nueva rueda de opciones en la barra superior: dentro están todos los interruptores (Resumido, Codex asesora, imágenes con Codex, micrófono y depuración), cada uno con una línea que explica para qué sirve. Así la barra superior queda para tus proyectos. Mientras Codex trabaja, la rueda lleva un punto verde.
- Como mucho 6 proyectos abiertos a la vez, para no saturar la barra superior. Si intentas abrir otro, ClaudHome te avisa de que cierres alguno: queda en «Recientes» con su conversación.

## 0.16.0 — 2026-11-22
- Codex pasa a ser el asesor de Claude. Si tienes Codex con tu cuenta de ChatGPT, Claude puede pedirle una segunda opinión cuando se enfrenta a una decisión importante o a un problema que no sale, en cualquier ámbito: código, seguridad, planes o flujos de trabajo. También puedes pedírsela tú: «pide una segunda opinión a Codex». Claude compara las dos opiniones y te da una sola recomendación, diciéndote en qué coinciden y en qué no.
- El interruptor «Codex revisa» pasa a llamarse «Codex asesora» y lo controla todo: segunda opinión, crítica de planes y revisión del código. Viene apagado: enciéndelo si quieres que Claude use Codex. Apagado, Claude no le consulta nada a Codex ni se gasta de tu plan; las imágenes siguen con su propio indicador.
- Con «Codex asesora» encendido, Codex también critica cada plan de Claude antes de que lo veas. Claude lo ajusta y te lo presenta con una sección «Segunda opinión (Codex)». Mientras tanto, la pestaña muestra «Codex está revisando el plan».
- Codex siempre trabaja en solo lectura y aislado (sin tu configuración de Codex ni sus servidores MCP, sin control del ordenador ni navegador): lee el proyecto para opinar, pero nunca cambia nada. Quien decide y actúa es Claude, y quien aprueba, tú. Lo que se le pregunta sale hacia OpenAI y queda en el «Log»; si lleva una clave, no se envía.
- El indicador de Codex de la barra superior muestra «Codex trabajando…» mientras da una opinión, critica un plan o genera una imagen.
- Arreglado: con Codex instalado con npm, una carpeta con espacios en su ruta, o en una unidad de red, podía hacer fallar la generación de imágenes.
- Si tu versión de Codex es demasiado antigua para asesorar a Claude, el indicador de Codex te pide actualizarla.
- Al apagar «Codex asesora» se para al momento lo que Codex estuviera haciendo para Claude.

## 0.15.1 — 2026-11-22
- «Codex revisa» comprueba justo antes de cada revisión que Codex tiene la sesión de tu cuenta de ChatGPT, sin riesgo de cerrarte la sesión de Codex si algún día usas una clave de API. Usa siempre el modelo que anuncia, aunque tu configuración de Codex diga otro.
- Si Claude ya ha confirmado sus cambios, o apagas el interruptor mientras se prepara la revisión, Codex no se lanza.
- «No he encontrado problemas» ya no se toma por un fallo de la revisión, y una respuesta que pide el código ya no se toma por «sin problemas».
- El aviso de claves detecta contraseñas que contienen palabras como «secret» o «test», y lo que se envía a Codex se comprueba también en los scripts de PowerShell en UTF-16 y en la línea de la función que git muestra junto a cada cambio.
- Con «Codex revisa» apagado, la app ya no hace ningún trabajo extra al editar.

## 0.15.0 — 2026-11-22
- Nueva buena práctica en todos tus proyectos: si Claude escribe en un archivo una clave o una contraseña (de Anthropic, OpenAI, GitHub, AWS, Google, una clave privada, una contraseña en el código o en una dirección de conexión…), en ese momento se le pide que la pase a un archivo `.env` que git no suba y que te lo cuente. Una clave que llega a GitHub hay que darla por robada, aunque se borre después.
- También avisa si un `.env` con claves no está en `.gitignore`. La app nunca guarda ni muestra la clave, y no confunde con claves los valores de ejemplo ni las variables de entorno.
- Nuevo interruptor «Codex revisa» en la barra superior, si tienes Codex con tu cuenta de ChatGPT. Encendido, cuando Claude termina un turno en el que ha cambiado código, Codex (su modelo más capaz, razonando a fondo) revisa esos cambios como segundo revisor. Si encuentra algo, Claude lo evalúa, corrige lo que sea un fallo real y te cuenta qué ha cambiado y qué ha descartado.
- Codex revisa todos los cambios sin confirmar del proyecto, también los tuyos; si encuentra algo en lo que Claude no ha tocado, Claude te lo comenta en vez de cambiarlo.
- La revisión añade entre medio minuto y unos minutos por turno y gasta de tu plan de ChatGPT, nunca una clave de API. Mientras dura, la pestaña muestra «Codex está revisando el código». Solo revisa una vez por turno, en los turnos empezados con el interruptor encendido, solo en proyectos con git y nunca al cerrar una sesión. Si pulsas Esc o cierras la pestaña, se para.
- Lo que revisa Codex sale hacia OpenAI: queda anotado en el «Log» antes de enviarse. Antes de cada revisión se comprueba exactamente lo que se va a enviar; si lleva una clave, o no se puede comprobar, no se revisa y te avisa. Como Claude, Codex puede abrir otros archivos del proyecto para entender los cambios. Codex no guarda la sesión, y el resultado completo de cada revisión queda en la carpeta de registros solo con la depuración activada.
- El aviso de archivos que crecen es más fiable: cuenta también los cuadernos de Jupyter (solo sus celdas de código), entiende las rutas relativas a la carpeta donde trabaja Claude y encuentra el archivo aunque Claude escriba uno enorme.
- Arreglado: un aviso de Claude que tardaba en responderse podía retrasar el siguiente, como el de «te necesita».

## 0.14.0 — 2026-11-21
- Nueva buena práctica en todos tus proyectos: cuando Claude edita un archivo de código que llega a 1 000 líneas, y otra vez cada vez que crece un 20 % más, te comenta al terminar si conviene partirlo en piezas más pequeñas. Solo avisa: no parte nada sin que se lo pidas.
- El aviso no salta con documentos, datos ni estilos, ni cuando Claude cambia el archivo con un comando de la terminal.

## 0.13.0 — 2026-11-21
- El recuento de tokens trabaja menos: tras cada respuesta mira solo las conversaciones de tus pestañas, y deja el repaso de todas las demás para una vez por minuto.
- Reorganización interna del código, sin cambios a la vista: la app es la misma, pero está dividida en piezas más pequeñas y pasa más comprobaciones automáticas antes de publicarse.
- Arreglado: al cerrar una pestaña quedaba guardado en memoria un dato suyo sin limpiar.

## 0.12.1 — 2026-11-21
- Arreglado: al descargar una actualización, la app iba acumulando avisos internos sin limpiar. La descarga terminaba bien, pero gastaba memoria de más mientras duraba.

## 0.12.0 — 2026-11-21
- Actualizar es mucho más rápido y ya no necesita Node.js: en vez de generar el programa en tu equipo, ClaudHome descarga la versión ya preparada (unos 160 MB), comprueba que ha llegado entera y la instala al reiniciarse. El botón muestra el avance de la descarga.
- Esta actualización es la última que se genera en tu equipo: a partir de la siguiente se nota el cambio.
- Para instalar ClaudHome en otro equipo basta con descargar el zip de la página de versiones de GitHub, descomprimirlo y abrir `Claudes.exe`.

## 0.11.0 — 2026-11-21
- Nuevo interruptor «Resumido» en la barra superior. Encendido, Claude responde corto y al grano. Apagado, como hasta ahora, explica sus decisiones y lo que va viendo del proyecto. Vale para todas las pestañas desde tu siguiente mensaje, sin reiniciar nada.
- Las sesiones llevan encendido «You should know», que viene con Claude Code: un agente aparte te avisa con una tarjeta cuando pasa algo que conviene saber y se te podría escapar.

## 0.10.0 — 2026-11-20
- Nueva animación al abrir ClaudHome: la carpeta del icono se dibuja con un trazo de luz y se abre, de dentro salen volando tus pestañas hasta su sitio y la carpeta y el nombre se encogen hasta la cabecera. Dura 2,5 segundos y no retrasa nada. Un clic o una tecla la saltan, y con «reducir animaciones» de Windows no aparece.
- El «Log» muestra al abrirlo solo lo del proyecto de la pestaña activa, aunque lo abrieras antes en otra pestaña. «Todos» enseña el de todos los proyectos, y la próxima vez vuelve a empezar por el proyecto.

## 0.9.0 — 2026-11-20
- Claude explica lo que hace: las sesiones llevan el plugin explanatory-output-style de Anthropic, y mientras trabaja Claude añade bloques «★ Insight» con el porqué de sus decisiones y lo que va viendo del proyecto. Gasta algo más de tokens. Necesita Git Bash, que se instala con Git para Windows.
- La barra inferior muestra el límite semanal de tu plan de Claude: el porcentaje usado, los tokens usados en la semana y cuándo se renueva. Si tu plan tiene también límite de 5 horas, se añade su porcentaje.
- Junto al llenado de la conversación aparecen los tokens que lleva usados, incluidos los de sus subagentes. Al pasar el ratón se ve el desglose de los tokens.

## 0.8.0 — 2026-11-20
- Las sesiones que llevan 45 minutos esperando tu mensaje en una pestaña que no estás viendo se duermen para liberar memoria: cada una ocupa en torno a 1 GB con sus servidores MCP. La conversación queda guardada y se retoma sola al abrir la pestaña.
- Nunca se duerme una sesión que está trabajando, que te necesita, que ha terminado sin que lo vieras, que tiene un error o que ha dejado algo en marcha (una tarea en segundo plano o programada). La barra inferior cuenta las sesiones dormidas.

## 0.7.0 — 2026-11-19
- Enlaces web en el contexto del proyecto: botón «Añadir enlace…» en el panel, o arrastra el enlace desde el navegador al panel o a la sesión. Cada enlace muestra el título de la página y Claude lo abre cuando le hace falta, sin pedir permiso.
- Si una página pide iniciar sesión, la tarjeta lo avisa: Claude no podrá leerla, así que conviene guardarla como PDF y añadir el PDF.
- Llenado de la conversación: una barrita en cada pestaña (verde, ámbar o coral) y el porcentaje en la barra inferior indican cuánto ocupa la conversación de su ventana de contexto, para saber cuándo usar `/compact` o `/clear`.
- El punto de cada pestaña dice más. Verde girando: está trabajando. Verde fijo: está activa, esperando tu mensaje. Verde parpadeando: ha terminado sin que lo vieras. Rojo parpadeando: te necesita. Ámbar: se ha detenido por un error. Gris girando: está arrancando o cerrándose. Punteado: no está iniciada.
- La pestaña ya no parpadea: el aviso lo da el punto. La barra inferior cuenta las sesiones que te necesitan, las que han terminado y las que tienen un error.
- Nuevo botón «Log»: muestra lo que sale de este equipo a través de Claude. Por un lado, lo que ha visto (archivos leídos, salidas de comandos, respuestas de los MCP), que se envía a Anthropic con la conversación. Por otro, lo que sale directamente a internet (páginas web, búsquedas, MCP remotos, comandos con red). Incluye el tamaño aproximado, filtros por pestaña, tipo y texto, y un archivo diario. Las contraseñas y los tokens se tapan.

## 0.6.1 — 2026-11-19
- Arreglado: cuando Claude escribía emojis (marcas de verificación, candados…), las tablas salían torcidas y algunas líneas perdían su primera letra, que aparecía al final de la línea anterior. La terminal cuenta ahora el ancho de los emojis igual que Claude Code y Windows Terminal.

## 0.6.0 — 2026-11-19
- Contexto del proyecto: el botón «Contexto» de cada pestaña abre un panel con una nota para Claude y los documentos (PDF, Word, imágenes, textos) y carpetas que debe tener presentes en todas las sesiones. Claude los lee cuando le hacen falta, sin pedir permiso.
- Al soltar archivos sobre la sesión puedes elegir entre pegarlos en el mensaje, como siempre, o añadirlos al contexto del proyecto.
- «Ver lo que recibe Claude» muestra exactamente lo que se le pasa. Si cambias el contexto con la sesión abierta, Claude se entera con tu siguiente mensaje.
- Se quita el botón «Nueva conversación»: `/clear` hace lo mismo, y la opción sigue en el menú del botón derecho de la pestaña.

## 0.5.0 — 2026-11-19
- La app pasa a llamarse ClaudHome: así aparece en la ventana, en la barra de tareas, en los avisos y en GitHub.
- Solo cambia el nombre que se ve. El ejecutable, las carpetas, tus pestañas y tus ajustes siguen igual.
- Cada 3 minutos, o al pulsar sobre el nombre, un arcoíris suave lo recorre.

## 0.4.0 — 2026-11-18
- Al pulsar «Actualizar» se muestran los cambios de todas las versiones posteriores a la tuya, agrupados por versión. «Update» la instala y «Cancel» lo deja como está: actualizar no es obligatorio.
- Tras pulsar «Update», la app genera la versión nueva en segundo plano y se reinicia solo al terminar. Si alguna sesión está trabajando, pregunta antes de cerrar.

## 0.3.0 — 2026-11-18
- Vista previa al pasar el ratón sobre una imagen pegada (`[Image #n]`) o sobre la ruta de un archivo: miniatura de las imágenes, primera página de los PDF, primeras líneas de los archivos de texto y, para lo demás, la miniatura de Windows o el icono.
- `Ctrl`+clic sobre la ruta o la imagen abre el archivo.
- Reconoce rutas con espacios y las que Claude parte en dos líneas, tanto las que pegas como las que escribe Claude.

## 0.2.0 — 2026-11-18
- Botón «Actualizar» cuando hay una versión nueva en GitHub: la descarga, genera el ejecutable, comprueba el acceso directo del escritorio y la instala al reiniciar.
- Dictado por voz: botón de micrófono en la barra superior. Activado, mantén pulsada la barra espaciadora para hablar.
- La versión de la app aparece junto al nombre «Claudes».

## 0.1.0 — 2026-11-10
- Primera versión: sesiones de Claude Code en pestañas con nombre y color, vista dividida, terminal extra, recientes, pegado de imágenes y archivos, cierre ordenado, imágenes con Codex y registro de depuración.
