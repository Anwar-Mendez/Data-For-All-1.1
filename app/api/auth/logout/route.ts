// app/api/auth/logout/route.ts
//
// Cierra la sesión borrando la cookie firmada. La cookie es HttpOnly,
// así que el cliente no puede borrarla por su cuenta: necesita este endpoint.
//
// Solo POST y solo con intención de mismo origen: un sitio externo no debe
// poder cerrar la sesión del administrador con una navegación de nivel
// superior (SameSite=Lax la permite) ni con un formulario cruzado.

import { NextResponse } from "next/server";

import { hasSameOriginIntent } from "@/lib/request-origin";
import { SESSION_COOKIE } from "@/lib/session";

export async function POST(request: Request) {
  if (!hasSameOriginIntent(request)) {
    return NextResponse.json(
      { error: "Origen no autorizado para cerrar la sesión." },
      { status: 403 },
    );
  }

  const response = NextResponse.json({ ok: true });
  response.cookies.set({
    name: SESSION_COOKIE,
    value: "",
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 0,
  });
  return response;
}
