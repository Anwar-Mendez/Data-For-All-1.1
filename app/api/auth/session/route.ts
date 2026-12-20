// app/api/auth/session/route.ts
//
// Informa si hay sesión activa. La cookie es HttpOnly, así que el cliente
// (navbar, panel) no puede leerla directamente: debe preguntar aquí.

import { NextResponse } from "next/server";

import { SESSION_COOKIE, verifySession } from "@/lib/session";

export async function GET(request: Request) {
  const cookieHeader = request.headers.get("cookie") ?? "";
  const token = cookieHeader
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${SESSION_COOKIE}=`))
    ?.slice(SESSION_COOKIE.length + 1);

  const session = await verifySession(
    token,
    process.env.AUTH_SECRET,
    process.env.DFA_ADMIN_EMAIL,
  );

  return NextResponse.json(
    {
      authenticated: session !== null,
      email: session?.email ?? null,
      role: session?.role ?? null,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
