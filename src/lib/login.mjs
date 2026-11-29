// El OAuth de LinkedIn, hecho por la CLI: código de autorización con el `client_id`/`client_secret` de la app del
// usuario y la vuelta a `http://127.0.0.1:<puerto>/callback` (o a la URL que diga `LINKEDIN_REDIRECCION`).
//
// Por qué así:
//   * LinkedIn exige el secreto del cliente en el canje (`/oauth/v2/accessToken`), así que el flujo es el de cliente
//     confidencial; su endpoint documentado no admite PKCE (el PKCE de LinkedIn vive en `/oauth/native-pkce/…` y hay
//     que pedirle a LinkedIn que lo active para tu app). Lo que protege aquí es `state` + la vuelta a este ordenador.
//   * La vuelta se recibe en un servidor propio en 127.0.0.1, que es lo que hace el flujo cómodo: abrir el enlace,
//     «Permitir» y ya está. `--pegar` es el plan B: si la app solo tiene registrada una URL https, se abre el enlace,
//     se copia la URL a la que llevó LinkedIn y se pega.
//
// Los tokens se guardan en `~/.config/cli-linkedin/token.json` (0600) y se renuevan solos con el `refresh_token`.
// Nunca se imprimen. Sin dependencias.

import { spawn } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { createInterface } from "node:readline";
import { Fallo, registrarSecreto } from "./cli.mjs";
import { appDeLinkedin, archivoToken, escribirJsonPrivado, leerJsonPrivado } from "./config.mjs";
import * as api from "./api.mjs";

/** Dónde están el enlace de autorización y el canje. `LINKEDIN_OAUTH_BASE` solo vale en 127.0.0.1 (pruebas). */
const OAUTH_REAL = "https://www.linkedin.com";
export const PUERTO_POR_DEFECTO = 8484;
/** Lo que se espera a que el usuario pulse «Permitir». */
const ESPERA_MS = 10 * 60_000;
const TIEMPO_MS = 20_000;

/** Los ámbitos de cada cuenta: el perfil publica como miembro y las páginas como organización. */
export const SCOPES = {
  personal: ["openid", "profile", "w_member_social"],
  organization: ["r_organization_admin", "r_organization_social", "w_organization_social"],
};

export function baseOauth() {
  const b = (process.env.LINKEDIN_OAUTH_BASE ?? "").trim();
  if (!b) return OAUTH_REAL;
  let u;
  try {
    u = new URL(b);
  } catch {
    throw new Fallo("LINKEDIN_OAUTH_BASE no es una URL", 2);
  }
  if (u.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(u.hostname)) {
    throw new Fallo("LINKEDIN_OAUTH_BASE solo admite http://127.0.0.1[:puerto] (es para pruebas)", 2);
  }
  return `${u.origin}${u.pathname.replace(/\/+$/, "")}`;
}

/** El puerto de una URL de vuelta (el 80 si no lleva puerto, que en una URL `http` es lo que vale). */
export const puertoDe = uri => Number(new URL(uri).port || 80);

/**
 * A dónde vuelve LinkedIn: `LINKEDIN_REDIRECCION` si está (tiene que estar registrada en la app), y si no
 * `http://127.0.0.1:<--puerto o 8484>/callback`. La vuelta se recibe en este ordenador, así que solo vale el loopback.
 */
export function redireccion(op = {}) {
  const explicita = (process.env.LINKEDIN_REDIRECCION ?? "").trim();
  if (explicita !== "" && op.puerto !== undefined) {
    throw new Fallo("usa una cosa o la otra: --puerto, o LINKEDIN_REDIRECCION (que ya lleva su puerto)", 2);
  }
  if (explicita !== "") {
    let u;
    try {
      u = new URL(explicita);
    } catch {
      throw new Fallo("LINKEDIN_REDIRECCION no es una URL", 2);
    }
    if (u.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(u.hostname)) {
      throw new Fallo(
        "LINKEDIN_REDIRECCION tiene que ser http://127.0.0.1[:puerto]/… : la vuelta se recibe en este ordenador. " +
          "Si tu app solo admite una URL https, usa `linkedin login --pegar`.",
        2,
      );
    }
    return u.href;
  }
  const puerto = op.puerto ?? PUERTO_POR_DEFECTO;
  if (!Number.isInteger(puerto) || puerto < 1 || puerto > 65535) throw new Fallo("--puerto tiene que ir de 1 a 65535", 2);
  return `http://127.0.0.1:${puerto}/callback`;
}

/** El enlace que se le enseña al usuario: lo que abre en el navegador para autorizar la cuenta. */
export function urlAutorizacion({ app, vuelta, state, cuenta }) {
  const u = new URL(`${baseOauth()}/oauth/v2/authorization`);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("client_id", app.client_id);
  u.searchParams.set("redirect_uri", vuelta);
  u.searchParams.set("state", state);
  u.searchParams.set("scope", SCOPES[cuenta].join(" "));
  return u.href;
}

async function formulario(ruta, datos, que) {
  const url = `${baseOauth()}${ruta}`;
  let res;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams(datos).toString(),
      redirect: "error",
      signal: AbortSignal.timeout(TIEMPO_MS),
    });
  } catch (e) {
    throw new Fallo(`${que}: no se pudo llegar a ${new URL(url).host} (${e?.cause?.code ?? e?.message ?? "error de red"})`, 3);
  }
  const texto = await res.text().catch(() => "");
  let datosR = null;
  try {
    datosR = JSON.parse(texto);
  } catch {
    datosR = null;
  }
  if (!res.ok) {
    const porque = datosR?.error_description ?? datosR?.error ?? texto.slice(0, 200);
    throw new Fallo(`${que} falló (HTTP ${res.status}): ${porque}`, 1);
  }
  if (!datosR || typeof datosR.access_token !== "string" || datosR.access_token === "") {
    throw new Fallo(`${que} no devolvió un token`, 1);
  }
  registrarSecreto(datosR.access_token);
  if (typeof datosR.refresh_token === "string") registrarSecreto(datosR.refresh_token);
  return datosR;
}

/** Canjea el `code` de la vuelta por un token. */
export function canjearCodigo({ code, vuelta, app }) {
  return formulario(
    "/oauth/v2/accessToken",
    {
      grant_type: "authorization_code",
      code,
      redirect_uri: vuelta,
      client_id: app.client_id,
      client_secret: app.client_secret,
    },
    "El canje del código",
  );
}

const segundosDe = tokens => {
  const n = Number(tokens.expires_in);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/**
 * Guarda la sesión de una cuenta en su archivo (0600) y devuelve lo que se le enseña al usuario. El `refresh_token`
 * de antes se conserva si LinkedIn no manda uno nuevo (en la renovación no siempre lo manda). Si la app pidió
 * `openid profile`, se pregunta quién es el token para dejar el nombre y el `sub` (con los que se publica).
 */
export async function sellar(cuenta, tokens, { previa = null } = {}) {
  const segundos = segundosDe(tokens);
  const expira = segundos ? new Date(Date.now() + segundos * 1000).toISOString() : "";
  const refresh_token = String(tokens.refresh_token ?? previa?.refresh_token ?? "");
  registrarSecreto(refresh_token);
  let nombre = String(previa?.nombre ?? "");
  let sub = String(previa?.sub ?? "");
  if (cuenta === "personal" && (!nombre || !sub)) {
    try {
      const quien = await api.userinfo(tokens.access_token);
      sub = quien.sub || sub;
      nombre = quien.nombre || nombre;
    } catch {
      /* sin `openid profile` no se puede saber; no es un fallo de la sesión */
    }
  }
  const permisos = String(tokens.scope ?? previa?.permisos ?? SCOPES[cuenta].join(" "));
  const ruta = escribirJsonPrivado(archivoToken(cuenta), {
    version: 1,
    cuenta,
    token: tokens.access_token,
    refresh_token,
    expira,
    permisos,
    nombre,
    sub,
    obtenido: new Date().toISOString(),
  });
  return {
    cuenta,
    ruta,
    nombre,
    expira,
    dias: expira ? Math.max(0, Math.round((Date.parse(expira) - Date.now()) / 86_400_000)) : null,
    permisos,
    renovacion: refresh_token !== "",
  };
}

/**
 * Renueva la sesión con el `refresh_token` y reescribe el archivo de esa cuenta. Devuelve lo mismo que `sellar`.
 * Si no hay con qué (faltan las credenciales de la app), lo dice y pide volver a entrar.
 */
export async function renovarToken({ cuenta, refresh_token }) {
  if (!refresh_token) throw new Fallo(`no hay con qué renovar la sesión de LinkedIn; vuelve a entrar con \`linkedin login\`.`, 1);
  let app;
  try {
    app = appDeLinkedin();
  } catch (e) {
    throw new Fallo(
      `la sesión de LinkedIn ha caducado y no puedo renovarla: ${e.message.replace(/\.$/, "")}. ` +
        `Puedes volver a entrar con \`linkedin login\`.`,
      1,
    );
  }
  const tokens = await formulario(
    "/oauth/v2/accessToken",
    { grant_type: "refresh_token", refresh_token, client_id: app.client_id, client_secret: app.client_secret },
    "La renovación de la sesión",
  );
  const guardada = leerJsonPrivado(archivoToken(cuenta));
  const previa = {
    refresh_token,
    nombre: String(guardada?.nombre ?? ""),
    sub: String(guardada?.sub ?? ""),
    permisos: String(guardada?.permisos ?? ""),
  };
  const resumen = await sellar(cuenta, { ...tokens, refresh_token: tokens.refresh_token ?? refresh_token }, { previa });
  // `sellar` devuelve el resumen que se le enseña al usuario; aquí además hace falta el token, para usarlo ya.
  return { ...resumen, token: tokens.access_token };
}

/** Abre el enlace en el navegador del sistema, si se puede y tiene sentido (no en una tubería ni en un servidor). */
function abrirNavegador(url) {
  const cmd = process.platform === "darwin" ? "open" : "xdg-open";
  try {
    const hijo = spawn(cmd, [url], { detached: true, stdio: "ignore" });
    hijo.on("error", () => {});
    hijo.unref();
    return true;
  } catch {
    return false;
  }
}

const mismos = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
};

/** Saca el `code` (y el `error`, si lo hay) de la URL que se pega o de lo que llegue a la vuelta. */
export function codigoDeVuelta(pegado) {
  const texto = String(pegado ?? "").trim();
  if (texto === "") throw new Fallo("no has pegado nada: hace falta la URL a la que te llevó LinkedIn", 2);
  const i = texto.indexOf("?");
  const consulta = (i >= 0 ? texto.slice(i + 1) : texto).split("#")[0];
  if (!consulta.includes("=")) {
    // Un `code` pelado también vale (si alguien lo copia a mano de la barra del navegador).
    if (!/^[A-Za-z0-9._~+/=-]{8,}$/.test(texto)) {
      throw new Fallo("eso no parece el código de autorización ni una URL de vuelta de LinkedIn", 2);
    }
    return { code: texto, state: "" };
  }
  const params = new URLSearchParams(consulta);
  const error = params.get("error");
  if (error) {
    const descripcion = params.get("error_description");
    throw new Fallo(`LinkedIn no autorizó la cuenta: ${error}${descripcion ? ` (${descripcion})` : ""}`, 1);
  }
  const code = params.get("code") ?? "";
  if (code === "") throw new Fallo("la respuesta de LinkedIn no trae `code`", 2);
  return { code, state: params.get("state") ?? "" };
}

/** Pregunta por una línea (por stderr, para no mezclarla con la salida). */
function preguntar(pregunta) {
  return new Promise((ok, mal) => {
    const rl = createInterface({ input: process.stdin, output: process.stderr });
    rl.question(pregunta, respuesta => {
      rl.close();
      ok(respuesta.trim());
    });
    rl.on("SIGINT", () => {
      rl.close();
      mal(new Fallo("cancelado", 130));
    });
  });
}

/**
 * El plan A: un servidor en 127.0.0.1 que espera la vuelta de LinkedIn. `alEscuchar` se llama cuando ya está
 * escuchando (para enseñar el enlace y abrir el navegador solo entonces: si no, se puede pinchar antes de tiempo).
 */
function esperarVuelta(url, { vuelta, state, alEscuchar }) {
  const puerto = puertoDe(vuelta);
  const ruta = new URL(vuelta).pathname;
  return new Promise((ok, mal) => {
    let resuelto = false;
    const terminar = (fallo, code) => {
      if (resuelto) return;
      resuelto = true;
      clearTimeout(reloj);
      servidor.close();
      if (fallo) mal(fallo);
      else ok(code);
    };
    const servidor = createServer((req, res) => {
      const pedida = new URL(req.url, "http://127.0.0.1");
      // Cualquier cosa que no sea la vuelta de LinkedIn (un favicon, un `<img src>` de otra página, una visita a mano)
      // se contesta y se sigue esperando: no aborta el login que está en curso. Solo una vuelta con `code` o con un
      // `error` de LinkedIn es una respuesta de verdad.
      const esVuelta = pedida.searchParams.has("code") || pedida.searchParams.has("error");
      if (pedida.pathname !== ruta || resuelto || !esVuelta) {
        res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("No es la vuelta de LinkedIn.");
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(
        "<!doctype html><meta charset=\"utf-8\"><title>Sesión enlazada</title>" +
          "<h1>Ya está</h1><p>Puedes cerrar esta pestaña y volver a la terminal.</p>",
      );
      try {
        const { code, state: devuelto } = codigoDeVuelta(`${pedida.pathname}?${pedida.searchParams.toString()}`);
        if (devuelto === "" || !mismos(devuelto, state)) {
          terminar(new Fallo("la vuelta no trae el `state` que pedí: no se acepta (posible CSRF)", 1));
          return;
        }
        terminar(null, code);
      } catch (e) {
        terminar(e);
      }
    });
    const reloj = setTimeout(() => {
      terminar(
        new Fallo(
          "se acabó el tiempo (10 minutos) esperando la vuelta de LinkedIn. Vuelve a intentarlo, y si tu app no " +
            "admite la vuelta a este ordenador, usa `linkedin login --pegar`.",
          1,
        ),
      );
    }, ESPERA_MS);
    servidor.on("error", e => {
      terminar(
        e.code === "EADDRINUSE"
          ? new Fallo(`el puerto ${puerto} está ocupado; prueba con --puerto N (y registra esa URL en tu app de LinkedIn)`, 2)
          : new Fallo(`no pude esperar la vuelta en el puerto ${puerto} (${e.code ?? e.message})`, 3),
      );
    });
    servidor.listen(puerto, "127.0.0.1", () => {
      alEscuchar();
      if (process.env.LINKEDIN_SIN_NAVEGADOR || !process.stderr.isTTY) {
        process.stderr.write("Abre ese enlace en el navegador cuando puedas; espero la vuelta aquí.\n");
        return;
      }
      if (abrirNavegador(url)) process.stderr.write(`Abriendo el navegador (espero la vuelta en ${vuelta})…\n`);
      else process.stderr.write(`No pude abrir el navegador: abre el enlace a mano (espero la vuelta en ${vuelta})…\n`);
    });
  });
}

/**
 * El login entero: enseña el enlace, recibe el `code` (por la vuelta a este ordenador o pegado), lo canjea y guarda
 * la sesión. Devuelve lo que devuelve `sellar`. `op.pegar` y `op.sin_navegador` son las dos opciones del plan B.
 */
export async function iniciarSesion(cuenta, op = {}) {
  // Las opciones se comprueban antes de leer la configuración: si el comando está mal, el error tiene que hablar del
  // comando y no de la app de LinkedIn que falta.
  if (op.pegar && op.sin_navegador) throw new Fallo("--pegar ya no abre el navegador: no hace falta --sin-navegador", 2);
  const vuelta = redireccion(op);
  const app = appDeLinkedin();
  const state = randomBytes(24).toString("base64url");
  const url = urlAutorizacion({ app, vuelta, state, cuenta });
  registrarSecreto(app.client_secret);
  const enlace = () =>
    process.stderr.write(
      [
        "Abre este enlace en tu navegador, entra en LinkedIn y pulsa «Permitir»:",
        "",
        url,
        "",
        op.pegar
          ? "Cuando LinkedIn te devuelva a la URL de tu app, pega aquí esa URL entera (o solo el `code`):"
          : `Caduca en 10 minutos. La vuelta llega a ${vuelta}.`,
        "",
      ].join("\n") + "\n",
    );
  if (op.pegar) {
    enlace();
    const recibido = codigoDeVuelta(await preguntar("> "));
    if (recibido.state !== "" && !mismos(recibido.state, state)) {
      throw new Fallo("la vuelta no trae el `state` que pedí: no se acepta (posible CSRF)", 1);
    }
    const tokens = await canjearCodigo({ code: recibido.code, vuelta, app });
    return sellar(cuenta, tokens);
  }
  const code = await esperarVuelta(url, { vuelta, state, alEscuchar: enlace });
  const tokens = await canjearCodigo({ code, vuelta, app });
  return sellar(cuenta, tokens);
}
