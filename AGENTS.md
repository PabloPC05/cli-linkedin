# AGENTS.md — cli-linkedin

Para agentes que **usan** la CLI o que la **cambian**. En español, corto y al día.

## Qué es

`linkedin` (Node 22+, sin dependencias) habla directamente con la API de LinkedIn: lee la sesión y las páginas de
empresa, publica en el perfil o como página y borra lo que publicó desde aquí. Todo lo que no esté en `linkedin --help`
no existe.

## Usarla (lo que un agente necesita saber)

- **Publicar y borrar van en dos pasos a propósito.** `preview_text_post` (o `preview_organization_post`) **no publica**:
  deja el post listo y da un código de un solo uso que dura 10 minutos. `publish_text_post --preview_id P --si` es lo
  que publica, y solo con `--si`. Enseña la vista previa completa (texto e imagen) y espera a que te digan claramente que
  se publique: el texto no se puede cambiar entre los dos pasos. Borrar, igual (`preview_delete_post` y
  `delete_post --preview_id P --si`), y no se puede deshacer.
- `--si` es obligatorio en publicar, borrar y `logout`. `--simular` enseña lo que haría sin llamar a nadie (aceptado en
  las escrituras). Las vistas previas no piden `--si`.
- `--json` en todas las lecturas y en los resultados, para `jq`. `linkedin <comando> --help` da la ayuda.
- Sin sesión, `linkedin status` lo dice y `linkedin login` da el enlace para autorizar. **No** hay que inventar tokens ni
  tocar `~/.config/cli-linkedin/`.
- Mensajes y salida en español, una línea por dato o por post. Códigos: `0` bien, `1` LinkedIn/herramienta, `2` uso,
  `3` red.

## Cambiarla

- **Nada de dependencias** (solo módulos de Node). Nada de `npm install`: si hiciera falta una, se justifica en el PR y
  se fija en `package-lock.json`.
- **No cambies los nombres de los comandos, las opciones ni el formato de la salida** sin una razón: hay agentes y
  memoria que los usan. Lo nuevo, que sea opcional.
- **Nunca imprimas un token ni un secreto** (ni por stdout, ni por stderr, ni en `--json`, ni en un archivo de estado).
  `sanear()`/`registrarSecreto()` de `src/lib/cli.mjs` están para eso. Los archivos con secretos son `0600` y no se leen
  si están más abiertos (`src/lib/config.mjs`).
- **El token solo va a los hosts de la lista blanca** de `src/lib/api.mjs`, y ninguna petición sigue redirecciones
  (`redirect: "error"`). Si hay que añadir un host, se añade ahí y se explica por qué.
- **Vistas previas, historial y contador** viven en `~/.linkedin/` (`src/lib/estado.mjs`) y no llevan credenciales;
  siguen siendo de un solo paso de vida (10 minutos) y de un solo uso.
- **El OAuth** está en `src/lib/login.mjs`: enlace + vuelta en 127.0.0.1 + canje con `client_secret` (LinkedIn no admite
  PKCE en su endpoint documentado). `state` se compara en tiempo constante; no lo quites.
- **Todo en español** (código, comentarios, mensajes, documentos, commits). Sin datos personales ni rutas de nadie en el
  repositorio.
- Pruebas: `npm test` (o `node --test test/*.test.mjs`). Siempre contra el simulador de `test/simulador.mjs` en
  `127.0.0.1`; **nunca** contra LinkedIn de verdad, ni con tokens de verdad. `LINKEDIN_API_BASE` y `LINKEDIN_OAUTH_BASE`
  solo aceptan `http://127.0.0.1[:puerto]` a propósito.
- Nix: `nix build .#packages.x86_64-linux.default` (y `apps` para los cuatro sistemas). El paquete es `nix/linkedin.nix`.
- Antes de dar algo por bueno: `npm test` en verde y `node src/linkedin.mjs --help` sin tocar la red.
