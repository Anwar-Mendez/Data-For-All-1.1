// app/api/auth/login/route.ts
//
// Autenticación del panel administrativo.
// Valida contra las variables de entorno y emite una cookie HttpOnly firmada.
// Si faltan credenciales configuradas responde 503 (falla cerrado): nunca
// acepta credenciales por defecto.

import { NextResponse } from "next/server";
import { z } from "zod";

import { pruneRateLimitBuckets, rateLimit, rateLimitIdentity } from "@/lib/rate-limit";
import {
  SESSION_COOKIE,
  SESSION_MAX_AGE,
  resolveSigningKey,
  safeEqual,
  signSession,
} from "@/lib/session";

const loginSchema = z.object({
  email: z.string().trim().email().max(320),
  password: z.string().min(1).max(200),
});

const GENERIC_ERROR = "Correo o contraseña incorrectos.";

export async function POST(request: Request) {
  pruneRateLimitBuckets();

  // La identidad no la elige el cliente: ver rateLimitIdentity.
  const limit = rateLimit(`login:${rateLimitIdentity(request)}`);
  if (!limit.ok) {
    return NextResponse.json(
      { error: "Demasiados intentos. Intenta de nuevo en unos minutos." },
      { status: 429, headers: { "Retry-After": String(limit.retryAfter) } },
    );
  }

  const adminEmail = process.env.DFA_ADMIN_EMAIL?.trim();
  const adminPassword = process.env.DFA_ADMIN_PASSWORD;

  // El material de firma se deriva del secreto y de la cuenta vigente: cambiar
  // la contraseña o el correo invalida las sesiones ya emitidas.
  const signingKey = await resolveSigningKey();

  if (!signingKey || !adminEmail || !adminPassword) {
    console.error(
      "Login no configurado: revisa AUTH_SECRET, DFA_ADMIN_EMAIL y DFA_ADMIN_PASSWORD.",
    );
    return NextResponse.json(
      { error: "El servicio de acceso no está configurado." },
      { status: 503 },
    );
  }

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return NextResponse.json({ error: GENERIC_ERROR }, { status: 400 });
  }

  const parsed = loginSchema.safeParse(payload);
  if (!parsed.success) {
    return NextResponse.json({ error: GENERIC_ERROR }, { status: 400 });
  }

  const { email, password } = parsed.data;

  // Se comparan ambos campos siempre (sin cortocircuito) para no filtrar
  // por tiempo si el correo existe o no.
  const [emailOk, passwordOk] = await Promise.all([
    safeEqual(email.toLowerCase(), adminEmail.toLowerCase()),
    safeEqual(password, adminPassword),
  ]);

  if (!emailOk || !passwordOk) {
    return NextResponse.json({ error: GENERIC_ERROR }, { status: 401 });
  }

  const token = await signSession(
    {
      email: adminEmail,
      role: "admin",
      exp: Math.floor(Date.now() / 1000) + SESSION_MAX_AGE,
    },
    signingKey,
  );

  const response = NextResponse.json({ ok: true, email: adminEmail });
  response.cookies.set({
    name: SESSION_COOKIE,
    value: token,
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_MAX_AGE,
  });

  return response;
}
