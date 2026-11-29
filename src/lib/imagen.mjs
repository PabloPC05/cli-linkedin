// Las imágenes de un post, comprobadas antes de la vista previa: la API de LinkedIn admite JPG, PNG y GIF de menos
// de 8 MB y 36 152 320 píxeles, y un texto alternativo de hasta 4086. Sin dependencias.

import { Fallo } from "./cli.mjs";

export const MAXIMO_BYTES = 8 * 1024 * 1024;
export const MAXIMO_PIXELES = 36_152_320;
export const MAXIMO_ALT = 4086;

function tipoDe(datos) {
  if (datos.length >= 8 && datos.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "PNG";
  if (datos.length >= 3 && datos[0] === 0xff && datos[1] === 0xd8 && datos[2] === 0xff) return "JPEG";
  if (datos.length >= 6 && ["GIF87a", "GIF89a"].includes(datos.subarray(0, 6).toString("latin1"))) return "GIF";
  return null;
}

function tamanoJpeg(datos) {
  let i = 2;
  while (i + 9 < datos.length) {
    if (datos[i] !== 0xff) return null;
    const marcador = datos[i + 1];
    // SOF0..SOF15 llevan el tamaño, salvo DHT (C4), JPG (C8) y DAC (CC).
    if (marcador >= 0xc0 && marcador <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marcador)) {
      return { alto: datos.readUInt16BE(i + 5), ancho: datos.readUInt16BE(i + 7) };
    }
    i += 2 + datos.readUInt16BE(i + 2);
  }
  return null;
}

function dimensiones(tipo, datos) {
  if (tipo === "PNG") return datos.length >= 24 ? { ancho: datos.readUInt32BE(16), alto: datos.readUInt32BE(20) } : null;
  if (tipo === "GIF") return datos.length >= 10 ? { ancho: datos.readUInt16LE(6), alto: datos.readUInt16LE(8) } : null;
  return tamanoJpeg(datos);
}

/** Comprueba una imagen (ya leída) y devuelve su descripción: { tipo, bytes, ancho, alto }. */
export function comprobarImagen(datos, nombre = "") {
  const de = nombre ? ` (${nombre})` : "";
  if (datos.length === 0) throw new Fallo(`la imagen${de} está vacía`, 2);
  if (datos.length > MAXIMO_BYTES) {
    throw new Fallo(`la imagen${de} ocupa ${(datos.length / 1048576).toFixed(1)} MB; el máximo es ${MAXIMO_BYTES / 1048576} MB`, 2);
  }
  const tipo = tipoDe(datos);
  if (!tipo) throw new Fallo(`formato de imagen no admitido${de}: solo JPG, PNG o GIF`, 2);
  const t = dimensiones(tipo, datos);
  if (!t || !t.ancho || !t.alto) throw new Fallo(`no pude leer las dimensiones de la imagen${de}`, 2);
  if (t.ancho * t.alto >= MAXIMO_PIXELES) {
    throw new Fallo(`la imagen${de} tiene ${t.ancho}×${t.alto} píxeles; LinkedIn admite menos de ${MAXIMO_PIXELES}`, 2);
  }
  return { tipo, bytes: datos.length, ancho: t.ancho, alto: t.alto };
}

/** La línea de la vista previa. */
export function describirImagen(info, altText) {
  const kb = Math.round(info.bytes / 1024);
  return `Imagen: ${info.tipo} ${info.ancho}×${info.alto}, ${kb} KB. Texto alternativo: ${altText || "(ninguno)"}`;
}
