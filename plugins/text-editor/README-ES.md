# Editor de texto

Abre un archivo de la carpeta de un agente en su propia pestaña.

## Editor de código

Todo archivo de texto se abre en el editor de código: **80 lenguajes resaltados** (JavaScript,
TypeScript, Python, PHP, Go, Rust, Java, Kotlin, Swift, C/C++, C#, Ruby, SQL, YAML, JSON,
HTML/XML, CSS/SCSS, shell, PowerShell, Dockerfile, Makefile, Nginx, LaTeX…), por highlight.js.

- **Lenguaje**: detectado por el nombre del archivo (extensión, `Dockerfile`, `Makefile`, `.env`…)
  o, en su defecto, deducido del contenido. El selector del encabezado permite **elegirlo a
  mano**; la elección se recuerda para este archivo en este dispositivo. «Texto sin formato»
  desactiva el resaltado.
- **Números de línea**, ajuste de línea automático (botón; activado de entrada para el texto sin
  formato), tamaño de fuente ajustable, pantalla completa.
- **Buscar y sustituir** (Ctrl+F, Ctrl+H): coincidencia siguiente/anterior, distinción de
  mayúsculas y minúsculas, sustituir una o todas; **ir a la línea** (Ctrl+G).
- **Escribir código**: Tab / Mayús+Tab sangran la selección (unidad detectada: tabulación o
  espacios), Intro conserva la sangría y abre un bloque después de `{`, `[`, `(` o `:`,
  Ctrl+/ comenta o descomenta (sintaxis del lenguaje), Ctrl+D duplica la línea, Ctrl+S guarda
  enseguida. Deshacer (Ctrl+Z) sigue siendo el del navegador.
- **Barra de estado**: línea y columna, número de líneas, sangría, lenguaje.
- **Guardado mientras escribes**: ningún botón «Guardar».

## Markdown, páginas HTML, imágenes, PDF

- **Markdown** se abre con formato; «Editar» pasa al editor de Markdown si la integración
  *Editor de Markdown* está instalada, y al editor de código si no. Las imágenes y los archivos
  que se le añaden se guardan junto al documento, en `images/` y `fichiers/`.
- **Páginas HTML**: se abren como en un navegador — sus scripts, sus estilos, las imágenes y
  los archivos que tienen al lado; «Editar» muestra el código fuente en el editor de código,
  «Vista previa» vuelve a la página. La página funciona aparte de Allkin: no alcanza nada de tu
  sesión, ni ningún archivo fuera de su carpeta. Un botón la recarga tras un cambio; también se
  ve en pantalla completa.
- **Imágenes y PDF**: un simple visor.
- **Sonidos** (mp3, wav, ogg, opus, flac, m4a, aac): se escuchan donde están, sin descargarlos —
  la onda para desplazarse, 10 segundos atrás y adelante, la velocidad, el volumen y los demás
  sonidos de la carpeta. El sonido continúa cuando usted deja la pestaña: un icono arriba a la
  derecha de Allkin abre el reproductor desde cualquier página.
- Copiar el contenido o la ruta, descargar el archivo.
- **Pantalla completa**: el último botón de la barra, a la derecha del todo, para cualquier
  texto — código, texto sin formato, Markdown al escribirlo o al leerlo, página HTML. El archivo
  ocupa entonces toda la ventana de Allkin, barra de pestañas y barra lateral incluidas; Esc o
  el mismo botón salen de ella.

Hasta seis archivos abiertos por agente: más allá, se cierra el más antiguo (después de guardarlo).

## Archivos de la máquina

Abierto desde el explorador de la máquina, un archivo que no se puede modificar desde aquí — el
explorador en solo lectura, el registro de eventos, un archivo que el usuario de Allkin no tiene
derecho a escribir — se abre **en solo lectura**: se lee, se busca en él, se copia, nada cambia. La
insignia «Solo lectura» del encabezado da el motivo (en el teléfono, un candado: tócalo). Ese
archivo se vuelve a leer cada vez que se muestra, y una página HTML de la máquina se abre en su
código fuente, nunca como página.

Abierto con «Editar como root» (clic derecho en el explorador), un archivo se lee y se guarda con
los derechos de root: una insignia naranja **ROOT** lo indica junto al estado del guardado
(tócala en el teléfono para leer su sentido), y cada guardado queda anotado en el registro de
eventos. Esos derechos solo valen para esa ventana: recargar la página los olvida.

## Para las demás integraciones

La capacidad `code-highlight`: `highlight(texto, lenguaje)`, `languageForFilename(nombre)`,
`languages()`. El explorador la usa para mostrar un script antes de ejecutarlo.

`hljs.js` se construye a partir de `node_modules/highlight.js` del repositorio allkin con
`scripts/hljs-entry.mjs` (el comando está al principio del archivo).

## Sin esta integración

Ya no hay pestaña de archivo: hacer clic en un archivo en el explorador lo descarga.

## Permiso solicitado

- **Interfaz de Allkin**: la integración se ejecuta en la página de Allkin, con tu sesión.
