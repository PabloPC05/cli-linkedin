// El estado local de la CLI, en `~/.linkedin` (o `LINKEDIN_ESTADO`):
//
//   pendientes/<código>.json   lo que dejó una vista previa, con caducidad y de un solo uso
//   pendientes/<código>.img    la imagen copiada, para publicarla después sin depender del archivo original
//   historial.json             lo publicado desde esta CLI, con su URN y por qué API se borra
//   contador.json              cuántos posts se han publicado hoy (el límite de seguridad)
//
// No lleva credenciales: nada de aquí tiene el token. Sin dependencias.

import { readFileSync, writeFileSync, mkdirSync, rmSync, renameSync, readdirSync, lstatSync, statSync, unlinkSync, openSync, closeSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";
import { Fallo } from "./cli.mjs";

/** Cuánto vale una vista previa (10 minutos). */
export const VIGENCIA_MS = 600_000;
/** Cuántos posts se recuerdan y cuántos se pueden publicar al día. */
const MAXIMO_HISTORIAL = 100;
export const MAXIMO_AL_DIA = 10;
const CODIGO = /^[0-9a-f]{32}$/;

/** `LINKEDIN_ESTADO` (para las pruebas o para otra carpeta) o `~/.linkedin`; se crea sin permiso para los demás. */
export function carpeta() {
  const propia = (process.env.LINKEDIN_ESTADO ?? "").trim();
  const dir = propia || join(homedir(), ".linkedin");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

const pendientes = () => join(carpeta(), "pendientes");
const historialRuta = () => join(carpeta(), "historial.json");
const contadorRuta = () => join(carpeta(), "contador.json");

function leerJson(ruta, porDefecto) {
  try {
    return JSON.parse(readFileSync(ruta, "utf8"));
  } catch {
    return porDefecto;
  }
}

function escribirJson(ruta, valor, modo = 0o600) {
  mkdirSync(dirname(ruta), { recursive: true, mode: 0o700 });
  const temporal = `${ruta}.${process.pid}.tmp`;
  writeFileSync(temporal, `${JSON.stringify(valor, null, 2)}\n`, { mode: modo });
  renameSync(temporal, ruta);
}

/** Borra las vistas previas caducadas (se llama al guardar una nueva; no hace falta un barrido aparte). */
function limpiarPendientes() {
  const dir = pendientes();
  let nombres;
  try {
    nombres = readdirSync(dir);
  } catch {
    return;
  }
  const ahora = Date.now();
  for (const nombre of nombres) {
    const ruta = join(dir, nombre);
    try {
      const st = lstatSync(ruta);
      if (!st.isFile()) continue;
      if (ahora - st.mtimeMs > VIGENCIA_MS) unlinkSync(ruta);
    } catch {
      /* ya no está */
    }
  }
}

/**
 * Guarda una vista previa y devuelve su código de un solo uso (32 hex). `datos.imagen` es el contenido de la imagen,
 * que se copia al lado para que el archivo original pueda desaparecer entre los dos comandos.
 */
export function guardarPendiente(datos) {
  limpiarPendientes();
  const codigo = randomBytes(16).toString("hex");
  const dir = pendientes();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const imagen = datos.imagen;
  let archivo = "";
  if (imagen?.contenido) {
    archivo = `${codigo}.img`;
    const ruta = join(dir, archivo);
    const descriptor = openSync(ruta, "w", 0o600);
    try {
      writeFileSync(descriptor, imagen.contenido);
    } finally {
      closeSync(descriptor);
    }
  }
  const { imagen: _, ...resto } = datos;
  escribirJson(join(dir, `${codigo}.json`), {
    ...resto,
    ...(imagen
      ? {
          imagen: {
            archivo,
            altText: imagen.altText ?? "",
            tipo: imagen.tipo,
            bytes: imagen.bytes,
            ancho: imagen.ancho,
            alto: imagen.alto,
          },
        }
      : {}),
    creado: new Date().toISOString(),
  });
  return codigo;
}

/** Saca la vista previa de un código (y la borra: es de un solo uso). Falla si no existe, se usó o caducó. */
export function tomarPendiente(codigo, tipo) {
  if (!CODIGO.test(String(codigo ?? ""))) throw new Fallo("código de publicación no válido (32 caracteres hexadecimales)", 2);
  const dir = pendientes();
  const ruta = join(dir, `${codigo}.json`);
  let pendiente;
  try {
    pendiente = JSON.parse(readFileSync(ruta, "utf8"));
  } catch {
    throw new Fallo("el código no existe, ya se usó o ha caducado; genera una vista previa nueva", 1);
  }
  try {
    if (Date.now() - statSync(ruta).mtimeMs > VIGENCIA_MS) {
      unlinkSync(ruta);
      throw new Fallo("el código ha caducado (vale 10 minutos); genera una vista previa nueva", 1);
    }
  } catch (e) {
    if (e instanceof Fallo) throw e;
  }
  rmSync(ruta, { force: true });
  if (pendiente?.tipo !== tipo) throw new Fallo("ese código no corresponde a esta acción", 1);
  return pendiente;
}

/** La imagen que dejó una vista previa (ya copiada), o null. */
export function imagenDe(pendiente) {
  if (!pendiente?.imagen?.archivo) return null;
  try {
    return readFileSync(join(pendientes(), pendiente.imagen.archivo));
  } catch {
    throw new Fallo("la imagen de la vista previa ya no está; genera la vista previa otra vez", 1);
  }
}

/** Lo publicado desde esta CLI, de lo más antiguo a lo más reciente. */
export function historial() {
  const lista = leerJson(historialRuta(), []);
  return Array.isArray(lista) ? lista.filter((e) => e && typeof e === "object" && typeof e.urn === "string") : [];
}

export function registrar(entrada) {
  const lista = [...historial(), entrada].slice(-MAXIMO_HISTORIAL);
  escribirJson(historialRuta(), lista);
}

export function olvidar(urn) {
  escribirJson(historialRuta(), historial().filter((e) => e.urn !== urn));
}

/** Cuántos posts se admiten al día (`LINKEDIN_MAX_POSTS_DIA`, 10 por defecto). */
export function limiteAlDia() {
  const n = Number(process.env.LINKEDIN_MAX_POSTS_DIA ?? MAXIMO_AL_DIA);
  return Number.isFinite(n) && Number.isInteger(n) && n > 0 ? n : MAXIMO_AL_DIA;
}

/** Suma uno al contador del día y lo devuelve; si se pasa del límite, la publicación ya no se hace. */
export function sumarHoy() {
  const dia = new Date().toISOString().slice(0, 10);
  const actual = leerJson(contadorRuta(), { dia: "", n: 0 });
  const n = (actual?.dia === dia && Number.isInteger(actual?.n) ? actual.n : 0) + 1;
  escribirJson(contadorRuta(), { dia, n });
  return n;
}
