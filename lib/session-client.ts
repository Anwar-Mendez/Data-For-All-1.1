// lib/session-client.ts
//
// Consulta de sesión para componentes cliente. Un transporte o JSON inválido
// es un error de consulta, no una prueba de que la cookie haya dejado de valer.

/** Devuelve `authenticated` solo cuando el servidor responde un booleano válido. */
export async function lookupSession(
  fetcher: typeof fetch = fetch,
): Promise<boolean> {
  const response = await fetcher("/api/auth/session", { cache: "no-store" });
  if (!response.ok) throw new Error("session lookup failed");

  const data: unknown = await response.json();
  if (
    typeof data !== "object" ||
    data === null ||
    !("authenticated" in data) ||
    typeof data.authenticated !== "boolean"
  ) {
    throw new Error("invalid session response");
  }

  return data.authenticated;
}
