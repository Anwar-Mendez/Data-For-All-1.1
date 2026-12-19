import { NextResponse } from "next/server";
import { z } from "zod";

import { NUCLEO_MOCK_DATA } from "@/lib/nucleo-mock";

/**
 * Integración con NucleoDigital (comedatos.qroo.gob.mx).
 *
 * Reglas que aplican aquí:
 *  - Ningún secreto se escribe en logs.
 *  - La respuesta externa se valida antes de usarla.
 *  - La llamada externa tiene timeout.
 *  - Si el origen falla se responde con datos de ejemplo MARCADOS como mock
 *    (`isMock: true` + cabecera `X-Data-Source: mock`) para que el cliente y
 *    el monitoreo puedan distinguirlos de datos reales.
 */

const NUCLEO_ENDPOINT = "https://comedatos.qroo.gob.mx/api/NucleoDigital";
const UPSTREAM_TIMEOUT_MS = 8_000;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type FailureCode =
  | "MISSING_CREDENTIALS"
  | "TIMEOUT"
  | "NETWORK_ERROR"
  | "UPSTREAM_HTTP"
  | "UNEXPECTED_CONTENT_TYPE"
  | "INVALID_JSON"
  | "INVALID_SHAPE";

const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;

/** Cuerpo esperado: un objeto JSON con las tablas dentro (o `datosTablas`). */
const nucleoResponseSchema = z.record(z.string(), z.unknown());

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
  try {
    response = await fetch(NUCLEO_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ email, password }),
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      cache: "no-store",
    });
  } catch (error) {
    const isTimeout =
      error instanceof Error &&
      (error.name === "TimeoutError" || error.name === "AbortError");

    console.error(
      `[api/denuncias] Fallo de red con NucleoDigital: ${isTimeout ? "timeout" : "error de conexión"}`,
    );
    return mockResponse(isTimeout ? "TIMEOUT" : "NETWORK_ERROR", null);
  }

  const contentType = response.headers.get("content-type") ?? "";
  const rawBody = await response.text();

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

  const parsed = nucleoResponseSchema.safeParse(json);
  if (!parsed.success) {
    console.error(
      "[api/denuncias] La respuesta de NucleoDigital no tiene la forma esperada.",
    );
    return mockResponse("INVALID_SHAPE", response.status);
  }

  return NextResponse.json(
    { source: "api" as const, isMock: false, ...parsed.data },
    {
      status: 200,
      headers: { ...NO_STORE_HEADERS, "X-Data-Source": "api" },
    },
  );
}
