// Un LinkedIn de juguete para las pruebas de la CLI: los mismos endpoints que usa (v2, rest y el OAuth), en
// 127.0.0.1, sin red. Guarda lo que le llega para poder comprobarlo.
//
//   const sim = await crearSimulador({ token: "fake-personal", tokenOrg: "fake-org",
//                                      cliente: { id: "app-de-prueba", secret: "secreto-de-prueba" } })
//   process.env.LINKEDIN_API_BASE = sim.url     // la CLI solo acepta 127.0.0.1 aquí
//   process.env.LINKEDIN_OAUTH_BASE = sim.url   // lo mismo para el enlace de autorización y el canje
//   … y al acabar: await sim.cerrar()
//
// Sin dependencias. Ver test/linkedin.test.mjs.

import { createServer } from "node:http";

/**
 * @param {object} opciones
 * @param {string} opciones.token                       el token del perfil personal que acepta
 * @param {string} [opciones.tokenOrg]                  el de las páginas de empresa
 * @param {string} [opciones.tokenRenovado]             el token que da el canje de renovación (si es otro)
 * @param {{id: string, secret: string}} [opciones.cliente]  la app de LinkedIn del usuario
 * @param {boolean} [opciones.denegar]                  si el usuario dice que no a autorizar
 * @param {Array<{id: string, role: string}>} [opciones.roles]  los roles de las páginas
 * @param {object} [opciones.paginas]                   por id, los datos de la página
 */
export async function crearSimulador({ token, tokenOrg, tokenRenovado, cliente, denegar, roles, paginas } = {}) {
  const app = cliente ?? { id: "app-de-prueba", secret: "secreto-de-prueba" };
  const datos = {
    perfiles: new Map([
      [token, { sub: "abc123", name: "Cuenta de prueba" }],
      ...(tokenRenovado ? [[tokenRenovado, { sub: "abc123", name: "Cuenta de prueba" }]] : []),
    ]),
    roles: roles ?? [{ id: "111", role: "ADMINISTRATOR" }],
    paginas: paginas ?? {
      111: {
        localizedName: "Empresa de prueba",
        vanityName: "empresa-de-prueba",
        localizedDescription: "Una página de juguete.",
        localizedWebsite: "https://example.invalid",
        industries: ["Software Development"],
        localisedSpecialties: ["NixOS"],
        localizedSpecialties: ["NixOS"],
        staffCountRange: "1 employee",
        organizationType: "SELF_EMPLOYED",
        foundedOn: { year: 2026, month: 3 },
      },
    },
    llamadas: [],
    posts: [],
    subidas: [],
    imagenes: [],
    borrados: [],
    codigos: new Map(),
    canjes: [],
  };
  const aceptados = new Set([token, tokenOrg, tokenRenovado].filter(Boolean));

  const json = (res, codigo, cuerpo, cabeceras = {}) => {
    const texto = JSON.stringify(cuerpo);
    res.writeHead(codigo, { "Content-Type": "application/json", "Cache-Control": "no-store", ...cabeceras });
    res.end(texto);
  };
  const error = (res, codigo, mensaje) => json(res, codigo, { message: mensaje, status: codigo });

  /** El cuerpo de la petición tal cual (Buffer); el que es JSON se lee después. */
  const crudo = (req) =>
    new Promise((resolve) => {
      const trozos = [];
      req.on("data", (t) => trozos.push(t));
      req.on("end", () => resolve(Buffer.concat(trozos)));
    });
  const comoJson = (bruto) => {
    const texto = bruto.toString("utf8");
    if (!texto) return undefined;
    try {
      return JSON.parse(texto);
    } catch {
      return texto;
    }
  };

  const servidor = createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const ruta = url.pathname;
    const autorizacion = String(req.headers.authorization ?? "");
    const enviado = autorizacion.startsWith("Bearer ") ? autorizacion.slice(7) : "";
    const esFormulario = String(req.headers["content-type"] ?? "").includes("application/x-www-form-urlencoded");
    const bruto = await crudo(req);
    const cuerpoPedido = req.method === "PUT" ? bruto : esFormulario ? Object.fromEntries(new URLSearchParams(bruto.toString("utf8"))) : comoJson(bruto);
    datos.llamadas.push({
      metodo: req.method,
      ruta,
      consulta: Object.fromEntries(url.searchParams),
      cabeceras: { ...req.headers },
      cuerpo: cuerpoPedido,
    });

    // --- el OAuth ----------------------------------------------------------------------------------------------------
    if (req.method === "GET" && ruta === "/oauth/v2/authorization") {
      if (url.searchParams.get("response_type") !== "code") return error(res, 400, "response_type");
      if (url.searchParams.get("client_id") !== app.id) return error(res, 400, "client_id desconocido");
      const redireccion = url.searchParams.get("redirect_uri") ?? "";
      if (!/^http:\/\/127\.0\.0\.1(:\d+)?\//.test(redireccion)) return error(res, 400, "redirect_uri");
      const vuelta = new URL(redireccion);
      const state = url.searchParams.get("state") ?? "";
      if (denegar) {
        vuelta.searchParams.set("error", "user_cancelled_login");
        vuelta.searchParams.set("error_description", "El usuario no autorizó la aplicación");
      } else {
        const code = `codigo-${datos.codigos.size + 1}`;
        datos.codigos.set(code, { scope: url.searchParams.get("scope") ?? "", redireccion, usado: false });
        vuelta.searchParams.set("code", code);
      }
      if (state) vuelta.searchParams.set("state", state);
      res.writeHead(302, { Location: vuelta.href });
      res.end();
      return;
    }

    if (req.method === "POST" && ruta === "/oauth/v2/accessToken") {
      const params = cuerpoPedido ?? {};
      datos.canjes.push(params);
      if (params.client_id !== app.id || params.client_secret !== app.secret) {
        return json(res, 401, { error: "invalid_client", error_description: "client_id o client_secret no valen" });
      }
      if (params.grant_type === "authorization_code") {
        const autorizacion = datos.codigos.get(params.code);
        if (!autorizacion) return json(res, 400, { error: "invalid_request", error_description: "code no válido" });
        if (autorizacion.usado) return json(res, 400, { error: "invalid_request", error_description: "code ya usado" });
        if (params.redirect_uri !== autorizacion.redireccion) {
          return json(res, 400, { error: "invalid_request", error_description: "redirect_uri no coincide" });
        }
        autorizacion.usado = true;
        const esOrg = autorizacion.scope.includes("w_organization_social");
        const access = (esOrg ? (tokenOrg ?? token) : token);
        return json(res, 200, {
          access_token: access,
          expires_in: 5_184_000,
          refresh_token: esOrg ? "refresh-org" : "refresh-personal",
          scope: autorizacion.scope,
        });
      }
      if (params.grant_type === "refresh_token") {
        if (!String(params.refresh_token ?? "").startsWith("refresh-")) {
          return json(res, 400, { error: "invalid_grant", error_description: "refresh_token no válido" });
        }
        return json(res, 200, { access_token: tokenRenovado ?? token, expires_in: 5_184_000 });
      }
      return json(res, 400, { error: "unsupported_grant_type" });
    }

    // La API REST de LinkedIn exige `LinkedIn-Version` (seis cifras, año y mes) y el protocolo 2.0.0; y el borrado de
    // un post, además, `X-RestLi-Method: DELETE`. Si no, contesta 400/426. Sin estas comprobaciones, una regresión en
    // las cabeceras pasaría las pruebas y solo se vería contra LinkedIn de verdad.
    if (ruta.startsWith("/rest/")) {
      if (!/^\d{6}$/.test(String(req.headers["linkedin-version"] ?? ""))) {
        return error(res, 400, "falta LinkedIn-Version (AAAAAM)");
      }
      if (String(req.headers["x-restli-protocol-version"] ?? "") !== "2.0.0") {
        return error(res, 400, "falta X-Restli-Protocol-Version: 2.0.0");
      }
      if (req.method === "DELETE" && String(req.headers["x-restli-method"] ?? "").toUpperCase() !== "DELETE") {
        return error(res, 400, "falta X-RestLi-Method: DELETE");
      }
    }

    // La subida de la imagen va sin comprobar el token: LinkedIn usa su propia URL firmada.
    if (req.method === "PUT" && ruta.startsWith("/subidas/")) {
      datos.imagenes.push({ ruta, bytes: Buffer.isBuffer(cuerpoPedido) ? cuerpoPedido.length : 0 });
      res.writeHead(201, { "Content-Length": "0" });
      res.end();
      return;
    }
    if (!aceptados.has(enviado)) return error(res, 401, "token no válido");

    if (req.method === "GET" && ruta === "/v2/userinfo") {
      const p = datos.perfiles.get(enviado);
      if (!p) return error(res, 401, "sin perfil");
      return json(res, 200, { sub: p.sub, name: p.name });
    }

    if (req.method === "POST" && ruta === "/v2/ugcPosts") {
      if (!datos.perfiles.has(enviado)) return error(res, 403, "solo el perfil publica por ugcPosts");
      const urn = `urn:li:share:${7000000000000 + datos.posts.length}`;
      datos.posts.push({ urn, por: "v2", cuerpo: cuerpoPedido });
      res.writeHead(201, { "Content-Type": "application/json", "x-restli-id": urn });
      res.end(JSON.stringify({ id: urn }));
      return;
    }

    if (req.method === "DELETE" && ruta.startsWith("/v2/ugcPosts/")) {
      const urn = decodeURIComponent(ruta.slice("/v2/ugcPosts/".length));
      if (!datos.posts.some((p) => p.urn === urn && p.por === "v2")) return error(res, 404, "no existe");
      datos.borrados.push({ urn, por: "v2" });
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.method === "GET" && ruta === "/rest/organizationAcls") {
      if (enviado !== tokenOrg) return error(res, 403, "esa página no es tuya");
      return json(res, 200, {
        elements: datos.roles.map((r) => ({ role: r.role, state: "APPROVED", organization: `urn:li:organization:${r.id}` })),
      });
    }

    if (req.method === "GET" && /^\/rest\/organizations\/\d+$/.test(ruta)) {
      const id = ruta.split("/").pop();
      const pagina = datos.paginas[id] ?? datos.paginas[Number(id)];
      if (enviado !== tokenOrg || !pagina) return error(res, 404, "no existe esa página");
      return json(res, 200, pagina);
    }

    if (req.method === "GET" && ruta.startsWith("/rest/networkSizes/")) {
      if (enviado !== tokenOrg) return error(res, 403, "no");
      return json(res, 200, { firstDegreeSize: 42 });
    }

    if (req.method === "POST" && ruta === "/rest/images") {
      if (url.searchParams.get("action") !== "initializeUpload") return error(res, 400, "falta action=initializeUpload");
      const dueno = cuerpoPedido?.initializeUploadRequest?.owner ?? "";
      const urn = `urn:li:image:C4E22AQ${datos.subidas.length + 1}`;
      datos.subidas.push({ dueno, urn });
      return json(res, 200, {
        value: { uploadUrlExpiresAt: Date.now() + 600_000, uploadUrl: `${base}/subidas/${datos.subidas.length}`, image: urn },
      });
    }

    if (req.method === "POST" && ruta === "/rest/posts") {
      const autor = String(cuerpoPedido?.author ?? "");
      const esPagina = autor.startsWith("urn:li:organization:");
      if (esPagina && enviado !== tokenOrg) return error(res, 403, "esa página no es tuya");
      if (!esPagina && enviado !== token) return error(res, 403, "ese perfil no es tuyo");
      const urn = `urn:li:share:${8000000000000 + datos.posts.length}`;
      datos.posts.push({ urn, por: "rest", autor, cuerpo: cuerpoPedido });
      res.writeHead(201, { "Content-Type": "application/json", "x-restli-id": urn });
      res.end(JSON.stringify({ id: urn }));
      return;
    }

    if (req.method === "DELETE" && ruta.startsWith("/rest/posts/")) {
      const urn = decodeURIComponent(ruta.slice("/rest/posts/".length));
      if (!datos.posts.some((p) => p.urn === urn && p.por === "rest")) return error(res, 404, "no existe");
      datos.borrados.push({ urn, por: "rest" });
      res.writeHead(204);
      res.end();
      return;
    }

    return error(res, 404, `sin ruta: ${req.method} ${ruta}`);
  });

  let base = "";
  await new Promise((resolve) => servidor.listen(0, "127.0.0.1", resolve));
  const puerto = servidor.address().port;
  base = `http://127.0.0.1:${puerto}`;

  return {
    url: base,
    puerto,
    cliente: app,
    datos,
    cerrar: () => new Promise((resolve) => servidor.close(resolve)),
  };
}

// Suelto, para probar la CLI a mano: node test/simulador.mjs
if (import.meta.url === `file://${process.argv[1]}`) {
  const sim = await crearSimulador({ token: "fake-personal", tokenOrg: "fake-org" });
  console.log(`LinkedIn de juguete en ${sim.url} (token personal «fake-personal», de páginas «fake-org», app «${sim.cliente.id}»)`);
}
