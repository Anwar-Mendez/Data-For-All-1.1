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

/**
 * El override solo cuenta si tiene contenido. `.env.example` documenta
 * `DFA_API_ENDPOINT=` (vacío = endpoint del convenio) y `??` conservaría la
 * cadena vacía, con lo que `fetch("")` fallaría siempre.
 */
function resolveEndpoint(): string {
  const override = process.env.DFA_API_ENDPOINT?.trim();
  return override || DEFAULT_NUCLEO_ENDPOINT;
}

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type FailureCode =
  | "MISSING_CREDENTIALS"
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

  let response: Response;
  let rawBody: string;
  let headersReceived = false;

  try {
    response = await fetch(resolveEndpoint(), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ email, password }),
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      cache: "no-store",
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

  // Se normalizan las tablas a la raíz: los consumidores leen
  // `h25_*` directamente o vía `datosTablas ?? raw`, y ambos casos siguen
  // funcionando con esta forma.
  const tablas = parseNucleoTablas(json);
  if (!tablas) {
    console.error(
      "[api/denuncias] La respuesta de NucleoDigital no tiene las tablas ni los campos esperados.",
    );
    return mockResponse("INVALID_SHAPE", response.status);
  }

  // La serialización también forma parte del límite de recuperación: un payload
  // validado pero patológico puede desbordar la pila al serializar y debe caer
  // en el fallback marcado, no en un 500.
  try {
    return NextResponse.json(
      { source: "api" as const, isMock: false, ...tablas },
      {
        status: 200,
        headers: { ...NO_STORE_HEADERS, "X-Data-Source": "api" },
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
