// lib/request-origin.ts
//
// ¿La petición pretende venir de nuestro propio origen?
//
// Sin esta comprobación, un sitio externo puede provocar acciones con la
// sesión de la víctima: SameSite=Lax permite navegaciones de nivel superior y
// los formularios cruzados envían POST con las cookies.
//
// Se compara el `Origin` con el `Host` recibido. Cuando no hay `Origin`
// (herramientas de línea de comandos, navegación directa) se exige
// `Sec-Fetch-Site: same-origin` o `none`; si tampoco está, se rechaza.

export function hasSameOriginIntent(request: Request): boolean {
  const origin = request.headers.get("origin");
  const host = request.headers.get("host");

  if (origin) {
    if (!host) return false;
    try {
      return new URL(origin).host === host;
    } catch {
      return false;
    }
  }

  const site = request.headers.get("sec-fetch-site");
  return site === "same-origin" || site === "none";
}
