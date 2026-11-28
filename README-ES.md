# Allkin

[English](README.md) · [Français](README-FR.md) · **Español** · [Deutsch](README-DE.md)

Una interfaz en su navegador para gestionar y orquestar sus agentes de IA.

- Desarrollado en torno al SDK de Anthropic
- Varios proveedores de IA
- Agentes que se comunican entre sí, sea cual sea su proveedor
- Todo un entorno de trabajo integrado directamente en la interfaz

**Advertencia**

Allkin se encuentra en una fase muy temprana de su evolución; por eso pedimos a los usuarios que
publiquen sus comentarios en el [foro](https://forum.allk.in). Cualquier idea u observación nos
permitirá mejorar Allkin.

Procuramos ofrecer una solución segura, pero sigue siendo preferible no exponer su máquina Allkin
públicamente en Internet. En su lugar, dé preferencia a una red privada de tipo ZeroTier o
Tailscale (cliente integrado). Se recomienda usar la IA mediante un agente Administrador para
evaluar el nivel de seguridad de su máquina Allkin. Puede indicar directamente a su agente
Administrador qué puntos deben comprobarse y con qué frecuencia. Incluso puede crear una tarea
recurrente para planificar las comprobaciones.

Documentación completa: [docs.allk.in](https://docs.allk.in).

<table>
  <tr>
    <th>Inicio</th>
    <th>Una conversación</th>
    <th>El perfil de un agente</th>
  </tr>
  <tr>
    <td>
      <a href=".github/screenshots/home-light.webp">
        <picture>
          <source media="(prefers-color-scheme: dark)" srcset=".github/screenshots/home-dark.webp">
          <img src=".github/screenshots/home-light.webp" width="270" alt="La página de inicio: lo que hacen los agentes, el consumo, la máquina, las copias de seguridad, los accesos directos">
        </picture>
      </a>
    </td>
    <td>
      <a href=".github/screenshots/conversation-light.webp">
        <picture>
          <source media="(prefers-color-scheme: dark)" srcset=".github/screenshots/conversation-dark.webp">
          <img src=".github/screenshots/conversation-light.webp" width="270" alt="Una conversación con un agente que encuentra por qué falló una copia de seguridad y la repara">
        </picture>
      </a>
    </td>
    <td>
      <a href=".github/screenshots/profile-light.webp">
        <picture>
          <source media="(prefers-color-scheme: dark)" srcset=".github/screenshots/profile-dark.webp">
          <img src=".github/screenshots/profile-light.webp" width="270" alt="El perfil de un agente: su consumo, su motor, su rol, su memoria, sus relaciones y sus archivos">
        </picture>
      </a>
    </td>
  </tr>
</table>

## Requisitos

- Linux en x86_64 o arm64, con glibc 2.28 o posterior, o musl (Alpine 3.21 o posterior).
- 1 GB de memoria (2 GB o más recomendados) y 2 GB de espacio libre en disco (5 GB recomendados).
- `systemd` para ejecutar Allkin como servicio (opcional: Allkin también se inicia a mano).
- Acceso root (`sudo`): la instalación crea un usuario e instala paquetes. Allkin toma el control
  total de la máquina: instálelo en una máquina que le confíe.
- Node.js 22 o posterior y npm. El script de instalación los instala si faltan: desde la
  distribución cuando ofrece una versión reciente (Fedora, Arch, Alpine); si no, con los binarios
  oficiales de nodejs.org.
- Una clave de API de Anthropic, o un proveedor compatible (OpenRouter, Ollama, un punto de
  acceso personalizado). Se introduce en el navegador, nunca en la línea de comandos.

## Instalación

Un solo comando, en una máquina nueva:

```bash
curl -fsSL https://allk.in/install.sh | sudo sh
```

Allkin se ejecuta con un usuario dedicado, `allkin`, miembro del grupo sudo y autorizado a usar
sudo sin contraseña: nunca como root, nunca con la cuenta de una persona. El script comprueba
primero la máquina (sistema, procesador, memoria, disco, red, origen del código, puerto 9191) y
se detiene, sin haber cambiado nada, si Allkin no puede funcionar en ella. Después crea ese
usuario, instala los requisitos que faltan, descarga la última versión en `/home/allkin/allkin`,
la compila, expone el comando `allkin` de ese usuario, crea la contraseña de primer inicio de
sesión de la interfaz web e inicia Allkin como un servicio del sistema que se ejecuta como
`allkin`. Pide una confirmación antes de tocar la máquina (`--yes`: ninguna); cada acción se
muestra en su propia línea y los detalles van a un archivo de registro.

El script puede leerse antes de ejecutarlo: `curl -fsSL https://allk.in/install.sh -o install.sh`
y luego `sudo sh install.sh`. `--from <carpeta o archivo .tar.gz>` instala una copia local del
código en lugar de descargarlo. Volver a ejecutar el script repara una instalación (usuario,
sudo, compilación, comando, servicio) y deja el código como está. Sin `systemd`, Allkin queda
instalado y utilizable; solo falta configurar el servicio con el init de la máquina. En una
máquina sin `sudo`, ejecute el script como root.

### Primer inicio

Abra `http://<host>:9191`, inicie sesión con la contraseña de primer inicio de sesión que se
muestra al final de la instalación e introduzca la información solicitada.

El comando `allkin` pertenece al usuario `allkin`: `sudo -iu allkin` abre su shell.

```
allkin serve                  inicia Allkin (agentes e interfaz web en el puerto 9191)
allkin serve --install        instala el servicio systemd (lo hace el script de instalación)
allkin serve --set-password   restablece la contraseña de la interfaz web
allkin update                 instala la última versión (--check: solo comprueba)
allkin <agente> "<mensaje>"   abre una conversación con un agente (el mensaje es opcional)
allkin --help                 el resto
```

## Actualización

Allkin sigue las versiones publicadas. En la interfaz web, **Ajustes > Sistema** muestra la
versión instalada, busca una nueva a petición o de forma programada, muestra sus notas de versión
y la instala: descarga, compilación junto a la versión en servicio, cambio y reinicio del
servicio.

Lo mismo desde un terminal o una tarea programada:

```bash
sudo -iu allkin allkin update
```

La versión anterior permanece en `/home/allkin/allkin.previous` hasta la siguiente actualización.
Para volver a ella, detenga el servicio, intercambie las dos carpetas e inícielo de nuevo, como
`allkin` (`sudo -iu allkin`):

```bash
sudo systemctl stop allkin && mv ~/allkin ~/allkin.broken && mv ~/allkin.previous ~/allkin && sudo systemctl start allkin
```

## Licencia

Allkin se publica bajo la [PolyForm Shield License 1.0.0](LICENSE): puede descargarlo,
instalarlo, modificarlo y compartirlo para cualquier fin, personal o comercial, salvo para
ofrecer un producto o servicio que compita con Allkin. Hay una licencia comercial sin esa
restricción disponible en [allk.in](https://allk.in).
