// lib/session.ts
//
// Sesión firmada con HMAC-SHA256 usando Web Crypto.
// Compatible con Node.js y con el runtime Edge (proxy), sin dependencias externas.

export const SESSION_COOKIE = "dfa_session";

/** Duración de la sesión: 8 horas. */
export const SESSION_MAX_AGE = 60 * 60 * 8;

export type SessionRole = "admin";

export interface SessionPayload {
  email: string;
  role: SessionRole;
  /** Expiración en segundos desde epoch. */
  exp: number;
}

const encoder = new TextEncoder();

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(value: string): Uint8Array {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

/** Longitud mínima exigida al secreto de firma. */
export const MIN_SECRET_LENGTH = 32;

export function isSecretUsable(secret: string | undefined): secret is string {
  return typeof secret === "string" && secret.length >= MIN_SECRET_LENGTH;
}

/**
 * Firma un payload y devuelve el token `<payload>.<firma>` en base64url.
 * Lanza si el secreto no cumple el mínimo, para no emitir sesiones débiles.
 */
export async function signSession(
  payload: SessionPayload,
  secret: string,
): Promise<string> {
  if (!isSecretUsable(secret)) {
    throw new Error("AUTH_SECRET ausente o demasiado corto");
  }

  const body = toBase64Url(encoder.encode(JSON.stringify(payload)));
  const key = await importHmacKey(secret);
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(body),
  );

  return `${body}.${toBase64Url(new Uint8Array(signature))}`;
}

/**
 * Verifica firma y expiración. Devuelve `null` ante cualquier anomalía
 * (token ausente, malformado, firma inválida, caducado o emitido para otra
 * cuenta): falla cerrado.
 *
 * `expectedEmail` es la cuenta administradora configurada AHORA y es
 * obligatoria: sin ella no se puede comprobar la autorización vigente y la
 * sesión se rechaza. Si cambia `DFA_ADMIN_EMAIL`, las sesiones emitidas para la
 * cuenta anterior dejan de ser válidas aunque conserven firma y plazo; sin esta
 * comprobación, la autoridad administrativa sobreviviría al relevo del
 * administrador (y con un DFA_ADMIN_EMAIL vacío no se comprobaría nada).
 */
export async function verifySession(
  token: string | undefined | null,
  secret: string | undefined,
  expectedEmail?: string,
): Promise<SessionPayload | null> {
  if (!token || !isSecretUsable(secret)) return null;

  const separator = token.lastIndexOf(".");
  if (separator <= 0 || separator === token.length - 1) return null;

  const body = token.slice(0, separator);
  const signature = token.slice(separator + 1);

  let signatureBytes: Uint8Array;
  try {
    signatureBytes = fromBase64Url(signature);
  } catch {
    return null;
  }

  const key = await importHmacKey(secret);

  let valid = false;
  try {
    valid = await crypto.subtle.verify(
      "HMAC",
      key,
      signatureBytes as unknown as BufferSource,
      encoder.encode(body),
    );
  } catch {
    return null;
  }
  if (!valid) return null;

  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder().decode(fromBase64Url(body)));
  } catch {
    return null;
  }

  if (typeof payload !== "object" || payload === null) return null;
  const candidate = payload as Partial<SessionPayload>;

  if (typeof candidate.email !== "string") return null;
  if (candidate.role !== "admin") return null;
  if (typeof candidate.exp !== "number") return null;
  if (candidate.exp * 1000 <= Date.now()) return null;

  // La cuenta administradora debe estar configurada. Antes, si
  // DFA_ADMIN_EMAIL quedaba vacío, la comprobación se saltaba y una sesión
  // antigua seguía abriendo /admin (CWE-863). Ahora se rechaza: falla cerrado.
  if (!expectedEmail || !expectedEmail.trim()) return null;

  if (candidate.email.trim().toLowerCase() !== expectedEmail.trim().toLowerCase()) {
    return null;
  }

  return { email: candidate.email, role: candidate.role, exp: candidate.exp };
}

/**
 * Comparación en tiempo constante. Compara digests de longitud fija para
 * que el tiempo no dependa de cuántos caracteres coinciden.
 */
export async function safeEqual(a: string, b: string): Promise<boolean> {
  const [digestA, digestB] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(a)),
    crypto.subtle.digest("SHA-256", encoder.encode(b)),
  ]);

  const bytesA = new Uint8Array(digestA);
  const bytesB = new Uint8Array(digestB);

  let diff = 0;
  for (let i = 0; i < bytesA.length; i += 1) {
    diff |= bytesA[i] ^ bytesB[i];
  }
  return diff === 0;
}
