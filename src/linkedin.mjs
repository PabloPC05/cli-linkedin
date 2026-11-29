#!/usr/bin/env node
// linkedin: tu LinkedIn como comandos, hablando directamente con la API de LinkedIn (api.linkedin.com).
//
// La sesión vive en este ordenador: `linkedin login` hace el OAuth con la app de LinkedIn del propio usuario (su
// `client_id` y su `client_secret`, en ~/.config/cli-linkedin/config.json) y guarda el token en
// ~/.config/cli-linkedin/token.json (0600), con su `refresh_token` para renovarlo solo. También se puede inyectar el
// token desde fuera, por variable de entorno: `LINKEDIN_CREDENCIAL` (un JSON con la sesión) o `LINKEDIN_TOKEN` (el
// token pelado). Así lo puede usar una terminal que ya sea la dueña de la sesión.
//
// Publicar y borrar van en dos pasos a propósito (vista previa con un código de un solo uso y, después, la acción).
// Uso: linkedin --help. Sin dependencias. Ver README.md.

import { readFileSync, rmSync } from "node:fs";
import { Fallo, analizar, ejecutarCli, esAyuda, enUnaLinea, imprimirJson, leerStdin, resolverOrden } from "./lib/cli.mjs";
import { archivoToken, leerJsonPrivado } from "./lib/config.mjs";
import * as api from "./lib/api.mjs";
import { comprobarImagen, describirImagen, MAXIMO_ALT } from "./lib/imagen.mjs";
import * as estado from "./lib/estado.mjs";
import { credencial, falloDeCredencial, tokenDe, ETIQUETA } from "./lib/credencial.mjs";
import { iniciarSesion } from "./lib/login.mjs";

const VERSION = "1.0.0";
/** El máximo de LinkedIn para el texto de un post. */
const LIMITE_TEXTO = 3000;
/** Roles con los que LinkedIn deja publicar como la página. */
const ROLES_QUE_PUBLICAN = ["ADMINISTRATOR", "CONTENT_ADMINISTRATOR", "DIRECT_SPONSORED_CONTENT_POSTER"];
const NOMBRE_ROL = {
  ADMINISTRATOR: "administrador",
  CONTENT_ADMINISTRATOR: "editor de contenido",
  DIRECT_SPONSORED_CONTENT_POSTER: "contenido patrocinado",
  CURATOR: "curador",
  ANALYST: "analista",
  RECRUITING_POSTER: "reclutador",
};
const URN = /^urn:li:(share|ugcPost):\d+$/;

const AYUDA = `linkedin: tu LinkedIn como comandos (versión ${VERSION}).

Lee (no cambia nada):
  linkedin status [--json]                     si hay sesión, de qué cuenta y cuántos días le quedan
  linkedin list_organizations [--json]         tus páginas de empresa, con su id y tu rol
  linkedin get_organization --organization_id ID [--json]
                                               los datos de una página (nombre, web, sector, seguidores…)
  linkedin post_history [--limit N] [--json]   lo publicado desde esta CLI (1..100, 10 por defecto), con su identificador

La sesión:
  linkedin login [--cuenta personal|organization] [--pegar] [--puerto N] [--sin-navegador]
      Da el enlace, recibe la vuelta, canjea el código y guarda la sesión en ~/.config/cli-linkedin/ (0600),
      renovándola sola con el refresh token. Necesita el client_id y el client_secret de tu app de LinkedIn
      (config.json, o LINKEDIN_CLIENT_ID y LINKEDIN_CLIENT_SECRET). Si la credencial viene de fuera y ya trae el
      enlace de autorización, \`login\` solo lo enseña: la sesión es de quien la entrega, no de este ordenador.
      --pegar lee la URL de vuelta por la entrada estándar (para apps que solo tienen registrada una URL https).
  linkedin logout [--cuenta personal|organization] --si
      Borra la sesión guardada en este ordenador. Después hay que volver a entrar con \`linkedin login\`.

Publica en dos pasos, a propósito (el primero no publica nada):
  linkedin preview_text_post --text T [--visibility PUBLIC|CONNECTIONS] [--image F | --image_base64 B] [--image_alt_text A]
  linkedin preview_organization_post --organization_id ID --text T [--image F | --image_base64 B] [--image_alt_text A]
      Deja el post preparado y da un código de un solo uso. Enséñale el texto exacto (y la imagen) y espera a que
      te digan claramente que lo publiquen.
  linkedin publish_text_post --preview_id P --si
      Publica ese post. Solo entonces. Si el texto cambia, hace falta otra vista previa (el código no se puede editar).
  linkedin preview_delete_post --post_urn U
  linkedin delete_post --preview_id P --si
      Borrar, igual: primero la vista previa y luego el borrado. No se puede deshacer.

  --simular enseña lo que haría (y con qué), sin llamar a LinkedIn.
  --si confirma lo que tiene efectos fuera: publicar, borrar y cerrar la sesión. Las vistas previas no lo piden (no
  cambian nada fuera); se acepta igual, por si viene de antes.

Variables: LINKEDIN_CLIENT_ID y LINKEDIN_CLIENT_SECRET (la app de LinkedIn; si no, ~/.config/cli-linkedin/config.json),
LINKEDIN_CREDENCIAL y LINKEDIN_CREDENCIAL_ORG (una sesión ya hecha, en JSON), LINKEDIN_TOKEN y LINKEDIN_TOKEN_ORG (un
token pelado), LINKEDIN_FIRMA (texto que se añade al final de cada post del perfil), LINKEDIN_MAX_POSTS_DIA (10) y
LINKEDIN_VERSION (la versión de la API REST). El token nunca se imprime.
Códigos de salida: 0 bien, 1 error de LinkedIn o de la herramienta, 2 uso, 3 red.
`;

/** El texto se publica tal cual llega por argumento, con la firma opcional (LINKEDIN_FIRMA) al final. */
function conFirma(texto) {
  return texto + (process.env.LINKEDIN_FIRMA ?? "").replace(/\\n/g, "\n");
}

function lineaCaracteres(texto) {
  const quedan = LIMITE_TEXTO - texto.length;
  return quedan >= 0
    ? `Caracteres: ${texto.length}/${LIMITE_TEXTO} (quedan ${quedan})`
    : `Caracteres: ${texto.length}/${LIMITE_TEXTO} (te pasas por ${-quedan})`;
}

function comprobarLargo(texto) {
  if (texto.length > LIMITE_TEXTO) {
    throw new Fallo(`el post tiene ${texto.length} caracteres y el máximo de LinkedIn es ${LIMITE_TEXTO}`, 2);
  }
}

/** El texto de un post: `--text`, o `-`/`--archivo` para leerlo de un archivo (más cómodo que escaparlo). */
function textoDelPost(op) {
  if (op.archivo !== undefined) {
    try {
      return readFileSync(op.archivo, "utf8");
    } catch (e) {
      throw new Fallo(`no pude leer ${op.archivo} (${e.code ?? e.message})`, 2);
    }
  }
  return op.text === "-" ? leerStdin() : (op.text ?? "");
}

/**
 * La imagen de un post, `--image <archivo>` o `--image_base64 <base64>` (excluyentes). `--image_alt_text` vale para
 * las dos, y la imagen pasa las comprobaciones de LinkedIn (JPG/PNG/GIF, 8 MB, 36 Mpx) antes de nada.
 */
function imagenDeOpcion(op) {
  const porArchivo = op.image !== undefined;
  const porBase64 = op.image_base64 !== undefined;
  if (porArchivo && porBase64) throw new Fallo("--image y --image_base64 son la misma imagen: usa solo una", 2);
  if (!porArchivo && !porBase64) return undefined;
  let contenido;
  if (porArchivo) {
    try {
      contenido = readFileSync(op.image);
    } catch (e) {
      throw new Fallo(`no pude leer la imagen ${op.image} (${e.code ?? e.message})`, 2);
    }
  } else {
    const limpio = String(op.image_base64).replace(/^data:[^;]+;base64,/, "").replace(/\s+/g, "");
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(limpio)) throw new Fallo("--image_base64 no es base64 válido", 2);
    contenido = Buffer.from(limpio, "base64");
    if (contenido.length === 0) throw new Fallo("--image_base64 está vacío", 2);
  }
  const info = comprobarImagen(contenido, porArchivo ? op.image : "");
  const altText = String(op.image_alt_text ?? "").trim();
  if (altText.length > MAXIMO_ALT) throw new Fallo(`el texto alternativo pasa de ${MAXIMO_ALT} caracteres`, 2);
  return { contenido, altText, ...info };
}

function visibilidadDe(op) {
  const v = String(op.visibility ?? "PUBLIC").toUpperCase();
  if (!["PUBLIC", "CONNECTIONS"].includes(v)) throw new Fallo("--visibility solo admite PUBLIC o CONNECTIONS", 2);
  return v;
}

function cuentaDe(op) {
  const c = String(op.cuenta ?? "personal");
  if (!["personal", "organization"].includes(c)) throw new Fallo("--cuenta solo admite personal u organization", 2);
  return c;
}

/** Lo que cambia algo fuera pide --si (o --simular), como en el resto de las CLIs. */
function pedirSi(op, que) {
  if (op.si || op.simular) return;
  throw new Fallo(`${que} Si de verdad se quiere, repite el comando con --si.`, 2);
}

/** La cuenta con la que se publica un post de la vista previa: la página, o el perfil. */
const cuentaDePost = (p) => (p.organizacion ? "organization" : "personal");

/** Los días que le quedan a una sesión, como los cuenta `status` (null si no se saben). */
const diasDe = (c) => (c.dias === null || c.dias === undefined ? "(no consta)" : c.dias);

/**
 * La credencial tal cual la ve `--json`: `status` enseña los mismos campos que siempre, y deja fuera el token, el
 * refresco y de dónde salió la sesión (`origen`, `dePerfil`), que son de dentro.
 */
const publica = (c) => ({
  cuenta: c.cuenta,
  sesion: c.sesion,
  expira: c.expira,
  dias: c.dias,
  permisos: c.permisos,
  renovacion: c.renovacion,
  nombre: c.nombre,
  sub: c.sub,
  login: c.login,
  motivo: c.motivo,
  version: c.version,
});

// --- leer ----------------------------------------------------------------------------------------------------------

async function status(pos, op) {
  if (pos.length) throw new Fallo("uso: linkedin status", 2);
  const todo = {};
  const bloques = [];
  for (const cuenta of ["personal", "organization"]) {
    let c;
    try {
      c = credencial(cuenta);
    } catch (e) {
      c = { cuenta, sesion: false, motivo: e.message };
    }
    // El token no sale ni en --json.
    todo[cuenta] = publica(c);
    if (!c.sesion) {
      const como = cuenta === "organization" ? "linkedin login --cuenta organization" : "linkedin login";
      const porque = c.motivo ? ` (${enUnaLinea(c.motivo, 200)})` : "";
      bloques.push(`${ETIQUETA[cuenta]}: sin sesión${porque}. Usa ${como} para conectarla.`);
      continue;
    }
    const caducada = c.expira !== "" && c.expira !== undefined && Date.now() >= Date.parse(c.expira);
    bloques.push(
      [
        `${ETIQUETA[cuenta]}:`,
        `Estado: ${caducada ? "CADUCADA" : "activa"}`,
        ...(cuenta === "personal" ? [`Cuenta: ${c.nombre || "(sin nombre)"}`] : []),
        `Días restantes: ${diasDe(c)}`,
        `Permisos: ${c.permisos || "(no consta)"}`,
        `Renovación automática: ${c.renovacion ? "disponible" : "no (hay que volver a iniciar sesión al caducar)"}`,
      ].join("\n"),
    );
  }
  if (op.json) return imprimirJson(todo);
  process.stdout.write(`${bloques.join("\n\n")}\n`);
  return 0;
}

async function login(pos, op) {
  if (pos.length) {
    throw new Fallo("uso: linkedin login [--cuenta personal|organization] [--pegar] [--puerto N] [--sin-navegador]", 2);
  }
  const cuenta = cuentaDe(op);
  // Si quien entrega la credencial ya sabe el enlace, la sesión no es de este ordenador: se enseña y ya está.
  const actual = credencial(cuenta, { silencio: true });
  if (actual?.login) {
    if (op.json) return imprimirJson({ cuenta, enlace: actual.login });
    process.stdout.write(
      [
        "Abre este enlace, entra en LinkedIn y pulsa «Permitir»:",
        "",
        actual.login,
        "",
        `Caduca en 10 minutos. Al terminar verás una página de confirmación; después, \`linkedin status\` lo comprueba.${
          actual.sesion ? " Ya había sesión: autorizar otra cuenta la sustituye." : ""
        }`,
      ].join("\n") + "\n",
    );
    return 0;
  }
  // Si no hay credencial y quien la entrega dejó un motivo (o la variable está puesta y vacía), se dice eso: aquí no
  // hay app de LinkedIn que valga, la sesión es de quien la da. Si hay credencial pero sin enlace, se sigue: quizá
  // este ordenador tenga su propia app.
  if (!actual) {
    const sinFuente = falloDeCredencial(cuenta);
    if (sinFuente) throw sinFuente;
  }

  const sesion = await iniciarSesion(cuenta, op);
  if (op.json) {
    return imprimirJson({
      cuenta: sesion.cuenta,
      nombre: sesion.nombre,
      expira: sesion.expira,
      dias: sesion.dias,
      permisos: sesion.permisos,
      renovacion: sesion.renovacion,
      ruta: sesion.ruta,
    });
  }
  const hasta = sesion.expira ? `Vale hasta ${sesion.expira.slice(0, 10)} (~${sesion.dias} días).` : "LinkedIn no dijo cuándo caduca.";
  process.stdout.write(
    [
      `Sesión de LinkedIn guardada en ${sesion.ruta} (0600). Cuenta: ${sesion.nombre || "(sin nombre)"}. ${hasta}`,
      ...(sesion.renovacion ? [] : ["Sin renovación automática: cuando caduque, repite `linkedin login`."]),
    ].join("\n") + "\n",
  );
  return 0;
}

async function logout(pos, op) {
  if (pos.length) throw new Fallo("uso: linkedin logout [--cuenta personal|organization] --si", 2);
  const cuenta = cuentaDe(op);
  const ruta = archivoToken(cuenta);
  const guardada = leerJsonPrivado(ruta);
  if (!guardada) {
    const actual = credencial(cuenta, { silencio: true });
    if (actual) {
      const de = actual.origen === "credencial" ? "LINKEDIN_CREDENCIAL" : "LINKEDIN_TOKEN";
      throw new Fallo(
        `la sesión de LinkedIn${cuenta === "organization" ? " para páginas de empresa" : ""} no está guardada en este ` +
          `ordenador (viene de ${de}): aquí no hay nada que borrar. Quítala donde esté puesta.`,
        1,
      );
    }
    throw new Fallo(`no hay ninguna sesión de LinkedIn guardada en ${ruta}: no hay nada que cerrar.`, 1);
  }
  pedirSi(op, "Esto BORRA la sesión guardada en este ordenador.");
  if (op.simular) return imprimirJson({ simulado: true, accion: "logout", cuenta, ruta });
  rmSync(ruta, { force: true });
  if (op.json) return imprimirJson({ cerrada: true, cuenta, ruta });
  process.stdout.write(`Sesión de LinkedIn cerrada (${ruta}). Para volver a entrar: \`linkedin login\`.\n`);
  return 0;
}

async function listOrganizations(pos, op) {
  if (pos.length) throw new Fallo("uso: linkedin list_organizations", 2);
  const cred = credencial("organization");
  const token = await tokenDe("organization", cred);
  const roles = await api.rolesDePagina(token, cred);
  const paginas = [];
  for (const r of roles) {
    const nombre = await api
      .pagina(token, r.id, cred)
      .then((o) => o.nombre)
      .catch(() => "(sin acceso a sus datos)");
    paginas.push({ id: r.id, rol: r.role, nombre });
  }
  if (op.json) return imprimirJson(paginas);
  if (!paginas.length) {
    process.stdout.write("No tienes ningún rol aprobado en páginas de empresa.\n");
    return 0;
  }
  for (const p of paginas) process.stdout.write(`${p.nombre} — id ${p.id} — ${NOMBRE_ROL[p.rol] ?? p.rol}\n`);
  return 0;
}

async function getOrganization(pos, op) {
  const id = String(op.organization_id ?? pos[0] ?? "");
  if (!/^\d+$/.test(id)) throw new Fallo("uso: linkedin get_organization --organization_id ID (el id es numérico)", 2);
  const cred = credencial("organization");
  const token = await tokenDe("organization", cred);
  const o = await api.pagina(token, id, cred);
  if (op.json) return imprimirJson(o);
  process.stdout.write(
    [
      `Nombre: ${o.nombre}`,
      `URL: ${o.vanityName ? `https://www.linkedin.com/company/${o.vanityName}` : "(sin URL)"}`,
      `Web: ${o.web || "(sin web)"}`,
      `Tipo: ${o.tipo || "(sin tipo)"}`,
      `Tamaño: ${o.tamano || "(sin tamaño)"}`,
      `Fundada: ${o.fundada || "(sin fecha)"}`,
      `Sectores: ${o.sectores.join(", ") || "(ninguno)"}`,
      `Especialidades: ${o.especialidades.join(", ") || "(ninguna)"}`,
      `Seguidores: ${o.seguidores ?? "(no disponible)"}`,
      "Descripción:",
      o.descripcion || "(sin descripción)",
    ].join("\n") + "\n",
  );
  return 0;
}

async function postHistory(pos, op) {
  if (pos.length) throw new Fallo("uso: linkedin post_history [--limit N]", 2);
  // Entre 1 y 100, 10 por defecto (con 0, `slice(-0)` daría TODO el historial).
  const limite = Math.min(100, Math.max(1, op.limit ?? 10));
  const entradas = estado.historial().slice(-limite);
  if (op.json) return imprimirJson(entradas);
  if (!entradas.length) {
    process.stdout.write("Todavía no hay posts publicados desde esta CLI.\n");
    return 0;
  }
  process.stdout.write(
    entradas
      .map((e) => {
        const quien = e.organizacion ? ` · página ${e.organizacion.nombre}` : "";
        const cuando = String(e.at ?? "").slice(0, 16).replace("T", " ");
        return `[${cuando}] ${e.visibilidad}${quien}\n${e.urn}\n${e.texto ?? ""}`;
      })
      .join("\n\n") + "\n",
  );
  return 0;
}

// --- publicar, en dos pasos ------------------------------------------------------------------------------------------

function mensajeVistaPrevia(pendiente, codigo, cabecera) {
  return [
    "VISTA PREVIA — todavía NO está publicado.",
    ...cabecera,
    pendiente.imagen ? describirImagen(pendiente.imagen, pendiente.imagen.altText) : "Sin imagen.",
    "---",
    pendiente.texto,
    "---",
    lineaCaracteres(pendiente.texto),
    "",
    `Código de publicación: ${codigo} (válido 10 minutos, un solo uso)`,
    "Para publicar, llama a `linkedin publish_text_post` con este código. El texto y la imagen no se pueden cambiar: si hay cambios, genera otra vista previa.",
  ].join("\n");
}

async function previewTextPost(pos, op) {
  if (pos.length) throw new Fallo("uso: linkedin preview_text_post --text T [--image F]", 2);
  const crudo = textoDelPost(op);
  if (!crudo.trim()) throw new Fallo("el texto del post está vacío", 2);
  const texto = conFirma(crudo.trim());
  comprobarLargo(texto);
  const imagen = imagenDeOpcion(op);
  const visibilidad = visibilidadDe(op);
  const cred = credencial("personal");
  await tokenDe("personal", cred); // falla ya en la vista previa si no hay sesión
  const pendiente = { tipo: "post", texto, visibilidad, ...(imagen ? { imagen } : {}) };
  if (op.simular) {
    return imprimirJson({ simulado: true, accion: "preview_text_post", visibilidad, caracteres: texto.length, imagen: Boolean(imagen) });
  }
  const codigo = estado.guardarPendiente(pendiente);
  const cabecera = [
    "Enséñale el texto exacto (y la imagen, si la hay) y espera a que te digan claramente que lo publiquen.",
    "",
    `Visibilidad: ${visibilidad === "PUBLIC" ? "pública" : "solo contactos"}`,
  ];
  if (op.json) {
    return imprimirJson({
      codigo,
      visibilidad,
      texto,
      imagen: imagen ? { altText: imagen.altText, tipo: imagen.tipo, bytes: imagen.bytes, ancho: imagen.ancho, alto: imagen.alto } : null,
    });
  }
  process.stdout.write(`${mensajeVistaPrevia({ texto, imagen }, codigo, cabecera)}\n`);
  return 0;
}

async function previewOrganizationPost(pos, op) {
  const id = String(op.organization_id ?? "");
  if (!/^\d+$/.test(id)) {
    throw new Fallo("el id de la página debe ser numérico (míralo con `linkedin list_organizations`)", 2);
  }
  const texto = textoDelPost(op).trim();
  if (!texto) throw new Fallo("el texto del post está vacío", 2);
  comprobarLargo(texto);
  const imagen = imagenDeOpcion(op);
  const cred = credencial("organization");
  const token = await tokenDe("organization", cred);
  const roles = await api.rolesDePagina(token, cred);
  if (!roles.some((r) => r.id === id && ROLES_QUE_PUBLICAN.includes(r.role))) {
    throw new Fallo("no tienes un rol en esa página que permita publicar (administrador o editor de contenido)", 1);
  }
  const nombre = (await api.pagina(token, id, cred)).nombre || id;
  if (op.simular) {
    return imprimirJson({ simulado: true, accion: "preview_organization_post", organizacion: { id, nombre }, caracteres: texto.length });
  }
  const pendiente = { tipo: "post", texto, visibilidad: "PUBLIC", organizacion: { id, nombre }, ...(imagen ? { imagen } : {}) };
  const codigo = estado.guardarPendiente(pendiente);
  const cabecera = [
    "Enséñale el texto exacto, la imagen si la hay y la página, y espera a que te digan claramente que lo publiquen.",
    "",
    `Se publicará COMO LA PÁGINA: ${nombre} (urn:li:organization:${id}), visible para todos.`,
  ];
  if (op.json) {
    return imprimirJson({
      codigo,
      organizacion: { id, nombre },
      texto,
      imagen: imagen ? { altText: imagen.altText, tipo: imagen.tipo, bytes: imagen.bytes, ancho: imagen.ancho, alto: imagen.alto } : null,
    });
  }
  process.stdout.write(`${mensajeVistaPrevia({ texto, imagen }, codigo, cabecera)}\n`);
  return 0;
}

async function publishTextPost(pos, op) {
  if (pos.length) throw new Fallo("uso: linkedin publish_text_post --preview_id P --si", 2);
  pedirSi(op, "Esto PUBLICA en LinkedIn.");
  const codigo = String(op.preview_id ?? "");
  if (op.simular) {
    return imprimirJson({ simulado: true, accion: "publish_text_post", preview_id: codigo });
  }
  const pendiente = estado.tomarPendiente(codigo, "post");
  const cuenta = cuentaDePost(pendiente);
  const cred = credencial(cuenta);
  const token = await tokenDe(cuenta, cred);
  let sub = cred.sub;
  if (sub === "" && cuenta === "personal") {
    // Con un token que llega de fuera puede faltar el identificador del miembro: se pregunta a userinfo.
    sub = await api
      .userinfo(token, cred)
      .then((quien) => quien.sub)
      .catch(() => "");
    if (sub === "") {
      throw new Fallo(
        "no sé con qué miembro publicar: el token no trae el identificador y /v2/userinfo no lo dio (hace falta el " +
          "permiso `openid`). Vuelve a entrar con `linkedin login`.",
        1,
      );
    }
  }
  const limite = estado.limiteAlDia();
  const n = estado.sumarHoy();
  if (n > limite) throw new Fallo(`límite de seguridad alcanzado: ${limite} posts al día`, 1);

  // Los posts del perfil de solo texto siguen por ugcPosts; las páginas y los posts con imagen van por la API REST.
  const porRest = Boolean(pendiente.organizacion || pendiente.imagen);
  let urn;
  if (porRest) {
    const autor = pendiente.organizacion ? `urn:li:organization:${pendiente.organizacion.id}` : `urn:li:person:${sub}`;
    const imagen = pendiente.imagen
      ? { urn: await api.subirImagen(token, autor, estado.imagenDe(pendiente), cred), altText: pendiente.imagen.altText }
      : undefined;
    urn = await api.publicarRest(token, autor, pendiente.texto, pendiente.visibilidad, cred, imagen);
  } else {
    urn = await api.publicarTexto(token, sub, pendiente.texto, pendiente.visibilidad);
  }
  estado.registrar({
    urn,
    texto: pendiente.texto.slice(0, 200),
    visibilidad: pendiente.visibilidad,
    at: new Date().toISOString(),
    ...(pendiente.organizacion ? { organizacion: pendiente.organizacion } : {}),
    ...(porRest ? { rest: true } : {}),
    ...(pendiente.imagen ? { imagen: true } : {}),
  });
  const donde = pendiente.organizacion ? ` como la página ${pendiente.organizacion.nombre}` : "";
  const conImagen = pendiente.imagen ? " con imagen" : "";
  if (op.json) return imprimirJson({ publicado: true, urn, donde: pendiente.organizacion?.nombre ?? null, imagen: Boolean(pendiente.imagen) });
  process.stdout.write(`Publicado en LinkedIn${donde}${conImagen}. Identificador: ${urn || "(LinkedIn no lo devolvió)"}\n`);
  return 0;
}

// --- borrar, en dos pasos ---------------------------------------------------------------------------------------------

async function previewDeletePost(pos, op) {
  if (pos.length) throw new Fallo("uso: linkedin preview_delete_post --post_urn U --si", 2);
  const urn = String(op.post_urn ?? "");
  if (!URN.test(urn)) throw new Fallo("identificador no válido: tiene que ser como urn:li:share:123", 2);
  const entrada = estado.historial().find((e) => e.urn === urn);
  if (!entrada) {
    throw new Fallo("solo puedo borrar posts publicados desde esta CLI (míralos con `linkedin post_history`)", 1);
  }
  await tokenDe(cuentaDePost(entrada));
  if (op.simular) return imprimirJson({ simulado: true, accion: "preview_delete_post", urn });
  const codigo = estado.guardarPendiente({ tipo: "borrado", urn });
  if (op.json) return imprimirJson({ codigo, urn });
  const de = entrada.organizacion ? `, de la página ${entrada.organizacion.nombre}` : "";
  process.stdout.write(
    [
      "BORRADO PENDIENTE — todavía NO se ha borrado nada.",
      "Enséñale el post y espera a que te confirmen claramente que lo borren.",
      "",
      `Post (${String(entrada.at ?? "").slice(0, 16).replace("T", " ")}${de}):`,
      "---",
      entrada.texto ?? "",
      "---",
      `Código de borrado: ${codigo} (válido 10 minutos, un solo uso)`,
      "Para borrar, llama a `linkedin delete_post` con este código. No se puede deshacer.",
    ].join("\n") + "\n",
  );
  return 0;
}

async function deletePost(pos, op) {
  if (pos.length) throw new Fallo("uso: linkedin delete_post --preview_id P --si", 2);
  pedirSi(op, "Esto BORRA un post de LinkedIn y no se puede deshacer.");
  const codigo = String(op.preview_id ?? "");
  if (op.simular) return imprimirJson({ simulado: true, accion: "delete_post", preview_id: codigo });
  const pendiente = estado.tomarPendiente(codigo, "borrado");
  const entrada = estado.historial().find((e) => e.urn === pendiente.urn);
  const cred = credencial(cuentaDePost(entrada ?? {}));
  const token = await tokenDe(cred.cuenta, cred);
  if (entrada?.rest || entrada?.organizacion) await api.borrarRest(token, pendiente.urn, cred);
  else await api.borrarTexto(token, pendiente.urn);
  estado.olvidar(pendiente.urn);
  if (op.json) return imprimirJson({ borrado: true, urn: pendiente.urn });
  process.stdout.write(`Post borrado: ${pendiente.urn}\n`);
  return 0;
}

// --- el despachador --------------------------------------------------------------------------------------------------

const OPCIONES = {
  status: { json: "bool" },
  login: { cuenta: "valor", pegar: "bool", puerto: "entero", sin_navegador: "bool", json: "bool", si: "bool" },
  logout: { cuenta: "valor", json: "bool", si: "bool", simular: "bool" },
  list_organizations: { json: "bool" },
  get_organization: { organization_id: "valor", json: "bool" },
  post_history: { limit: "entero", json: "bool" },
  preview_text_post: {
    text: "valor", archivo: "valor", visibility: "valor", image: "valor", image_base64: "valor", image_alt_text: "valor", json: "bool", si: "bool", simular: "bool",
  },
  preview_organization_post: {
    organization_id: "valor", text: "valor", archivo: "valor", image: "valor", image_base64: "valor", image_alt_text: "valor", json: "bool", si: "bool", simular: "bool",
  },
  publish_text_post: { preview_id: "valor", json: "bool", si: "bool", simular: "bool" },
  preview_delete_post: { post_urn: "valor", json: "bool", si: "bool", simular: "bool" },
  delete_post: { preview_id: "valor", json: "bool", si: "bool", simular: "bool" },
};

/** Alias en español, además de los de `cli.mjs`: los nombres de las acciones son los del resto de las CLIs. */
const ALIAS = {
  estado: ["status"],
  paginas: ["list_organizations"],
  historial: ["post_history"],
  entrar: ["login"],
  salir: ["logout"],
  publicar: ["publish_text_post"],
};

const COMANDOS = {
  status,
  login,
  logout,
  list_organizations: listOrganizations,
  get_organization: getOrganization,
  post_history: postHistory,
  preview_text_post: previewTextPost,
  preview_organization_post: previewOrganizationPost,
  publish_text_post: publishTextPost,
  preview_delete_post: previewDeletePost,
  delete_post: deletePost,
};

async function principal(argv) {
  const [dado, ...resto] = argv;
  if (dado === undefined || esAyuda(dado)) {
    process.stdout.write(AYUDA);
    return 0;
  }
  if (dado === "--version") {
    process.stdout.write(`${VERSION}\n`);
    return 0;
  }
  const orden = resolverOrden("linkedin", dado, OPCIONES, ALIAS);
  if (resto.includes("--help") || resto.includes("-h")) {
    process.stdout.write(AYUDA);
    return 0;
  }
  const { pos, op } = analizar(resto, OPCIONES[orden], "Mira `linkedin --help`.");
  return COMANDOS[orden](pos, op);
}

await ejecutarCli("linkedin", principal);
