// proxy.ts
//
// Antes era un middleware "neutral" que dejaba pasar todo: ahora protege el
// panel de administración. En Next 16 el middleware se llama `proxy`.
//
// Se verifica la cookie firmada en el borde; si no es válida se redirige a
// /login conservando la ruta original en `?next=`.

import { NextResponse, type NextRequest } from "next/server";

import { SESSION_COOKIE, resolveSigningKey, verifySession } from "@/lib/session";

export async function proxy(request: NextRequest) {
  // El material de firma se deriva de la configuración vigente: si la cuenta o
  // la contraseña cambian (o faltan), las cookies anteriores dejan de valer.
  const signingKey = await resolveSigningKey();

  const session = await verifySession(
    request.cookies.get(SESSION_COOKIE)?.value,
    signingKey,
  );

  if (session) {
    return NextResponse.next();
  }

  const loginUrl = request.nextUrl.clone();
  const requestedPath = `${request.nextUrl.pathname}${request.nextUrl.search}`;

  loginUrl.pathname = "/login";
  loginUrl.search = "";
  loginUrl.searchParams.set("next", requestedPath);

  return NextResponse.redirect(loginUrl);
}

export const config = {
  matcher: ["/admin/:path*"],
};
