// lib/idempotency-key.ts
//
// Identificador aleatorio de una intención de envío. No usa Math.random: la
// clave permite recuperar un folio y debe ser imposible de adivinar.

/** Genera un UUID v4 incluso en navegadores sin `crypto.randomUUID`. */
export function createIdempotencyKey(
  cryptoApi: Crypto | null | undefined = globalThis.crypto,
): string {
  if (!cryptoApi) throw new Error("secure random unavailable");
  if (typeof cryptoApi.randomUUID === "function") {
    return cryptoApi.randomUUID();
  }

  const bytes = cryptoApi.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40; // versión 4
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // variante RFC 4122

  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
}
