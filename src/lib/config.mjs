// Los archivos de la CLI, en `~/.config/cli-linkedin/` (o `LINKEDIN_CONFIG_DIR`):
//
//   config.json       la app de LinkedIn del usuario: `client_id` y `client_secret`
//   token.json        la sesión del perfil personal (token, refresco y caducidad)
//   token-org.json    la sesión de las páginas de empresa
//
// Los tres llevan datos sensibles, así que se escriben con permisos 0600 y **no se leen si están más abiertos**: la
// CLI se niega y dice el `chmod` que falta. Nada de esto sale por la salida ni por los logs. Sin dependencias.

import { chmodSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { Fallo } from "./cli.mjs";

/** Modo en octal, como se lee en un `ls -l` (600, 644…). */
export const enOctal = modo => (modo & 0o777).toString(8).padStart(3, "0");

/**
 * La carpeta de la CLI (`LINKEDIN_CONFIG_DIR` para otra, o `~/.config/cli-linkedin`). **No la crea**: los comandos que
 * solo leen (`status`, `list_organizations`, `post_history`…) no tienen por qué escribir nada, y en un HOME de solo
 * lectura lo único que harían es fallar. La crea `escribirJsonPrivado`, que es quien escribe.
 */
export function carpetaConfig() {
  const propia = (process.env.LINKEDIN_CONFIG_DIR ?? "").trim();
  return propia || join(homedir(), ".config", "cli-linkedin");
}

export const archivoConfig = () => join(carpetaConfig(), "config.json");
/** Cada cuenta tiene su archivo: son dos sesiones distintas en LinkedIn. */
export const archivoToken = cuenta => join(carpetaConfig(), cuenta === "organization" ? "token-org.json" : "token.json");

/**
 * Un JSON con secretos dentro: se lee solo si el archivo es del usuario y de nadie más (0600). Devuelve null si no
 * existe. Si está más abierto, se niega en vez de usarlo a escondidas.
 */
export function leerJsonPrivado(ruta) {
  let texto;
  try {
    texto = readFileSync(ruta, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return null;
    // Sin permiso, o es una carpeta: es un fallo de configuración (2), no de red ni un error del sistema tal cual.
    throw new Fallo(`no pude leer ${ruta} (${e.code ?? e.message})`, 2);
  }
  let modo;
  try {
    modo = statSync(ruta).mode;
  } catch (e) {
    throw new Fallo(`no pude mirar los permisos de ${ruta} (${e.code ?? e.message})`, 2);
  }
  if ((modo & 0o077) !== 0) {
    throw new Fallo(
      `${ruta} tiene permisos ${enOctal(modo)} y lleva credenciales: tiene que ser 0600. Arréglalo con \`chmod 600 ${ruta}\`.`,
      2,
    );
  }
  try {
    return JSON.parse(texto);
  } catch {
    throw new Fallo(`${ruta} no es un JSON válido`, 2);
  }
}

/** Escribe un JSON con secretos: 0600, de golpe (temporal y `rename`), y devuelve la ruta. */
export function escribirJsonPrivado(ruta, valor) {
  mkdirSync(dirname(ruta), { recursive: true, mode: 0o700 });
  const temporal = `${ruta}.${process.pid}.tmp`;
  writeFileSync(temporal, `${JSON.stringify(valor, null, 2)}\n`, { mode: 0o600 });
  chmodSync(temporal, 0o600);
  renameSync(temporal, ruta);
  return ruta;
}

/**
 * La app de LinkedIn con la que se pide el token: `LINKEDIN_CLIENT_ID` y `LINKEDIN_CLIENT_SECRET` si están (así no
 * hay que dejar el secreto en el disco), y si no `config.json`. Devuelve { client_id, client_secret }.
 */
export function appDeLinkedin() {
  const deEntorno = {
    client_id: (process.env.LINKEDIN_CLIENT_ID ?? "").trim(),
    client_secret: (process.env.LINKEDIN_CLIENT_SECRET ?? "").trim(),
  };
  if (deEntorno.client_id && deEntorno.client_secret) return deEntorno;
  const guardada = leerJsonPrivado(archivoConfig());
  const deArchivo = {
    client_id: String(guardada?.client_id ?? "").trim(),
    client_secret: String(guardada?.client_secret ?? "").trim(),
  };
  const client_id = deEntorno.client_id || deArchivo.client_id;
  const client_secret = deEntorno.client_secret || deArchivo.client_secret;
  if (!client_id || !client_secret) {
    throw new Fallo(
      `faltan las credenciales de tu app de LinkedIn (client_id y client_secret). Crea ${archivoConfig()} con ` +
        `{"client_id": "…", "client_secret": "…"} y permisos 0600, o pásalos en LINKEDIN_CLIENT_ID y ` +
        `LINKEDIN_CLIENT_SECRET. En el README está cómo dar de alta la app.`,
      2,
    );
  }
  return { client_id, client_secret };
}
