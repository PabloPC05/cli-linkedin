// Pruebas de la CLI `linkedin` contra un LinkedIn de juguete (simulador.mjs), SIN tocar la API real:
//   node --test test/linkedin.test.mjs
//
// Lo que se comprueba: la salida de las lecturas, el flujo de dos pasos (vista previa y publicación, con y sin imagen,
// del perfil y de una página), el borrado, --json, --simular, el --si obligatorio, el estado local, las fuentes de la
// credencial y los errores. Sin dependencias.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, chmodSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { crearSimulador } from "./simulador.mjs";

const correr = promisify(execFile);
const AQUI = dirname(fileURLToPath(import.meta.url));
const CLI = resolve(AQUI, "../src/linkedin.mjs");
/** Un PNG de 1×1 píxel, válido y pequeño. */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==",
  "base64",
);

let sim;

const blob = (extra = {}) => ({
  cuenta: "personal",
  sesion: true,
  token: "fake-personal",
  expira: new Date(Date.now() + 59 * 86_400_000).toISOString(),
  dias: 59,
  permisos: "openid profile w_member_social",
  renovacion: true,
  nombre: "Cuenta de prueba",
  sub: "abc123",
  login: "https://www.linkedin.com/oauth/v2/authorization?client_id=x&state=abc",
  version: "202609",
  ...extra,
});

const blobOrg = (extra = {}) =>
  blob({
    cuenta: "organization",
    token: "fake-org",
    permisos: "w_organization_social r_organization_social rw_organization_admin",
    nombre: "",
    sub: "",
    ...extra,
  });

/** Un entorno limpio para un comando: la credencial que daría una terminal, el simulador y su propio estado. */
function entorno(cambios = {}) {
  const est = cambios.LINKEDIN_ESTADO ?? mkdtempSync(join(tmpdir(), "linkedin-estado-"));
  const config = cambios.LINKEDIN_CONFIG_DIR ?? mkdtempSync(join(tmpdir(), "linkedin-config-"));
  const env = {
    ...process.env,
    LINKEDIN_API_BASE: sim.url,
    LINKEDIN_OAUTH_BASE: sim.url,
    LINKEDIN_ESTADO: est,
    LINKEDIN_CONFIG_DIR: config,
    LINKEDIN_CREDENCIAL: JSON.stringify(blob()),
    LINKEDIN_CREDENCIAL_ORG: JSON.stringify(blobOrg()),
  };
  for (const fuera of [
    "LINKEDIN_FIRMA",
    "LINKEDIN_MAX_POSTS_DIA",
    "LINKEDIN_VERSION",
    "LINKEDIN_TOKEN",
    "LINKEDIN_TOKEN_ORG",
    "LINKEDIN_CLIENT_ID",
    "LINKEDIN_CLIENT_SECRET",
    "LINKEDIN_REDIRECCION",
    "LINKEDIN_SIN_NAVEGADOR",
    "LINKEDIN_CREDENCIAL_ERROR",
    "LINKEDIN_CREDENCIAL_ORG_ERROR",
  ]) {
    delete env[fuera];
  }
  const final = { ...env, ...cambios };
  // Un `undefined` en `cambios` quiere decir «esta variable no está en el entorno» (como cuando quien la pone no puede).
  for (const [clave, valor] of Object.entries(cambios)) if (valor === undefined) delete final[clave];
  return { env: final, est, config };
}

async function linkedin(args, cambios = {}) {
  const { env, est, config } = entorno(cambios);
  try {
    const r = await correr(process.execPath, [CLI, ...args], { env, encoding: "utf8" });
    return { codigo: 0, salida: r.stdout, error: r.stderr, estado: est, config };
  } catch (e) {
    return { codigo: e.code ?? 1, salida: e.stdout ?? "", error: e.stderr ?? "", estado: est, config };
  }
}

const archivoTemporal = (nombre, contenido) => {
  const dir = mkdtempSync(join(tmpdir(), "linkedin-datos-"));
  const ruta = join(dir, nombre);
  writeFileSync(ruta, contenido);
  return ruta;
};

before(async () => {
  sim = await crearSimulador({ token: "fake-personal", tokenOrg: "fake-org" });
});

after(async () => {
  await sim.cerrar();
});

// --- leer -------------------------------------------------------------------------------------------------------------

test("status dice la cuenta, los días y los permisos de las dos sesiones", async () => {
  const r = await linkedin(["status"]);
  assert.equal(r.codigo, 0, r.error);
  assert.match(r.salida, /Perfil personal:/);
  assert.match(r.salida, /Estado: activa/);
  assert.match(r.salida, /Cuenta: Cuenta de prueba/);
  assert.match(r.salida, /Días restantes: 59/);
  assert.match(r.salida, /Permisos: openid profile w_member_social/);
  assert.match(r.salida, /Renovación automática: disponible/);
  assert.match(r.salida, /Páginas de empresa:/);
});

test("status sin sesión dice que se use linkedin login", async () => {
  const r = await linkedin(["status"], {
    LINKEDIN_CREDENCIAL: JSON.stringify({ cuenta: "personal", sesion: false, motivo: "La sesión de LinkedIn ha caducado" }),
  });
  assert.equal(r.codigo, 0, r.error);
  assert.match(r.salida, /Perfil personal: sin sesión \(La sesión de LinkedIn ha caducado\)/);
  assert.match(r.salida, /linkedin login/);
});

test("status --json da las dos cuentas, y ni el token ni el refresco", async () => {
  const r = await linkedin(["status", "--json"]);
  assert.equal(r.codigo, 0, r.error);
  const datos = JSON.parse(r.salida);
  assert.equal(datos.personal.sesion, true);
  assert.equal(datos.personal.dias, 59);
  assert.equal(datos.personal.nombre, "Cuenta de prueba");
  assert.equal(datos.organization.sesion, true);
  assert.equal(Object.hasOwn(datos.personal, "token"), false);
  assert.equal(Object.hasOwn(datos.organization, "token"), false);
  assert.equal(Object.hasOwn(datos.personal, "refresh_token"), false);
});

test("status sin credencial dice el motivo que dejó quien la entrega", async () => {
  const r = await linkedin(["status"], {
    LINKEDIN_CREDENCIAL: "",
    LINKEDIN_CREDENCIAL_ERROR: "no se pudo llegar a la fuente",
  });
  assert.equal(r.codigo, 0, r.error);
  assert.match(r.salida, /sin sesión \(sin credencial de LinkedIn: no se pudo llegar a la fuente\)/);
});

test("list_organizations da el nombre, el id y el rol", async () => {
  const r = await linkedin(["list_organizations"]);
  assert.equal(r.codigo, 0, r.error);
  assert.equal(r.salida.trim(), "Empresa de prueba — id 111 — administrador");
  const lista = await linkedin(["list_organizations", "--json"]);
  assert.deepEqual(JSON.parse(lista.salida), [{ id: "111", rol: "ADMINISTRATOR", nombre: "Empresa de prueba" }]);
});

test("get_organization da los datos de la página, también con --json", async () => {
  const r = await linkedin(["get_organization", "--organization_id", "111"]);
  assert.equal(r.codigo, 0, r.error);
  assert.match(r.salida, /Nombre: Empresa de prueba/);
  assert.match(r.salida, /URL: https:\/\/www.linkedin.com\/company\/empresa-de-prueba/);
  assert.match(r.salida, /Seguidores: 42/);
  assert.match(r.salida, /Descripción:\nUna página de juguete\./);
  const j = await linkedin(["get_organization", "--organization-id=111", "--json"]);
  assert.equal(j.codigo, 0, j.error);
  assert.equal(JSON.parse(j.salida).seguidores, 42);
});

test("sin sesión de páginas, list_organizations explica cómo iniciarla", async () => {
  const r = await linkedin(["list_organizations"], {
    LINKEDIN_CREDENCIAL_ORG: JSON.stringify({ cuenta: "organization", sesion: false, motivo: "no hay sesión" }),
  });
  assert.equal(r.codigo, 1);
  assert.match(r.error, /no hay sesión de LinkedIn para páginas de empresa/);
  assert.match(r.error, /linkedin login --cuenta organization/);
});

test("sin ninguna fuente de páginas se usa la del perfil (un token de miembro sirve para las dos)", async () => {
  // El simulador solo acepta «fake-org» en las rutas de páginas, así que con el token del perfil falla: lo que se
  // comprueba es que la CLI llegó a probar con él en vez de decir «sin credencial».
  const r = await linkedin(["list_organizations"], { LINKEDIN_CREDENCIAL_ORG: undefined });
  assert.equal(r.codigo, 1);
  assert.match(r.error, /HTTP 403/);
  assert.doesNotMatch(r.error, /sin credencial de LinkedIn/);
});

test("si la credencial de páginas trae un motivo, se dice ese motivo (no se prueba con la del perfil)", async () => {
  // Es lo que hace la terminal cuando su fuente falla: la variable no se pone (o va vacía) y el motivo va en
  // LINKEDIN_CREDENCIAL_ORG_ERROR. El respaldo no puede comérselo: antes de esta corrección se contestaba «HTTP 403».
  const conMotivo = { LINKEDIN_CREDENCIAL_ORG: "", LINKEDIN_CREDENCIAL_ORG_ERROR: "el servicio no responde" };
  const lista = await linkedin(["list_organizations"], conMotivo);
  assert.equal(lista.codigo, 2, "el código de hoy: es un fallo de configuración, no de LinkedIn");
  assert.equal(lista.error.trim(), "linkedin: sin credencial de LinkedIn para páginas de empresa: el servicio no responde");

  const prev = await linkedin(["preview_organization_post", "--organization_id", "111", "--text", "Hola"], conMotivo);
  assert.equal(prev.codigo, 2);
  assert.match(prev.error, /sin credencial de LinkedIn para páginas de empresa: el servicio no responde/);

  const estado = await linkedin(["status"], conMotivo);
  assert.equal(estado.codigo, 0, estado.error);
  assert.match(estado.salida, /Páginas de empresa: sin sesión \(sin credencial de LinkedIn para páginas de empresa: el servicio no responde\)/);

  // Y la variable puesta pero vacía, sin motivo, tampoco cae al respaldo: se dice lo que hay.
  const vacia = await linkedin(["list_organizations"], { LINKEDIN_CREDENCIAL_ORG: "" });
  assert.equal(vacia.codigo, 2);
  assert.equal(vacia.error.trim(), "linkedin: sin credencial de LinkedIn para páginas de empresa");
});

test("login dice el motivo de la credencial en vez de pedir una app que en esa máquina no sirve", async () => {
  const r = await linkedin(["login"], { LINKEDIN_CREDENCIAL: "", LINKEDIN_CREDENCIAL_ERROR: "la fuente no contesta" });
  assert.equal(r.codigo, 2);
  assert.match(r.error, /sin credencial de LinkedIn: la fuente no contesta/);
  assert.doesNotMatch(r.error, /app de LinkedIn/);
});

// --- publicar ---------------------------------------------------------------------------------------------------------

test("publicar el perfil va en dos pasos: vista previa y publicación", async () => {
  const prev = await linkedin(["preview_text_post", "--text", "Hola desde la CLI", "--si"]);
  assert.equal(prev.codigo, 0, prev.error);
  assert.match(prev.salida, /VISTA PREVIA — todavía NO está publicado/);
  assert.match(prev.salida, /Caracteres: 17\/3000/);
  const codigo = /Código de publicación: ([0-9a-f]{32})/.exec(prev.salida)?.[1];
  assert.ok(codigo, `sin código en la vista previa:\n${prev.salida}`);

  const antes = sim.datos.posts.length;
  const pub = await linkedin(["publish_text_post", "--preview_id", codigo, "--si"], { LINKEDIN_ESTADO: prev.estado });
  assert.equal(pub.codigo, 0, pub.error);
  assert.match(pub.salida, /Publicado en LinkedIn\. Identificador: urn:li:share:7\d+/);
  assert.equal(sim.datos.posts.length, antes + 1);
  const post = sim.datos.posts.at(-1);
  assert.equal(post.por, "v2");
  assert.equal(post.cuerpo.author, "urn:li:person:abc123");
  assert.equal(post.cuerpo.specificContent["com.linkedin.ugc.ShareContent"].shareCommentary.text, "Hola desde la CLI");
  assert.equal(post.cuerpo.visibility["com.linkedin.ugc.MemberNetworkVisibility"], "PUBLIC");

  // El código es de un solo uso.
  const otra = await linkedin(["publish_text_post", "--preview_id", codigo, "--si"], { LINKEDIN_ESTADO: prev.estado });
  assert.equal(otra.codigo, 1);
  assert.match(otra.error, /el código no existe, ya se usó o ha caducado/);
});

test("la firma opcional (LINKEDIN_FIRMA) se añade al final del post del perfil", async () => {
  const prev = await linkedin(["preview_text_post", "--text", "Con firma", "--si"], { LINKEDIN_FIRMA: "\\n— firma" });
  assert.match(prev.salida, /Con firma\n— firma/);
  const codigo = /Código de publicación: ([0-9a-f]{32})/.exec(prev.salida)[1];
  const pub = await linkedin(["publish_text_post", "--preview_id", codigo, "--si"], {
    LINKEDIN_ESTADO: prev.estado,
    LINKEDIN_FIRMA: "\\n— firma",
  });
  assert.equal(pub.codigo, 0, pub.error);
  assert.equal(sim.datos.posts.at(-1).cuerpo.specificContent["com.linkedin.ugc.ShareContent"].shareCommentary.text, "Con firma\n— firma");
});

test("un post con imagen sube la imagen y publica por la API REST", async () => {
  const imagen = archivoTemporal("pixel.png", PNG);
  const prev = await linkedin(["preview_text_post", "--text", "Con imagen", "--image", imagen, "--image_alt_text", "Un píxel", "--si"]);
  assert.equal(prev.codigo, 0, prev.error);
  assert.match(prev.salida, /Imagen: PNG 1×1, 0 KB\. Texto alternativo: Un píxel/);
  assert.doesNotMatch(prev.salida, /Sin imagen/);
  const codigo = /Código de publicación: ([0-9a-f]{32})/.exec(prev.salida)[1];

  const pub = await linkedin(["publish_text_post", "--preview_id", codigo, "--si"], { LINKEDIN_ESTADO: prev.estado });
  assert.equal(pub.codigo, 0, pub.error);
  assert.match(pub.salida, /Publicado en LinkedIn con imagen/);
  const subida = sim.datos.subidas.at(-1);
  assert.equal(subida.dueno, "urn:li:person:abc123");
  assert.ok(sim.datos.imagenes.at(-1).bytes > 0, "la imagen no llegó al PUT");
  const post = sim.datos.posts.at(-1);
  assert.equal(post.por, "rest");
  assert.equal(post.cuerpo.author, "urn:li:person:abc123");
  assert.equal(post.cuerpo.content.media.id, subida.urn);
  assert.equal(post.cuerpo.content.media.altText, "Un píxel");
});

test("publicar como una página usa la sesión de páginas y escapa el texto", async () => {
  const prev = await linkedin(["preview_organization_post", "--organization_id", "111", "--text", "Hola | mundo *nuevo*", "--si"]);
  assert.equal(prev.codigo, 0, prev.error);
  assert.match(prev.salida, /Se publicará COMO LA PÁGINA: Empresa de prueba/);
  const codigo = /Código de publicación: ([0-9a-f]{32})/.exec(prev.salida)[1];
  const pub = await linkedin(["publish_text_post", "--preview_id", codigo, "--si"], { LINKEDIN_ESTADO: prev.estado });
  assert.equal(pub.codigo, 0, pub.error);
  assert.match(pub.salida, /como la página Empresa de prueba/);
  const post = sim.datos.posts.at(-1);
  assert.equal(post.por, "rest");
  assert.equal(post.cuerpo.author, "urn:li:organization:111");
  assert.equal(post.cuerpo.commentary, "Hola \\| mundo \\*nuevo\\*");
  assert.equal(post.cuerpo.visibility, "PUBLIC");
});

test("una página sin rol que permita publicar no llega a la vista previa", async () => {
  const r = await linkedin(["preview_organization_post", "--organization_id", "999", "--text", "Hola", "--si"]);
  assert.equal(r.codigo, 1);
  assert.match(r.error, /no tienes un rol en esa página que permita publicar/);
});

test("las vistas previas no piden --si, y sí lo aceptan", async () => {
  const prev = await linkedin(["preview_text_post", "--text", "Sin --si"]);
  assert.equal(prev.codigo, 0, prev.error);
  assert.match(prev.salida, /VISTA PREVIA/);
  const conSi = await linkedin(["preview_text_post", "--text", "Con --si", "--si"]);
  assert.equal(conSi.codigo, 0, conSi.error);
  const borrado = await linkedin(["preview_delete_post", "--post_urn", "urn:li:share:123"]);
  assert.equal(borrado.codigo, 1, "sin historial falla por el historial, no por --si");
  assert.match(borrado.error, /solo puedo borrar posts publicados desde esta CLI/);
});

test("--si es obligatorio para publicar y para borrar", async () => {
  const prev = await linkedin(["preview_text_post", "--text", "Publicar sin --si"]);
  const codigo = /Código de publicación: ([0-9a-f]{32})/.exec(prev.salida)[1];
  const pub = await linkedin(["publish_text_post", "--preview_id", codigo], { LINKEDIN_ESTADO: prev.estado });
  assert.equal(pub.codigo, 2);
  assert.match(pub.error, /--si/);
  const del = await linkedin(["delete_post", "--preview_id", "0".repeat(32)]);
  assert.equal(del.codigo, 2);
  assert.match(del.error, /--si/);
});

test("--simular enseña lo que haría y no llama a LinkedIn", async () => {
  const limites = sim.datos.llamadas.length;
  const prev = await linkedin(["preview_text_post", "--text", "Nada", "--simular"]);
  assert.equal(prev.codigo, 0, prev.error);
  assert.equal(JSON.parse(prev.salida).simulado, true);
  const pub = await linkedin(["publish_text_post", "--preview_id", "0".repeat(32), "--simular"]);
  assert.equal(pub.codigo, 0, pub.error);
  assert.equal(JSON.parse(pub.salida).simulado, true);
  assert.equal(sim.datos.llamadas.length, limites, "una simulación no debe llamar a la API");
});

test("--json en la publicación da el URN", async () => {
  const prev = await linkedin(["preview_text_post", "--text", "Json", "--si"]);
  const codigo = /Código de publicación: ([0-9a-f]{32})/.exec(prev.salida)[1];
  const pub = await linkedin(["publish_text_post", "--preview_id", codigo, "--si", "--json"], { LINKEDIN_ESTADO: prev.estado });
  assert.equal(pub.codigo, 0, pub.error);
  const datos = JSON.parse(pub.salida);
  assert.equal(datos.publicado, true);
  assert.match(datos.urn, /^urn:li:share:/);
});

test("el límite de posts al día se respeta", async () => {
  const prev = await linkedin(["preview_text_post", "--text", "Uno más", "--si"], { LINKEDIN_MAX_POSTS_DIA: "1" });
  const codigo = /Código de publicación: ([0-9a-f]{32})/.exec(prev.salida)[1];
  const primera = await linkedin(["publish_text_post", "--preview_id", codigo, "--si"], {
    LINKEDIN_ESTADO: prev.estado,
    LINKEDIN_MAX_POSTS_DIA: "1",
  });
  assert.equal(primera.codigo, 0, primera.error);
  const otra = await linkedin(["preview_text_post", "--text", "Dos", "--si"], { LINKEDIN_ESTADO: prev.estado });
  const codigo2 = /Código de publicación: ([0-9a-f]{32})/.exec(otra.salida)[1];
  const segunda = await linkedin(["publish_text_post", "--preview_id", codigo2, "--si"], {
    LINKEDIN_ESTADO: prev.estado,
    LINKEDIN_MAX_POSTS_DIA: "1",
  });
  assert.equal(segunda.codigo, 1);
  assert.match(segunda.error, /límite de seguridad alcanzado: 1 posts al día/);
});

// --- borrar e historial -----------------------------------------------------------------------------------------------

test("borrar va en dos pasos y quita el post del historial", async () => {
  const prev = await linkedin(["preview_text_post", "--text", "Para borrar", "--si"]);
  const codigo = /Código de publicación: ([0-9a-f]{32})/.exec(prev.salida)[1];
  const pub = await linkedin(["publish_text_post", "--preview_id", codigo, "--si"], { LINKEDIN_ESTADO: prev.estado });
  const urn = /Identificador: (urn:li:share:\d+)/.exec(pub.salida)[1];

  const hist = await linkedin(["post_history"], { LINKEDIN_ESTADO: prev.estado });
  assert.match(hist.salida, new RegExp(urn));

  const pre = await linkedin(["preview_delete_post", "--post_urn", urn, "--si"], { LINKEDIN_ESTADO: prev.estado });
  assert.equal(pre.codigo, 0, pre.error);
  assert.match(pre.salida, /BORRADO PENDIENTE — todavía NO se ha borrado nada/);
  assert.match(pre.salida, /Para borrar, llama a `linkedin delete_post`/);
  const codigoBorrado = /Código de borrado: ([0-9a-f]{32})/.exec(pre.salida)[1];

  const borrado = await linkedin(["delete_post", "--preview_id", codigoBorrado, "--si"], { LINKEDIN_ESTADO: prev.estado });
  assert.equal(borrado.codigo, 0, borrado.error);
  assert.match(borrado.salida, new RegExp(`Post borrado: ${urn}`));
  assert.deepEqual(sim.datos.borrados.at(-1), { urn, por: "v2" });

  const vacio = await linkedin(["post_history"], { LINKEDIN_ESTADO: prev.estado });
  assert.doesNotMatch(vacio.salida, new RegExp(urn));
});

test("post_history separa lo publicado y dice de qué página es", async () => {
  const prev = await linkedin(["preview_organization_post", "--organization_id", "111", "--text", "De la página", "--si"]);
  const codigo = /Código de publicación: ([0-9a-f]{32})/.exec(prev.salida)[1];
  const pub = await linkedin(["publish_text_post", "--preview_id", codigo, "--si"], { LINKEDIN_ESTADO: prev.estado });
  assert.equal(pub.codigo, 0, pub.error);
  const r = await linkedin(["post_history"], { LINKEDIN_ESTADO: prev.estado });
  assert.match(r.salida, /PUBLIC · página Empresa de prueba/);
  assert.match(r.salida, /De la página/);
  const j = await linkedin(["post_history", "--json"], { LINKEDIN_ESTADO: prev.estado });
  assert.equal(JSON.parse(j.salida)[0].organizacion.id, "111");
});

test("no se borra lo que no se publicó desde esta CLI, ni un URN que no vale", async () => {
  const r = await linkedin(["preview_delete_post", "--post_urn", "urn:li:share:123456789", "--si"]);
  assert.equal(r.codigo, 1);
  assert.match(r.error, /solo puedo borrar posts publicados desde esta CLI/);
  const malo = await linkedin(["preview_delete_post", "--post_urn", "urn:li:person:1", "--si"]);
  assert.equal(malo.codigo, 2);
  assert.match(malo.error, /identificador no válido/);
});

test("un borrado de una página va por la API REST", async () => {
  const prev = await linkedin(["preview_organization_post", "--organization_id", "111", "--text", "Página para borrar", "--si"]);
  const codigo = /Código de publicación: ([0-9a-f]{32})/.exec(prev.salida)[1];
  const pub = await linkedin(["publish_text_post", "--preview_id", codigo, "--si"], { LINKEDIN_ESTADO: prev.estado });
  const urn = /Identificador: (urn:li:share:\d+)/.exec(pub.salida)[1];
  const pre = await linkedin(["preview_delete_post", "--post_urn", urn, "--si"], { LINKEDIN_ESTADO: prev.estado });
  const codigoBorrado = /Código de borrado: ([0-9a-f]{32})/.exec(pre.salida)[1];
  const borrado = await linkedin(["delete_post", "--preview_id", codigoBorrado, "--si"], { LINKEDIN_ESTADO: prev.estado });
  assert.equal(borrado.codigo, 0, borrado.error);
  assert.deepEqual(sim.datos.borrados.at(-1), { urn, por: "rest" });
});

test("la imagen también se puede dar en base64", async () => {
  const base64 = PNG.toString("base64");
  const prev = await linkedin(["preview_text_post", "--text", "Con base64", "--image_base64", base64, "--image_alt_text", "Un píxel"]);
  assert.equal(prev.codigo, 0, prev.error);
  assert.match(prev.salida, /Imagen: PNG 1×1/);
  const codigo = /Código de publicación: ([0-9a-f]{32})/.exec(prev.salida)[1];
  const pub = await linkedin(["publish_text_post", "--preview_id", codigo, "--si"], { LINKEDIN_ESTADO: prev.estado });
  assert.equal(pub.codigo, 0, pub.error);
  const post = sim.datos.posts.at(-1);
  assert.equal(post.por, "rest");
  assert.equal(post.cuerpo.content.media.altText, "Un píxel");
  assert.ok(sim.datos.imagenes.at(-1).bytes > 0, "la imagen no llegó al PUT");
  // Y las dos a la vez es un error de uso, no una elección al azar.
  const imagen = archivoTemporal("pixel.png", PNG);
  const dos = await linkedin(["preview_text_post", "--text", "Dos imágenes", "--image", imagen, "--image_base64", base64]);
  assert.equal(dos.codigo, 2);
  assert.match(dos.error, /usa solo una/);
  const malo = await linkedin(["preview_text_post", "--text", "Mala", "--image_base64", "no es base64!!"]);
  assert.equal(malo.codigo, 2);
  assert.match(malo.error, /no es base64 válido/);
});

test("post_history --limit va de 1 a 100 (el 0 no saca todo)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "linkedin-historial-"));
  const dos = [
    { urn: "urn:li:share:111", texto: "uno", visibilidad: "PUBLIC", at: "2026-11-29T10:00:00.000Z" },
    { urn: "urn:li:share:222", texto: "dos", visibilidad: "PUBLIC", at: "2026-11-29T11:00:00.000Z" },
  ];
  writeFileSync(join(dir, "historial.json"), `${JSON.stringify(dos)}\n`);
  const cero = await linkedin(["post_history", "--limit", "0"], { LINKEDIN_ESTADO: dir });
  assert.equal(cero.codigo, 0, cero.error);
  assert.equal(cero.salida.trim().split("\n\n").length, 1, `con --limit 0 sale un post, no dos:\n${cero.salida}`);
  assert.match(cero.salida, /urn:li:share:222/);
  const dos2 = await linkedin(["post_history", "--limit", "2"], { LINKEDIN_ESTADO: dir });
  assert.equal(dos2.salida.trim().split("\n\n").length, 2);
});

// --- credenciales y configuración ------------------------------------------------------------------------------------

test("sin credencial la CLI dice qué falta y qué hacer", async () => {
  const r = await linkedin(["status"], { LINKEDIN_CREDENCIAL: "" });
  assert.equal(r.codigo, 0);
  assert.match(r.salida, /sin credencial de LinkedIn/);
  const pub = await linkedin(["preview_text_post", "--text", "x", "--si"], { LINKEDIN_CREDENCIAL: "" });
  assert.equal(pub.codigo, 2);
  assert.match(pub.error, /sin credencial de LinkedIn/);
});

test("un token pelado en el entorno vale para leer, y status no se inventa los días", async () => {
  const sinCredencial = { LINKEDIN_CREDENCIAL: undefined, LINKEDIN_CREDENCIAL_ORG: undefined, LINKEDIN_TOKEN: "fake-personal" };
  const r = await linkedin(["status"], sinCredencial);
  assert.equal(r.codigo, 0, r.error);
  assert.match(r.salida, /Estado: activa/);
  assert.match(r.salida, /Días restantes: \(no consta\)/);
  assert.match(r.salida, /Permisos: \(no consta\)/);
  assert.match(r.salida, /Renovación automática: no/);
  const j = await linkedin(["list_organizations", "--json"], sinCredencial);
  assert.equal(j.codigo, 1, "con el token del perfil, las páginas contestan 403");
  assert.match(j.error, /HTTP 403/);
});

test("con un token pelado también se publica en el perfil: el identificador sale de userinfo", async () => {
  const prev = await linkedin(["preview_text_post", "--text", "Sin identificador conocido"], {
    LINKEDIN_CREDENCIAL: "",
    LINKEDIN_CREDENCIAL_ORG: "",
    LINKEDIN_TOKEN: "fake-personal",
  });
  assert.equal(prev.codigo, 0, prev.error);
  const codigo = /Código de publicación: ([0-9a-f]{32})/.exec(prev.salida)[1];
  const pub = await linkedin(["publish_text_post", "--preview_id", codigo, "--si"], {
    LINKEDIN_CREDENCIAL: "",
    LINKEDIN_CREDENCIAL_ORG: "",
    LINKEDIN_TOKEN: "fake-personal",
    LINKEDIN_ESTADO: prev.estado,
  });
  assert.equal(pub.codigo, 0, pub.error);
  assert.match(pub.salida, /Publicado en LinkedIn\. Identificador: urn:li:share:/);
  assert.equal(sim.datos.posts.at(-1).cuerpo.author, "urn:li:person:abc123");
});

test("un token.json con permisos abiertos no se lee", async () => {
  const config = mkdtempSync(join(tmpdir(), "linkedin-config-"));
  const ruta = join(config, "token.json");
  writeFileSync(ruta, `${JSON.stringify({ token: "fake-personal", expira: new Date(Date.now() + 86_400_000).toISOString() })}\n`);
  chmodSync(ruta, 0o644);
  const r = await linkedin(["status"], { LINKEDIN_CREDENCIAL: "", LINKEDIN_CONFIG_DIR: config });
  assert.equal(r.codigo, 0);
  assert.match(r.salida, /permisos 644/);
  assert.match(r.salida, /chmod 600/);
  const pub = await linkedin(["preview_text_post", "--text", "x", "--si"], { LINKEDIN_CREDENCIAL: "", LINKEDIN_CONFIG_DIR: config });
  assert.equal(pub.codigo, 2);
  assert.match(pub.error, /chmod 600/);
});

test("logout sin sesión guardada lo dice; con sesión y --si, la borra", async () => {
  const vacio = await linkedin(["logout"], { LINKEDIN_CREDENCIAL: "", LINKEDIN_CREDENCIAL_ORG: "" });
  assert.equal(vacio.codigo, 1);
  assert.match(vacio.error, /no hay ninguna sesión de LinkedIn guardada/);

  const config = mkdtempSync(join(tmpdir(), "linkedin-config-"));
  writeFileSync(join(config, "token.json"), `${JSON.stringify({ token: "fake-personal", expira: "" })}\n`, { mode: 0o600 });
  const sinSi = await linkedin(["logout"], { LINKEDIN_CREDENCIAL: "", LINKEDIN_CREDENCIAL_ORG: "", LINKEDIN_CONFIG_DIR: config });
  assert.equal(sinSi.codigo, 2);
  assert.match(sinSi.error, /--si/);
  const simulado = await linkedin(["logout", "--simular"], { LINKEDIN_CREDENCIAL: "", LINKEDIN_CREDENCIAL_ORG: "", LINKEDIN_CONFIG_DIR: config });
  assert.equal(simulado.codigo, 0, simulado.error);
  assert.equal(JSON.parse(simulado.salida).simulado, true);
  const borrado = await linkedin(["logout", "--si"], { LINKEDIN_CREDENCIAL: "", LINKEDIN_CREDENCIAL_ORG: "", LINKEDIN_CONFIG_DIR: config });
  assert.equal(borrado.codigo, 0, borrado.error);
  assert.match(borrado.salida, /Sesión de LinkedIn cerrada/);
});

test("logout con la sesión puesta desde fuera dice dónde se cierra", async () => {
  const r = await linkedin(["logout", "--si"]);
  assert.equal(r.codigo, 1);
  assert.match(r.error, /no está guardada en este ordenador/);
});

test("una imagen que no es JPG, PNG o GIF se rechaza antes de nada", async () => {
  const otro = archivoTemporal("nota.txt", "no soy una imagen");
  const r = await linkedin(["preview_text_post", "--text", "Con adjunto", "--image", otro, "--si"]);
  assert.equal(r.codigo, 2);
  assert.match(r.error, /formato de imagen no admitido/);
});

test("LINKEDIN_API_BASE solo admite 127.0.0.1 (es para pruebas)", async () => {
  const r = await linkedin(["get_organization", "--organization_id", "111"], { LINKEDIN_API_BASE: "https://api.linkedin.com" });
  assert.equal(r.codigo, 2);
  assert.match(r.error, /solo admite http:\/\/127\.0\.0\.1/);
});

test("--help (y una orden desconocida) no tocan la red", async () => {
  const r = await linkedin(["--help"]);
  assert.equal(r.codigo, 0);
  assert.match(r.salida, /linkedin status/);
  assert.match(r.salida, /publish_text_post/);
  assert.match(r.salida, /linkedin login/);
  const malo = await linkedin(["publicar-todo"]);
  assert.equal(malo.codigo, 2);
  assert.match(malo.error, /no existe «publicar-todo»/);
});

test("status --json enseña los mismos campos que siempre (ni `origen` ni `dePerfil`)", async () => {
  const r = await linkedin(["status", "--json"]);
  assert.equal(r.codigo, 0, r.error);
  const datos = JSON.parse(r.salida);
  assert.deepEqual(Object.keys(datos.personal).sort(), [
    "cuenta", "dias", "expira", "login", "motivo", "nombre", "permisos", "renovacion", "sesion", "sub", "version",
  ]);
  assert.deepEqual(Object.keys(datos.organization).sort(), Object.keys(datos.personal).sort());
});

test("los comandos de solo lectura no crean la carpeta de configuración", async () => {
  const base = mkdtempSync(join(tmpdir(), "linkedin-sin-"));
  const config = join(base, "no-existe");
  for (const args of [["status"], ["post_history"], ["status", "--json"]]) {
    const r = await linkedin(args, { LINKEDIN_CREDENCIAL: "", LINKEDIN_CREDENCIAL_ORG: "", LINKEDIN_CONFIG_DIR: config });
    assert.ok([0, 1, 2].includes(r.codigo), `${args.join(" ")}: ${r.codigo}`);
    assert.equal(existsSync(config), false, `${args.join(" ")} no puede crear la carpeta`);
  }
});

test("si la carpeta de configuración no se puede usar, se dice con un Fallo y no con un error crudo", async () => {
  // Sin permiso para crearla: no hay credencial, pero el comando sale con el código de configuración (2), no con 3.
  const ro = mkdtempSync(join(tmpdir(), "linkedin-ro-"));
  chmodSync(ro, 0o500);
  const config = join(ro, "cli");
  try {
    const lista = await linkedin(["list_organizations"], { LINKEDIN_CREDENCIAL: "", LINKEDIN_CREDENCIAL_ORG: "", LINKEDIN_CONFIG_DIR: config });
    assert.equal(lista.codigo, 2, lista.error);
    assert.match(lista.error, /sin credencial de LinkedIn para páginas de empresa/);
    assert.doesNotMatch(lista.error, /EACCES|mkdir/);

    const estado = await linkedin(["status"], { LINKEDIN_CREDENCIAL: "", LINKEDIN_CREDENCIAL_ORG: "", LINKEDIN_CONFIG_DIR: config });
    assert.equal(estado.codigo, 0, estado.error);
    assert.doesNotMatch(estado.salida, /EACCES|mkdir/);
    assert.match(estado.salida, /Perfil personal: sin sesión/);
  } finally {
    chmodSync(ro, 0o700);
  }
});

test("un token.json que no se puede leer es un fallo de configuración (2), no de red (3)", async () => {
  const config = mkdtempSync(join(tmpdir(), "linkedin-config-"));
  const ruta = join(config, "token.json");
  writeFileSync(ruta, `${JSON.stringify({ token: "fake-personal", expira: "" })}\n`);
  chmodSync(ruta, 0o000);
  try {
    // Sin variables (como un ordenador sin sesión inyectada): se llega al archivo, y ahí no se puede leer.
    const sinVariables = { LINKEDIN_CREDENCIAL: undefined, LINKEDIN_CREDENCIAL_ORG: undefined, LINKEDIN_CONFIG_DIR: config };
    const lista = await linkedin(["list_organizations"], sinVariables);
    assert.equal(lista.codigo, 2, lista.error);
    assert.match(lista.error, /no pude leer .*token\.json/);
    assert.doesNotMatch(lista.error, /EACCES: permission denied, open/, "el error del sistema va con su mensaje, no crudo");
    const estado = await linkedin(["status"], sinVariables);
    assert.equal(estado.codigo, 0, estado.error);
    assert.match(estado.salida, /sin sesión \(no pude leer .*token\.json/);
  } finally {
    chmodSync(ruta, 0o600);
  }
});

test("el estado se guarda en la carpeta del agente y no lleva el token", async () => {
  const r = await linkedin(["preview_text_post", "--text", "Estado local", "--si"]);
  const codigo = /Código de publicación: ([0-9a-f]{32})/.exec(r.salida)[1];
  const guardado = readFileSync(join(r.estado, "pendientes", `${codigo}.json`), "utf8");
  assert.match(guardado, /Estado local/);
  assert.doesNotMatch(guardado, /fake-personal/);
});
