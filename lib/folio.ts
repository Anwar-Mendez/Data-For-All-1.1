// lib/folio.ts
//
// Los folios del explorador son números enteros escritos en decimal. Antes se
// usaba `Number.parseInt`, que acepta prefijos y decimales: "10001abc" se
// convertía en 10001 y "1.5" en 1, de modo que un identificador inválido abría
// un expediente que no correspondía. Aquí solo se acepta la cadena completa en
// dígitos.

const SOLO_DECIMALES = /^[0-9]+$/;

/**
 * Devuelve el folio numérico solo si TODO el identificador es decimal.
 * Cualquier sufijo, separador decimal, signo o cadena vacía devuelve `null`.
 */
export function parseFolio(id: string | null | undefined): number | null {
  if (typeof id !== "string") return null;

  const limpio = id.trim();
  if (!SOLO_DECIMALES.test(limpio)) return null;

  const numero = Number.parseInt(limpio, 10);
  return Number.isSafeInteger(numero) ? numero : null;
}
