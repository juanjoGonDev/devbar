# Changelog

Todas las novedades relevantes de DevBar. El formato sigue
[Keep a Changelog](https://keepachangelog.com/es/1.1.0/) y versionado semántico.

## [0.20.1] - 2026-12-24

### Corregido

- **Una acción temporal que termina bien ya no figura como fallida.** Si un
  asistente lanzaba por MCP una acción que se borra tras ejecutarse y esperaba
  a su resultado, recibía «detenida» y ningún código de salida aunque hubiera
  terminado con 0. Ahora recibe su estado, su código de salida y su log.
- **Tu IA ve cómo pide confirmación cada elemento.** Al listar los grupos por
  MCP, cada comando, acción y pre-script incluye el motivo de la confirmación,
  los segundos de espera y qué pasa si nadie responde.

## [0.20.0] - 2026-12-19

### Añadido

- **Los workflows ya no solo lanzan pre-scripts.** Un bloque puede ejecutar
  una acción, ejecutar otro workflow y esperar a su resultado, o arrancar,
  detener o reiniciar un comando.
- **Esperar a que un comando esté listo.** Al arrancar un comando (por
  ejemplo, un servidor de Node), el workflow espera a que esté listo antes de
  seguir: cuando escucha en un puerto, cuando escribe una línea concreta en el
  log o cuando pasa un tiempo, con un tiempo máximo opcional. Tú eliges si el
  comando sigue en marcha al terminar el workflow o si se detiene, solo cuando
  lo arrancó ese workflow.
- **Sin bucles.** DevBar no deja guardar ni importar un workflow que acabaría
  ejecutándose a sí mismo, directamente o a través de otros, y te dice qué
  cadena formaría el bucle.
- **Tu IA también puede hacerlo.** Por MCP, un asistente puede crear y
  modificar workflows con acciones, comandos y otros workflows, ve qué hace
  cada paso y, si borra un workflow, la confirmación te dice qué otros
  workflows lo llamaban. Un asistente limitado a algunos grupos no ve ni
  ejecuta un workflow que, aunque sea a través de otro, toque un grupo fuera
  de su alcance. Deshacer el borrado de una acción, un comando o un workflow
  devuelve también los pasos que lo usaban, y lo temporal que un workflow
  permanente sigue usando ya no se borra.
- **Panel «Añadir al workflow» más ordenado.** Cada sección y cada grupo se
  pliega y despliega con un clic; plegado, indica cuántos elementos guarda.
  DevBar recuerda lo que plegaste y, al buscar, abre los grupos que coinciden.
- **Comandos que terminan pero dejan algo en marcha.** En «Ciclo de vida»
  puedes indicar que un comando, como `docker compose up -d`, termina pero
  sigue en marcha fuera de DevBar. Le das una comprobación (por ejemplo,
  `docker compose ps --status running -q` con «Solo cuenta si muestra algo»)
  y un comando de parada (`docker compose down`). DevBar lo muestra en marcha
  mientras la comprobación pase, lo detecta al abrirse si ya estaba en marcha,
  «Detener» ejecuta su comando de parada y cerrar DevBar no lo detiene.
  Cualquier comando, también uno que se queda en marcha como
  `docker compose up`, puede tener comando de parada: «Detener» lo ejecuta
  después de parar el proceso. Si el comando pide confirmación antes de
  arrancar, también la pide antes de ejecutar su comando de parada. El
  diálogo dice quién pide la parada y, en modo autónomo, la IA puede
  responder la que ella misma provoca.
- **Más formas de saber que un comando está listo.** Un workflow puede esperar
  a que pase la comprobación del comando, y la espera por puerto ya funciona
  aunque el puerto lo abra otro proceso, como Docker (también `wait_for_port`
  por MCP).

## [0.19.0] - 2026-12-10

### Añadido

- **Terminal interactiva por defecto.** Los comandos, acciones y pre-scripts
  se ejecutan ahora en una terminal real, así que las herramientas que
  preguntan algo (instaladores, `y/n`, menús con flechas) muestran sus
  preguntas en lugar de colgarse o asumir «no». En la ventana de logs, el
  botón de terminal te deja escribir en el proceso, con colores y teclado
  completo; el mismo botón vuelve a la vista de líneas con filtros y
  búsqueda. Se desactiva en Ajustes › Ejecución, y cada elemento puede
  elegir su propio modo («Terminal interactiva» o «Clásico») si alguno se
  lleva mal con ella. Si la terminal no está disponible, DevBar usa el modo
  clásico y lo dice en el log.
- **Aviso cuando un comando espera respuesta.** Si un proceso se queda
  parado en una pregunta (`(y/n)`, «Press any key», una contraseña o un
  menú), DevBar abre un aviso con la pregunta: puedes responder desde ahí o
  abrir su terminal. Las contraseñas se piden en un campo oculto, se
  escriben directamente en la terminal y no se guardan. El aviso desaparece
  solo si el proceso sigue adelante o si respondes en la terminal.
- **`devbar ask`: cualquier proceso puede preguntarte.** Un script lanzado
  desde DevBar, o desde tu terminal, puede abrir un diálogo de DevBar con
  una confirmación, una elección o un texto, y recibir tu respuesta. El
  comando `devbar` se instala en tu PATH desde Ajustes › MCP.
- **Tu IA puede preguntarte con un diálogo de DevBar.** Un asistente
  conectado por MCP puede hacerte una pregunta (confirmar, elegir o
  escribir) y esperar tu respuesta.
- **Modo autónomo por asistente.** Puedes dejar que un asistente responda
  por ti, durante un tiempo, las confirmaciones y preguntas pendientes que
  le permitas (incluidas las que detecta la terminal, salvo contraseñas).
  Puede devolverte cualquier pregunta, y en la actividad se marca con
  «Auto» lo que respondió él.
- **Motivo de la confirmación y quién lo lanzó.** Un comando, acción o
  pre-script que pide confirmación puede guardar un motivo breve (hasta 140
  caracteres) que el diálogo muestra junto a quién lo lanzó: tú, su
  programación, el arranque de DevBar o el asistente de IA. El log del
  arranque también indica quién lo lanzó cuando no fuiste tú.

### Corregido

- **Los errores y avisos con colores vuelven a contarse.** Una línea como
  `ERROR: …` pintada en rojo por la herramienta ya cuenta como error, igual
  que sin colores.

## [0.18.3] - 2026-12-09

### Corregido

- **Encender o despertar el Mac ya no te propone reportar un error.** Si
  DevBar busca actualizaciones antes de que haya conexión, o la conexión
  todavía no responde, ya no muestra el aviso «DevBar ha detectado un
  error». Lo apunta en el registro como aviso y vuelve a comprobarlo en unos
  minutos.

## [0.18.2] - 2026-12-03

### Añadido

- **DevBar te avisa cuando detecta un error.** Si DevBar registra un error,
  aparece la notificación «DevBar ha detectado un error»; «Reportar…» abre
  «Reportar un fallo» con un informe sobre ese error que puedes revisar y
  editar, título incluido, antes de publicarlo. Cada error se ofrece una sola
  vez por sesión y, como mucho, verás un aviso cada 30 minutos.
- **Los fallos detectados esperan en la bandeja.** Lo que DevBar o tu IA
  proponen reportar se queda en una franja del menú de la bandeja, con
  «Reportar…» y «Descartar», hasta que lo envías o lo descartas, mientras
  DevBar siga abierto. Se guardan los 20 más recientes de cada tipo.
- **Tu IA puede proponerte reportar un fallo de DevBar.** Un asistente
  conectado por MCP que detecte un fallo de DevBar puede proponer el reporte:
  verás «<asistente> ha detectado un problema» y, al revisarlo, su texto
  aparece marcado como generado por IA y sin verificar. No se publica nada
  hasta que lo hagas tú. Como mucho, un reporte por asistente cada 5 minutos.
- **Elementos temporales para la IA.** Un asistente puede crear grupos,
  comandos, acciones, pre-scripts y workflows temporales, y DevBar los borra
  solo, sin pedirte otra aprobación y con la opción de deshacerlo. Por
  defecto se borran al cerrar DevBar (o al volver a abrirlo, si se cerró de
  golpe), pero la IA puede elegir otro momento: al terminar su sesión MCP,
  después de ejecutarse (al acabar una acción o un workflow, o al pararse un
  comando, ya sea en el acto o pasado un rato) o tras un plazo, que se
  cumple aunque DevBar haya estado cerrado entre medias. Un pre-script que
  aún use un workflow permanente se conserva. Mientras existen, se ven con
  un borde punteado en el menú de la bandeja y en Ajustes, y al pasar el
  ratón dicen qué IA los creó y cuándo se borrarán. La IA puede consultar
  qué le borró DevBar, con su definición, para volver a crearlo si aún lo
  necesita.
- **Formulario para reportar fallos en GitHub.** Quien reporte un fallo
  directamente en GitHub rellena las mismas secciones que el reporte de
  DevBar y el que propone la IA.

### Cambiado

- **«Reportar un fallo» enseña el issue como lo verás en GitHub.** Se abre
  con la vista previa: el título, la etiqueta y las secciones de la plantilla
  ya rellenas. «Editar» cambia el título y el texto, y eso es lo que se
  publica con `gh`, lo que se abre en el formulario de GitHub y lo que copia
  «Copiar markdown».

### Corregido

- **El selector de puertos ya no acumula puertos cerrados.** Si un comando
  abre puertos temporales y los cierra mientras sigue en marcha, desaparecen
  de la lista en unos segundos. Si uno vuelve a abrirse, reaparece. Los
  puertos que DevBar nunca llega a ver entre los procesos del comando, como
  los de un contenedor, se dejan de comprobar cuando responden dos veces
  seguidas: esos siguen en la lista hasta que el comando se para.
- **En Windows, DevBar ve los servidores que escuchan solo en IPv6.** Antes
  solo detectaba los puertos IPv4, así que un servidor de Node, Vite o Angular
  que escuchaba en `::1` solo aparecía si imprimía su URL en el log.

## [0.18.1] - 2026-12-02

### Corregido

- **La barra de búsqueda ya no tapa el log.** Ocupa su propia fila bajo la
  barra de herramientas en lugar de flotar sobre las líneas. En una ventana
  estrecha se reparte en varias filas y conserva los filtros de nivel, «Solo
  coincidencias» y las flechas. Las marcas de cada coincidencia tienen su
  propia franja a la derecha.

## [0.18.0] - 2026-12-01

### Añadido

- **Olvidar un cliente MCP revocado.** En Ajustes › MCP › Revocados, el menú
  «⋯» de cada cliente ofrece «Olvidar»: desaparece de la lista y, si vuelve a
  conectarse, DevBar lo trata como nuevo y te avisa para que lo apruebes.

### Cambiado

- **Los clientes MCP revocados ya no muestran el botón «Permitir…».** Sus
  acciones están todas en el menú «⋯»: «Volver a permitir…», «Renombrar» y
  «Olvidar».

## [0.17.0] - 2026-11-28

### Añadido

- **Instalar una actualización más tarde.** El aviso de nueva versión ofrece
  «Posponer…» para elegir cuándo instalarla: en 1 hora, esta noche, mañana u
  otra hora. DevBar para tus servicios de forma ordenada y la instala sola a
  esa hora; si el equipo estaba apagado o en reposo, pregunta al volver. Desde
  la bandeja y Actualizaciones puedes instalarla ya o cancelar la
  programación.
- **Lo que tenías en marcha vuelve tras actualizar.** El aviso de nueva
  versión incluye «Volver a iniciar lo que esté en marcha» (marcado por
  defecto, con cuántos servicios, acciones y workflows son): al reiniciarse,
  DevBar arranca de nuevo los servicios, repite las acciones en curso y lanza
  otra vez desde el principio los workflows que se estaban ejecutando. Vale
  también para una instalación pospuesta, y si lo desmarcas no se reanuda
  nada.
- **Tú decides cuánto tiempo vuelve lo que estaba en marcha.** En Ajustes ›
  General › Inicio, «Volver a iniciar lo que estaba en marcha» fija cuánto
  puede tardar DevBar en abrirse tras apagar el equipo, cerrar sesión o un
  cierre inesperado para recuperar tus servicios: «Nunca», si vuelves a
  abrirlo en 10 minutos (como hasta ahora) a 24 horas, o «Siempre». En macOS
  solo cuenta el cierre inesperado: apagar o cerrar sesión cierra DevBar como
  «Salir». Tras una actualización manda la casilla del aviso de instalación,
  y siempre hay al menos 30 minutos.
- **El reporte de fallos se crea completo con `gh`.** Si tienes la CLI de
  GitHub instalada y con sesión iniciada, «Reportar un fallo» te muestra
  antes el texto del informe que se publicará (puedes editarlo; al publicar
  se vuelven a quitar credenciales y rutas personales) y solo «Publicar en
  GitHub» crea la incidencia con tu cuenta. Sin `gh`, todo sigue como antes.
- **La versión de DevBar en cada línea de log**, en los errores recientes del
  reporte y en los logs del instalador, para distinguir qué versión escribió
  cada cosa tras una actualización.

- **Aviso cuando un asistente pide conectarse por MCP.** La primera vez que
  una IA se conecta a DevBar (y de nuevo si vuelve mientras sigue pendiente,
  como mucho cada 5 minutos) aparece una notificación del sistema; «Revisar»
  abre Ajustes › MCP para aprobarla o rechazarla.
- **Conectar DevBar pidiéndoselo a tu IA.** En Ajustes › MCP › Conectar un
  cliente, «Con tu IA» da un texto listo para pegar en el chat de tu
  asistente, con el comando exacto de tu instalación, para que se configure
  él solo.

### Cambiado

- **El proyecto usa pnpm 12.** Su configuración (versiones exactas, espera de
  3 días antes de instalar una versión nueva, parches de seguridad de
  dependencias) pasa a `pnpm-workspace.yaml`, que es donde pnpm la lee desde la
  versión 11. En la app no cambia nada; para compilar DevBar hace falta pnpm 12.

### Corregido

- **Una actualización en Windows ya no falla con «EPERM» al prepararse**
  cuando una copia anterior sigue abierta (por el instalador o el antivirus):
  DevBar reutiliza la copia ya verificada o la prepara en otra carpeta.
- **Los servicios se paran de forma ordenada en Windows.** Antes se mataban en
  seco; ahora todos sus procesos (también los que lanzan por su cuenta)
  reciben Ctrl+C y tienen hasta 5 segundos para cerrarse solos (por ejemplo,
  para terminar de escribir en una base de datos); después se cierra el grupo
  entero, sin dejar ninguno atrás. Mientras tanto aparecen como
  «Deteniendo…». Si DevBar se cierra de golpe, sus servicios se cierran con
  él. Las acciones y los pre-scripts no se meten en un grupo: lo que abren
  (un editor, una aplicación) sigue abierto aunque terminen; al pararlos
  también reciben primero Ctrl+C. Limitación conocida: un servicio
  que abre el navegador (por ejemplo con `--open`) cuando el navegador está
  cerrado lo cerrará al pararse o al cerrar DevBar; con el navegador ya
  abierto no pasa.
- **Al detener el control remoto se cierran sus conexiones abiertas**, en vez
  de quedar colgadas las pantallas conectadas a él.
- **En Windows y Linux, apagar o cerrar sesión para los servicios y guarda lo
  que estaba en marcha** para recuperarlo al volver (en Windows se fuerzan,
  porque el sistema no da tiempo a esperar). En macOS se trata como salir de
  DevBar. Al salir se cancelan las descargas de actualización en curso.

### Seguridad

- **Vulnerabilidad crítica corregida en `cross-spawn`**, que llega a la app
  con la librería de MCP: en Windows, un argumento manipulado podía ejecutar
  órdenes al lanzar un `.bat` o `.cmd`. DevBar no lanza procesos con ella, pero
  la versión vulnerable ya no se incluye.

## [0.16.1] - 2026-11-28

### Seguridad

- **Vulnerabilidad corregida en `minimatch`**, que usan las herramientas de
  empaquetado (electron-builder) y de lint. No forma parte de la app, así que
  en DevBar no cambia nada; con esto el proyecto se queda sin alertas de
  seguridad abiertas.

## [0.16.0] - 2026-11-28

### Añadido

- **72 iconos nuevos** en el selector de iconos, de la última versión de
  Lucide (un destornillador, una chaqueta o una caseta de perro, entre otros),
  y también se encuentran buscando en español.

### Cambiado

- **Electron 45 (Chromium 156).** DevBar se actualiza de Electron 43 a 45,
  con Chromium 156 y Node 24.
- **Requiere macOS 13 Ventura o posterior.** Electron 45 ya no funciona en
  macOS 12 Monterey; si usas esa versión, quédate en DevBar 0.15.3, que ya no
  instala por su cuenta una versión que tu Mac no puede abrir.
- **«Reportar un fallo» espera a tener el informe copiado.** El informe ya
  está en el portapapeles antes de que se abra el navegador; si no se puede
  copiar, no se abre una incidencia vacía y DevBar avisa del error. «Copiar
  reporte» y «Copiar comando» (en Actualizaciones) también avisan si la copia
  falla.

### Eliminado

- **Builds de Linux ARM de 32 bits (armv7).** Electron 45 ya no los publica,
  así que dejan de existir el AppImage y el .deb `armv7`. En una Raspberry Pi
  hace falta un sistema de 64 bits (`arm64`), que sigue disponible.

### Seguridad

- **Vulnerabilidades corregidas** en Electron, en el servidor MCP (`hono` y
  `@hono/node-server`), en la validación de la configuración y de las
  peticiones MCP (`fast-uri`) y en dependencias de las herramientas de
  compilación, empaquetado y pruebas (`undici`, `vite`, `@electron/asar`,
  `glob`).

## [0.15.3] - 2026-11-25

### Corregido

- **DevBar ya no prepara una actualización que tu macOS no puede abrir.**
  Antes de preparar una versión nueva, comprueba qué macOS necesita; si tu Mac
  tiene uno más antiguo, mantiene la versión actual y te avisa de cuál hace
  falta, también si pulsas «Reintentar». Así, en macOS 12 Monterey DevBar se
  queda en 0.15.3 en lugar de instalar la 0.16.0, que requiere macOS 13
  Ventura o posterior. Si DevBar no puede actualizarse solo (por ejemplo,
  porque está en una carpeta donde no puede escribir), te sigue ofreciendo el
  .dmg para instalarlo a mano, y ahí no comprueba la versión de macOS.

## [0.15.2] - 2026-11-19

### Corregido

- **La configuración ya no se abre sola cuando un asistente se conecta por MCP.**
  Algunos clientes (como Codex en Windows) arrancan el servidor MCP de DevBar
  sin la variable `ELECTRON_RUN_AS_NODE` que incluye la línea de Ajustes › MCP.
  Entonces DevBar arrancaba como una segunda copia de la app, y la que ya
  estaba abierta mostraba la configuración en cada conexión. Ahora DevBar
  reconoce esa línea y arranca el servidor MCP igualmente. En Windows, lo
  ejecuta en un proceso Node con los flujos de entrada y salida heredados,
  para que el asistente también consiga conectarse.
- **Abrir DevBar cuando ya está abierto ya no le borra el log.** Ese segundo
  arranque rotaba el `app.log` de la copia en marcha, y «Reportar un fallo» se
  quedaba sin su historial reciente.

## [0.15.0] - 2026-11-17

### Añadido

- **Actualizaciones automáticas, con permiso.** DevBar busca las nuevas
  versiones en segundo plano. Donde puede sustituirse a sí misma (macOS y
  Windows instalados, y la AppImage en Linux) también las descarga y
  prepara, y cuando una está lista te lo pregunta con una ventana que
  aparece por encima de todo, como la confirmación de los scripts, y que
  solo se acepta con un clic: «Reiniciar e instalar» la instala y vuelve a
  abrir DevBar; «Ahora no» la deja para más tarde en Acerca de. Nunca
  reinicia por su cuenta, e instalarla desde Acerca de o desde el menú de la
  barra también pregunta con esa ventana. Con el paquete .deb de Linux, o
  si la app no puede sustituirse, avisa de la nueva versión y se instala
  desde Acerca de, como hasta ahora. Se activa o
  desactiva en Ajustes › General › Actualizaciones (activado por defecto);
  desactivado, solo busca cuando pulsas «Buscar ahora».

## [0.14.0] - 2026-11-03

### Añadido

- **Servidor MCP.** Los asistentes de IA (Claude Code, Claude Desktop, Cursor
  u otros) pueden usar DevBar: ver el estado y los puertos, leer y buscar en
  los logs, arrancar, parar y reiniciar comandos, lanzar acciones y workflows
  y editar la configuración (grupos, comandos, acciones y workflows, con su
  icono, color y carpeta, e importar y exportar). Está apagado por defecto y se
  activa en Ajustes › MCP, que también da el comando para conectar cada
  cliente. Solo acepta conexiones de este equipo, y cada una debe presentar
  un token que DevBar renueva en cada arranque.
- **Permisos por cliente.** Cada cliente nuevo queda pendiente hasta que lo
  permites, y eliges qué puede hacer (lectura, control, workflows,
  configuración), a qué grupos accede, si se ocultan los secretos de los logs
  y cuándo pide confirmación, y le pones el nombre que quieras. Puedes
  revocarlo en cualquier momento.
- **Confirmación con diff y deshacer.** Por defecto, un cambio de
  configuración se confirma en DevBar mostrando exactamente qué cambia y el
  motivo que da el asistente; si no respondes, se rechaza solo. Para cada
  cliente puedes elegir, tras aceptar un aviso, que no pregunte o que pregunte
  solo la primera vez. Antes de aplicarlo se guarda una copia, y la pestaña
  Actividad registra cada llamada y permite deshacer los cambios. Puedes
  buscar en toda la actividad, filtrar cada columna como en una hoja de
  cálculo (también por fecha y hora), ordenar por varias columnas a la vez y
  recorrerla por páginas. Puedes seleccionar entradas (también de varias
  páginas, o todas las que coinciden) para deshacerlas o eliminarlas, siempre
  con confirmación; borrar lo que coincide con los filtros, un rango de fechas
  o todo el historial, y elegir a los cuántos días se borran solas las
  entradas (30 por defecto, hasta 365).

## [0.13.0] - 2026-11-16

### Corregido

- **Barras de progreso en el log.** Las líneas que una herramienta reescribe
  en su sitio con un retorno de carro, como el progreso de una subida o una
  descarga (`aws s3 cp`, `curl`…), se ven ahora como una sola línea que se va
  actualizando, igual que en una terminal, en vez de cientos de líneas
  repetidas. Si esa línea es un aviso o un error, cuenta una sola vez. Vale
  para la ventana de logs, el log de cada script de un workflow y el móvil.

- **El terminal de los workflows es la ventana de logs.** El log oscuro bajo
  el lienzo de un workflow muestra ahora las mismas líneas que la ventana de
  logs para ese script, y de la misma forma: los mismos colores para avisos y
  errores, el JSON coloreado y desplegable, las trazas de error plegadas, las
  barras de progreso que se refrescan en su sitio y el seguimiento del final
  (que se detiene si subes a leer). Va en directo, en vez de refrescarse cada
  segundo, y conserva la línea «Directorio» del principio. Un script que aún
  no ha empezado en la ejecución actual lo dice, en vez de enseñar la salida
  de la anterior.

- **Sin líneas en blanco al arrancar una shell lenta.** Las líneas vacías que
  deja un `.zshrc` que tarda en cargar ya no aparecen en el log, tarde lo que
  tarde: se descartan hasta que el proceso escribe su primera línea de verdad.

- **Pestañas del terminal de workflows.** Pulsar una pestaña ya no hace
  aparecer barras de desplazamiento.

## [0.12.0] - 2026-10-17

### Añadido

- **Puertos de cada comando.** DevBar detecta en qué puertos escucha cada
  comando en marcha, tanto por lo que anuncia en su log («Local:
  http://localhost:5173/») como por los sockets de su árbol de procesos, y
  distingue si es una página web, una API o otro servicio (como Postgres).
  Cada comando tiene además un enlace configurable (automático, una URL propia
  o ninguno) que abre la página en el navegador.

- **Programar «Cada…».** Además de «A una hora», comandos, acciones y
  workflows pueden repetirse cada N minutos, horas o días, opcionalmente solo
  dentro de una franja horaria (también de noche, cruzando la medianoche) y
  en los días de la semana que elijas, sin escribir cron. El editor muestra la
  programación en palabras («Cada 15 minutos, de 9:00 a 18:00, de lunes a
  viernes») y las próximas ejecuciones, que son exactamente las que se lanzan.
  Si una ejecución sigue en marcha cuando toca la siguiente, esa se salta y
  queda anotada en el log; al despertar del reposo se recupera como mucho una.

- **Workflows: varios, cada uno con su desencadenante.** Los pre-scripts se
  organizan ahora en workflows, con una lista propia en Ajustes para buscarlos,
  filtrarlos, crearlos, duplicarlos y activarlos o desactivarlos. Cada uno se
  lanza al arrancar DevBar (solo uno puede hacerlo, y es el que esperan los
  grupos que lo piden), de forma programada por días y hora o «cada N
  minutos/horas», o a mano desde la barra o el móvil, con confirmación
  opcional. El pipeline que tenías se convierte en el workflow «Arranque».

- **Editor visual de cada workflow.** Un lienzo donde cada pre-script es un
  nodo que unes con flechas para decir qué espera a qué; varias ramas o un
  marco «En paralelo» corren a la vez. Con zoom, minimapa, orden automático y
  creación de pre-scripts desde el propio lienzo.

- **Ejecuciones en vivo.** Ejecuta o detén un workflow desde la lista o el
  editor y sigue cada nodo en el lienzo: en espera, ejecutándose, correcto,
  con avisos, con error u omitido. «Todos OK» decide si un fallo dentro de un
  marco para el resto, y puedes reintentar desde el bloque que falló. Un panel
  de logs muestra la salida de cada script mientras corre.

- **Pestañas «Grupos | Workflows» en la barra.** Bajo la cabecera, un
  selector cambia entre tus grupos (con cuántos se ven) y tus workflows (con
  cuántos están en marcha). En Workflows, el que está en curso aparece
  primero, con su progreso y un botón para detenerlo; debajo, los manuales y
  los programados (con su próxima ejecución o su último resultado), cada uno
  con su botón ▶. Encima de cada lista, «Gestionar workflows ›» y «Gestionar
  grupos ›» abren sus ajustes. La barra recuerda la última pestaña y, si no
  hay ningún workflow que mostrar, enseña solo los grupos.

- **Workflows ocultos, como los grupos.** Con el ojo de su fila en Ajustes,
  un workflow se oculta a la vez en la barra y en el móvil sin dejar de
  funcionar. Si quieres tenerlos a mano, activa «Mostrar workflows ocultos
  plegados» en Ajustes › General › Panel de la barra y aparecerán al final
  bajo «N oculto(s)». Uno en marcha se ve siempre.

- **Grupos ocultos en la barra.** Un grupo puede ocultarse de la lista de la
  barra sin dejar de funcionar (con el ojo de su fila en Ajustes o desde su
  cabecera): queda plegado al final bajo «N oculto(s)», en la barra y en el
  móvil. Si prefieres no verlos ni plegados, desactiva «Mostrar grupos
  ocultos plegados» en Ajustes › General › Panel de la barra.

- **Botón «Nuevo grupo» al principio de la lista.** Sustituye al antiguo
  «+ Añadir» de la cabecera, así la lista de grupos empieza más arriba y
  aprovecha el espacio. Sigue a mano con la lista plegada, solo con el icono.

- **La lista de grupos se puede ensanchar.** Arrastra el separador entre la
  lista y el editor (o usa las flechas del teclado sobre él) y DevBar recuerda
  el ancho. Si no la tocas, se ajusta sola al nombre de grupo más largo; un
  doble clic en el separador vuelve a ese ajuste automático.

- **Actividad por tiempo en la ventana de logs.** Bajo la barra, una franja de
  barras muestra cuántas líneas hubo en cada tramo de tiempo, en rojo si hubo
  errores y en ámbar si hubo avisos; el tramo que estás viendo va en azul.
  Respeta la búsqueda y el filtro de nivel. Al pasar por encima ves el tramo y
  sus números, y al pulsar saltas a su primera línea. Se oculta desde «⋯ ›
  Mostrar actividad».

### Cambiado

- **Barra de la ventana de logs más clara.** A la izquierda, qué estás viendo
  («Grupo › Servicio»), cuánto lleva en marcha y su puerto; a la derecha, solo
  iconos: Reiniciar, Parar/Iniciar, Buscar, Silenciados (con su número) y «⋯».
  «Auto-scroll» y «Pausa» son ahora un solo botón: «En directo» sigue el
  final; al subir o pulsarlo pasa a «En pausa · N nuevas», y pulsarlo de nuevo
  te devuelve al final. En ventanas estrechas la barra se recoge y lo que no
  cabe pasa al menú «⋯».

- **Buscar dentro del log, como en un editor.** Cmd+F (Ctrl+F) abre un
  buscador flotante sobre el log que resalta todas las coincidencias sin
  ocultar el resto, con «3 de 27», anterior/siguiente, distinguir mayúsculas,
  palabra completa y expresiones regulares, y marcas en el borde para saltar a
  cada una. Lleva dentro los filtros «Todo», warnings y errores, y «Solo
  coincidencias» para ver únicamente las líneas que coinciden.

- **Lista de servicios más compacta en los logs.** Cada servicio ocupa una
  línea: su punto de estado y los avisos y errores solo si los hay. En cada
  grupo van primero los que están en marcha y después, atenuados, los parados;
  si hay más de tres parados, el resto se pliega en «+ N parados». La cabecera
  del grupo dice cuántos van en marcha («1/8») y ⌘K (Ctrl+K) lleva al
  buscador de servicios.

- **Líneas de log más fáciles de leer.** Cada línea lleva una columna con su
  nivel (INF, DBG, WRN, ERR), con la hora atenuada delante; las de depuración
  se ven atenuadas, y los warnings y errores llevan solo una fina barra a la
  izquierda en lugar de teñir toda la fila. Lo que coincide con la búsqueda
  queda resaltado dentro de la línea.

- **Los stack traces se pliegan.** Las líneas de un stack (`at …` de Node o
  Java, `File "…", line N` de Python, `... N more`) quedan recogidas bajo la
  línea a la que pertenecen como «+N líneas de stack», con el primer frame a
  la vista. Un clic (o Intro) lo despliega y sigue desplegado aunque lleguen
  líneas nuevas; si buscas algo que está dentro de un stack plegado, se
  muestra.

- **Las líneas JSON se leen como JSON.** Una línea que es un objeto JSON
  (aunque lleve delante un prefijo como `[pid]`) se muestra coloreada en una
  sola línea, recortada con «… ▸ JSON»; al pulsarlo se abre debajo, con
  sangría. Copiar sigue copiando la línea original.

- **Acciones al pasar el ratón por una línea.** Arriba a la derecha de la
  línea aparecen «Copiar línea», «Silenciar» (abre el popover de silenciados
  con esa línea como borrador, o quita el silencio si ya lo estaba) y
  «Filtrar por esto», que busca el texto que tengas seleccionado o, si no,
  la palabra más significativa de la línea. Sustituye al icono de silenciar
  que se veía siempre en warnings y errores.

- **Pie de la ventana de logs con más contexto.** Dice cuántas líneas hay y
  cuántas están silenciadas («1192 líneas · 3 silenciadas»), y a la derecha
  ofrece «Ajustar líneas» (desactívalo para ver cada línea en una sola fila y
  desplazarte en horizontal) y «Hora: absoluta/relativa», que cambia la hora
  de cada línea por «hace 12 s» y la mantiene al día. Ambas opciones se
  recuerdan.

- **Silenciados, en un popover sobre el log.** En la ventana de logs, el
  botón de la campana (con cuántas reglas hay) abre un popover flotante que no
  le quita ancho al log; se cierra con Esc o pulsando fuera. Al escribir un
  patrón (texto o, con «.*», regex) ves al momento cuántas líneas de este log
  silenciaría, y en el log se atenúan con lo que coincide resaltado; eliges
  «warnings» o «errores» y «Silenciar N» (o Intro) lo añade. Debajo, una sola
  lista con las reglas de ambos niveles, cuántas líneas coincide cada una y,
  al pasar el ratón, cuáles; y los interruptores «Todos los warnings» y «Todos
  los errores». El botón de silenciar de una línea ya no guarda al instante:
  abre el popover con esa línea como borrador para que veas qué más
  silenciaría. El feed de líneas silenciadas desaparece; la vista previa al
  pasar el ratón cumple su papel.

- **El móvil se navega con un menú lateral.** La barra de pestañas de abajo
  deja paso a un menú que se abre con el botón ☰ o deslizando el dedo desde
  el borde izquierdo, y se cierra deslizando hacia la izquierda, tocando
  fuera o con Escape. Cada pantalla lleva su título arriba y, a la derecha, la
  campana de Avisos con los que tienes sin leer. Los workflows tienen ahora
  pantalla propia: «En curso», con su progreso, el tiempo que llevan y un
  botón para detenerlos, y «Disponibles», con cómo se lanzan, su último
  resultado y su botón ▶. Un punto azul en el ☰ avisa de que hay uno en
  marcha, y el móvil recuerda la última pantalla que abriste.

- **«Restablecer posición».** El botón que devuelve el panel de la barra junto
  al icono (en su cabecera y en Ajustes › General) se llama ahora así y lleva
  un icono de localizar.

- **Selector de tema con vista previa.** Automático, Claro y Oscuro son ahora
  tarjetas con una ventana en miniatura de cada aspecto y su icono, y la
  sección General se presenta en listas agrupadas al estilo de macOS.

- **«Acerca de» renovado.** El icono de la app, la versión y el sistema en el
  centro; debajo, una tarjeta de actualizaciones con un indicador de estado (al
  día, disponible, en curso o con error) y cuándo fue la última búsqueda, las
  novedades de la versión instalada con acceso al historial completo, y los
  enlaces a GitHub, a las notas de la versión y para reportar un fallo.

- **Notificaciones y Copias de seguridad, rediseñadas.** Notificaciones
  muestra una vista previa del aviso y separa el interruptor de las acciones
  del sistema (enviar una prueba, abrir los ajustes de permisos). Copias de
  seguridad presenta Exportar e Importar en dos tarjetas y recuerda que antes
  de importar se guarda una copia automática.

- **Cabecera del grupo en Ajustes › Grupos.** Arriba, el icono, el nombre
  (editable ahí mismo) y debajo su carpeta y la rama actual. Una pastilla
  dice «N en marcha» o «Parado», el ojo lo oculta o muestra en la barra, y el
  menú «⋯» permite duplicar el grupo (la copia no arranca nada sola) o
  borrarlo.

- **Pestañas en el detalle del grupo.** «Procesos» (comandos y acciones),
  «Pre-scripts», «Entorno» y «Ajustes», cada una con cuántos elementos tiene.
  Se manejan con las flechas del teclado y la ventana recuerda la última que
  abriste. Borrar una variable de entorno ya marca el grupo como modificado.

- **Listas de comandos, acciones y pre-scripts más limpias.** Cada lista
  lleva su título con el total y un «Añadir» a la derecha, y sus filas van en
  una sola tarjeta: icono, nombre, la orden en monoespaciada y etiquetas
  compactas («Auto», el horario como «L–V 08:00», un punto verde si está en
  marcha). Pulsar la fila abre el editor; el rayo, Editar y el menú «⋯»
  (Duplicar, Borrar) aparecen al pasar el ratón o con el teclado.

- **Pestaña «Ajustes» del grupo, en tarjetas.** General (nombre, carpeta con
  «Elegir…» y el modo como «Varios | Uno»), Comportamiento (esperar al
  workflow de arranque, silenciar warnings o errores, visible en la barra y el
  móvil) y Zona de peligro, con «Borrar grupo…». El botón de borrar del final
  desaparece, y la barra de guardado marca con un punto cuándo hay cambios.

- **Editor de comandos, acciones y pre-scripts en un panel lateral.** Se
  abre desde la derecha sobre el fondo atenuado. Arriba dice qué editas y de
  qué grupo («PRE-SCRIPT · BACK») con el nombre en vivo; el icono se elige
  pulsando su recuadro. El comando va en un campo oscuro monoespaciado con
  «Se ejecuta en …» debajo, y el resto se agrupa en secciones plegables
  (Variables de entorno, Ejecución, Programación, Logs y detección,
  Argumentos adicionales) que resumen su contenido y recuerdan cuáles dejaste
  abiertas. Abajo, «Eliminar» (con confirmación), Cancelar y Guardar, también
  con Cmd+S (Ctrl+S); Escape lo cierra y, si hay cambios sin guardar, pregunta
  antes de descartarlos.

### Corregido

- **El cursor ya no parpadea al pasar por encima de los botones.** La mano
  aparecía y al instante volvía a ser la flecha en los controles con
  descripción emergente.

- **Varias confirmaciones seguidas en el móvil.** Cuando dos scripts pedían
  confirmación a la vez, la segunda ventana no respondía a los botones y había
  que recargar la página.
- **Menos falsos avisos y errores en los logs.** La detección por defecto ya no
  marca rutas ni nombres de archivo (`src/errors/`, `error-handler.ts`,
  `--no-warnings`) ni resúmenes como «0 errors» o «no warnings»; sí reconoce
  `TypeError:`, `npm ERR!`, `FATAL` o `DeprecationWarning:`. Los comandos que
  usaban la detección por defecto antigua pasan a la nueva; las expresiones
  personalizadas no cambian.
- **La ventana de logs muestra el servicio que abres.** Al abrirla desde la
  barra, un workflow o una notificación, la lista lateral se desplaza hasta el
  servicio (o el grupo) elegido y despliega su grupo si estaba plegado, también
  cuando la ventana ya estaba abierta.

## [0.11.0] - 2026-10-10

### Añadido

- **Control remoto: maneja DevBar desde el móvil en tu red local.** En
  Configuración hay una sección nueva, «Control remoto», con un interruptor
  «Permitir control remoto» que viene **desactivado**: hasta que lo enciendes,
  DevBar no abre nada en la red. Al activarlo se ve la dirección del equipo
  (por ejemplo `192.168.1.20:47821`) y si el servicio está activo; si el
  puerto ya lo usa otra aplicación, lo dice ahí mismo y puedes cambiarlo desde
  ahí.

- **Cifrado de extremo a extremo, con una clave nueva en cada conexión.** Lo
  que viaja entre DevBar y tus dispositivos —el estado, los logs, las órdenes,
  los avisos— va cifrado de extremo a extremo, y cada conexión estrena sus
  propias claves: lo que alguien pudiera grabar hoy en la red no le sirve
  mañana. Al escanear el QR de vinculación, el móvil se queda con la clave de
  tu ordenador y en cada conexión comprueba que sigue hablando con él.

- **Verifica la conexión como en WhatsApp.** Cada dispositivo vinculado tiene
  su «Código de seguridad»: seis grupos de cifras y un QR en Configuración ›
  Control remoto, y los mismos seis grupos en el móvil, en Ajustes ›
  Seguridad. Escanea el QR con la cámara del móvil y, si todo coincide, el
  dispositivo pasa a «Verificado» en los dos lados; si no coincide, el móvil
  lo dice bien claro y no marca nada.

- **Renueva las claves cuando quieras.** Desde el móvil, «Renovar claves de
  este dispositivo»; desde el ordenador, «Renovar clave del equipo» en
  Seguridad. Después de renovar, el dispositivo deja de estar verificado.
  Si cambias la clave del ordenador, cada móvil se detiene y te avisa de que
  la clave ha cambiado hasta que escanees su nuevo código de seguridad.

- **Sabes quién se conecta.** Cuando un dispositivo vinculado se conecta,
  DevBar te avisa en el ordenador («iPhone de Ana» se ha conectado desde
  192.168.1.40) con un botón «Ver dispositivos», y los demás móviles lo ven en
  «Avisos». Avisa la primera vez y después de diez minutos sin conexión, no en
  cada recarga; puedes apagarlo en Seguridad con «Avisar cuando un
  dispositivo se conecte». Si un dispositivo se conecta desde una IP que no
  había usado antes, DevBar te lo dice siempre, con ese interruptor apagado
  y aunque acabara de conectarse: «iPhone de Ana» se ha conectado desde una
  IP nueva (192.168.1.57). Si no has sido tú, desvincúlalo.

- **Tus grupos, en el bolsillo.** Con el móvil vinculado abres la dirección en
  el navegador y ves lo mismo que en la barra: cada grupo con su rama y sus
  servicios, cuánto llevan en marcha, cuántos warnings y errores acumulan y el
  total de todo el equipo. Desde ahí arrancas y paras cada servicio, lanzas
  sus acciones, ejecutas el pipeline, cambias de rama (DevBar para y vuelve a
  arrancar los servicios del grupo, como en la barra) o, con «Detener todo»,
  paras todo lo que esté en marcha. Todo se actualiza solo al momento, sin
  recargar; si se corta la red, la página dice «Reconectando…» y vuelve en
  cuanto puede.

- **Añádela a la pantalla de inicio.** Desde el navegador del móvil, «Añadir
  a pantalla de inicio» deja un icono de DevBar que abre el panel
  directamente. Necesita estar en la misma red que el ordenador: sin conexión
  con él no hay nada que mostrar.

- **Los logs, también desde el móvil.** La pestaña «Logs» muestra las últimas
  líneas de cualquier comando o acción y sigue añadiendo las nuevas en
  directo, con filtros para ver solo los warnings o los errores y botones para
  reiniciar, detener o iniciar el proceso. Mientras lees más arriba no te
  arrastra al final; «Ir al final» te devuelve.

- **Responde desde el móvil a los scripts que piden confirmación.** Cuando un
  comando, una acción o un paso del pipeline pregunta «¿Ejecutar…?», el móvil
  pregunta lo mismo, con su cuenta atrás en el botón que gana si nadie
  contesta. Vale la primera respuesta: si contestas en el móvil, el diálogo
  del ordenador se cierra solo, y si contestas en el ordenador, el móvil te
  lo dice y cierra el suyo.

- **Avisos en el móvil.** La pestaña «Avisos» recoge lo que DevBar te va
  contando —acciones que terminan o fallan, el pipeline, las acciones
  programadas, las actualizaciones—, agrupado por día y con un contador de
  los que aún no has leído en ese dispositivo.

- **Ajustes y actualizaciones desde el móvil.** En «Ajustes» puedes cambiar
  si DevBar se inicia al arrancar el sistema, si avisa al terminar las
  acciones y si silencia los warnings o los errores. Si hay una versión nueva
  ya descargada, «Actualizar» la instala desde el móvil: DevBar se reinicia
  en el ordenador y la página se reconecta sola. Si la actualización tiene
  que instalarse a mano, el móvil te indica que lo hagas desde el ordenador.

- **Vincular un móvil es escanear un QR y aceptarlo en el ordenador.**
  «Añadir» muestra un código QR de un solo uso que se renueva cada
  30 segundos mientras la ventana está abierta, y al momento en cuanto un
  móvil lo escanea; al cerrarla, el código deja de valer. El móvil lo
  escanea, le pones nombre (tienes dos minutos, aunque el QR ya haya cambiado)
  y te muestra un código de 6 cifras: escríbelo en el ordenador, en
  «¿Vincular este dispositivo?», y solo entonces se activa «Vincular». Con
  tres códigos equivocados la solicitud se rechaza. Sin tu «Vincular» no se
  vincula nada: si no respondes en un minuto, la solicitud se rechaza sola
  —el móvil te muestra cuánto le queda, «Caduca en 0:42»—, y si el móvil
  cancela, el diálogo del ordenador se cierra al momento. Cualquier otro
  equipo de la red que abra la dirección solo ve que no está vinculado.

- **Un móvil, una sola entrada en la lista.** Si escaneas el QR con un móvil
  que ya está vinculado, no se vincula otra vez: entra directamente al panel
  y te dice que ya lo estaba. Y si vuelves a vincularlo después de renovar la
  clave del ordenador, ocupa el sitio del que ya tenías en vez de añadir otro
  igual.

- **Lista de dispositivos vinculados.** Cada uno muestra su nombre, un
  escudo verde si está verificado, el navegador y sistema desde el que se
  vinculó con la última IP desde la que se conectó, y «Conectado» mientras
  tiene la página abierta o cuándo se conectó por última vez. Desde su menú
  «⋯» puedes ver el código de seguridad, renombrarlo (también desde el propio
  móvil) o desvincularlo, tras confirmarlo en un diálogo que te enseña de qué
  dispositivo se trata: pierde el acceso al momento, el móvil se entera y
  deja de mostrar nada. El propio móvil también puede desvincularse. Por
  defecto, un dispositivo que lleva 30 días sin conectarse se desvincula solo;
  puedes desactivarlo en «Seguridad».

## [0.10.1] - 2026-10-07

### Cambiado

- **La cabecera de la barra deja sitio y el progreso va debajo.** Mientras
  corre el pipeline, en la fila de la cabecera queda solo su botón ⏩ (que
  sigue parpadeando); el paso en curso, el tiempo que lleva, cancelar y sus
  logs pasan a una franja fina justo debajo, con una barra de progreso en
  el borde. Al acabar, la franja muestra «Pipeline completado» unos
  segundos o, si falla, qué paso falló, con «Ver logs» a mano y una ✕ para
  quitar el aviso. Con el pipeline parado, la franja no aparece.
- **El estado de la actualización también va en su propia franja.**
  «Descargando» con su porcentaje y barra de progreso, «Verificando…» o
  «Instalando…» se muestran ahora debajo de la cabecera en lugar de
  apretujarse junto a la versión. Si la actualización falla, la franja dice
  por qué sin tener que pasar el ratón por encima, y ofrece «Reintentar» y
  una ✕ para descartar el aviso.
- **El selector de rama lleva el icono de Git.** Así se distingue de un
  vistazo; ocupa el mismo hueco que antes.

## [0.10.0] - 2026-09-30

### Añadido

- **Iconos profesionales en toda la interfaz, iguales en cualquier sistema.**
  Los emoji y símbolos sueltos (▶, ■, ✓, ✕, 📜, ⚙️…) que hacían de botones
  dependían de las fuentes de cada equipo: en la Raspberry Pi salían como
  cuadros vacíos y en Windows cada uno tenía un tamaño distinto. Ahora
  todos los iconos salen de [Lucide](https://lucide.dev), una fuente de
  iconos que va empaquetada dentro de DevBar en macOS, Windows y Linux
  (x64, arm64 y armv7): no hay que instalar nada.

- **El icono de cada grupo, comando y acción se elige ahora entre los
  iconos de Lucide.** El selector busca por nombre y por etiquetas en
  español y en inglés —«cohete» o `rocket`, «carrito» o `shopping cart`—,
  sin importar mayúsculas ni tildes («contrasena» encuentra «contraseña»),
  y recuerda los últimos que usaste. Al pasar el ratón por un icono ves
  también su nombre en español. Tus iconos actuales se convierten solos al
  abrir la nueva versión —📦 pasa a ser una caja, 🐳 un contenedor, 🚀 un
  cohete…— y los emoji originales quedan guardados en la configuración por
  si hicieran falta. Un emoji sin equivalente pasa al icono por defecto; y
  si alguna configuración importada trae uno que no se reconoce, se sigue
  mostrando tal cual en lugar de desaparecer.

- **Cada icono puede tener su color.** Junto al botón del icono, en el
  grupo y en cada comando o acción, hay una fila de colores listos para
  usar (que se leen bien en tema claro y oscuro), un selector para
  cualquier otro color y «Sin color» para volver al de siempre. El color se
  ve en la barra, en la configuración y en la ventana de logs, y viaja con
  la configuración al exportarla. Los emoji de color se convierten con el
  suyo: 🟢 pasa a ser un círculo verde, 🟥 un cuadrado rojo, 💙 un corazón
  azul…

- **Puedes usar tus propias imágenes como icono.** En la pestaña «Mis
  iconos» del selector, «Subir imagen…» acepta un PNG o JPEG de hasta 5 MB
  o un SVG de hasta 1 MB. DevBar lo reduce a 64 px (un SVG se convierte a
  PNG, nunca se guarda tal cual) y lo guarda dentro de la configuración,
  así que se ve igual en la barra, la configuración y los logs, y viaja con la
  exportación (solo las imágenes que se usan). Subir dos veces la misma
  imagen no la duplica, y si borras una, lo que la usaba vuelve a su icono
  por defecto.

- **Puedes quitar la selección de líneas en los logs.** Si seleccionas una
  o varias líneas sin querer, junto al contador «N seleccionada(s)» del pie
  aparece una ✕ para quitar la selección; la tecla Esc hace lo mismo.

- **«Reportar fallo» ahora incluye los errores y avisos recientes.** Hasta
  ahora el informe solo llevaba el entorno y el final de `app.log`, y un
  fallo de hace un rato —una descarga o instalación de actualización que
  falló, un cierre inesperado— ya no cabía en ese final. DevBar guarda
  aparte los últimos 50 errores y avisos (de la app y de sus ventanas),
  los conserva entre reinicios en un pequeño `errors.json` junto al log y
  los añade al informe en una sección «Errores y avisos recientes», del
  más reciente al más antiguo y marcando si son de esta sesión o de la
  anterior. Van antes del log y, si la URL de GitHub se queda corta,
  ceden sitio el log primero; el portapapeles siempre lleva la lista
  entera. Pasan por la misma limpieza de credenciales que el resto del
  informe.
- **Los cierres inesperados quedan registrados.** Las excepciones y
  promesas rechazadas sin capturar del proceso principal, y las ventanas
  o procesos auxiliares que mueren, dejan ahora una línea de error en el
  log (motivo, código de salida y ventana). DevBar se comporta ante ellos
  igual que antes: solo se registran.
- **El diálogo de reporte dice qué se va a enviar.** Muestra cuántos
  errores y avisos recientes incluirá y permite leer el informe completo
  antes de copiarlo o abrir GitHub.

- **El panel de la barra se puede mover y redimensionar.** Arrástralo por
  su cabecera o tira de sus bordes y se queda donde lo dejes, con el tamaño
  que le diste, cada vez que lo abras (también en otra pantalla). Sigue
  ajustando su altura al contenido sin pasar nunca de la que elegiste. Si
  esa pantalla ya no está conectada o el panel quedaría fuera de ella,
  vuelve solo junto al icono. Para devolverlo a su sitio, pulsa «Volver
  junto al icono» en la cabecera del panel o en Configuración → General.
  En Linux con Wayland nativo el compositor decide la posición: ahí DevBar
  recuerda solo el tamaño.

### Corregido

- **En Windows y Linux el texto vuelve a verse con la fuente del sistema.**
  DevBar solo pedía las fuentes de macOS, así que Windows acababa dibujando
  toda la interfaz con su fuente de emoji, y los logs salían borrosos. Ahora
  usa Segoe UI y Cascadia Mono/Consolas en Windows, y las fuentes habituales
  del escritorio en Linux.
- **La barra se adapta a su contenido mientras está abierta.** Al añadir o
  quitar grupos, desplegar uno, arrancar un script o aparecer un aviso, el
  panel cambiaba de altura solo al cerrarlo y volver a pulsar el icono. En
  Windows (y en Linux con el panel abajo) era peor: al crecer se metía por
  debajo de la barra de tareas y salía de la pantalla. Ahora crece y encoge
  al momento, hacia arriba si la barra de tareas está abajo, sin pasar del
  alto de la pantalla en la que está el icono; a partir de ahí solo se
  desplaza la lista de grupos, con la cabecera siempre visible y sin
  barras de desplazamiento dobles.

- **En Linux con Wayland (KDE, GNOME…) el panel vuelve a salir junto al
  icono de la bandeja.** Antes se abría en mitad de la pantalla y su parte
  de abajo quedaba por debajo de la barra de tareas, así que los últimos
  grupos no se alcanzaban ni desplazando. Ahora DevBar detecta solo el
  escritorio en cualquier distribución: si la sesión tiene XWayland, se
  ejecuta a través de él, que sí permite colocarlo al lado del icono y
  respetar la barra de tareas; si no lo tiene, sigue en Wayland nativo. Y
  cuando el escritorio no informa de dónde está la barra de tareas (Wayland
  nativo o algunos gestores de ventanas X11), el panel limita su altura
  para no meterse debajo. Si prefieres Wayland nativo, define la variable
  `DEVBAR_WAYLAND_NATIVE=1`, valga el lanzador que valga: el panel no podrá
  ir junto al icono, pero tampoco crecerá hasta meterse bajo la barra de
  tareas.

- **Los iconos de la cabecera de la barra ya no salen en azul.** El botón
  del pipeline, el de los logs y el de configuración usan ahora el mismo
  color neutro que el resto de la interfaz (y que el de salir), en tema
  claro y oscuro. El azul queda solo donde significa algo: botones
  principales, enlaces y lo seleccionado.

- **El changelog ya no muestra el comentario interno de GitHub** (`<!--
Release notes generated… -->`) ni el título vacío «What's Changed» que
  aparecía justo encima de «Changes».

- **Los botones de la derecha de cada fila ya no bailan al arrancar un
  script.** Al pasar de ▶ a ■, al aparecer el tiempo en marcha o el aviso
  de error, los botones de logs, auto-arranque y arranque/parada se movían
  unos píxeles (en Windows, bastante más). Ahora cada botón tiene un
  tamaño fijo, el selector de rama ocupa siempre el mismo hueco y es el
  nombre del grupo el que se recorta con «…» si falta sitio. El contador
  de tiempo reserva su ancho para no empujar nada cada segundo.

- **El log de la sesión anterior se perdía al reiniciar.** Cada arranque
  vaciaba `app.log`, así que tras un cierre inesperado o el reinicio de
  una actualización desaparecía justo lo que explicaba el fallo. Ahora se
  conserva como `app.previous.log` (sustituyendo al anterior) y su final
  viaja en el informe copiado al portapapeles.

## [0.9.8] - 2026-09-30

### Seguridad

- **Electron actualizado a 43.7.5.** Corrige varias vulnerabilidades de
  severidad alta de Electron 43.2.0, además de dependencias internas de
  empaquetado (`undici`, `fast-uri`) con avisos de seguridad.

## [0.9.7] - 2026-09-22

### Corregido

- **En los escritorios completos (Ubuntu, Fedora, Mint, XFCE…), cada
  cambio de estado dejaba un icono fantasma nuevo en la bandeja.** El
  canje de icono que arregla la Raspberry Pi hace que el host de bandeja
  de esos escritorios pierda el registro del elemento viejo al recrearlo,
  y los fantasmas se acumulan hasta que reinicias la sesión. Ahora el
  canje se reserva a los paneles que de verdad lo necesitan —los de
  Raspberry Pi OS: labwc, wlroots, wayfire, LXDE y LXQt—; en cualquier
  otro escritorio el icono se empuja en sitio, que es lo que esos paneles
  hacen bien. La lista dice qué se reconstruye en vez de qué se excluye,
  y va en ese sentido a propósito: antes bastaba con que el escritorio no
  se identificase —algo normal al arrancar desde `sudo -i` o desde un
  servicio de usuario— para caer en el canje, y Cinnamon, MATE, XFCE,
  Deepin, COSMIC o Budgie nunca llegaron a estar excluidos. Fallar hacia
  el empuje en sitio cuesta como mucho un icono con restos que se repinta
  solo al siguiente cambio; fallar hacia el canje no se arreglaba solo.

- **Las ramas creadas en la remota no salían en el selector hasta cambiar
  de rama o hacer `git fetch` a mano.** El desplegable se llena con las
  referencias que hay en el disco, y `refs/remotes` solo guarda lo que
  trajo el último fetch: una rama publicada hace cinco minutos era
  invisible. Ahora, al abrir el selector, DevBar pone al día las
  referencias remotas por detrás —el desplegable se sigue llenando al
  instante desde lo local, nunca espera a la red— y solo recarga la lista
  cuando el fetch ha traído algo nuevo. Como mucho una consulta por
  repositorio cada minuto; y si no hay red, no hay `origin` o git falla,
  no se dice nada: la lista que ya estás viendo sigue sirviendo.

- **Una clave privada podía colarse en el reporte de fallo.** El informe
  lee el final de `app.log` y descarta la primera línea, que viene
  cortada por la mitad: si la ventana se abría dentro de un bloque
  `PRIVATE KEY`, lo que desaparecía era justo la cabecera que la limpieza
  de credenciales necesita para reconocerlo, y el cuerpo de la clave
  sobrevivía al portapapeles y a la URL. Ahora un cierre de clave privada
  sin su cabecera borra todo lo que tiene por encima.

### Añadido

- **Diálogo de reporte de fallo.** El botón de «Acerca de» abre ahora un
  diálogo que explica qué se va a copiar y da dos caminos: «Reportar bug
  en GitHub» (copia el informe y abre el formulario) o «📋 Copiar
  reporte» (solo lo copia, para pegarlo donde quieras). El diálogo no se
  cierra al actuar: el resultado queda en él, por si hay que volver a
  copiar o deshacer el paso.

- **El formulario de GitHub se pre-rellena con todo lo que quepa.** Antes
  el cuerpo viajaba entero o no viajaba: con el log crecido, la
  codificación de espacios y acentos desbordaba la URL y a GitHub solo
  llegaba el título. Ahora el informe se recorta a la medida del límite
  —se conserva el final del log, que es donde está el fallo, y el corte
  cae en un salto de línea—, así que el formulario llega relleno aunque
  sea con menos registro. El límite lo pone el servidor de GitHub
  (responde 500 pasados unos 7 000 caracteres y 414 pasados unos 8 200),
  no el navegador: por eso no depende de cuál tengas. El informe íntegro
  sigue yendo siempre al portapapeles, y ahora el diálogo lo dice en
  todos los casos, no solo cuando el formulario se queda corto.

## [0.9.6] - 2026-09-19

### Corregido

- **En Raspberry Pi, el icono anterior seguía viéndose detrás del nuevo.**
  El applet de la bandeja compone cada pixmap sobre el buffer anterior en
  lugar de reemplazarlo: los píxeles transparentes del icono nuevo dejaban
  ver todos los estados viejos (p. ej. al pulsar «quitar» tras forzar un
  conteo en el panel de desarrollo). En Linux, los cambios que pueden
  dejar ver el icono anterior crean ahora un elemento nuevo con superficie
  limpia y después destruyen el anterior — sin fondo opaco y sin tocar el
  icono en otras plataformas. Dos refinamientos para que el canje no se
  note: el elemento nuevo se registra antes de destruir el viejo (nunca
  hay un momento sin icono) y, cuando el icono nuevo cubre todo lo que
  había (badge que crece, cambio de color, tema), basta un empuje en
  sitio sin reconstruir nada.

## [0.9.5] - 2026-09-19

### Corregido

- **En Raspberry Pi, los estados del icono de la bandeja seguían
  solapándose.** Cada evento de estado volvía a empujar el icono al panel
  —aunque la imagen fuese idéntica a la anterior, porque la caché
  devolvía los mismos píxeles— y el applet pintaba encima del pixmap
  anterior en lugar de reemplazarlo. Ahora se salta todo empuje cuya
  imagen no ha cambiado y, en Linux, las ráfagas de cambios dentro de
  250 ms se colapsan en un único empuje con el estado final; macOS y
  Windows siguen empujando al instante.

- **El interruptor «Ejecutar automáticamente al arrancar» del pipeline
  decía «el Mac».** Ahora dice «el sistema», como el resto de la
  interfaz; el ajuste funciona igual en los tres sistemas. También se
  generaliza su explicación, que mencionaba «Login Item» (término solo
  de macOS).

### Añadido

- **Las muestras de recursos incluyen la memoria y la carga del sistema
  completo.** Cada línea registra la RAM libre/total de la máquina y la
  carga media de 1 minuto (`sys-mem=204.8MB/4096.0MB load1=3.90`), para
  distinguir un problema de DevBar de una Raspberry sin memoria libre.

## [0.9.4] - 2026-09-19

### Corregido

- **La fuente de emojis ya no «roba» símbolos de texto en Linux.** Noto
  Color Emoji también trae glifos como `▶` —el que abre cada línea de
  arranque de servicio— y, al estar al final de todas las pilas de
  fuentes, acababa repintando los logs monocromo con emojis grandes a
  color y volviéndolos ilegibles. Ahora la fuente declara un
  `unicode-range` con los bloques de emoji reales: flechas, símbolos de
  caja y todo lo que era texto vuelve a resolverse en la fuente de texto,
  igual que antes de incluirla.

- **El icono de apagar de la ventana de la bandeja volvía a no verse en
  Raspberry Pi OS.** `⏻` no es un emoji: ninguna fuente del sistema lo
  trae y Noto Color Emoji tampoco lo cubre, así que quedaba como un
  cuadro vacío mientras el resto sí se veía. Se cambia por `⏹` (cubierto
  en todos los sistemas, mismo estilo al pasar el ratón).

### Añadido

- **Botón «Reportar fallo en GitHub» en Acerca de.** Prepara un informe
  con la versión, el sistema (plataforma, arquitectura, OS, Electron y
  Node) y el final de `app.log`, lo copia completo al portapapeles y abre
  el formulario de issues de GitHub con el título y el cuerpo ya
  rellenos; si el cuerpo no cabe en la URL, basta con pegar (el informe
  íntegro sigue en el portapapeles). Antes de salir, el log se limpia de
  credenciales: tokens, claves, cadenas de conexión con contraseña, claves
  privadas y tu ruta de usuario. El `app.log` de tu equipo se queda
  completo; lo que se recorta es solo lo que sale hacia fuera.

- **Muestreo de CPU y RAM en el log de la app.** Cada apertura de ventana
  y una línea periódica registran CPU, RSS/heap y número de procesos de
  Chromium (`[resources] cpu=12.3% rss=180.2MB … (window-open)`), para
  que un «se disparan los ventiladores al abrir el menú» llegue con
  números y no a base de anécdotas.

### Cambiado

- **El selector de emojis se pinta por bloques.** Hasta ahora abría
  construyendo de golpe todos los botones de la categoría activa (hasta
  ~1900 nodos con su escucha cada uno): en una Raspberry Pi eso disparaba
  la CPU —y los ventiladores— al abrirlo. Ahora pinta los primeros 96 al
  instante y el resto va llegando en segundo plano; escribir en el
  buscador o cerrar el selector cancela el trabajo pendiente.

## [0.9.3] - 2026-09-19

### Corregido

- **En Linux, `install-local` fallaba en Raspberry Pi (y en cualquier host
  que no sea x64).** El build de empaquetado terminaba bien pero la
  instalación buscaba el ejecutable en `linux-unpacked`, cuando
  electron-builder escribe `linux-arm64-unpacked` en un host arm64 (y solo
  deja el nombre sin sufijo en x64). Ahora el directorio se deduce de la
  arquitectura del host con el mismo criterio que el empaquetador, así que
  `pnpm install-local` vuelve a funcionar en la Pi.

- **En Raspberry Pi OS no se veía ningún emoji** (iconos de grupos, rejilla
  del selector, glifos de la propia interfaz): el sistema no trae ninguna
  fuente de emoji a color y todo se pintaba como cuadros vacíos. La app
  ahora lleva incorporada Noto Color Emoji (SIL OFL) y la sirve como
  última opción de cada pila de fuentes, así que solo se usa donde no hay
  ninguna fuente nativa que cubra el glifo. El archivo viaja únicamente en
  los artefactos de Linux (macOS y Windows tienen fuentes propias).

- **En Linux, la notificación emergente se veía como una caja negra.** Las
  sesiones sin compositor (Raspberry Pi OS entre ellas) no pueden pintar
  ventanas transparentes: el banner ahora es opaco y ocupa la ventana
  completa en Linux; macOS y Windows conservan el banner flotante con
  esquinas redondeadas.

- **En Linux, los estados del icono de la bandeja se solapaban.** Varios
  paneles componen los dos pixmaps multi-escala que se les enviaban en
  lugar de elegir uno, y cada cambio de estado estampaba el icono nuevo
  sobre el anterior. Ahora Linux recibe un único pixmap de 32 px que el
  panel reduce; macOS y Windows mantienen el par 18 px + 2x.

- **Los logs de servicio ya no muestran los avisos de job control de
  bash.** Cada comando lanzado con el shell interactivo (`-ic`, el que
  carga tus rc y tu PATH) imprimía «bash: cannot set terminal process
  group (-1)…» y «bash: no job control in this shell» antes de la salida
  real; eran ruido del propio shell (el comando se ejecutaba bien) y ahora
  se filtran, igual que ya se hacía con su equivalente de zsh.

## [0.9.2] - 2026-09-18

### Añadido

- **En Windows y Linux, el icono de la bandeja muestra el número de errores** (o de avisos, si no hay errores) como insignia dibujada sobre el icono —en macOS ya aparecía como texto al lado del icono, y los títulos de bandeja no se renderizan en los otros dos sistemas—, con tope en «99+».
- **El panel Dev de Configuración puede forzar el contador de la bandeja.** Los botones «Errores: 5 / 14 / 99+» (y «Sin contador») prueban la insignia de la bandeja sin provocar errores reales; en macOS se muestra como texto junto al icono, igual que el real.

- **En Linux, el panel se abre junto al icono de la bandeja (como en
  macOS)** cuando la sesión informa la posición real del icono (X11):
  bajo una barra superior cuelga del icono centrado en él, y se adapta
  para no salirse de la pantalla. En sesiones Wayland el compositor
  decide la colocación (Electron no puede forzarla), así que se mantiene
  el comportamiento habitual de menubar.
- **El lanzador de la instalación local incluye icono.** Si
  electron-builder no incluyó uno en la copia empaquetada, `install-local`
  copia el del proyecto dentro de la instalación y la entrada del menú
  de aplicaciones (Linux) / Menú Inicio (Windows) lo referencia.

- **Tras `install-local`, la app aparece en el menú del sistema.** En Linux la instalación registra su entrada en el menú de aplicaciones (`~/.local/share/applications/devbar.desktop`, con icono) y en Windows crea su acceso directo en el Menú Inicio; antes la copia local funcionaba pero era invisible desde el lanzador, a diferencia de los instaladores oficiales.

- **Windows, Linux y Raspberry Pi.** DevBar ya no es solo de macOS: el mismo
  runtime funciona en los tres sistemas, cada uno con su empaquetado —
  **instalador de un clic y portable** en Windows (x64 y arm64), **AppImage y
  .deb** en Linux (x64, arm64 y armv7 para Raspberry Pi 4/5) y el DMG de
  siempre en macOS. En la release aparecen los 14 artefactos de las tres
  plataformas, cada uno con su suma SHA-256.
- **Actualización automática en los tres SO.** El auto-actualizador de la
  0.7.0 ahora cubre Windows (instalado: reinstalación silenciosa; portable:
  sustituye el propio ejecutable en su sitio) y Linux (AppImage in-place con
  rollback; .deb con reinstalación asistida). En Windows y Linux cada descarga
  se verifica contra SHA-256 antes de instalarse. En Windows portable y
  Linux AppImage, si la copia falla a medias la versión anterior se
  restaura y se relanza.
- **Arranque con el sistema en los tres SO.** «Iniciar al arrancar el sistema»
  funciona en Windows (clave Run de usuario) y en Linux (entrada XDG
  `~/.config/autostart/devbar.desktop`), además del login item de macOS. En
  Windows y Linux la app distingue un arranque de inicio de uno manual, de
  modo que el comportamiento programado al arrancar (pre-scripts) es el mismo
  en las tres plataformas.
- **CI que construye, verifica y lanza cada build en los tres SO.** Cada
  cambio compila los tres empaquetados, comprueba el contenido (cabecera PE en
  Windows, magic y escritorio del AppImage en Linux, checks habituales en
  macOS) y arranca el binario empaquetado en modo smoke —tray real, sin
  ventanas ni comandos— antes de dejar la verificación en verde. La validación
  de release añade dry-runs de Windows y Linux al de macOS.

### Cambiado

- **La interfaz se adapta al SO en marcha.** Los textos de la app (avisos de
  actualización, instrucciones de instalación, atajos) ya no asumen macOS: en
  Windows y Linux describen y enlazan a los lugares de tu sistema, no de otro.
- **Los comandos de desarrollo mantienen su nombre y funcionan en cualquier
  SO.** `pack`, `dist`, `verify`, `dist:mac`, `release:verify`,
  `install-local` y `install-local:dev` son los mismos de siempre: un
  enrutador los interpreta según el SO (el pipeline original en macOS,
  electron-builder en Windows y Linux) y la compilación de desarrollo corre en
  Node, de modo que `pnpm start` ya no necesita bash en Windows.
- **`install-local` mata la instancia anterior antes de reinstalar.** Antes
  podía dejar corriendo el proceso viejo y quedarse con dos instancias —justo
  donde una actualización automática a medio resolver se complica más—. Ahora
  detiene la copia instalada y la de desarrollo, instala y relanza; el ciclo
  completo se prueba en CI tanto con una instancia corriendo como simulando
  una actualización automática.
- **En Windows y Linux, la insignia de errores del icono de la bandeja es
  más grande y más gruesa** para que se lea de un vistazo (burbuja redonda
  con el número en blanco sobre el icono). El número también aparece en el
  tooltip del icono («DevBar — 14 errores»); que el número se dibuje _junto_
  al icono, como en macOS, no es posible en estos sistemas porque el área de
  la bandeja es un cuadrado de tamaño fijo impuesto por el sistema
  operativo.

### Corregido

- **En Windows, `install-local` no detuvo la instancia de desarrollo** (un `pnpm start` de este checkout): el patrón que buscaba electron.exe le doblaba los backslashes y nunca coincidía con la línea de comandos real, así que podía quedar corriendo la copia vieja. Ahora el kill encuentra el proceso y lo detiene.

- **En la bandeja, los grupos que no usan git seguían mostrando el selector de ramas** —sin ruta aparecía un «Rama…» y con una ruta que no es un repositorio el selector se quedaba para siempre en «Cargando…». Ahora el selector solo se muestra en proyectos que son repositorios git de verdad: la app recuerda la decisión de «no es un repositorio» (de modo que no relanza git a cada refresco del panel) y el selector vuelve a aparecer si el grupo apunta luego a un repositorio.

- **En Linux, los logs y el staging de actualizaciones se escribían en una
  carpeta con el nombre del paquete (`~/.config/devbar/…`) mientras la
  configuración vivía en `~/.config/DevBar`.** Electron fija la carpeta XDG
  desde el nombre del paquete al arrancar, antes de que la app pueda
  renombrarse, así que los datos quedaban repartidos en dos sitios y
  `pnpm logs` no encontraba el log. Ahora configuración, logs y
  actualizaciones comparten la carpeta «DevBar» en los tres SO.
- **Los contadores ⚠ y ✕ del panel de la bandeja abrían una búsqueda con
  regex** en lugar del filtro por nivel. Ahora abren el pill «sólo ⚠ warnings»
  / «sólo ⛔ errores» de la ventana de logs —el mismo mecanismo, visible y
  quitable con su ✕, que usan el panel lateral y los totales de alerta.
- **Un grupo guardado en Configuración seguía marcado con cambios sin
  guardar.** El botón Guardar quedaba activo, la barra de «cambios sin guardar»
  se negaba a irse y al cambiar de grupo o cerrar la ventana volvía a saltar el
  aviso. La comparación se hacía contra una forma normalizada que el borrador
  nunca tiene, así que nunca coincidía; ahora se compara contra el estado real
  del borrador.
- **Los argumentos estructurados conservan los signos de porcentaje en
  Windows**, sin que `cmd.exe` expanda por accidente valores como `%TEMP%`.
  La migración de la configuración heredada en Linux tampoco puede sobrescribir
  un archivo nuevo creado al mismo tiempo por otra instancia.
- **Los comandos que DevBar ejecuta ya no se quedan huérfanos cuando la app
  se cierra.** Antes, al salir (o en la swap de la actualización
  automática) solo se detenía el primer servicio y el resto seguía vivo
  ocupando su puerto —el siguiente arranque fallaba con «dirección ya en
  uso»—. Ahora TODAS las salidas (menú «Salir», `app:quit`, swap de
  actualización) esperan a que termine de pararse cada servicio (escalando
  a fuerza si hace falta) antes de morir, y Ctrl+C en el terminal de
  `pnpm start` o `kill <pid>` limpian igual. En Windows, además, los
  servicios heredan la consola del terminal (antes no la recibían y un
  Ctrl+C los dejaba vivos), y `install-local` mata el árbol completo de la
  instancia en los tres sistemas (antes dejaba los servicios corriendo).
  Las únicas vías que aún pueden dejar un huérfano son un kill duro
  (SIGKILL / `taskkill` sin /T), que no permite ejecutar ninguna limpieza,
  y un servicio que se desprende de su propio grupo de procesos
  (por ejemplo con `setsid`, doble fork o reasignación de proceso
  padre): el cierre trabaja por grupos, así que un descendiente que se
  salga del grupo escapa tanto al kill como al cierre de DevBar.
- **En Windows y Linux, el panel de la bandeja ya no aparece en la barra de
  tareas.** Al abrirlo desde el icono, la barra de tareas solo muestra
  Configuración y/o Logs cuando esas ventanas están abiertas; el panel es
  siempre sin marco y no genera botón.
- **En 32-bit ARM (p. ej. Raspberry Pi), la actualización ya encuentra su
  instalador.** Node informa la arquitectura como `arm`, pero los artefactos
  se llaman `linux-armv7.*`: el chequeo no proponía ninguna actualización
  en sitio.
- **La insignia de la bandeja ya no puede mostrar «99+» con exactamente 99
  errores** (colisión de caché entre las etiquetas «99» y «99+»).
- **En macOS, la actualización se aborta si no se puede descargar
  SHA256SUMS.txt**, igual que en Windows y Linux (antes seguía instalando
  sin verificación).
- **En la ventana de Configuración, elegir tema ya no puede sobrescribir
  autostart/notificaciones** si se hace antes de que terminen de cargar los
  ajustes, y ahora solo guarda el campo del tema.
- **El historial de releases de GitHub mostraba como máximo 5 releases**
  aunque se pidiera más.

- **Algunas ventanas se quedaban con datos viejos hasta que algo sin relación
  las refrescaba.** Al abrirse, cada ventana pide su estado al proceso
  principal; si mientras tanto llegaba un cambio —arrancar un servicio,
  renombrar un grupo, borrar otro—, la respuesta tardía pisaba lo recién
  llegado y la pantalla se quedaba atrás sin ninguna señal. Pasaba en la lista
  de grupos de la bandeja, en el listado lateral de la ventana de logs, en la
  lista de grupos de Configuración, en los pasos del pipeline y en la ventana
  de patrones silenciados. Ahora manda siempre el valor más reciente.

- **Guardar un grupo dos veces seguidas podía dejar el nombre anterior en la
  lista.** El botón «Guardar» solo se desactiva cuando no queda nada por
  guardar, nunca mientras guarda, así que dos guardados rápidos se solapaban y
  se veía el que respondía el último, no el más nuevo.

- **El aviso de actualización disponible podía apagarse solo.** El punto rojo
  junto al número de versión —en la bandeja y en Configuración— desaparecía si
  la comprobación automática encontraba la actualización justo mientras la
  ventana estaba leyendo el estado al abrirse, y no volvía hasta la siguiente
  comprobación.

- **El interruptor «Ejecutar automáticamente al arrancar el Mac» podía quedar
  marcado al revés de lo guardado.** Si fallaba el guardado de un clic
  anterior, la casilla se revertía por encima del clic siguiente, que sí se
  había guardado.

- **Al actualizar desde una versión antigua se perdía la lista de servicios.**
  La conversión al formato de grupos guarda antes una copia de seguridad de
  los servicios originales, y solo la escribe si no había una ya. El almacén
  creaba esa copia vacía por su cuenta al arrancar, antes de la conversión, de
  modo que esta creía que el respaldo ya existía y no lo hacía: la única copia
  de los servicios originales desaparecía.

- **En Windows, una actualización podía descargar el paquete de Linux.** Si la
  release no traía instalador de Windows, el aviso ofrecía el `.deb` y lo
  dejaba en Descargas pidiendo instalarlo a mano. Ahora, sin instalador para
  tu sistema, se abre la página de la release.

- **En el selector de rama, Enter cambiaba a una rama distinta de la
  resaltada.** La lista sube arriba la rama activa, pero el teclado contaba
  las posiciones sobre la lista sin reordenar: con cualquier rama checkouteada,
  bajar una posición y pulsar Enter hacía checkout de otra. Pasaba igual al
  elegir con el ratón.

- **El selector de rama solo mostraba la rama actual al abrirlo.** Filtraba por
  el texto de la caja, que el propio selector rellena con la rama activa, así
  que había que borrarlo a mano para ver las demás.

- **El selector de rama era invisible para un lector de pantalla.** No se
  anunciaba como lista desplegable ni decía qué opción estaba resaltada al
  moverse con las flechas.

- **Renombrar un grupo no se veía en una ventana de logs ya abierta.** El
  nombre y los iconos se quedaban como estaban hasta reabrirla.

- **La ventana de logs aparecía vacía si no había nada configurado**, en vez de
  decir que no hay grupos.

- **Guardar un grupo deshacía el rayo de arranque automático y devolvía
  comandos borrados.** Ambas acciones se aplican al momento, pero el formulario
  seguía trabajando con la lista anterior, así que al guardar la reescribía.

- **Reordenar grupos arrastrando enviaba el cambio varias veces.** Cada
  repintado de la lista añadía otro manejador, así que un solo arrastre
  disparaba tantas reordenaciones y recargas como veces se hubiera repintado.

- **No se podía cambiar de rama si había ficheros sin seguimiento.** Cualquier
  archivo que git no sigue —la carpeta de un editor, una nota suelta, la
  configuración de una herramienta— se contaba como trabajo sin guardar y
  bloqueaba el cambio, aunque git lo habría hecho sin tocarlos. Ahora solo
  frenan los cambios de verdad, los de ficheros con seguimiento.

- **Cambiar a una rama que nunca se subió avisaba de un error que no existía.**
  El cambio se hacía correctamente y después DevBar intentaba traer novedades
  de un remoto que esa rama no tiene, y presentaba ese fallo como si el cambio
  no se hubiera hecho. Una rama local no tiene nada que traer.

- **Si el cambio de rama fallaba, el selector se quedaba mostrando la rama
  equivocada** —la que habías elegido, no en la que seguías estando.

- **Los fallos de git no quedaban registrados en ninguna parte.** El aviso rojo
  desaparecía a los pocos segundos y no dejaba rastro, así que no había forma
  de saber después qué había pasado. Ahora el motivo completo se escribe en el
  log (`pnpm logs`), igual que los errores inesperados de las ventanas.

- **En un repositorio clonado, el selector de rama ofrecía una rama «origin»
  que no existe.** Es el puntero que `git clone` deja apuntando a la rama por
  defecto del remoto, y se colaba en la lista como si fuera una rama más.

- **«Nuevo acción» y «Acción guardado»** ahora concuerdan en femenino.

## [0.8.0] - 2026-09-10

### Añadido

- **Pipeline de pre-scripts global.** Los pasos de pre-scripts dejan de vivir
  dentro de cada grupo por separado: ahora hay **un único pipeline ordenado**,
  compartido por todos los grupos, con una nueva sección **«Pipeline»** en
  Configuración. Cada paso puede mezclar scripts de distintos grupos y
  ejecutarlos en paralelo o en serie; arrastra un script entre pasos para
  reordenar el arranque.
- El disparador **▶▶** de la barra pasa a ser **uno solo para todo el
  pipeline**, con su propio log agregado, indicador de progreso y botón de
  cancelar — ya no hay un disparador por grupo.
- Al arrancar sesión, los comandos de auto-arranque de cada grupo esperan,
  **por defecto, a que termine todo el pipeline** antes de arrancar: un paso
  posterior de OTRO grupo (por ejemplo, un segundo `make setup` que reinicia
  Docker) podía romper un grupo que ya había arrancado. Cada grupo tiene un
  nuevo interruptor **«Esperar a que termine todo el pipeline antes de
  arrancar»** en su configuración para liberarlo antes —en cuanto termina el
  último paso que usa alguno de sus scripts— si es realmente independiente
  del resto del pipeline.
- **Todas las listas reordenables ahora se pueden manejar con el teclado**:
  grupos, la biblioteca de pre-scripts de cada grupo, comandos, acciones, los
  pasos del pipeline y los scripts dentro de cada paso. Con el foco en el
  asa (**⋮⋮**), Espacio o Intro la agarra, las flechas la mueven —incluso
  entre pasos del pipeline—, y Espacio, Intro o Escape la suelta o cancela el
  movimiento.

### Cambiado

- **El interruptor «ejecutar automáticamente al arrancar el Mac» de los
  pre-scripts ahora es global**, no por grupo. Al actualizar, DevBar migra tu
  configuración anterior de forma conservadora: el ajuste global sólo queda
  **activado** si TODOS los grupos que aportaban pasos al pipeline lo tenían
  activado; si alguno lo tenía desactivado, el nuevo ajuste global queda
  **desactivado**. **Revisa este ajuste en la sección «Pipeline» después de
  actualizar** si dependías del auto-arranque de pre-scripts al iniciar
  sesión.
- **La actualización de la configuración no tiene vuelta atrás.** En cuanto
  abres DevBar 0.8.0, tu configuración se convierte al nuevo formato de forma
  automática. Hecho esto, ya no podrás abrirla con una versión anterior de
  DevBar (0.7.1 o anterior): esa versión antigua no sabe leer el formato
  nuevo. Si quieres conservar la posibilidad de volver atrás, haz una copia
  de seguridad desde **Configuración → Copias de seguridad** antes de
  actualizar.
- Si el pipeline falla o cancelas su confirmación a mitad de camino, los
  grupos cuyos pasos aún no habían llegado se **retienen** (no arrancan sus
  comandos de auto-arranque); se avisa con un log y una notificación
  nombrándolos.

## [0.7.1] - 2026-09-09

Solo cambios internos de mantenimiento (dependencias y proceso de
compilación/publicación); sin novedades de cara al usuario.

## [0.7.0] - 2026-08-26

### Añadido

- **Actualizaciones automáticas de verdad.** Cuando DevBar detecta una versión
  nueva ya no te manda a la página de la release: se descarga el `.zip` en
  segundo plano, lo descomprime y lo deja preparado. Solo entonces avisa, y el
  aviso pide una única cosa: **reiniciar**. Al aceptar, DevBar se cierra, se
  sustituye a sí misma y se vuelve a abrir sola. Se acabó montar el DMG y
  arrastrar a Aplicaciones.
- Si la copia falla a medias, la versión anterior se restaura y se vuelve a
  abrir: nunca te quedas sin app.
- El menú de la barra y el panel de configuración distinguen entre «hay una
  actualización» y «ya está descargada, lista para instalar».
- **El visor carga por tramos según te desplazas.** Las líneas se guardan en
  memoria y sólo unos cientos están dibujadas: al acercarte a un borde se
  extiende por ahí, arriba o abajo. Sin indicadores de carga y sin saltos —
  ya están en memoria, sólo se decide qué se pinta—, así que se recorre el
  historial completo como si fuera continuo. El filtro busca en **todo** lo
  retenido, no sólo en lo dibujado, y copiar sin selección copia el resultado
  entero del filtro.
- **Seleccionar líneas desengancha la vista de la cola.** Al elegir filas has
  dicho que no estás mirando el final, así que las nuevas se acumulan sin
  arrastrarte: la selección se queda quieta hasta que pulses ↓ o la limpies.
- Un servicio que arranca **después** de abrir una vista combinada ya aparece
  en ella. Antes el reenvío se decidía con una foto de identificadores tomada
  al abrir, así que un pre-script en su primera ejecución no existía para esa
  vista hasta reabrirla; ahora se decide por ámbito.

### Cambiado

- **El panel lateral de la ventana de logs distingue de un vistazo los grupos
  de su contenido.** Antes el nombre del grupo era un texto gris pequeño
  perdido en la misma columna que los servicios. Ahora cada grupo es una
  **banda** a todo el ancho, con su nombre en claro, que además queda **fija
  arriba** mientras recorres su lista: con diez servicios abiertos siempre
  sabes de quién son los logs que estás mirando.
- Los servicios de un grupo cuelgan de un **raíl vertical** que los agrupa
  visualmente, en lugar de compartir columna con la cabecera.
- Cada cabecera de grupo lleva el **número de servicios** que contiene y un
  **punto con el peor estado** de su interior. Un grupo plegado ya no puede
  esconder un servicio caído.

- **Las notificaciones ahora son las nativas de macOS**, no el banner propio.
  El banner queda de reserva para cuando el sistema las rechaza (por ejemplo en
  desarrollo, sin empaquetar). Contrapartida: las nativas respetan el modo **No
  molestar**; el banner no lo hacía.
- La app se firma **ad-hoc** al empaquetarla, y cada bundle anidado con **su
  propio** identificador. Sin cuenta de desarrollador de Apple ni certificado:
  `codesign --sign -` es gratis. Es lo que exige `UNUserNotificationCenter`
  para entregar notificaciones, y de paso permite al instalador automático
  verificar el sello del bundle descargado antes de sustituir la app.
- En **Configuración → Notificaciones**, un enlace que abre **Ajustes del
  sistema directamente en la ficha de DevBar**. macOS pide permiso para
  notificar una sola vez por app, así que si se denegó no vuelve a preguntar y
  no hay pista de por qué no se ve nada: ese enlace es el atajo a la única
  pantalla donde se arregla.
- **Fuera el ajuste «Cerrar notificación tras N segundos».** Con notificaciones
  nativas esa duración la manda macOS, a través del estilo de notificación de
  la app en Ajustes del sistema: **Avisos** se cierran solos, **Alertas** se
  quedan hasta que las cierras. El ajuste sólo gobernaba ya el aviso de
  reserva, así que prometía más de lo que hacía.
- La app pasa a identificarse como **`io.github.juanjogondev.devbar`**. Antes
  usaba `com.electron.devbar`, el valor por defecto de packager — el espacio de
  nombres de Electron, no el nuestro. Tus ajustes se conservan: viven bajo el
  nombre de la app, no bajo el identificador. La primera vez que arranque,
  macOS pedirá permiso para mostrar notificaciones.

### Corregido

- **DevBar no se cerraba** al pedirle que se actualizara —ni al pulsar
  «Salir»— si la ventana de **configuración** estaba abierta. Esa ventana veta
  su propio cierre para preguntar por cambios sin guardar, y ese veto abortaba
  en silencio el apagado entero. Ahora el veto se levanta en cuanto la decisión
  de salir ya está tomada. Contrapartida: al salir —o al instalar una
  actualización— los cambios de configuración sin guardar se descartan sin
  preguntar.
- **La ventana de logs se congelaba** con un límite de líneas alto. Retención y
  renderizado eran la misma cifra, así que un ajuste de 20 000 líneas
  significaba 20 000 filas en el DOM.
- El botón **↓** llevaba al final de lo dibujado, no del log.
- **El límite de líneas no se aplicaba a las vistas combinadas** (grupo y
  telemetría general): usaban un tope fijo que ignoraba tu ajuste.
- Los contadores de warnings, errores y tiempo del panel lateral se partían en
  dos líneas al convertirse en botones.
- **El menú de la barra crecía solo al escribir en el buscador de ramas.** Al
  calcular el alto necesario para el desplegable se tomaba como suelo el alto
  actual de la ventana, de modo que sólo podía crecer; como el proceso
  principal añade unos píxeles de margen, cada pulsación lo inflaba un poco
  más y no volvía a encogerse mientras el desplegable siguiera abierto sin
  resultados. Ahora el suelo es la altura real del contenido, así que el menú
  se ajusta al desplegable y vuelve a su tamaño en cuanto deja de haber
  coincidencias.

## [0.6.0] - 2026-08-21

### Añadido

- Cuando hay una **actualización disponible**, un pequeño **punto rojo** marca
  el chip de versión, tanto en el menú de la barra como en el panel de
  configuración, y el propio **icono de la barra de menús** lleva el mismo
  punto. Es el aviso discreto que usan los juegos para señalar que hay algo
  nuevo en una sección: no interrumpe, pero se ve. El tooltip del chip indica
  qué versión está disponible.
- El punto desaparece solo en cuanto se instala la actualización o deja de
  haber una versión más nueva.

## [0.5.0] - 2026-08-21

### Añadido

- La ventana de **logs** pasa a ser un visor único con **panel lateral**: todos
  los comandos y acciones aparecen agrupados por grupo, y cada grupo se pliega y
  despliega (el estado se recuerda entre sesiones). Un buscador filtra la lista
  por nombre.
- Cada entrada del panel muestra de un vistazo su estado: punto de color,
  número de **warnings** y **errores**, y el **tiempo** que lleva en ejecución o
  lo que duró la última.
- Botón de **arrancar / parar** tanto en la barra superior del log como en cada
  fila del panel lateral, sin tener que volver a la barra de menú.
- Botón **⧉** para abrir el log actual en una **ventana aparte**, de modo que se
  pueden vigilar varios servicios a la vez mientras la ventana principal sigue
  navegando entre logs.
- Botón **◧** que **oculta el panel lateral por completo** para dejar todo el
  ancho al log. La preferencia se recuerda entre sesiones.
- El panel se actualiza **en tiempo real**: los grupos, comandos y acciones que
  se añaden, renombran o borran desde la configuración aparecen y desaparecen
  al instante, sin reabrir la ventana.
- **Selección de líneas** en el log, con el comportamiento habitual del
  explorador de archivos: clic selecciona una, `cmd`/`ctrl`+clic añade o quita
  sueltas y `mayús`+clic marca un rango. `cmd`/`ctrl`+`A` selecciona todo lo
  visible y `Esc` limpia la selección.
- **Copiar** (botón o `cmd`/`ctrl`+`C`) copia lo seleccionado; si no hay nada
  seleccionado, copia todas las líneas visibles con el filtro aplicado.
  Seleccionar texto arrastrando con el ratón sigue funcionando igual.

### Cambiado

- Abrir un log desde la barra de menú reutiliza la ventana compartida en lugar
  de abrir una ventana nueva por servicio.
- La barra superior del visor es más compacta: limpiar, copiar, silenciados y
  abrir en ventana pasan a ser botones de icono.
- El hueco superior de la ventana se reduce a lo justo para despejar los
  botones de la barra de título, de modo que el contenido empieza más arriba.

## [0.4.4] - 2026-08-10

### Cambiado

- Todo el código JavaScript mantenido en el repositorio se ha migrado a **TypeScript estricto**: proceso principal de Electron, preload, renderer, scripts de soporte/release, tests y configuración ejecutable. El JavaScript de runtime pasa a ser únicamente salida generada de `build/`.
- El renderer usa módulos ES explícitos y comparte un único contrato tipado de IPC con main/preload; el preload se empaqueta de forma autocontenida en CommonJS para mantener el aislamiento de Electron.
- CI incorpora type-check de los cuatro targets y rechaza de forma permanente cualquier nuevo `.js`, `.jsx`, `.mjs` o `.cjs` authored.

### Seguridad

- Los argumentos IPC procedentes del renderer se tratan como datos no confiables (`unknown`) y se validan antes de entrar en la lógica de dominio, evitando que los tipos de Electron propaguen `any` implícito a través de la frontera de confianza.

## [0.4.3] - 2026-08-08

### Corregido

- La automatización de **QA requerida para actualizaciones mayores de Dependabot** ya no falla cuando la rama está lista para fusionarse ni intenta elevar permisos para reescribir workflows. Las aprobaciones siguen ligadas al commit exacto y las fusiones automatizadas usan la identidad de confianza para conservar los eventos posteriores de GitHub Actions.

## [0.4.2] - 2026-08-06

### Cambiado

- La **actualización asistida** ahora cierra DevBar automáticamente tras
  descargar el instalador. El modal de confirmación avisa de que la app se
  cerrará (macOS no permite sustituir la app mientras está abierta) y, después
  de abrir el `.dmg`, DevBar se cierra sola para que puedas **arrastrarla a
  Aplicaciones sin el error de "app en uso"**. Instalación más fácil y rápida.
- El icono de la **barra de menú** ya no es un círculo de color: ahora muestra la
  **marca de la app (`>|`) tintada** según el estado agregado (gris parado, verde
  en marcha, amarillo aviso, rojo error). Se dibuja en tiempo de ejecución desde
  la geometría de `assets/icon.svg`, con anti-aliasing y un **contorno de
  contraste que se adapta al tema** (oscuro en barra clara, claro en barra
  oscura) para que se distinga sobre cualquier fondo, incluidos fondos de
  pantalla claros.

### Corregido

- El **icono de la app** (`icon.icns` / `icon.png`) no tenía canal alfa: el fondo
  blanco rellenaba todo el cuadrado y macOS mostraba **esquinas cuadradas** en el
  Dock y el Finder. Se regeneró con esquinas transparentes (rejilla Big Sur) a
  partir del nuevo `assets/icon.svg`.

## [0.4.1]

### Corregido

- El selector de rama ya no **empequeñece la barra** al abrir el desplegable.
  Antes, un desplegable corto anclado arriba (pocas ramas en el primer grupo)
  recortaba la barra a la altura del propio desplegable y ocultaba el resto de
  grupos. Ahora la barra solo crece para acomodar el desplegable y recupera su
  altura natural al cerrarlo; además, si llega un refresco de estado con el
  desplegable abierto, se pospone hasta cerrarlo para no dejar la lista
  huérfana.

## [0.4.0]

### Añadido

- **Menú de configuración con barra lateral.** La configuración pasa de una
  única página larga a una barra lateral contraíble con secciones —
  **General**, **Notificaciones**, **Grupos**, **Logs**, **Copias de
  seguridad** y **Acerca de**— al estilo de Ajustes del sistema de macOS:
  iconos con color,
  fila activa resaltada y estado recordado entre sesiones.
- **Changelog integrado.** Un nuevo apartado muestra las últimas versiones
  publicadas en GitHub (aunque no estén instaladas), cada una en un panel
  colapsable con sus notas renderizadas; solo la más reciente se abre por
  defecto. Cada versión incluye un botón para abrir esa release y hay un acceso
  directo al repositorio. Se abre desde el chip de versión de la barra lateral
  o desde el icono de la barra de menú.
- **Notificaciones accionables.** Los avisos pueden incluir un botón de acción;
  el de «actualización disponible» abre directamente el apartado _Acerca de_.
- **Logs de acciones y pre-scripts revisables tras ejecutarse.** El registro de
  cada acción (manual o programada) y del pipeline de pre-scripts se conserva y
  puede consultarse desde la barra, no solo durante la ejecución.
- **Componente de modal unificado** con cierre honesto (botón ×, Esc y clic
  fuera) y botones de acción opcionales al pie, compartido por todos los
  diálogos internos.
- **Icono de la barra de menú adaptativo.** La bolita de estado se dibuja con un
  anillo de contraste que cambia según la apariencia clara/oscura del sistema,
  para que se vea sobre cualquier fondo de la barra.
- **Explorador de Logs.** Nueva sección _Logs_ que lista todos los registros
  capturados desde que arrancó la app, agrupados por grupo y por tipo (comandos,
  acciones, pre-scripts y pipeline); cada uno se abre en el visor de logs. Con
  hora de última actualización, botón de refrescar y auto-actualización opcional
  (cada 5/10/30 s).

### Cambiado

- **Interfaz más minimalista.** Los botones de _Configuración_ y _Salir_ de la
  barra pasan a iconos con descripción emergente (tooltip). Rediseño de todos
  los botones con acabado tipo macOS (profundidad y estados de interacción).

### Corregido

- Las notificaciones aparecen en la **pantalla activa** (donde está la ventana
  enfocada o el cursor) en lugar de siempre en la pantalla principal, evitando
  además que la ventana de configuración quedara «perdida» en otro espacio con
  configuraciones de varias pantallas.
- El selector de rama en la barra ya no colapsa el grupo al interactuar con él.
- Guardar un grupo sigue siempre el mismo flujo de validación (el path vacío se
  bloquea de forma consistente, también desde el diálogo de cambios sin
  guardar).
- El modal de changelog ahora permite hacer scroll con mucho contenido y
  muestra bien los paneles al mezclar versiones abiertas y colapsadas.
- El botón «Limpiar» del visor de logs ahora borra el buffer de verdad, no solo
  la vista: las líneas ya no reaparecen con la siguiente línea en vivo ni al
  reabrir la ventana.
- Las ventanas (visor de logs, configuración, silenciados) se abren en la
  **pantalla activa** y ya no hacen saltar de espacio, «pierden» la ventana de
  configuración ni **minimizan el resto de ventanas de una pantalla secundaria**
  en configuraciones con varias pantallas.
