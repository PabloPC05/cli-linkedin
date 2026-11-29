// Pruebas del propio LinkedIn de juguete: que exige lo que exige la API de verdad, para que una regresión de las
// cabeceras no pase en verde.   node --test test/simulador.test.mjs
//
// Sin esto, quitar `LinkedIn-Version` o `X-RestLi-Method` de src/lib/api.mjs no rompería ninguna prueba y el fallo
// solo se vería contra LinkedIn de verdad.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";

import { crearSimulador } from "./simulador.mjs";

let sim;

const recall = (ruta, { metodo = "GET", cabeceras = {}, cuerpo } = {}) =>
  fetch(`${sim.url}${ruta}`, {
    method: metodo,
    headers: { Authorization: "Bearer fake-org", ...cabeceras },
    ...(cuerpo !== undefined ? { body: cuerpo } : {}),
  });

const REST_VALIDAS = { "LinkedIn-Version": "202609", "X-Restli-Protocol-Version": "2.0.0" };

before(async () => {
  sim = await crearSimulador({ token: "fake-personal", tokenOrg: "fake-org" });
});

after(async () => {
  await sim.cerrar();
});

test("las rutas /rest/ exigen LinkedIn-Version y el protocolo 2.0.0", async () => {
  const sinNada = await recall("/rest/organizations/111");
  assert.equal(sinNada.status, 400);
  assert.match((await sinNada.json()).message, /LinkedIn-Version/);

  const sinProtocolo = await recall("/rest/organizations/111", { cabeceras: { "LinkedIn-Version": "202609" } });
  assert.equal(sinProtocolo.status, 400);
  assert.match((await sinProtocolo.json()).message, /X-Restli-Protocol-Version/);

  const versionCorta = await recall("/rest/organizations/111", {
    cabeceras: { "LinkedIn-Version": "2026", "X-Restli-Protocol-Version": "2.0.0" },
  });
  assert.equal(versionCorta.status, 400, "la versión son seis cifras (año y mes)");

  const buena = await recall("/rest/organizations/111", { cabeceras: REST_VALIDAS });
  assert.equal(buena.status, 200);
  assert.equal((await buena.json()).localizedName, "Empresa de prueba");
});

test("el borrado de un post por REST exige X-RestLi-Method: DELETE", async () => {
  const publicado = await recall("/rest/posts", {
    metodo: "POST",
    cabeceras: { ...REST_VALIDAS, "Content-Type": "application/json", Authorization: "Bearer fake-org" },
    cuerpo: JSON.stringify({ author: "urn:li:organization:111", commentary: "para borrar" }),
  });
  assert.equal(publicado.status, 201);
  const urn = publicado.headers.get("x-restli-id");
  assert.match(urn, /^urn:li:share:/);

  const sinCabecera = await recall(`/rest/posts/${encodeURIComponent(urn)}`, { metodo: "DELETE", cabeceras: REST_VALIDAS });
  assert.equal(sinCabecera.status, 400);
  assert.match((await sinCabecera.json()).message, /X-RestLi-Method/);
  assert.equal(sim.datos.borrados.length, 0, "no se borró nada");

  const bien = await recall(`/rest/posts/${encodeURIComponent(urn)}`, {
    metodo: "DELETE",
    cabeceras: { ...REST_VALIDAS, "X-RestLi-Method": "DELETE" },
  });
  assert.equal(bien.status, 204);
  assert.deepEqual(sim.datos.borrados.at(-1), { urn, por: "rest" });
});

test("el canje y la renovación devuelven lo que devuelve LinkedIn de verdad", async () => {
  const autorizacion = await fetch(`${sim.url}/oauth/v2/authorization?response_type=code&client_id=${sim.cliente.id}&redirect_uri=${encodeURIComponent("http://127.0.0.1:9/callback")}&scope=openid`, { redirect: "manual" });
  const vuelta = new URL(autorizacion.headers.get("location"));
  const res = await fetch(`${sim.url}/oauth/v2/accessToken`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: vuelta.searchParams.get("code"),
      redirect_uri: "http://127.0.0.1:9/callback",
      client_id: sim.cliente.id,
      client_secret: sim.cliente.secret,
    }).toString(),
  });
  assert.equal(res.status, 200);
  const tokens = await res.json();
  assert.equal(tokens.expires_in, 5_184_000, "60 días, como LinkedIn");
  assert.match(tokens.refresh_token, /^refresh-/);
  assert.equal(tokens.token_type, undefined, "el simulador no inventa campos que la CLI no usa");
});
