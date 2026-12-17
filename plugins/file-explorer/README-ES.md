# Explorador de archivos

Recorre y gestiona archivos desde Allkin con **un solo explorador**: los archivos de un agente, la
carpeta compartida y los de la máquina se abren en la misma página, con las mismas herramientas.
Solo cambia lo que el lugar permite (ver más abajo).

**Varias ventanas**, en todas partes: cada pestaña lleva el nombre de la carpeta que muestra — en
la raíz de los archivos de un agente, el nombre del agente — y su ruta completa aparece al pasar
el ratón. Un clic derecho sobre una carpeta ofrece **Abrir en una pestaña nueva** — una ventana
más, en esa carpeta; si ya está abierta, su ventana pasa al frente — y **Añadir al workspace**,
que guarda esa carpeta en el workspace sin mostrarla. El botón «Archivos» de un agente, como el
botón Explorador de la página de inicio, reabre la última ventana consultada.

## Pestaña «Archivos» de un agente

El botón de carpeta en la fila de un agente abre su espacio `data/`:

- navegación por carpetas (una fila «Carpeta superior» para subir); orden por nombre, tamaño o
  fecha (cabeceras de columna; en el teléfono, un botón «Ordenar»);
- **todo se hace desde la cabecera de la página**, con botones de icono: buscar (el filtro por
  nombre solo ocupa una fila cuando lo abres), subir archivos, nueva carpeta, nuevo archivo,
  selección; el menú ⋮ de Allkin no tiene nada que ofrecer aquí;
- **un icono por tipo**: carpeta, imagen, PDF, archivo comprimido, script, código, datos, texto…
  la papelera y la carpeta `Upload` tienen el suyo;
- un archivo recién creado se abre enseguida;
- **subida** de archivos y de carpetas enteras arrastrando y soltando, con progreso; o con el
  selector del sistema (botón «Subir» de la cabecera), la única manera en el teléfono;
- **menú contextual** (clic derecho, pulsación larga, o el botón ⋯ de cada fila): abrir, abrir en
  una pestaña nueva, añadir al workspace, descargar, copiar la ruta, seleccionar, copiar, cortar,
  pegar, renombrar, comprimir, extraer, nuevo archivo, nueva carpeta, subir, eliminar;
- **«Añadir a accesos directos»** en ese menú: el archivo (abierto en su editor) o la carpeta
  (abierta en esta pestaña) se une a los accesos directos de Allkin: barra lateral, inicio, página
  Accesos directos. En un script (`.sh`, `.py`, `.js`…), «Añadir un acceso directo que lo ejecute»
  lo convierte en un botón que lo ejecuta;
- **selección múltiple**: botón «Selección» de la cabecera, o «Seleccionar» en un elemento.
  Aparece entonces una barra con Todo / Descargar / Mover / Eliminar / Listo; al pie de la
  pantalla en el teléfono;
- **papelera**: «Vaciar la papelera» en el menú contextual, cuando estás dentro;
- todas las confirmaciones y entradas pasan por las ventanas de Allkin, y cada acción responde con
  una burbuja;
- **la carpeta mostrada sigue el disco**: lo que un agente, un comando u otro dispositivo añade,
  elimina o modifica aparece solo, sin perder su lugar, su filtro ni su selección;
- **archivos comprimidos** zip/tar, y descarga de una carpeta en zip;
- **ejecución de scripts** `.sh`, con argumentos escritos en la ventana — los ya usados con un script aparecen allí, un clic recupera uno —, con la salida en directo, mostrada como en un terminal (colores, negrita, línea de progreso redibujada);
- **papelera**: lo que se elimina va a `Trash/`, que se puede vaciar aparte.

Con la integración *Editor de imágenes*, el menú contextual de una imagen ofrece **Editar la imagen**.

Un clic en un archivo lo abre en la integración *Editor de texto* si está instalada, y lo descarga si
no. Un archivo comprimido (zip, tar) se abre en el **visor**, que lista su contenido sin
extraerlo. Un texto de más de 8 MB no se abre en la página: se descarga.

## Carpeta compartida

En la lista Integraciones del menú de Allkin, **Carpeta compartida** abre `~/.allkin/share`, común a
todos los agentes y todas las integraciones: todos leen, escriben, añaden y eliminan allí. La misma
página que los archivos de un agente, sin ejecución de scripts. Una carpeta con el nombre de una
integración instalada es suya: su contenido puede cambiar, la carpeta en sí se queda. Copiar o cortar
en los archivos de un agente y pegar en la carpeta compartida (o al revés) pasa de uno a otro.

## Explorador de la máquina

Desde la página de inicio, un recorrido por los archivos de la máquina: se abre en `~/.allkin`, la
carpeta de Allkin (agentes, sesiones, copias de seguridad), y la barra de ruta sube hasta `/` para
ir a cualquier sitio que el usuario con el que se ejecuta Allkin pueda leer. Es la misma página que
los archivos de un agente. **De solo lectura por defecto**: se recorre, se abre, se copia la ruta,
se descarga, pero nada se crea ni se modifica — los botones de creación y las acciones que
modifican aparecen en gris; un archivo se abre **en solo lectura** en el editor, un archivo
comprimido en el visor.

El botón doble **Solo lectura | Normal**, a la derecha de la barra, pasa el explorador al **modo
normal**, tras una confirmación, en la misma ventana: crear, renombrar, copiar, mover, subir,
archivar, editar en los editores, allí donde el usuario de Allkin tenga derecho a escribir. Lo que se elimina va a la papelera, `~/.allkin/Trash/`, venga de
donde venga. El ajuste vale para toda la instalación, en todos los dispositivos, y el servidor
rechaza cualquier cambio en solo lectura. El botón **Solo lectura** vuelve atrás.

En ambos modos, quedan fuera de alcance — marcados con un candado, el servidor los rechaza:

- los **secretos**: los de Allkin (`config.json`, `sessions.json`, `services/` de `~/.allkin`), la
  clave que firma los catálogos (`~/.allkin-signing/`), la sesión de Claude Code
  (`~/.claude/.credentials.json`) y las carpetas de claves SSH y GPG (`.ssh`, `.gnupg`): su nombre
  se lista, su contenido no se lee, ni se copia, ni se modifica;
- los **archivos del sistema** (`/proc`, `/sys`, `/dev`) y lo que **no es ni un archivo ni una
  carpeta**, como el socket del terminal (`allkin.sock`): no se abren ni se modifican;
- el **registro de eventos** (`~/.allkin/journal/`): se abre en el visor, no se modifica;
- una **carpeta que contiene uno de ellos**, tomada en bloque: no se copia, ni se archiva, ni se
  descarga, ni se mueve, ni se elimina.

Lo que el sistema no deja leer al usuario de Allkin — un archivo sin derecho de lectura
(`/var/log/btmp`), una carpeta que no puede abrir (`/root`) — lleva también un candado: un clic
dice el motivo en lugar de abrirlo. Un archivo que puede leer sin tener derecho a modificarlo (la
mayoría de los de `/etc` y `/var`) se abre en solo lectura en el editor.

**Editar como root**: cuando el usuario de Allkin puede usar sudo sin contraseña (una instalación
con el script de Allkin), un clic derecho sobre ese archivo, en modo normal, lo abre en el editor
con los derechos de root, durante esa ventana. Nada más pasa por root: ni creación, ni
eliminación, ni traslado. Los secretos (contraseñas del sistema, claves privadas de SSH, TLS,
WireGuard, Tailscale…) quedan fuera de alcance, también para root; las reglas de sudo se leen sin
modificarse; cada guardado hecho como root queda anotado en el registro de eventos.

Ningún script se ejecuta desde el explorador, y una página HTML se lee ahí como código fuente. Cada
cambio, y cada rechazo, queda anotado en el registro de eventos.

## Sin esta integración

Ya no hay pestaña Archivos ni explorador: desaparecen el botón de carpeta de los agentes y el
botón «Explorador» de la página de inicio. Los agentes, por su parte, conservan el acceso a sus
archivos según sus permisos.

## Permiso solicitado

- **Interfaz de Allkin**: la integración se ejecuta en la página de Allkin, con tu sesión.
