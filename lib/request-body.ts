// lib/request-body.ts
//
// Lectura JSON con un tope real en bytes. Request.json() bufferiza todo el
// cuerpo antes de que zod pueda rechazar campos demasiado grandes; aquí el
// stream se interrumpe en cuanto se supera el límite, también sin Content-Length.

export class BodyTooLargeError extends Error {
  constructor() {
    super("request body too large");
    this.name = "BodyTooLargeError";
  }
}

/**
 * Lee y parsea como JSON como máximo `maxBytes` bytes del cuerpo.
 *
 * Content-Length solo se usa como rechazo temprano: puede estar ausente o ser
 * mentira. La comprobación decisiva se hace sobre los chunks realmente leídos.
 * Los errores de stream y de JSON se propagan para que la ruta los convierta en
 * una respuesta 400; el exceso se distingue con BodyTooLargeError (413).
 */
export async function readJsonBody(
  request: Request,
  maxBytes: number,
): Promise<unknown> {
  const contentLength = request.headers.get("content-length");
  if (contentLength !== null) {
    const declared = Number(contentLength);
    if (Number.isFinite(declared) && declared > maxBytes) {
      // No dejar que el servidor siga recibiendo un cuerpo que ya vamos a
      // rechazar. Si el stream ya está bloqueado, la lectura no es necesaria.
      if (request.body) await request.body.cancel().catch(() => undefined);
      throw new BodyTooLargeError();
    }
  }

  // Una Request sin body se trata como JSON vacío. No se usa request.text():
  // incluso esa lectura de fallback queda fuera del contrato de bytes acotados.
  if (!request.body) throw new SyntaxError("empty request body");

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;

      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new BodyTooLargeError();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return JSON.parse(new TextDecoder().decode(bytes));
}
