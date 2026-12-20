// lib/safe-redirect.ts
//
// Resuelve el destino de un `?next=` sin permitir salir del sitio.
//
// Una comprobación ingenua ("empieza por / y no por //") no basta: los
// navegadores normalizan la URL antes de navegar. `/.//evil.example` pasa ese
// filtro pero la normalización deja `//evil.example`, que es una referencia
// protocol-relativa y termina en otro host. Lo mismo ocurre con barras
// invertidas (`/\evil.example`) y con espacios o caracteres de control.

/**
 * Ruta interna utilizable por el router: una sola barra inicial, sin barras
 * invertidas ni espacios (el navegador los reinterpreta al navegar).
 */
export function isInternalPath(path: string): boolean {
  if (!path.startsWith("/")) return false;
  if (path.startsWith("//")) return false;
  if (path.includes("\\")) return false;
  if (/\s/.test(path)) return false;
  if (/[\u0000-\u001f\u007f]/.test(path)) return false;
  return true;
}

/**
 * Devuelve una ruta del propio origen o el fallback.
 *
 * `nextParam` es el valor crudo del parámetro (ya decodificado por
 * URLSearchParams). Se resuelve contra el origen actual y solo se acepta si el
 * origen resultante coincide y la ruta final es interna.
 */
export function resolveInternalRedirect(
  nextParam: string | null | undefined,
  origin: string,
  fallback = "/admin",
): string {
  if (!nextParam) return fallback;

  let resolved: URL;
  try {
    resolved = new URL(nextParam, origin);
  } catch {
    return fallback;
  }

  if (resolved.origin !== origin) return fallback;

  const candidate = `${resolved.pathname}${resolved.search}${resolved.hash}`;

  return isInternalPath(candidate) ? candidate : fallback;
}
