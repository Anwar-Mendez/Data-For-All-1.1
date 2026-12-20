// app/api/solicitudes-acceso/route.ts
//
// Registra solicitudes de acceso al panel. No crea cuentas ni sesiones: el
// alta administrativa requiere validación institucional.
//
// La solicitud se persiste ANTES de confirmar nada en la interfaz. Se guarda
// en un JSONL local (`.data/solicitudes-acceso.jsonl`, fuera de git) porque el
// proyecto no tiene base de datos; en un despliegue serverless con sistema de
// archivos de solo lectura esta ruta responde 500 y la interfaz muestra el
// error en lugar de confirmar una solicitud que no existe. Ahí hace falta
// conectar un canal real (base de datos o correo institucional).
//
// Nunca se guarda una contraseña: el formulario no la recoge.

import { appendFile, mkdir, stat } from "node:fs/promises";
import path from "node:path";

import { NextResponse } from "next/server";
import { z } from "zod";

import { hasSameOriginIntent } from "@/lib/request-origin";
import {
  pruneRateLimitBuckets,
  rateLimit,
  rateLimitIdentity,
} from "@/lib/rate-limit";

export const runtime = "nodejs";

const solicitudSchema = z.object({
  name: z.string().trim().min(2, "nombre muy corto").max(120),
  email: z.string().trim().email().max(320),
  message: z.string().trim().max(1000).optional().default(""),
});

// `DFA_DATA_DIR=` vacío (como aparece en .env.example) debe significar "usa el
// valor por defecto": con `??` se conservaría la cadena vacía y `mkdir("")`
// fallaría con ENOENT en todas las solicitudes.
const DATA_DIR = process.env.DFA_DATA_DIR?.trim() || path.join(process.cwd(), ".data");
const STORE_FILE = path.join(DATA_DIR, "solicitudes-acceso.jsonl");

/** Tope del almacén: sin él, un atacante con muchas IPs podría llenar el disco. */
const MAX_STORE_BYTES = 5 * 1024 * 1024;

async function storeSize(): Promise<number> {
  try {
    const info = await stat(STORE_FILE);
    return info.size;
  } catch {
    return 0; // todavía no existe
  }
}

export async function POST(request: Request) {
  if (!hasSameOriginIntent(request)) {
    return NextResponse.json(
      { error: "Origen no autorizado." },
      { status: 403 },
    );
  }

  pruneRateLimitBuckets();
  const limit = rateLimit(`solicitud:${rateLimitIdentity(request)}`, 3, 60 * 60 * 1000);
  if (!limit.ok) {
    return NextResponse.json(
      { error: "Demasiadas solicitudes. Intenta más tarde." },
      { status: 429, headers: { "Retry-After": String(limit.retryAfter) } },
    );
  }

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return NextResponse.json({ error: "Solicitud inválida." }, { status: 400 });
  }

  const parsed = solicitudSchema.safeParse(payload);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Revisa tu nombre y tu correo electrónico." },
      { status: 400 },
    );
  }

  const requestId = `SOL-${Date.now().toString(36).toUpperCase()}-${Math.random()
    .toString(36)
    .slice(2, 6)
    .toUpperCase()}`;

  const record = {
    requestId,
    receivedAt: new Date().toISOString(),
    name: parsed.data.name,
    email: parsed.data.email,
    message: parsed.data.message,
    status: "pendiente" as const,
  };

  try {
    // Contiene datos personales: carpeta 0700 y archivo 0600.
    await mkdir(DATA_DIR, { recursive: true, mode: 0o700 });

    if ((await storeSize()) > MAX_STORE_BYTES) {
      console.error(
        "[solicitudes-acceso] El almacén alcanzó su tamaño máximo; se rechaza la solicitud.",
      );
      return NextResponse.json(
        {
          error:
            "No pudimos registrar tu solicitud. Escribe al administrador del sistema.",
        },
        { status: 503 },
      );
    }

    await appendFile(STORE_FILE, `${JSON.stringify(record)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
  } catch (error) {
    console.error("[solicitudes-acceso] No se pudo persistir la solicitud.", error);
    return NextResponse.json(
      {
        error:
          "No pudimos registrar tu solicitud. Intenta de nuevo o escribe al administrador del sistema.",
      },
      { status: 500 },
    );
  }

  return NextResponse.json({ ok: true, requestId }, { status: 201 });
}
