// El cliente de la API de LinkedIn: los mismos endpoints, cabeceras y cuerpos que usaba el servicio del que salió
// esta CLI, sin dependencias y con el fetch de Node.
//
//   * api.linkedin.com/v2    → ugcPosts (el post de solo texto del perfil) y userinfo (quién es el token)
//   * api.linkedin.com/rest  → posts (páginas de empresa y posts con imagen), organizaciones, seguidores e imágenes
//
// Dos salvaguardas: el token solo viaja a los hosts de la lista blanca (`comprobarDestino`) y ninguna petición sigue
// una redirección (`redirect: "error"`), para que no acabe en un sitio que nadie ha permitido. Sin dependencias.

import { Fallo } from "./cli.mjs";

/** La API real. `LINKEDIN_API_BASE` solo admite 127.0.0.1 (el simulador de las pruebas). */
export const BASE_REAL = "https://api.linkedin.com";
/** Los hosts a los que sí puede ir el `Authorization: Bearer`. */
const HOSTS_DE_CONFIANZA = new Set(["api.linkedin.com", "www.linkedin.com", "media.licdn.com", "dms.licdn.com"]);
const TIEMPO_MS = 20_000;
/** Versión de la API REST (YYYYMM); LinkedIn retira cada versión al año. */
export const VERSION_POR_DEFECTO = "202609";

export function base() {
  const b = process.env.LINKEDIN_API_BASE;
  if (!b) return BASE_REAL;
  let u;
  try {
    u = new URL(b);
  } catch {
    throw new Fallo("LINKEDIN_API_BASE no es una URL", 2);
  }
  if (u.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(u.hostname)) {
    throw new Fallo("LINKEDIN_API_BASE solo admite http://127.0.0.1[:puerto] (es para pruebas)", 2);
  }
  return `${u.origin}${u.pathname.replace(/\/+$/, "")}`;
}

/**
 * El origen exacto del simulador de las pruebas, que es el único sitio fuera de LinkedIn al que se deja ir el token.
 * Solo existe si `LINKEDIN_API_BASE` está puesta (y `base()` ya exige que sea http en 127.0.0.1).
 */
const origenDePruebas = () => {
  if (!process.env.LINKEDIN_API_BASE) return "";
  try {
    return new URL(base()).origin;
  } catch {
    return "";
  }
};

/**
 * Comprueba que una URL es un destino al que se puede llevar el token: **el esquema primero** (https, o el simulador
 * tal cual esté configurado) y luego el host, de la lista de LinkedIn. Cualquier otra cosa es un fallo, no una sorpresa.
 */
export function comprobarDestino(url, que = "La petición") {
  let u;
  try {
    u = new URL(url);
  } catch {
    throw new Fallo(`${que}: la URL de destino no vale`, 2);
  }
  const pruebas = origenDePruebas();
  if (pruebas !== "" && u.origin === pruebas) return u;
  if (u.protocol === "https:" && HOSTS_DE_CONFIANZA.has(u.host)) return u;
  throw new Fallo(
    `${que}: no llevo el token a ${u.origin} (no está en la lista de hosts de LinkedIn que esta CLI permite, por https). ` +
      `Si LinkedIn ha cambiado de sitio la subida de imágenes, hay que añadirlo en src/lib/api.mjs.`,
    1,
  );
}

export function version(cred) {
  const v = process.env.LINKEDIN_VERSION ?? cred?.version ?? VERSION_POR_DEFECTO;
  return /^\d{6}$/.test(v) ? v : VERSION_POR_DEFECTO;
}

/** Escapa lo que la API REST de LinkedIn interpreta como formato «little» (el texto de los posts va así). */
export function escaparTexto(texto) {
  return String(texto).replace(/[\\|{}@[\]()<>#*_~]/g, (c) => `\\${c}`);
}

async function errorDe(res, que) {
  const cuerpo = await res.text().catch(() => "");
  // El cuerpo de error de LinkedIn no incluye credenciales; se recorta igualmente por si acaso.
  return new Fallo(`${que} falló (HTTP ${res.status}): ${cuerpo.slice(0, 300)}`, 1);
}

async function pedir(url, { metodo = "GET", token, cuerpo, cabeceras = {}, que = "La petición" }, esTexto = false) {
  const destino = comprobarDestino(url, que);
  let res;
  try {
    res = await fetch(destino, {
      method: metodo,
      headers: {
        Authorization: `Bearer ${token}`,
        "X-Restli-Protocol-Version": "2.0.0",
        ...(cuerpo !== undefined ? { "Content-Type": "application/json" } : {}),
        ...cabeceras,
      },
      ...(cuerpo !== undefined ? { body: typeof cuerpo === "string" ? cuerpo : JSON.stringify(cuerpo) } : {}),
      redirect: "error",
      signal: AbortSignal.timeout(TIEMPO_MS),
    });
  } catch (e) {
    const causa = e?.name === "TimeoutError" ? "no respondió a tiempo" : (e?.cause?.code ?? e?.message ?? "error de red");
    throw new Fallo(`${que}: no se pudo llegar a ${destino.host} (${causa})`, 3);
  }
  if (!res.ok) throw await errorDe(res, que);
  if (esTexto) return await res.text();
  const tipo = res.headers.get("content-type") ?? "";
  return tipo.includes("json") ? await res.json() : await res.text();
}

const rest = (cred, token, extra = {}) => ({ "LinkedIn-Version": version(cred), ...extra });

/** Quién es el token: el `sub` del miembro (para urn:li:person:) y su nombre, si la app pidió `openid profile`. */
export async function userinfo(token, cred) {
  const datos = await pedir(`${base()}/v2/userinfo`, { token, cabeceras: rest(cred), que: "La consulta de tu cuenta" });
  return { sub: String(datos?.sub ?? ""), nombre: String(datos?.name ?? "") };
}

/** Páginas en las que el usuario tiene un rol aprobado (administrador, editor de contenido…). */
export async function rolesDePagina(token, cred) {
  const datos = await pedir(`${base()}/rest/organizationAcls?q=roleAssignee&state=APPROVED&count=100`, {
    token,
    cabeceras: rest(cred),
    que: "La consulta de tus páginas",
  });
  const roles = [];
  for (const e of datos?.elements ?? []) {
    const id = /^urn:li:organization:(\d+)$/.exec(String(e?.organization ?? e?.organizationTarget ?? ""))?.[1];
    if (id && e?.role) roles.push({ id, role: String(e.role) });
  }
  return roles;
}

/** Los datos de una página. Los seguidores van aparte y no son obligatorios (si fallan, quedan en null). */
export async function pagina(token, id, cred) {
  const o = await pedir(`${base()}/rest/organizations/${id}`, {
    token,
    cabeceras: rest(cred),
    que: "La consulta de la página",
  });
  const f = o?.foundedOn;
  return {
    id: String(id),
    nombre: String(o?.localizedName ?? ""),
    vanityName: String(o?.vanityName ?? ""),
    descripcion: String(o?.localizedDescription ?? ""),
    web: String(o?.localizedWebsite ?? ""),
    sectores: Array.isArray(o?.industries) ? o.industries.map(String) : [],
    especialidades: Array.isArray(o?.localizedSpecialties) ? o.localizedSpecialties.map(String) : [],
    tamano: String(o?.staffCountRange ?? ""),
    tipo: String(o?.organizationType ?? ""),
    fundada: f?.year ? [f.year, f.month, f.day].filter(Boolean).join("-") : "",
    seguidores: await seguidores(token, id, cred).catch(() => null),
  };
}

export async function seguidores(token, id, cred) {
  const urn = encodeURIComponent(`urn:li:organization:${id}`);
  const datos = await pedir(`${base()}/rest/networkSizes/${urn}?edgeType=COMPANY_FOLLOWED_BY_MEMBER`, {
    token,
    cabeceras: rest(cred),
    que: "La consulta de seguidores",
  });
  return Number.isFinite(Number(datos?.firstDegreeSize)) ? Number(datos.firstDegreeSize) : 0;
}

/** El post de solo texto del perfil, por la API v2 de siempre (la que no escapa el texto). */
export async function publicarTexto(token, sub, texto, visibilidad) {
  const cuerpo = {
    author: `urn:li:person:${sub}`,
    lifecycleState: "PUBLISHED",
    specificContent: {
      "com.linkedin.ugc.ShareContent": { shareCommentary: { text: texto }, shareMediaCategory: "NONE" },
    },
    visibility: { "com.linkedin.ugc.MemberNetworkVisibility": visibilidad },
  };
  const destino = comprobarDestino(`${base()}/v2/ugcPosts`, "La publicación");
  let res;
  try {
    res = await fetch(destino, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "X-Restli-Protocol-Version": "2.0.0", "Content-Type": "application/json" },
      body: JSON.stringify(cuerpo),
      redirect: "error",
      signal: AbortSignal.timeout(TIEMPO_MS),
    });
  } catch (e) {
    throw new Fallo(`La publicación: no se pudo llegar a ${destino.host} (${e?.cause?.code ?? e?.message ?? "error de red"})`, 3);
  }
  if (!res.ok) throw await errorDe(res, "La publicación");
  return res.headers.get("x-restli-id") ?? "";
}

export async function borrarTexto(token, urn) {
  const destino = comprobarDestino(`${base()}/v2/ugcPosts/${encodeURIComponent(urn)}`, "El borrado");
  const res = await fetch(destino, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${token}`, "X-Restli-Protocol-Version": "2.0.0" },
    redirect: "error",
    signal: AbortSignal.timeout(TIEMPO_MS),
  });
  if (!res.ok) throw await errorDe(res, "El borrado");
}

/**
 * Sube una imagen con la Images API y devuelve su URN. El dueño es el autor del post
 * (urn:li:person:… o urn:li:organization:…). LinkedIn la procesa después por su cuenta.
 */
export async function subirImagen(token, dueno, datos, cred) {
  const preparada = await pedir(`${base()}/rest/images?action=initializeUpload`, {
    metodo: "POST",
    token,
    cabeceras: rest(cred),
    cuerpo: { initializeUploadRequest: { owner: dueno } },
    que: "La preparación de la subida de la imagen",
  });
  const valor = preparada?.value;
  if (!valor?.uploadUrl || !valor.image) throw new Fallo("LinkedIn no devolvió dónde subir la imagen", 1);
  const destino = comprobarDestino(valor.uploadUrl, "La subida de la imagen");
  let res;
  try {
    res = await fetch(destino, {
      method: "PUT",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/octet-stream" },
      body: new Uint8Array(datos),
      redirect: "error",
      signal: AbortSignal.timeout(TIEMPO_MS),
    });
  } catch (e) {
    throw new Fallo(
      `La subida de la imagen: no se pudo llegar a ${destino.host} (${e?.cause?.code ?? e?.message ?? "error de red"})`,
      3,
    );
  }
  if (!res.ok) throw await errorDe(res, "La subida de la imagen");
  return String(valor.image);
}

/** Post con la API REST: lo usan las páginas de empresa y los posts con imagen. */
export async function publicarRest(token, autor, texto, visibilidad, cred, imagen) {
  const cuerpo = {
    author: autor,
    commentary: escaparTexto(texto),
    visibility: visibilidad,
    distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] },
    ...(imagen ? { content: { media: { id: imagen.urn, ...(imagen.altText ? { altText: imagen.altText } : {}) } } } : {}),
    lifecycleState: "PUBLISHED",
    isReshareDisabledByAuthor: false,
  };
  const destino = comprobarDestino(`${base()}/rest/posts`, "La publicación");
  let res;
  try {
    res = await fetch(destino, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "X-Restli-Protocol-Version": "2.0.0",
        "Content-Type": "application/json",
        "LinkedIn-Version": version(cred),
      },
      body: JSON.stringify(cuerpo),
      redirect: "error",
      signal: AbortSignal.timeout(TIEMPO_MS),
    });
  } catch (e) {
    throw new Fallo(`La publicación: no se pudo llegar a ${destino.host} (${e?.cause?.code ?? e?.message ?? "error de red"})`, 3);
  }
  if (!res.ok) throw await errorDe(res, "La publicación");
  return res.headers.get("x-restli-id") ?? "";
}

export async function borrarRest(token, urn, cred) {
  const destino = comprobarDestino(`${base()}/rest/posts/${encodeURIComponent(urn)}`, "El borrado");
  const res = await fetch(destino, {
    method: "DELETE",
    headers: {
      Authorization: `Bearer ${token}`,
      "X-Restli-Protocol-Version": "2.0.0",
      "LinkedIn-Version": version(cred),
      "X-RestLi-Method": "DELETE",
    },
    redirect: "error",
    signal: AbortSignal.timeout(TIEMPO_MS),
  });
  if (!res.ok) throw await errorDe(res, "El borrado");
}
