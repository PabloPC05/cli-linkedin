// Lo común de la CLI `linkedin`: leer opciones, resolver el subcomando, sanear los errores y salir con códigos
// estables. Sin dependencias. Requiere Node.js >= 22.

import { readFileSync } from "node:fs";

/** Un error con código de salida estable: 1 LinkedIn o la herramienta, 2 uso/configuración, 3 red. */
export class Fallo extends Error {
  constructor(mensaje, codigo = 1) {
    super(mensaje);
    this.codigo = codigo;
  }
}

const secretos = new Set();

/**
 * Registra una cadena sensible (un token, un secreto de la app) para ocultarla siempre en la salida de errores. Sin
 * mínimo de longitud: un secreto corto se enmascara igual, que para eso está.
 */
export function registrarSecreto(valor) {
  if (typeof valor !== "string" || valor === "") return;
  secretos.add(valor);
}

/** Quita cualquier secreto conocido de un texto que vaya a salir por stderr. */
export function sanear(texto) {
  let s = String(texto ?? "");
  for (const variable of ["LINKEDIN_TOKEN", "LINKEDIN_TOKEN_ORG", "LINKEDIN_CLIENT_SECRET", "LINKEDIN_CREDENCIAL", "LINKEDIN_CREDENCIAL_ORG"]) {
    const valor = process.env[variable];
    if (valor) registrarSecreto(valor);
  }
  for (const secreto of secretos) s = s.split(secreto).join("[oculto]");
  return s.replace(/Bearer\s+[A-Za-z0-9._~+/=-]{12,}/gi, "Bearer [oculto]");
}

/** Una línea: espacios seguidos y saltos pasan a uno, recortada a `max` caracteres con «…». */
export function enUnaLinea(texto, max = 160) {
  const t = String(texto ?? "").replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/**
 * Lee las opciones de un comando. `def` dice cuáles hay: { nombre: "bool" | "valor" | "lista" | "entero" }.
 * - `--nombre valor` o `--nombre=valor`; una "lista" se da repitiendo la opción (o con comas);
 * - los guiones de una opción valen como guion bajo (`--image-base64` es `image_base64`);
 * - `-` suelto es un posicional (leer de stdin); `--` termina las opciones.
 */
export function analizar(tokens, def, uso = "") {
  const pos = [];
  const op = {};
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t === "--") {
      pos.push(...tokens.slice(i + 1));
      break;
    }
    if (!t.startsWith("--")) {
      pos.push(t);
      continue;
    }
    const igual = t.indexOf("=");
    const nombre = (igual === -1 ? t.slice(2) : t.slice(2, igual)).replace(/-/g, "_");
    const tipo = def[nombre];
    if (!tipo) {
      const validas = Object.keys(def).map(o => `--${o.replace(/_/g, "-")}`);
      throw new Fallo(`opción desconocida --${nombre}.${validas.length ? ` Opciones: ${validas.join(", ")}.` : ""}${uso ? ` ${uso}` : ""}`, 2);
    }
    if (tipo === "bool") {
      op[nombre] = true;
      continue;
    }
    const valor = igual === -1 ? tokens[++i] : t.slice(igual + 1);
    if (valor === undefined) throw new Fallo(`--${nombre} necesita un valor`, 2);
    if (tipo === "entero") {
      const n = Number(valor);
      if (!Number.isInteger(n) || n < 0) throw new Fallo(`--${nombre} tiene que ser un entero`, 2);
      op[nombre] = n;
    } else if (tipo === "lista") {
      op[nombre] = [...(op[nombre] ?? []), ...String(valor).split(",").map(s => s.trim()).filter(Boolean)];
    } else {
      op[nombre] = valor;
    }
  }
  return { pos, op };
}

// --- subcomandos: alias en inglés y errores que corrigen (los mismos que el resto de las CLIs del autor) ------------
const SINONIMOS = {
  search: ["buscar"], find: ["buscar"], query: ["buscar"],
  read: ["leer", "ver"], show: ["leer", "ver"], cat: ["leer", "ver"], get: ["leer", "ver"], view: ["leer", "ver"], open: ["leer", "ver"],
  list: ["lista", "listar", "eventos", "buscar"], ls: ["lista", "listar", "eventos", "buscar"], lista: ["listar", "eventos", "buscar"],
  lists: ["listas"], events: ["eventos"], calendars: ["calendarios"], recent: ["recientes"], history: ["historial"], links: ["enlaces"],
  status: ["estado"], accounts: ["cuentas"], folders: ["carpetas", "libretas"], drafts: ["borradores"], rules: ["reglas"],
  attachments: ["adjuntos"], attachment: ["adjunto"], thread: ["hilo"], birthdays: ["cumples"], slots: ["huecos"], free: ["huecos"],
  create: ["crear"], add: ["crear"], new: ["nueva", "crear"], edit: ["editar"], update: ["editar", "actualizar"],
  move: ["mover"], mv: ["mover"], copy: ["copiar"], cp: ["copiar"], upload: ["subir"], send: ["enviar"], reply: ["responder"],
  forward: ["reenviar"], archive: ["archivar"], mark: ["marcar"], label: ["etiquetar"], ask: ["preguntar"],
  done: ["completar"], complete: ["completar"], publish: ["publicar"], write: ["escribir"], recover: ["recuperar"], restore: ["recuperar"]
};

/** ¿Es la petición de ayuda? (`--help`, `-h`, `help`, `ayuda`) */
export const esAyuda = orden => ["--help", "-h", "help", "ayuda"].includes(orden);

const distancia = (a, b) => {
  const f = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) f[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      f[i][j] = Math.min(f[i - 1][j] + 1, f[i][j - 1] + 1, f[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return f[a.length][b.length];
};

/**
 * El subcomando que pide `dado`: él mismo si está en `tabla`; si no, su alias (SINONIMOS, o los `extras` de la CLI:
 * { palabra: ["comando", …] }) que exista allí. Si no hay ninguno, un error de uso (código 2) en una línea:
 * «no existe «X»; ¿querías `linkedin status`? Comandos: …».
 */
export function resolverOrden(cli, dado, tabla, extras = {}) {
  const nombres = Object.keys(tabla);
  if (Object.hasOwn(tabla, dado)) return dado;
  const clave = String(dado ?? "").toLowerCase().replace(/^-+/, "");
  const alias = (extras[clave] ?? SINONIMOS[clave] ?? []).find(c => Object.hasOwn(tabla, c));
  if (alias) return alias;
  const cercano = nombres.find(n => clave.length >= 3 && (n.startsWith(clave) || clave.startsWith(n) || distancia(clave, n) <= 2));
  const todos = `${nombres.slice(0, 16).join(", ")}${nombres.length > 16 ? ", …" : ""}`;
  throw new Fallo(`no existe «${dado}»${cercano ? `; ¿querías \`${cli} ${cercano}\`?` : "."} Comandos: ${todos} (${cli} --help).`, 2);
}

/** Todo lo que llega por stdin, como texto. */
export function leerStdin() {
  try {
    return readFileSync(0, "utf8");
  } catch {
    return "";
  }
}

/** Un texto dado como valor: `-` es stdin; con `archivo`, el contenido de ese archivo. */
export function textoDe(valor, archivo) {
  if (archivo !== undefined) {
    try {
      return readFileSync(archivo, "utf8");
    } catch (e) {
      throw new Fallo(`no pude leer ${archivo} (${e.code ?? e.message})`, 2);
    }
  }
  return valor === "-" ? leerStdin() : valor;
}

/** Imprime JSON con sangría (para `--json` y `jq`). Devuelve 0, el código de salida. */
export function imprimirJson(valor) {
  process.stdout.write(`${JSON.stringify(valor, null, 2)}\n`);
  return 0;
}

/** `nombre: mensaje` por stderr y el código del Fallo (3 si no lo es). Pone la salida de `principal(argv)`. */
export async function ejecutarCli(nombre, principal) {
  try {
    process.exitCode = await principal(process.argv.slice(2));
  } catch (error) {
    if (error?.code === "EPIPE") return; // `| head` cerró la tubería: no es un error
    process.stderr.write(`${nombre}: ${sanear(error.message ?? error)}\n`);
    process.exitCode = error instanceof Fallo ? error.codigo : 3;
  }
}

// Si stdout se cierra antes de tiempo (`| head`), se acaba sin ruido.
process.stdout.on("error", e => {
  if (e.code === "EPIPE") process.exit(process.exitCode ?? 0);
  throw e;
});
