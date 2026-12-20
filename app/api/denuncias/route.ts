import { NextResponse } from "next/server";

import { NUCLEO_MOCK_DATA } from "@/lib/nucleo-mock";
import { parseNucleoTablas } from "@/lib/nucleo-schema";

/**
 * Integración con NucleoDigital (comedatos.qroo.gob.mx).
 *
 * Reglas que aplican aquí:
 *  - Ningún secreto se escribe en logs.
 *  - La respuesta externa se valida antes de usarla (tablas y campos).
 *  - La llamada externa tiene timeout y toda la lectura del cuerpo queda
 *    dentro de la operación protegida.
 *  - Si el origen falla se responde con datos de ejemplo MARCADOS como mock
 *    (`isMock: true` + cabecera `X-Data-Source: mock`) para que el cliente y
 *    el monitoreo puedan distinguirlos de datos reales.
 */

const DEFAULT_NUCLEO_ENDPOINT = "https://comedatos.qroo.gob.mx/api/NucleoDigital";
const UPSTREAM_TIMEOUT_MS = 8_000;

/** Hosts para los que se tolera HTTP en desarrollo (stubs locales). */
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

type EndpointResolution =
  | { ok: true; url: string }
  | { ok: false; reason: string };

/**
 * Resuelve y valida el endpoint ANTES de enviarle nada.
 *
 * El override solo cuenta si tiene contenido (`.env.example` documenta
 * `DFA_API_ENDPOINT=`: vacío = endpoint del convenio; con `??` la cadena vacía
 * sobreviviría y `fetch("")` fallaría siempre).
 *
 * La petición lleva el token y la contraseña del convenio, así que se exige
 * HTTPS. HTTP solo se acepta en desarrollo y contra loopback, para poder usar
 * un stub local.
 */
function resolveEndpoint(): EndpointResolution {
  const raw = process.env.DFA_API_ENDPOINT?.trim() || DEFAULT_NUCLEO_ENDPOINT;

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return { ok: false, reason: "la URL no es válida" };
  }

  if (parsed.protocol === "https:") {
    return { ok: true, url: parsed.toString() };
  }

  const isDevelopment = process.env.NODE_ENV !== "production";
  if (
    parsed.protocol === "http:" &&
    isDevelopment &&
    LOOPBACK_HOSTS.has(parsed.hostname)
  ) {
    return { ok: true, url: parsed.toString() };
  }

  return {
    ok: false,
    reason: isDevelopment
      ? "HTTP solo se permite contra localhost en desarrollo"
      : "se exige HTTPS",
  };
}

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type FailureCode =
  | "MISSING_CREDENTIALS"
  | "INVALID_ENDPOINT"
  | "TIMEOUT"
  | "NETWORK_ERROR"
  | "BODY_READ_ERROR"
  | "UPSTREAM_HTTP"
  | "UNEXPECTED_CONTENT_TYPE"
  | "INVALID_JSON"
  | "INVALID_SHAPE";

const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;

function mockResponse(code: FailureCode, httpStatus: number | null) {
  return NextResponse.json(
    {
      source: "mock" as const,
      isMock: true,
      upstream: { ok: false, code, httpStatus },
      ...NUCLEO_MOCK_DATA,
    },
    {
      status: 200,
      headers: {
        ...NO_STORE_HEADERS,
        "X-Data-Source": "mock",
        "X-Data-Warning": code,
      },
    },
  );
}

function esObjeto(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Valida datosTablas como un snapshot independiente. Solo se expone cuando
 * contiene denuncias válidas; así una tabla relacionada aislada no oculta root.
 */
function parseNestedComplaintEnvelope(payload: unknown) {
  if (!esObjeto(payload) || !esObjeto(payload.datosTablas)) return null;

  // No se permite un tercer nivel: la vista debe contener un único snapshot.
  const nestedPayload = Object.fromEntries(
    Object.entries(payload.datosTablas).filter(([key]) => key !== "datosTablas"),
  );
  const nested = parseNucleoTablas(nestedPayload);
  if (!nested?.origenTablas.h25_denuncias_bas) return null;
  return nested;
}

function buildNestedEnvelope(
  nested: NonNullable<ReturnType<typeof parseNucleoTablas>>,
  conflictingTables: string[],
  httpStatus: number,
) {
  const codes: string[] = [];
  if (nested.tablasInvalidas.length > 0) codes.push("PARTIAL_TABLES");
  if (Object.keys(nested.filasInvalidas).length > 0) codes.push("PARTIAL_ROWS");
  if (conflictingTables.length > 0) codes.push("CONFLICTING_TABLES");

  const tableSources = Object.fromEntries(
    Object.keys(nested.origenTablas).map((tabla) => [tabla, "nested" as const]),
  );
  return {
    tables: nested.tablas,
    upstream: {
      ok: codes.length === 0,
      code: codes[0],
      codes,
      httpStatus,
      invalidTables: nested.tablasInvalidas,
      invalidRows: nested.filasInvalidas,
      conflictingTables,
      tableSources,
      mixedEnvelopeTables: [],
    },
  };
}

export async function GET() {
  const token = process.env.DFA_API_REFRESH_TOKEN?.trim();
  const email = process.env.DFA_API_USER?.trim();
  const password = process.env.DFA_API_PASSWORD?.trim();

  if (!token || !email || !password) {
    console.warn(
      "[api/denuncias] Faltan credenciales de NucleoDigital (DFA_API_*). Se responde con datos de ejemplo.",
    );
    return mockResponse("MISSING_CREDENTIALS", null);
  }

  const endpoint = resolveEndpoint();
  if (!endpoint.ok) {
    console.error(
      `[api/denuncias] DFA_API_ENDPOINT rechazado: ${endpoint.reason}. No se enviaron credenciales.`,
    );
    return mockResponse("INVALID_ENDPOINT", null);
  }

  let response: Response;
  let rawBody: string;
  let headersReceived = false;

  try {
    response = await fetch(endpoint.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ email, password }),
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      cache: "no-store",
      // La petición lleva token y contraseña: no se siguen redirecciones. Un
      // 307/308 reenviaría el cuerpo (correo y contraseña) al destino, y validar
      // solo la URL inicial no protege ese destino.
      redirect: "error",
    });

    headersReceived = true;

    // El cuerpo se lee dentro del mismo bloque protegido: si el origen envía
    // cabeceras y luego se queda colgado o reinicia la conexión, `text()`
    // rechaza y debe caer en el fallback marcado, no en un error 500.
    rawBody = await response.text();
  } catch (error) {
    const isTimeout =
      error instanceof Error &&
      (error.name === "TimeoutError" || error.name === "AbortError");

    const code: FailureCode = isTimeout
      ? "TIMEOUT"
      : headersReceived
        ? "BODY_READ_ERROR"
        : "NETWORK_ERROR";

    console.error(`[api/denuncias] Fallo de transporte con NucleoDigital (${code}).`);
    return mockResponse(code, null);
  }

  const contentType = response.headers.get("content-type") ?? "";

  if (!response.ok) {
    console.error(
      `[api/denuncias] NucleoDigital respondió ${response.status} (${contentType || "sin content-type"}).`,
    );
    return mockResponse("UPSTREAM_HTTP", response.status);
  }

  if (!contentType.includes("application/json")) {
    console.error(
      `[api/denuncias] NucleoDigital devolvió un content-type inesperado: ${contentType || "vacío"}.`,
    );
    return mockResponse("UNEXPECTED_CONTENT_TYPE", response.status);
  }

  let json: unknown;
  try {
    json = JSON.parse(rawBody);
  } catch {
    console.error("[api/denuncias] NucleoDigital devolvió un JSON inválido.");
    return mockResponse("INVALID_JSON", response.status);
  }

  // La respuesta normalizada conserva root-first para Petitions y para el
  // fallback. Admin/Tracking reciben además nestedEnvelope solo cuando datosTablas
  // aporta denuncias válidas; esa vista se valida de forma independiente.
  const resultado = parseNucleoTablas(json);
  if (!resultado) {
    console.error(
      "[api/denuncias] Ninguna tabla conocida de NucleoDigital tiene la forma esperada.",
    );
    return mockResponse("INVALID_SHAPE", response.status);
  }

  const {
    tablas,
    tablasInvalidas,
    filasInvalidas,
    tablasEnConflicto,
    origenTablas,
    tablasDeOtroSobre,
    tablasDelMismoSobre,
  } = resultado;
  const nestedResultado = parseNestedComplaintEnvelope(json);
  const nestedEnvelope = nestedResultado
    ? buildNestedEnvelope(nestedResultado, tablasEnConflicto, response.status)
    : null;

  // Respuesta parcial: se entregan las tablas válidas y se informa cuáles
  // faltan, en lugar de sustituir todo por ejemplos. Los avisos no se pisan:
  // `code` conserva el primero por compatibilidad y `codes` los contiene todos.
  const parcial = tablasInvalidas.length > 0;
  const conFilasInvalidas = Object.keys(filasInvalidas).length > 0;
  const conConflicto = tablasEnConflicto.length > 0;
  const conMezcla = tablasDeOtroSobre.length > 0;
  const codigosAviso: string[] = [];
  if (parcial) codigosAviso.push("PARTIAL_TABLES");
  if (conFilasInvalidas) codigosAviso.push("PARTIAL_ROWS");
  if (conConflicto) codigosAviso.push("CONFLICTING_TABLES");
  if (conMezcla) codigosAviso.push("MIXED_ENVELOPES");
  const codigoAviso = codigosAviso[0];
  const codigosCabecera = [
    ...new Set([...codigosAviso, ...(nestedEnvelope?.upstream.codes ?? [])]),
  ];

  if (parcial) {
    console.warn(
      `[api/denuncias] Respuesta parcial; tablas omitidas: ${tablasInvalidas.join(", ")}.`,
    );
  }
  if (conFilasInvalidas) {
    console.warn(
      `[api/denuncias] Filas inválidas omitidas en: ${Object.keys(filasInvalidas).join(", ")}.`,
    );
  }
  if (conConflicto) {
    console.warn(
      `[api/denuncias] La raíz y datosTablas discrepan en: ${tablasEnConflicto.join(", ")}; se usa la raíz.`,
    );
  }
  if (conMezcla) {
    console.warn(
      `[api/denuncias] Tablas de otro envelope; no se deben unir a las denuncias: ${tablasDeOtroSobre.join(", ")}.`,
    );
  }

  // La serialización también forma parte del límite de recuperación: un payload
  // validado pero patológico puede desbordar la pila al serializar y debe caer
  // en el fallback marcado, no en un 500.
  try {
    return NextResponse.json(
      {
        source: "api" as const,
        isMock: false,
        upstream: {
          ok: codigosAviso.length === 0,
          code: codigoAviso,
          codes: codigosAviso,
          httpStatus: response.status,
          invalidTables: tablasInvalidas,
          invalidRows: filasInvalidas,
          conflictingTables: tablasEnConflicto,
          tableSources: origenTablas,
          mixedEnvelopeTables: tablasDeOtroSobre,
        },
        // Alternativas validadas del mismo origen que la denuncia. La tabla
        // normalizada de arriba conserva intacta su precedencia root.
        sameEnvelopeTables: tablasDelMismoSobre,
        ...(nestedEnvelope ? { nestedEnvelope } : {}),
        ...tablas,
      },
      {
        status: 200,
        headers: {
          ...NO_STORE_HEADERS,
          "X-Data-Source": "api",
          ...(codigosCabecera.length > 0
            ? { "X-Data-Warning": codigosCabecera.join(",") }
            : {}),
        },
      },
    );
  } catch (error) {
    console.error(
      "[api/denuncias] No se pudo serializar la respuesta de NucleoDigital.",
      error instanceof Error ? error.name : "error desconocido",
    );
    return mockResponse("INVALID_SHAPE", response.status);
  }
}
