// De dónde sale el token de una cuenta. Tres fuentes, en este orden:
//
//   1. `LINKEDIN_CREDENCIAL` / `LINKEDIN_CREDENCIAL_ORG`: un JSON pequeño con la sesión (token, caducidad, permisos,
//      nombre y, si quien la entrega sabe, el enlace de autorización). Es la forma en que una terminal puede inyectar
//      un token ya enmascarado sin dejar nada en el disco.
//   2. `LINKEDIN_TOKEN` / `LINKEDIN_TOKEN_ORG`: un token pelado, para scripts y para quien ya lo tenga.
//   3. `~/.config/cli-linkedin/token.json` (o `token-org.json`): la sesión que guardó `linkedin login`, con su
//      `refresh_token` para renovarla sola.
//
// El perfil y las páginas son dos sesiones distintas en LinkedIn, pero un mismo token de miembro con los dos ámbitos
// vale para las dos: si no hay sesión propia de páginas, la cuenta «organization» usa la del perfil.
//
// Sin dependencias.

import { Fallo, registrarSecreto } from "./cli.mjs";
import { archivoToken, leerJsonPrivado } from "./config.mjs";
import { renovarToken } from "./login.mjs";

/** Una variable por cuenta: la personal y la de las páginas de empresa (sesiones distintas en LinkedIn). */
const VARIABLES = { personal: "LINKEDIN_CREDENCIAL", organization: "LINKEDIN_CREDENCIAL_ORG" };
const VARIABLES_TOKEN = { personal: "LINKEDIN_TOKEN", organization: "LINKEDIN_TOKEN_ORG" };
/** Cómo se llama cada cuenta en los mensajes. */
export const ETIQUETA = { personal: "Perfil personal", organization: "Páginas de empresa" };
/** Con menos de esto por delante, el token se renueva antes de usarlo. */
const MARGEN_MS = 60_000;

const texto = v => (typeof v === "string" ? v : "");
const diasHasta = expira => {
  const ms = Date.parse(expira);
  return Number.isNaN(ms) ? null : Math.max(0, Math.round((ms - Date.now()) / 86_400_000));
};

/** El JSON que entrega una terminal (el del servicio que sea dueño de la sesión), ya comprobado. */
function deCredencial(cuenta) {
  const variable = VARIABLES[cuenta];
  const crudo = (process.env[variable] ?? "").trim();
  if (crudo === "") return null;
  let datos;
  try {
    datos = JSON.parse(crudo);
  } catch {
    throw new Fallo(`${variable} no es un JSON válido`, 2);
  }
  if (datos === null || typeof datos !== "object") throw new Fallo(`${variable} no es un objeto`, 2);
  const token = texto(datos.token);
  registrarSecreto(token);
  return {
    cuenta,
    origen: "credencial",
    sesion: datos.sesion !== false && token !== "",
    token,
    expira: texto(datos.expira),
    dias: Number.isFinite(Number(datos.dias)) ? Number(datos.dias) : diasHasta(texto(datos.expira)),
    permisos: texto(datos.permisos),
    renovacion: datos.renovacion === true,
    nombre: texto(datos.nombre),
    sub: texto(datos.sub),
    login: texto(datos.login),
    motivo: texto(datos.motivo),
    version: texto(datos.version),
  };
}

/** Un token pelado en el entorno: no se sabe ni cuándo caduca ni con qué permisos. */
function deEntorno(cuenta) {
  const token = (process.env[VARIABLES_TOKEN[cuenta]] ?? "").trim();
  if (token === "") return null;
  registrarSecreto(token);
  return {
    cuenta,
    origen: "entorno",
    sesion: true,
    token,
    expira: "",
    dias: null,
    permisos: "",
    renovacion: false,
    nombre: "",
    sub: "",
    login: "",
    motivo: "",
    version: "",
  };
}

/** La sesión que guardó `linkedin login`, con su `refresh_token`. */
function deArchivo(cuenta) {
  const datos = leerJsonPrivado(archivoToken(cuenta));
  if (!datos) return null;
  const token = texto(datos.token);
  if (token === "") return null;
  registrarSecreto(token);
  const refresh = texto(datos.refresh_token);
  registrarSecreto(refresh);
  const expira = texto(datos.expira);
  return {
    cuenta,
    origen: "archivo",
    sesion: true,
    token,
    refresh_token: refresh,
    expira,
    dias: diasHasta(expira),
    permisos: texto(datos.permisos),
    renovacion: refresh !== "",
    nombre: texto(datos.nombre),
    sub: texto(datos.sub),
    login: "",
    motivo: "",
    version: "",
  };
}

const FUENTES = { credencial: deCredencial, entorno: deEntorno, archivo: deArchivo };

/** El motivo que dejó quien entrega la credencial de una cuenta, si no pudo (`<VARIABLE>_ERROR`). */
const motivoDe = (cual) => (process.env[`${VARIABLES[cual]}_ERROR`] ?? "").replace(/\s+/g, " ").trim();

/** ¿La variable de esa cuenta está puesta, aunque sea vacía? Es la diferencia entre «no hay fuente» y «la fuente falló». */
const puesta = (cual) => Object.hasOwn(process.env, VARIABLES[cual]);

/** El error de no tener credencial: el de toda la vida, con el motivo si lo hay. */
function sinCredencial(cual, motivo) {
  return new Fallo(
    `sin credencial de LinkedIn${cual === "organization" ? " para páginas de empresa" : ""}` +
      (motivo ? `: ${motivo.slice(0, 300)}` : ""),
    2,
  );
}

/**
 * La credencial de una cuenta, ya comprobada. `sesion` dice si hay un token que valga. Con `silencio` devuelve null
 * en vez de fallar cuando no hay ninguna fuente (lo usa `linkedin login`, que sin sesión tiene que empezar una).
 *
 * Si no hay sesión de páginas se usa la del perfil (un token de miembro con los dos ámbitos vale para las dos), pero
 * **solo cuando de verdad no hay fuente**: si la variable de páginas está puesta —aunque venga vacía porque quien la
 * entrega no pudo— o si dejó un motivo en `LINKEDIN_CREDENCIAL_ORG_ERROR`, se dice ese motivo y no se prueba con otra
 * sesión. Si no, un fallo del que entrega la credencial se contaría como un 403 de LinkedIn, y el diagnóstico se
 * perdería justo cuando hace falta.
 */
export function credencial(cuenta = "personal", { silencio = false } = {}) {
  const cual = Object.hasOwn(VARIABLES, cuenta) ? cuenta : "personal";
  for (const fuente of ["credencial", "entorno", "archivo"]) {
    const c = FUENTES[fuente](cual);
    if (c) return c;
  }
  const motivo = motivoDe(cual);
  if (cual === "organization" && !puesta(cual) && motivo === "") {
    // La cuenta sigue siendo la del perfil (es su sesión, y su archivo es el que se renueva); solo se marca de dónde
    // viene, para que `status` no engañe.
    for (const fuente of ["credencial", "entorno", "archivo"]) {
      const c = FUENTES[fuente]("personal");
      if (c) return { ...c, dePerfil: true };
    }
  }
  if (silencio) return null;
  throw sinCredencial(cual, motivo);
}

/**
 * El Fallo que daría `credencial` cuando la fuente existe y no vale (la variable puesta y vacía, o un motivo), o null
 * si de verdad no hay ninguna fuente. Lo usa `linkedin login`: si quien entrega la credencial no pudo, se dice eso en
 * vez de empezar un OAuth que en esa máquina no sirve.
 */
export function falloDeCredencial(cuenta = "personal") {
  const cual = Object.hasOwn(VARIABLES, cuenta) ? cuenta : "personal";
  const motivo = motivoDe(cual);
  if (!puesta(cual) && motivo === "") return null;
  return sinCredencial(cual, motivo);
}

const caducada = (c, margen = 0) => c.expira !== "" && Date.now() + margen >= Date.parse(c.expira);

/**
 * El token de una cuenta, o un Fallo que dice qué hacer. Si la sesión de `~/.config/cli-linkedin/` ha caducado (o
 * está a punto) y hay `refresh_token`, se renueva aquí mismo, antes de usarlo, sin que haya que volver a entrar.
 */
export async function tokenDe(cuenta, cred) {
  const c = cred ?? credencial(cuenta);
  const que = cuenta === "organization" ? " para páginas de empresa" : "";
  if (!c.sesion || c.token === "") {
    const porque = c.motivo ? ` (${c.motivo})` : "";
    const como = cuenta === "organization" ? "linkedin login --cuenta organization" : "linkedin login";
    throw new Fallo(`no hay sesión de LinkedIn${que}${porque}. Iníciala con ${como}.`, 1);
  }
  if (c.origen === "archivo" && c.refresh_token !== "" && caducada(c, MARGEN_MS)) {
    const renovada = await renovarToken({ cuenta: c.cuenta, refresh_token: c.refresh_token });
    return renovada.token;
  }
  if (c.origen === "archivo" && caducada(c)) {
    throw new Fallo(
      `la sesión de LinkedIn${que} ha caducado y no hay con qué renovarla. Vuelve a entrar con ` +
        `\`linkedin login${cuenta === "organization" ? " --cuenta organization" : ""}\`.`,
      1,
    );
  }
  return c.token;
}
