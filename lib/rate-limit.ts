// lib/rate-limit.ts
//
// Limitador de intentos en memoria, sin dependencias.
// Es "best effort": en entornos serverless cada instancia tiene su propio Map,
// así que frena ataques de fuerza bruta simples pero no sustituye a un WAF ni
// a un almacén compartido (Redis/Upstash) en producción.

interface Bucket {
  count: number;
  resetAt: number;
}

const buckets = new Map<string, Bucket>();

export interface RateLimitResult {
  ok: boolean;
  remaining: number;
  /** Segundos que faltan para que se libere el bloqueo. */
  retryAfter: number;
}

export function rateLimit(
  key: string,
  limit = 5,
  windowMs = 15 * 60 * 1000,
): RateLimitResult {
  const now = Date.now();
  const existing = buckets.get(key);

  if (!existing || existing.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return { ok: true, remaining: limit - 1, retryAfter: 0 };
  }

  existing.count += 1;

  if (existing.count > limit) {
    return {
      ok: false,
      remaining: 0,
      retryAfter: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
    };
  }

  return {
    ok: true,
    remaining: limit - existing.count,
    retryAfter: 0,
  };
}

/** Elimina entradas caducadas para que el Map no crezca sin control. */
export function pruneRateLimitBuckets(): void {
  const now = Date.now();
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(key);
  }
}

/**
 * Identidad con la que se agrupa el limitador.
 *
 * No se puede derivar de una cabecera que el llamante elija: en un
 * despliegue standalone (`npm start`) Next conserva el `x-forwarded-for`
 * que mande el cliente, así que esa cabecera no identifica a nadie.
 *
 * Solo se lee la cadena de proxies cuando `TRUST_PROXY_HEADERS=1`, es decir,
 * cuando existe un ingress de confianza delante. Se toma el ÚLTIMO salto
 * porque es el que afirma el proxy más cercano a nosotros; la condición
 * documentada es que ese ingress reemplace o añada la cabecera, nunca que la
 * reenvíe tal cual.
 *
 * Sin ingress de confianza se usa una cubeta compartida: el límite no se
 * puede evadir cambiando cabeceras, a costa de que tráfico anónimo pueda agotarlo
 * para todos, incluidos los nuevos logins del administrador. Es una limitación
 * aceptada y documentada; no debe resolverse confiando en cabeceras del cliente.
 * En producción debe activarse un ingress que proporcione una identidad fiable.
 */
export function rateLimitIdentity(request: Request): string {
  if (process.env.TRUST_PROXY_HEADERS !== "1") return "shared";

  const forwarded = request.headers.get("x-forwarded-for");
  const hops = (forwarded ?? "")
    .split(",")
    .map((hop) => hop.trim())
    .filter(Boolean);

  // No se usa X-Real-IP como alternativa: lo validado es que el ingress
  // reescriba XFF, no que también limpie esta otra cabecera.
  return hops.at(-1) || "shared";
}
