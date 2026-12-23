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

import { createReadStream } from "node:fs";
import { mkdir, open, readdir, rename, stat } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";

import { NextResponse } from "next/server";
import { z } from "zod";

import { hasSameOriginIntent } from "@/lib/request-origin";
import { BodyTooLargeError, readJsonBody } from "@/lib/request-body";
import {
  enforcePrivateFile,
  syncDirectory,
  syncPrivateFile,
} from "@/lib/storage-durability";
import { writeAll } from "@/lib/write-all";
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

// UUID v4 con variante RFC 4122: nil u otros UUID conocidos no sirven como secreto.
const idempotencyKeySchema = z
  .string()
  .regex(
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
  );

/** Tope para el JSON completo; sobra para los máximos del esquema y su escapado. */
const MAX_REQUEST_BODY_BYTES = 16 * 1024;

// `DFA_DATA_DIR=` vacío (como aparece en .env.example) debe significar "usa el
// valor por defecto": con `??` se conservaría la cadena vacía y `mkdir("")`
// fallaría con ENOENT en todas las solicitudes.
const DATA_DIR = process.env.DFA_DATA_DIR?.trim() || path.join(process.cwd(), ".data");
const STORE_FILE = path.join(DATA_DIR, "solicitudes-acceso.jsonl");
// Es un volumen de datos en runtime, no código que deba incluirse en el build;
// por eso las lecturas dinámicas llevan `turbopackIgnore` más abajo.

/** Al llegar a este tamaño el almacén activo se archiva y se empieza uno nuevo. */
const MAX_STORE_BYTES = 5 * 1024 * 1024;

/**
 * Tope agregado del directorio (activo + archivados). Sin él, las rotaciones
 * podían seguir acumulando archivos hasta agotar el volumen.
 */
const MAX_TOTAL_BYTES = 50 * 1024 * 1024;

/** Errores tipados para no convertir un conflicto en un fallo genérico. */
class CuotaAlcanzadaError extends Error {}
class ConflictoIdempotenciaError extends Error {}

interface RegistroSolicitud {
  requestId: string;
  receivedAt: string;
  name: string;
  email: string;
  message: string;
  status: "pendiente";
  /** Ausente en clientes antiguos; no se exige para conservar compatibilidad. */
  idempotencyKey: string | null;
}

interface ReintentoExistente {
  folio: string;
  archivo: string;
}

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
 * Tampoco evita un `unlink`/`rename` externo de ningún JSONL: la limpieza exige
 * drenaje verificado de writers y reintentos; `fsync` no restaura una entrada borrada.
 */
let cola: Promise<unknown> = Promise.resolve();

function enCola<T>(tarea: () => Promise<T>): Promise<T> {
  const ejecucion = cola.then(tarea, tarea);
  cola = ejecucion.then(
    () => undefined,
    () => undefined,
  );
  return ejecucion;
}

/** Inspecciona el activo sin crearlo ni modificarlo antes de aceptar la escritura. */
async function inspeccionarActivo(): Promise<{
  tamano: number;
  lineaParcial: boolean;
}> {
  const handle = await open(STORE_FILE, "r").catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return null;
    throw error;
  });
  if (!handle) return { tamano: 0, lineaParcial: false };

  try {
    const info = await handle.stat();
    if (info.size === 0) return { tamano: 0, lineaParcial: false };

    const ultimo = Buffer.alloc(1);
    await handle.read(ultimo, 0, 1, info.size - 1);
    return { tamano: info.size, lineaParcial: ultimo[0] !== 0x0a };
  } finally {
    await handle.close();
  }
}

function esArchivoAlmacen(nombre: string): boolean {
  return nombre.startsWith("solicitudes-acceso") && nombre.endsWith(".jsonl");
}

/** Suma del archivo activo y de todos los archivados del directorio. */
async function totalAlmacenado(): Promise<number> {
  let entradas: string[];
  try {
    entradas = await readdir(/*turbopackIgnore: true*/ DATA_DIR);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return 0;
    throw error;
  }

  let total = 0;
  for (const nombre of entradas) {
    if (!esArchivoAlmacen(nombre)) continue;
    try {
      total += (await stat(/*turbopackIgnore: true*/ path.join(/*turbopackIgnore: true*/ DATA_DIR, nombre))).size;
    } catch (error) {
      // Solo se tolera que el archivo desapareciera entre readdir y stat.
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") continue;
      throw error;
    }
  }
  return total;
}

function esObjetoRegistro(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function mismoContenido(
  existente: Record<string, unknown>,
  candidato: RegistroSolicitud,
): boolean {
  return (
    existente.name === candidato.name &&
    existente.email === candidato.email &&
    existente.message === candidato.message
  );
}

/** Busca una clave en un JSONL sin bufferizar el archivo completo. */
async function buscarEnArchivo(
  archivo: string,
  candidato: RegistroSolicitud,
): Promise<ReintentoExistente | null> {
  const input = createReadStream(archivo, { encoding: "utf8" });
  const lineas = createInterface({ input, crlfDelay: Infinity });

  try {
    for await (const linea of lineas) {
      if (!linea.trim()) continue;

      let existente: unknown;
      try {
        existente = JSON.parse(linea);
      } catch {
        // Una cola parcial de una caída anterior no invalida los demás registros.
        continue;
      }
      if (
        !esObjetoRegistro(existente) ||
        existente.idempotencyKey !== candidato.idempotencyKey
      ) {
        continue;
      }
      if (!mismoContenido(existente, candidato)) {
        throw new ConflictoIdempotenciaError(
          "la clave de reintento ya se usó con otros datos",
        );
      }
      if (typeof existente.requestId !== "string" || !existente.requestId) {
        throw new Error("registro idempotente sin un folio válido");
      }
      return { folio: existente.requestId, archivo };
    }
    return null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return null;
    throw error;
  } finally {
    lineas.close();
    input.destroy();
  }
}

/** La búsqueda se hace dentro de la cola para que dos reintentos no se pisen. */
async function buscarReintento(
  candidato: RegistroSolicitud,
): Promise<ReintentoExistente | null> {
  if (!candidato.idempotencyKey) return null;

  let entradas: string[];
  try {
    entradas = await readdir(/*turbopackIgnore: true*/ DATA_DIR);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return null;
    throw error;
  }

  for (const nombre of entradas.filter(esArchivoAlmacen)) {
    const archivo = path.join(/*turbopackIgnore: true*/ DATA_DIR, nombre);
    const existente = await buscarEnArchivo(archivo, candidato);
    if (existente !== null) return existente;
  }
  return null;
}

/** Aparta el archivo lleno con un nombre con fecha; nunca borra registros. */
async function archivar(): Promise<void> {
  const destino = path.join(
    DATA_DIR,
    `solicitudes-acceso-${new Date().toISOString().replace(/[:.]/g, "-")}.jsonl`,
  );
  try {
    // El rename conserva el modo: se restringe y sincroniza ANTES de archivar.
    await syncPrivateFile(STORE_FILE);
    await rename(STORE_FILE, destino);
  } catch (error) {
    // ENOENT: no había nada que archivar. Cualquier otro error debe verse.
    if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") throw error;
    return;
  }

  // La entrada nueva del archivado no queda durable solo con sync() del archivo.
  await syncDirectory(DATA_DIR);
  console.warn(`[solicitudes-acceso] Almacén archivado en ${destino}.`);
}

/**
 * Persiste el registro.
 *
 * - El registro se añade con un único `write` sobre un descriptor en modo
 *   append (O_APPEND). Tanto ese `write` como el de reparación comprueban que
 *   se escribieron todos los bytes.
 * - Si el archivo quedó con una línea a medias por una caída anterior, se
 *   cierra con "\n" antes de añadir: no se trunca ni se destruye evidencia.
 * - `sync()` del archivo y del directorio, además de la comprobación 0600,
 *   deben terminar antes de responder; cualquier fallo impide confirmar el folio.
 */
async function persistir(registro: RegistroSolicitud): Promise<string> {
  await mkdir(DATA_DIR, { recursive: true, mode: 0o700 });

  // La línea puede existir aunque un intento anterior fallara antes de sync().
  // Se revalida y sincroniza archivo+directorio antes de confirmar ese folio;
  // también se resuelve antes de cuota o append cuando el volumen está lleno.
  const existente = await buscarReintento(registro);
  if (existente !== null) {
    await syncPrivateFile(existente.archivo);
    await syncDirectory(DATA_DIR);
    return existente.folio;
  }

  // El mismo buffer se mide para la cuota y se escribe después: no puede haber
  // diferencias entre los bytes reservados y los bytes persistidos.
  const linea = Buffer.from(`${JSON.stringify(registro)}\n`, "utf8");
  const activo = await inspeccionarActivo();
  const rotar = activo.tamano >= MAX_STORE_BYTES;
  // Si se rota, el activo nuevo está vacío y no necesita reparación. En caso
  // contrario se reserva el salto de línea que se escribirá antes del registro.
  const reparacionBytes = !rotar && activo.lineaParcial ? 1 : 0;
  const total = await totalAlmacenado();

  if (total + linea.byteLength + reparacionBytes > MAX_TOTAL_BYTES) {
    throw new CuotaAlcanzadaError("cuota total del almacén alcanzada");
  }

  if (rotar) await archivar();

  // "a+": append para escritura y lectura, necesaria para comprobar si la
  // última línea quedó abierta. Con "a" (solo escritura) read() da EBADF.
  const handle = await open(STORE_FILE, "a+", 0o600);

  try {
    // `mode` solo aplica al crear: antes de reparar o anexar datos personales
    // se exige 0600 y se comprueba. Un chmod fallido detiene la persistencia.
    await enforcePrivateFile(handle);

    const info = await handle.stat();

    if (info.size > 0) {
      const ultimo = Buffer.alloc(1);
      await handle.read(ultimo, 0, 1, info.size - 1);
      if (ultimo[0] !== 0x0a) {
        console.warn(
          "[solicitudes-acceso] El almacén no terminaba en salto de línea; se cierra la línea parcial.",
        );
        await writeAll(handle, Buffer.from("\n", "utf8"), "reparación de línea");
      }
    }

    // También aquí se exigen todos los bytes; un write corto no se confirma.
    await writeAll(handle, linea, "escritura");

    await handle.sync();
  } finally {
    await handle.close();
  }

  // fsync del archivo no garantiza la entrada de un archivo nuevo ni un rename.
  await syncDirectory(DATA_DIR);
  return registro.requestId;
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

  const idempotencyKeyHeader = request.headers.get("idempotency-key")?.trim() ?? "";
  if (
    idempotencyKeyHeader &&
    !idempotencyKeySchema.safeParse(idempotencyKeyHeader).success
  ) {
    return NextResponse.json(
      { error: "La clave de reintento no es válida." },
      { status: 400 },
    );
  }
  // La representación hexadecimal de un UUID no distingue mayúsculas.
  const idempotencyKey = idempotencyKeyHeader.toLowerCase();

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

  const folioCandidato = `SOL-${Date.now().toString(36).toUpperCase()}-${Math.random()
    .toString(36)
    .slice(2, 6)
    .toUpperCase()}`;

  const record: RegistroSolicitud = {
    requestId: folioCandidato,
    receivedAt: new Date().toISOString(),
    name: parsed.data.name,
    email: parsed.data.email,
    message: parsed.data.message,
    status: "pendiente",
    idempotencyKey: idempotencyKey || null,
  };

  try {
    const requestId = await enCola(() => persistir(record));
    return NextResponse.json({ ok: true, requestId }, { status: 201 });
  } catch (error) {
    if (error instanceof ConflictoIdempotenciaError) {
      return NextResponse.json(
        {
          error:
            "La clave de reintento ya está asociada a otros datos. Revisa el formulario.",
        },
        { status: 409 },
      );
    }

    if (error instanceof CuotaAlcanzadaError) {
      console.error(
        "[solicitudes-acceso] Cuota total alcanzada; antes de mover cualquier JSONL (activo o archivado), drene todas las instancias y verifique que no haya escrituras, reintentos ni descriptores abiertos.",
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
}
