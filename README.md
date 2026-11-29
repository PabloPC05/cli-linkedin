# cli-linkedin

Tu LinkedIn como comandos, desde la terminal o desde un agente: leer la sesión y tus páginas de empresa, publicar en el
perfil o como una página, ver lo que has publicado desde aquí y borrarlo. Habla directamente con la API de LinkedIn
(`api.linkedin.com`) y **funciona sola en cualquier ordenador** (Linux o macOS): la sesión es tuya, vive en tu casa.

Sin dependencias: solo Node.js 22 o más (`fetch`, `node:http`, `node:crypto` y `node:test`, todos de serie).

## Cómo se usa

```bash
nix run github:PabloPC05/cli-linkedin -- --help
# o, con npm:
npm install -g github:PabloPC05/cli-linkedin
# o, sin instalar nada:
node src/linkedin.mjs --help
```

La primera vez hay que dar de alta una app de LinkedIn propia y entrar (abajo está, paso a paso). Después:

```bash
linkedin login                    # autoriza tu cuenta; la sesión queda en ~/.config/cli-linkedin/
linkedin status                   # si hay sesión, de quién y cuántos días le quedan
linkedin list_organizations       # tus páginas de empresa, con su id y tu rol
linkedin get_organization --organization_id 12345678
linkedin preview_text_post --text "Hola"         # vista previa: devuelve un código
linkedin publish_text_post --preview_id <código> --si
linkedin post_history
```

## La app de LinkedIn (una vez)

La CLI se autoriza con **una app de LinkedIn tuya**: así el token lo pides tú y no pasa por ningún servidor de nadie.

1. Entra en <https://www.linkedin.com/developers/apps> y crea una app (necesita una página de LinkedIn asociada; vale
   una que crees para esto).
2. En la pestaña **Auth** apunta el **Client ID** y el **Client Secret**.
3. En la misma pestaña, en **Authorized redirect URLs for your app**, añade la vuelta de la CLI:
   `http://127.0.0.1:8484/callback` (o el puerto que prefieras, con `--puerto`; tiene que coincidir).
4. En **Products**, pide los que dan los permisos que quieras usar:
   - **Sign In with LinkedIn using OpenID Connect** → `openid profile` (saber de qué cuenta es el token y su `sub`).
   - **Share on LinkedIn** → `w_member_social` (publicar en tu perfil).
   - **Marketing Developer Platform** → los de las páginas de empresa (`r_organization_admin`, `r_organization_social`,
     `w_organization_social`). LinkedIn lo aprueba a mano; sin él, `list_organizations` y publicar como página no van.

Y deja las credenciales donde la CLI las busca, **en un archivo que solo tú puedas leer**:

```bash
mkdir -p ~/.config/cli-linkedin && chmod 700 ~/.config/cli-linkedin
printf '{"client_id": "…", "client_secret": "…"}\n' > ~/.config/cli-linkedin/config.json
chmod 600 ~/.config/cli-linkedin/config.json
```

Si el archivo está más abierto que `0600`, la CLI se niega a leerlo y dice qué `chmod` falta. También valen
`LINKEDIN_CLIENT_ID` y `LINKEDIN_CLIENT_SECRET` en el entorno (útil en un servidor, donde no quieres el secreto en el
disco); si están, mandan sobre el archivo.

## Entrar (y no volver a entrar en dos meses)

```bash
linkedin login                                   # tu perfil
linkedin login --cuenta organization             # las páginas de empresa (otros permisos)
```

`login` enseña el enlace de autorización, abre el navegador y espera la vuelta en `http://127.0.0.1:8484/callback` (10
minutos como mucho). Al volver, canjea el código por un token y lo guarda en `~/.config/cli-linkedin/token.json`
(`0600`), con su `refresh_token`.

- **Renovación.** El token de LinkedIn dura ~60 días; el `refresh_token` que emite dura 365 días (los que dice su
  documentación), así que pasados los ~60 días la CLI se renueva sola antes de usar la sesión y no hay que volver a
  entrar: solo cuando el refresco también caduca, o lo revocas tú desde LinkedIn.
- **`--pegar`**, para cuando la vuelta no puede llegar a tu ordenador (SSH, una app que solo tenga registrada una URL
  `https`): abre el enlace, autoriza, copia la URL a la que te lleve LinkedIn y pégala en la terminal (o solo el
  `code`). No hace falta ni servidor ni puerto.
- **`--sin-navegador`**: no intenta abrir nada y solo enseña el enlace (lo agradece un agente).
- **`--puerto N`** o `LINKEDIN_REDIRECCION=http://127.0.0.1:N/callback`: otra vuelta, si tienes otra registrada.
- **`logout [--si]`** borra la sesión guardada de este ordenador. Después, vuelve a entrar cuando quieras.

Si ya tienes un token de otra parte, también puede entrar por el entorno y no hace falta `login` (es lo cómodo si un
servicio es quien cuida de la sesión):

| Variable | Qué es |
|---|---|
| `LINKEDIN_CREDENCIAL` / `LINKEDIN_CREDENCIAL_ORG` | un JSON con la sesión: `{"token": "…", "expira": "…", "dias": 59, "permisos": "…", "nombre": "…", "sub": "…", "renovacion": true, "login": "…"}`. Si trae `login`, `linkedin login` solo enseña ese enlace (la sesión es de quien te la da, no de este ordenador) |
| `LINKEDIN_TOKEN` / `LINKEDIN_TOKEN_ORG` | el token pelado, sin nada más |
| `LINKEDIN_CREDENCIAL_ERROR` / `LINKEDIN_CREDENCIAL_ORG_ERROR` | el motivo, si quien prepara la credencial no pudo: la CLI lo cuenta tal cual en `status`, en el error y en `login`, en vez de intentar otra cosa |

Orden de búsqueda, por cuenta: la credencial en JSON, el token pelado, y el archivo de `~/.config/cli-linkedin/`. El
perfil y las páginas son dos sesiones distintas en LinkedIn, pero un mismo token de miembro con los dos ámbitos vale
para las dos: si no hay **ninguna** fuente de páginas, la cuenta «organization» usa la del perfil. Y «ninguna» es
ninguna: si `LINKEDIN_CREDENCIAL_ORG` está puesta —aunque venga vacía porque quien la entrega no pudo— o si deja su
motivo en `LINKEDIN_CREDENCIAL_ORG_ERROR`, la CLI dice ese motivo y no prueba con otra sesión, que contaría un fallo
ajeno como un 403 de LinkedIn.

## Comandos

Todos aceptan `--json` (menos `linkedin --help`), y `linkedin <comando> --help` da la ayuda.

| Comando | Qué hace |
|---|---|
| `status` | Si hay sesión, de qué cuenta, cuántos días le quedan, qué permisos y si se renueva sola |
| `login [--cuenta personal\|organization]` | El OAuth (ver arriba) |
| `logout [--cuenta …] --si` | Borra la sesión guardada en este ordenador |
| `list_organizations` | Tus páginas de empresa (id, nombre y tu rol) |
| `get_organization --organization_id ID` | Los datos de una página: nombre, URL, web, sector, tamaño, seguidores, descripción |
| `post_history [--limit N]` | Lo publicado desde esta CLI (1..100, 10 por defecto), con su identificador |
| `preview_text_post --text T` | Prepara un post de **tu perfil** y da un código de un solo uso. No publica nada |
| `preview_organization_post --organization_id ID --text T` | Lo mismo, como **la página**, visible para todos |
| `publish_text_post --preview_id P --si` | Publica lo que dejó una vista previa |
| `preview_delete_post --post_urn U` | Prepara el borrado de un post de los que publicaste desde aquí |
| `delete_post --preview_id P --si` | Lo borra. No se puede deshacer |

Detalles que importan:

- **Publicar y borrar van en dos pasos a propósito.** La vista previa comprueba el texto (3 000 caracteres: el máximo de
  LinkedIn) y la imagen, y guarda todo con un código de un solo uso que vale 10 minutos; la publicación solo ocurre con
  `--si` y ese código. El texto no se puede editar entre los dos pasos: si cambia, otra vista previa. Sirve para
  enseñar exactamente lo que se va a publicar antes de que se publique.
- `--visibility PUBLIC|CONNECTIONS` (solo `preview_text_post`; por defecto pública) y `--image <archivo>` o
  `--image_base64 <base64>` (excluyentes) con `--image_alt_text`. La imagen va con las mismas comprobaciones que pone
  LinkedIn: JPG, PNG o GIF, menos de 8 MB y de 36 152 320 píxeles.
- `--simular` en las escrituras: enseña qué haría, y no llama a LinkedIn.
- `--si` es obligatorio en lo que tiene efectos fuera: publicar, borrar y cerrar la sesión.
- `LINKEDIN_FIRMA` (opcional): texto fijo que se añade al final de cada post del perfil (con `\n` donde quieras salto).
- El **límite de seguridad** son 10 posts al día (`LINKEDIN_MAX_POSTS_DIA`): el contador y el historial están en
  `~/.linkedin/` (`LINKEDIN_ESTADO` para otra carpeta), no llevan credenciales y son de cada ordenador y de cada usuario.
  Solo se puede borrar lo que esté en ese historial.
- `LINKEDIN_VERSION` fija la versión de la API REST (por defecto `202609`; LinkedIn retira cada versión al año).
- Códigos de salida: `0` bien, `1` error de LinkedIn o de la herramienta, `2` uso o configuración, `3` red.

## Seguridad

- **El token no se imprime nunca**, ni en `--json` (`status` lo quita a propósito), ni en los errores.
- **Solo va a los hosts de LinkedIn** (`api.linkedin.com`, `www.linkedin.com` y los de las imágenes): el cliente
  comprueba el destino de cada petición y no sigue redirecciones (`redirect: "error"`), para que un `Authorization:
  Bearer` no acabe donde nadie ha permitido.
- **Los archivos con secretos son `0600`** y no se leen si están más abiertos. Se escriben de golpe (temporal + `rename`).
- **`state` en el OAuth**: la vuelta se compara en tiempo constante con el que se generó, y con él se descarta una
  vuelta ajena.
- **PKCE no se usa, y es a propósito.** El endpoint documentado de LinkedIn (`/oauth/v2/authorization`) es de cliente
  confidencial: exige el `client_secret` al canjear el código y no admite `code_challenge`. LinkedIn tiene un flujo
  PKCE aparte, `/oauth/native-pkce/authorization`, que hay que pedirle que active para tu app; esta CLI no lo usa.
- **Lo que no hay**: ni se guardan contraseñas, ni cookies del navegador, ni se piden permisos que no se usen.

## Lo que no hace

Comentar, dar «me gusta», leer el feed, mandar mensajes, editar un post ya publicado (LinkedIn no deja), borrar posts
que no se publicaron desde esta CLI, ni estadísticas de página. Para eso, la API de LinkedIn pide otros permisos y otro
trabajo; aquí no están.

## Pruebas

```bash
npm test          # node --test test/*.test.mjs
```

Todo va contra un **LinkedIn de juguete** en `127.0.0.1` (`test/simulador.mjs`: `userinfo`, `ugcPosts`,
`organizationAcls`, `organizations`, `networkSizes`, la subida de imágenes y —para el login— el enlace de autorización y
el canje de tokens). **Ninguna prueba toca LinkedIn de verdad.** Cubren la salida de las lecturas, el flujo de dos pasos
(perfil, con imagen y como página), el escapado del texto, el borrado por la API que toca, el historial, `--json`,
`--simular`, el `--si` obligatorio, el límite al día, la imagen en base64 y sus errores, el login entero (loopback,
`--pegar`, `state`, denegación, permisos del archivo), la renovación automática y el cierre de sesión.

## Estructura

- `src/linkedin.mjs`: la CLI y el despachador de comandos.
- `src/lib/cli.mjs`: opciones, alias, errores con código y salida JSON (lo común).
- `src/lib/api.mjs`: el cliente de la API de LinkedIn (v2 y REST) y la lista blanca de hosts.
- `src/lib/login.mjs`: el OAuth (enlace, vuelta en 127.0.0.1 o `--pegar`, canje y renovación).
- `src/lib/credencial.mjs`: de dónde sale el token de cada cuenta.
- `src/lib/config.mjs`: `~/.config/cli-linkedin/` y los archivos con permisos `0600`.
- `src/lib/estado.mjs`: historial, vistas previas y contador del día.
- `src/lib/imagen.mjs`: las comprobaciones de la imagen de un post.
- `nix/linkedin.nix` y `flake.nix`: el paquete para Nix (`packages.<sistema>.default` y `apps`).
- `test/`: el simulador y las pruebas.

## Licencia

[MIT](./LICENSE)
