// app/api/solicitudes-acceso/route.ts
//
// Registra solicitudes de acceso al panel. No crea cuentas ni sesiones: el
// alta administrativa requiere validación institucional.
//
// La solicitud se persiste ANTES de confirmar nada en la interfaz. Se guarda
// en un JSONL local (`.data/solicitudes-acceso.jsonl`, fuera de git) porque el
// proyecto no tiene base de datos.
//
// Nunca se guarda una contraseña: el formulario no la recoge.

import { mkdir, open, readdir, rename, stat } from "node:fs/promises";
import path from "node:path";

import { NextResponse } from "next/server";
import { z } from "zod";

import { hasSameOriginIntent } from "@/lib/request-origin";
import { BodyTooLargeError, readJsonBody } from "@/lib/request-body";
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

/** Tope para el JSON completo; sobra para los máximos del esquema y su escapado. */
const MAX_REQUEST_BODY_BYTES = 16 * 1024;

// `DFA_DATA_DIR=` vacío (como aparece en .env.example) debe significar "usa el
// valor por defecto": con `??` se conservaría la cadena vacía y `mkdir("")`
// fallaría con ENOENT en todas las solicitudes.
const DATA_DIR = process.env.DFA_DATA_DIR?.trim() || path.join(process.cwd(), ".data");
const STORE_FILE = path.join(DATA_DIR, "solicitudes-acceso.jsonl");

/** Al llegar a este tamaño el almacén activo se archiva y se empieza uno nuevo. */
const MAX_STORE_BYTES = 5 * 1024 * 1024;

/**
 * Tope agregado del directorio (activo + archivados). Sin él, las rotaciones
 * podían seguir acumulando archivos hasta agotar el volumen.
 */
const MAX_TOTAL_BYTES = 50 * 1024 * 1024;

/** Error tipado para distinguir la cuota alcanzada de un fallo de escritura. */
class CuotaAlcanzadaError extends Error {}

/**
 * Vercel monta un sistema de archivos efímero: la escritura funciona y se
 * devuelve folio, pero el registro desaparece al reciclar la instancia. Aceptar
 * la solicitud ahí sería prometer algo que no se puede cumplir, así que se
 * rechaza salvo que el operador haya configurado un directorio persistente.
 */
function almacenamientoEfimero(): boolean {
  return Boolean(process.env.VERCEL) && !process.env.DFA_DATA_DIR?.trim();
}

/**
 * Cola de escritura en proceso: evita que dos peticiones concurrentes
 * intercalen líneas o que la comprobación de tamaño y el append se pisen.
 * (Entre instancias distintas hace falta un almacén externo; ver README.)
 */
let cola: Promise<unknown> = Promise.resolve();

/** Aviso de permisos ya emitido (para no repetirlo en cada solicitud). */
let permisosAvisados = false;

function enCola<T>(tarea: () => Promise<T>): Promise<T> {
  const ejecucion = cola.then(tarea, tarea);
  cola = ejecucion.then(
    () => undefined,
    () => undefined,
  );
  return ejecucion;
}

async function tamanoActual(): Promise<number> {
  try {
    const info = await stat(STORE_FILE);
    return info.size;
  } catch {
    return 0; // todavía no existe
  }
}

/** Suma del archivo activo y de todos los archivados del directorio. */
async function totalAlmacenado(): Promise<number> {
  let entradas: string[];
  try {
    entradas = await readdir(DATA_DIR);
  } catch {
    return 0;
  }

  let total = 0;
  for (const nombre of entradas) {
    if (!nombre.startsWith("solicitudes-acceso") || !nombre.endsWith(".jsonl")) continue;
    try {
      total += (await stat(path.join(DATA_DIR, nombre))).size;
    } catch {
      // El archivo pudo desaparecer entre el listado y el stat.
    }
  }
  return total;
}

/** Aparta el archivo lleno con un nombre con fecha; nunca borra registros. */
async function archivar(): Promise<void> {
  const destino = path.join(
    DATA_DIR,
    `solicitudes-acceso-${new Date().toISOString().replace(/[:.]/g, "-")}.jsonl`,
  );
  try {
    await rename(STORE_FILE, destino);
    console.warn(`[solicitudes-acceso] Almacén archivado en ${destino}.`);
  } catch (error) {
    // ENOENT: no había nada que archivar. Cualquier otro error debe verse.
    if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") throw error;
  }
}

/**
 * Persiste el registro.
 *
 * - La escritura se hace en un único `write` sobre un descriptor abierto en
 *   modo append (O_APPEND), de modo que el registro llega completo.
 * - Si el archivo quedó con una línea a medias por una caída anterior, se
 *   cierra con "\n" antes de añadir: no se trunca ni se destruye evidencia.
 * - `sync()` garantiza que el dato esté en disco antes de responder.
 */
async function persistir(registro: unknown): Promise<void> {
  await mkdir(DATA_DIR, { recursive: true, mode: 0o700 });

  if ((await totalAlmacenado()) >= MAX_TOTAL_BYTES) {
    throw new CuotaAlcanzadaError("cuota total del almacén alcanzada");
  }

  if ((await tamanoActual()) > MAX_STORE_BYTES) {
    await archivar();
  }

  // "a+": append para escritura y lectura, necesaria para comprobar si la
  // última línea quedó abierta. Con "a" (solo escritura) read() da EBADF.
  const handle = await open(STORE_FILE, "a+", 0o600);

  try {
    // `mode` solo aplica al crear el archivo: si ya existía con permisos más
    // amplios, se corrigen aquí porque contiene datos personales.
    try {
      await handle.chmod(0o600);
    } catch {
      if (!permisosAvisados) {
        permisosAvisados = true;
        console.warn(
          "[solicitudes-acceso] No se pudieron ajustar los permisos del almacén a 0600.",
        );
      }
    }

    const info = await handle.stat();

    if (info.size > 0) {
      const ultimo = Buffer.alloc(1);
      await handle.read(ultimo, 0, 1, info.size - 1);
      if (ultimo[0] !== 0x0a) {
        console.warn(
          "[solicitudes-acceso] El almacén no terminaba en salto de línea; se cierra la línea parcial.",
        );
        await handle.write("\n");
      }
    }

    // Se codifica una sola vez y se comprueba que se escribieron todos los
    // bytes: un write corto sin excepción dejaría un registro incompleto y aun
    // así se confirmaría el folio. El byteLength es del buffer, no del string.
    const linea = Buffer.from(`${JSON.stringify(registro)}\n`, "utf8");
    const { bytesWritten } = await handle.write(linea);

    if (bytesWritten !== linea.byteLength) {
      throw new Error(
        `escritura incompleta: ${bytesWritten} de ${linea.byteLength} bytes`,
      );
    }

    await handle.sync();
  } finally {
    await handle.close();
  }
}

export async function POST(request: Request) {
  if (!hasSameOriginIntent(request)) {
    return NextResponse.json(
      { error: "Origen no autorizado." },
      { status: 403 },
    );
  }

  if (almacenamientoEfimero()) {
    console.error(
      "[solicitudes-acceso] Despliegue con sistema de archivos efímero (VERCEL) y sin DFA_DATA_DIR: no se puede garantizar la persistencia.",
    );
    return NextResponse.json(
      {
        error:
          "El registro de solicitudes no está configurado con almacenamiento persistente. Escribe al administrador del sistema.",
      },
      { status: 503 },
    );
  }

  let payload: unknown;
  try {
    // El tope se aplica antes de parsear y antes de cobrar el cupo de admisión.
    payload = await readJsonBody(request, MAX_REQUEST_BODY_BYTES);
  } catch (error) {
    if (error instanceof BodyTooLargeError) {
      return NextResponse.json(
        { error: "Solicitud demasiado grande." },
        { status: 413 },
      );
    }
    return NextResponse.json({ error: "Solicitud inválida." }, { status: 400 });
  }

  const parsed = solicitudSchema.safeParse(payload);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Revisa tu nombre y tu correo electrónico." },
      { status: 400 },
    );
  }

  // El cupo de admisiones se cobra SOLO cuando la solicitud ya es válida:
  // antes se cobraba al recibir el cuerpo, así que envíos malformados o con un
  // correo inválido agotaban el presupuesto de todos los demás solicitantes.
  pruneRateLimitBuckets();
  const limit = rateLimit(`solicitud:${rateLimitIdentity(request)}`, 3, 60 * 60 * 1000);
  if (!limit.ok) {
    return NextResponse.json(
      { error: "Demasiadas solicitudes. Intenta más tarde." },
      { status: 429, headers: { "Retry-After": String(limit.retryAfter) } },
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
    await enCola(() => persistir(record));
  } catch (error) {
    if (error instanceof CuotaAlcanzadaError) {
      console.error(
        "[solicitudes-acceso] Cuota total del almacén alcanzada; se requiere archivar o mover registros fuera del volumen.",
      );
      return NextResponse.json(
        {
          error:
            "El registro de solicitudes alcanzó su capacidad. Escribe al administrador del sistema.",
        },
        { status: 503 },
      );
    }

    console.error(
      "[solicitudes-acceso] No se pudo persistir la solicitud.",
      error instanceof Error ? error.name : "error desconocido",
    );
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
