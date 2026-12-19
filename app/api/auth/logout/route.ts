// app/api/auth/logout/route.ts
//
// Cierra la sesión borrando la cookie firmada. La cookie es HttpOnly,
// así que el cliente no puede borrarla por su cuenta: necesita este endpoint.

import { NextResponse } from "next/server";

import { SESSION_COOKIE } from "@/lib/session";

export async function POST() {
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

/** También aceptamos GET para poder cerrar sesión desde un enlace simple. */
export async function GET() {
  return POST();
}
