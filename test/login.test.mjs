// Pruebas del inicio de sesión de la CLI `linkedin` contra el LinkedIn de juguete (simulador.mjs), SIN tocar el
// OAuth real:   node --test test/login.test.mjs
//
// Lo que se comprueba: el flujo por la vuelta a 127.0.0.1 y el de `--pegar`, que la sesión se guarda con permisos
// 0600, que `status` la ve y que publicar la usa, la renovación automática con el `refresh_token`, el cierre de
// sesión, el `state`, los errores de LinkedIn y que el secreto de la app y el token no salgan por la salida.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { execFile } from "node:child_process";

import { crearSimulador } from "./simulador.mjs";

const correr = promisify(execFile);
const AQUI = dirname(fileURLToPath(import.meta.url));
const CLI = resolve(AQUI, "../src/linkedin.mjs");
const APP = { id: "app-de-prueba", secret: "secreto-de-prueba" };

let sim;

/** Un puerto libre en 127.0.0.1 (para la vuelta del OAuth). */
async function puertoLibre() {
  const servidor = createServer();
  await new Promise(ok => servidor.listen(0, "127.0.0.1", ok));
  const puerto = servidor.address().port;
  await new Promise(ok => servidor.close(ok));
  return puerto;
}

const configDir = () => mkdtempSync(join(tmpdir(), "linkedin-config-"));

/** Deja `config.json` con la app de prueba y permisos 0600 (lo que haría el usuario a mano). */
function escribirApp(dir, permisos = 0o600) {
  const ruta = join(dir, "config.json");
  writeFileSync(ruta, `${JSON.stringify({ client_id: APP.id, client_secret: APP.secret }, null, 2)}\n`);
  chmodSync(ruta, permisos);
  return ruta;
}

function entorno({ config, url = sim.url, cambios = {} } = {}) {
  const env = {
    ...process.env,
    LINKEDIN_API_BASE: url,
    LINKEDIN_OAUTH_BASE: url,
    LINKEDIN_CONFIG_DIR: config,
    LINKEDIN_SIN_NAVEGADOR: "1",
  };
  for (const fuera of [
    "LINKEDIN_CREDENCIAL",
    "LINKEDIN_CREDENCIAL_ORG",
    "LINKEDIN_CREDENCIAL_ERROR",
    "LINKEDIN_TOKEN",
    "LINKEDIN_TOKEN_ORG",
    "LINKEDIN_REDIRECCION",
    "LINKEDIN_FIRMA",
    "LINKEDIN_ESTADO",
    "LINKEDIN_MAX_POSTS_DIA",
  ]) {
    delete env[fuera];
  }
  return { ...env, ...cambios };
}

/** Lanza la CLI y deja ir juntando su salida (hace falta para leer la URL del enlace mientras espera). */
function lanzar(args, env) {
  const hijo = spawn(process.execPath, [CLI, ...args], { env, stdio: ["pipe", "pipe", "pipe"] });
  const salida = { stdout: "", stderr: "" };
  hijo.stdout.setEncoding("utf8").on("data", d => (salida.stdout += d));
  hijo.stderr.setEncoding("utf8").on("data", d => (salida.stderr += d));
  const fin = new Promise(listo => hijo.on("close", codigo => listo(codigo)));
  return { hijo, salida, fin };
}

/** Espera a que la salida cumpla el patrón (o se acaba el tiempo). */
async function esperarA(salida, patron, ms = 15_000) {
  const desde = Date.now();
  while (Date.now() - desde < ms) {
    const visto = patron.exec(salida.stderr);
    if (visto) return visto;
    await new Promise(r => setTimeout(r, 20));
  }
  throw new Error(`no apareció ${patron} en la salida:\n${salida.stderr}`);
}

/** Pasa el navegador por el enlace de autorización del simulador y devuelve la URL de vuelta. */
async function autorizar(url) {
  const respuesta = await fetch(url, { redirect: "manual" });
  const vuelta = respuesta.headers.get("location");
  assert.ok(vuelta, `el simulador no devolvió Location (HTTP ${respuesta.status})`);
  return vuelta;
}

const leerToken = dir => JSON.parse(readFileSync(join(dir, "token.json"), "utf8"));

/** Corre la CLI y devuelve su salida, con el código en vez de lanzar (como el otro fichero de pruebas). */
async function cli(args, env) {
  try {
    const r = await correr(process.execPath, [CLI, ...args], { env, encoding: "utf8" });
    return { codigo: 0, salida: r.stdout, error: r.stderr };
  } catch (e) {
    return { codigo: e.code ?? 1, salida: e.stdout ?? "", error: e.stderr ?? "" };
  }
}

const extras = [];

/** Otro LinkedIn de juguete, que se cierra al final pase lo que pase (aunque una prueba falle antes). */
async function simulador(opciones) {
  const otro = await crearSimulador({ cliente: APP, ...opciones });
  extras.push(otro);
  return otro;
}

before(async () => {
  sim = await crearSimulador({ token: "fake-personal", tokenOrg: "fake-org", cliente: APP });
});

after(async () => {
  await sim.cerrar();
  for (const otro of extras) await otro.cerrar();
});

// --- el login ----------------------------------------------------------------------------------------------------------

test("login por la vuelta a 127.0.0.1 guarda la sesión (0600) y status la usa", async () => {
  const config = configDir();
  escribirApp(config);
  const puerto = await puertoLibre();
  const vuelta = `http://127.0.0.1:${puerto}/callback`;
  const { salida, fin } = lanzar(["login", "--json"], entorno({ config, cambios: { LINKEDIN_REDIRECCION: vuelta } }));

  const url = (await esperarA(salida, /(http:\/\/\S+\/oauth\/v2\/authorization\S*)/))[1];
  assert.match(url, /response_type=code/);
  assert.match(url, /client_id=app-de-prueba/);
  assert.match(url, new RegExp(`redirect_uri=${encodeURIComponent(vuelta).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
  assert.match(url, /scope=openid(%20|\+)profile(%20|\+)w_member_social/);
  // Sin PKCE a propósito: el endpoint documentado de LinkedIn no lo admite (lo cuenta el README).
  assert.doesNotMatch(url, /code_challenge/);

  const deVuelta = await autorizar(url);
  const respuesta = await fetch(deVuelta);
  assert.equal(respuesta.status, 200);
  assert.match(await respuesta.text(), /Ya está/);

  assert.equal(await fin, 0, salida.stderr);
  const datos = JSON.parse(salida.stdout);
  assert.equal(datos.cuenta, "personal");
  assert.equal(datos.nombre, "Cuenta de prueba");
  assert.equal(datos.renovacion, true);
  assert.ok(datos.dias >= 59, `días: ${datos.dias}`);

  const ruta = join(config, "token.json");
  assert.ok(existsSync(ruta));
  assert.equal(statSync(ruta).mode & 0o777, 0o600);
  const guardado = leerToken(config);
  assert.equal(guardado.token, "fake-personal");
  assert.equal(guardado.refresh_token, "refresh-personal");
  assert.equal(guardado.sub, "abc123");
  assert.ok(Date.parse(guardado.expira) > Date.now());

  // Y la sesión sirve: status la ve y publicar sale con ese token.
  const estado = await cli(["status"], entorno({ config }));
  assert.equal(estado.codigo, 0, estado.error);
  assert.match(estado.salida, /Estado: activa/);
  assert.match(estado.salida, /Cuenta: Cuenta de prueba/);
  const est = mkdtempSync(join(tmpdir(), "linkedin-estado-"));
  const prev = await cli(["preview_text_post", "--text", "Con la sesión guardada"], entorno({ config, cambios: { LINKEDIN_ESTADO: est } }));
  assert.equal(prev.codigo, 0, prev.error);
  const codigo = /Código de publicación: ([0-9a-f]{32})/.exec(prev.salida)[1];
  const pub = await cli(["publish_text_post", "--preview_id", codigo, "--si"], entorno({ config, cambios: { LINKEDIN_ESTADO: est } }));
  assert.equal(pub.codigo, 0, pub.error);
  assert.match(pub.salida, /Publicado en LinkedIn\. Identificador: urn:li:share:/);
});

test("login --pegar lee la URL de vuelta por la entrada estándar", async () => {
  const config = configDir();
  escribirApp(config);
  const { hijo, salida, fin } = lanzar(["login", "--pegar", "--json"], entorno({ config }));

  const url = (await esperarA(salida, /(http:\/\/\S+\/oauth\/v2\/authorization\S*)/))[1];
  const deVuelta = await autorizar(url);
  hijo.stdin.write(`${deVuelta}\n`);
  hijo.stdin.end();

  assert.equal(await fin, 0, salida.stderr);
  assert.equal(JSON.parse(salida.stdout).cuenta, "personal");
  assert.equal(leerToken(config).token, "fake-personal");
});

test("login --pegar con otro `state` no guarda nada", async () => {
  const config = configDir();
  escribirApp(config);
  const { hijo, salida, fin } = lanzar(["login", "--pegar"], entorno({ config }));
  const url = (await esperarA(salida, /(http:\/\/\S+\/oauth\/v2\/authorization\S*)/))[1];
  const deVuelta = new URL(await autorizar(url));
  deVuelta.searchParams.set("state", "otro-state-que-no-es");
  hijo.stdin.write(`${deVuelta.href}\n`);
  hijo.stdin.end();

  assert.equal(await fin, 1);
  assert.match(salida.stderr, /el `state` que pedí/);
  assert.equal(existsSync(join(config, "token.json")), false);
});

test("login cuando LinkedIn dice que no: lo cuenta y no guarda nada", async () => {
  const otro = await simulador({ token: "fake-personal", denegar: true });
  const config = configDir();
  escribirApp(config);
  const { hijo, salida, fin } = lanzar(["login", "--pegar"], entorno({ config, url: otro.url }));
  const url = (await esperarA(salida, /(http:\/\/\S+\/oauth\/v2\/authorization\S*)/))[1];
  hijo.stdin.write(`${await autorizar(url)}\n`);
  hijo.stdin.end();

  assert.equal(await fin, 1);
  assert.match(salida.stderr, /LinkedIn no autorizó la cuenta: user_cancelled_login/);
  assert.equal(existsSync(join(config, "token.json")), false);
});

test("si la credencial no trae enlace, login prueba con la app de este ordenador", async () => {
  // Una credencial que no sabe el enlace no es una credencial que falte: se intenta el OAuth propio (y aquí, sin app,
  // el error habla de la app, no de que no haya sesión).
  const config = configDir();
  const blob = JSON.stringify({ cuenta: "personal", sesion: true, token: "fake-personal", sub: "abc123" });
  const { hijo, salida, fin } = lanzar(["login"], entorno({ config, cambios: { LINKEDIN_CREDENCIAL: blob } }));
  hijo.stdin.end();
  assert.equal(await fin, 2, salida.stderr);
  assert.match(salida.stderr, /faltan las credenciales de tu app de LinkedIn/);
  assert.doesNotMatch(salida.stderr, /sin credencial de LinkedIn/);
});

test("login sin la app de LinkedIn dice cómo crearla", async () => {
  const config = configDir();
  const { hijo, salida, fin } = lanzar(["login"], entorno({ config }));
  assert.equal(await fin, 2);
  assert.match(salida.stderr, /faltan las credenciales de tu app de LinkedIn/);
  assert.match(salida.stderr, /config\.json/);
  hijo.stdin.end();
});

test("un config.json con permisos abiertos no se lee", async () => {
  const config = configDir();
  escribirApp(config, 0o644);
  const { hijo, salida, fin } = lanzar(["login"], entorno({ config }));
  assert.equal(await fin, 2);
  assert.match(salida.stderr, /permisos 644/);
  assert.match(salida.stderr, /chmod 600/);
  hijo.stdin.end();
});

test("login comprueba las opciones antes de pedir la app de LinkedIn", async () => {
  // Sin config.json a propósito: si las opciones están mal, el error tiene que hablar del comando, no de la app.
  const casos = [
    [["login", "--puerto", "0"], {}, /--puerto tiene que ir de 1 a 65535/],
    [["login", "--puerto", "99999"], {}, /--puerto tiene que ir de 1 a 65535/],
    [["login", "--puerto", "8484"], { LINKEDIN_REDIRECCION: "http://127.0.0.1:9240/callback" }, /usa una cosa o la otra/],
    [["login"], { LINKEDIN_REDIRECCION: "https://example.invalid/callback" }, /tiene que ser http:\/\/127\.0\.0\.1/],
    [["login", "--pegar", "--sin-navegador"], {}, /--pegar ya no abre el navegador/],
  ];
  for (const [args, cambios, esperado] of casos) {
    const config = configDir();
    const { hijo, salida, fin } = lanzar(args, entorno({ config, cambios }));
    hijo.stdin.end();
    assert.equal(await fin, 2, `${args.join(" ")}: ${salida.stderr}`);
    assert.match(salida.stderr, esperado, args.join(" "));
    assert.doesNotMatch(salida.stderr, /app de LinkedIn/, "el error no puede hablar de la app cuando el comando está mal");
  }
});

test("si el puerto de la vuelta está ocupado, lo dice y no espera en otro", async () => {
  const config = configDir();
  escribirApp(config);
  const puerto = await puertoLibre();
  const ocupado = createServer();
  await new Promise(ok => ocupado.listen(puerto, "127.0.0.1", ok));
  try {
    const { hijo, salida, fin } = lanzar(["login"], entorno({ config, cambios: { LINKEDIN_REDIRECCION: `http://127.0.0.1:${puerto}/callback` } }));
    hijo.stdin.end();
    assert.equal(await fin, 2, salida.stderr);
    assert.match(salida.stderr, new RegExp(`el puerto ${puerto} está ocupado`));
    assert.doesNotMatch(salida.stderr, /\n\s+at /, "sin traza de pila");
  } finally {
    await new Promise(ok => ocupado.close(ok));
  }
});

test("una visita ajena a la vuelta no aborta el login en curso", async () => {
  const config = configDir();
  escribirApp(config);
  const puerto = await puertoLibre();
  const vuelta = `http://127.0.0.1:${puerto}/callback`;
  const { salida, fin } = lanzar(["login", "--json"], entorno({ config, cambios: { LINKEDIN_REDIRECCION: vuelta } }));
  const url = (await esperarA(salida, /(http:\/\/\S+\/oauth\/v2\/authorization\S*)/))[1];

  // Lo que haría un favicon o un `<img src>` de otra página: ni code ni error. Se contesta y se sigue esperando.
  const ajena = await fetch(vuelta);
  assert.equal(ajena.status, 400);

  const deVuelta = await autorizar(url);
  assert.equal((await fetch(deVuelta)).status, 200);
  assert.equal(await fin, 0, salida.stderr);
  assert.equal(JSON.parse(salida.stdout).cuenta, "personal");
});

test("el secreto de la app y el token no salen por la salida", async () => {
  const config = configDir();
  escribirApp(config);
  const puerto = await puertoLibre();
  const { salida, fin } = lanzar(["login"], entorno({ config, cambios: { LINKEDIN_REDIRECCION: `http://127.0.0.1:${puerto}/callback` } }));
  const url = (await esperarA(salida, /(http:\/\/\S+\/oauth\/v2\/authorization\S*)/))[1];
  await fetch(await autorizar(url));
  assert.equal(await fin, 0, salida.stderr);
  const todo = `${salida.stdout}${salida.stderr}`;
  assert.doesNotMatch(todo, /secreto-de-prueba/);
  assert.doesNotMatch(todo, /fake-personal/);
  assert.doesNotMatch(todo, /refresh-personal/);
});

// --- la renovación y el cierre -----------------------------------------------------------------------------------------

test("una sesión caducada se renueva sola con el refresh_token", async () => {
  const renovado = await simulador({ token: "fake-viejo", tokenOrg: "fake-renovado", tokenRenovado: "fake-renovado" });
  const config = configDir();
  escribirApp(config);
  writeFileSync(
    join(config, "token.json"),
    `${JSON.stringify(
      {
        version: 1,
        cuenta: "personal",
        token: "fake-viejo",
        refresh_token: "refresh-personal",
        expira: new Date(Date.now() - 3_600_000).toISOString(),
        permisos: "openid profile w_member_social r_organization_admin",
        nombre: "Cuenta de prueba",
        sub: "abc123",
      },
      null,
      2,
    )}\n`,
    { mode: 0o600 },
  );

  const r = await correr(process.execPath, [CLI, "list_organizations", "--json"], {
    env: entorno({ config, url: renovado.url }),
    encoding: "utf8",
  });
  assert.deepEqual(JSON.parse(r.stdout), [{ id: "111", rol: "ADMINISTRATOR", nombre: "Empresa de prueba" }]);
  // La renovación se pidió al endpoint de tokens, con el `grant_type` correcto.
  const canje = renovado.datos.canjes.at(-1);
  assert.equal(canje.grant_type, "refresh_token");
  assert.equal(canje.refresh_token, "refresh-personal");
  // Y el archivo queda con el token nuevo, el refresco de antes y una caducidad por delante.
  const guardado = leerToken(config);
  assert.equal(guardado.token, "fake-renovado");
  assert.equal(guardado.refresh_token, "refresh-personal");
  assert.ok(Date.parse(guardado.expira) > Date.now());
  assert.equal(guardado.nombre, "Cuenta de prueba");
});

test("una sesión caducada sin refresh_token pide volver a entrar", async () => {
  const config = configDir();
  escribirApp(config);
  writeFileSync(
    join(config, "token.json"),
    `${JSON.stringify({ token: "fake-personal", expira: new Date(Date.now() - 1000).toISOString() })}\n`,
    { mode: 0o600 },
  );
  const r = await cli(["preview_text_post", "--text", "x"], entorno({ config }));
  assert.equal(r.codigo, 1);
  assert.match(r.error, /ha caducado y no hay con qué renovarla/);
});

test("logout --si borra la sesión y status vuelve a decir que no hay", async () => {
  const config = configDir();
  escribirApp(config);
  writeFileSync(join(config, "token.json"), `${JSON.stringify({ token: "fake-personal", expira: "" })}\n`, { mode: 0o600 });
  const borrado = await correr(process.execPath, [CLI, "logout", "--si"], { env: entorno({ config }), encoding: "utf8" });
  assert.match(borrado.stdout, /Sesión de LinkedIn cerrada/);
  assert.equal(existsSync(join(config, "token.json")), false);
  const estado = await correr(process.execPath, [CLI, "status"], { env: entorno({ config }), encoding: "utf8" });
  assert.match(estado.stdout, /Perfil personal: sin sesión/);
  assert.match(estado.stdout, /linkedin login/);
});
