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
