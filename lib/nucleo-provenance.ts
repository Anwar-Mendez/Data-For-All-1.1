// lib/nucleo-provenance.ts
//
// Metadatos compartidos por el gateway y las vistas. Este módulo no importa
// zod ni APIs de servidor: también puede usarse desde componentes cliente.

export type TableSource = "root" | "nested";

export interface UpstreamMetadata {
  ok?: boolean;
  code?: string;
  /** Todos los avisos aplicables; `code` se conserva por compatibilidad. */
  codes?: string[];
  httpStatus?: number | null;
  invalidTables?: string[];
  /** Filas omitidas por tabla en los candidates cuyos datos sí se entregan. */
  invalidRows?: Partial<Record<string, number>>;
  conflictingTables?: string[];
  /** Origen del valor seleccionado para cada tabla normalizada. */
  tableSources?: Record<string, TableSource>;
  /** Tablas relacionadas cuyo origen difiere del de las denuncias. */
  mixedEnvelopeTables?: string[];
}

export interface ValidatedNestedEnvelope<T> {
  tables: T;
  upstream: UpstreamMetadata;
}

export interface SelectedViewEnvelope<T> {
  tables: T;
  upstream: UpstreamMetadata | null | undefined;
  usedNested: boolean;
}

/**
 * Prefiere una vista nested completa solo cuando el gateway la validó junto con
 * una tabla de denuncias. El fallback conserva la selección root-first actual.
 */
export function selectViewEnvelope<T>(
  nested: ValidatedNestedEnvelope<T> | null | undefined,
  fallbackTables: T,
  fallbackUpstream: UpstreamMetadata | null | undefined,
): SelectedViewEnvelope<T> {
  if (nested) {
    return { tables: nested.tables, upstream: nested.upstream, usedNested: true };
  }
  return { tables: fallbackTables, upstream: fallbackUpstream, usedNested: false };
}

/** Devuelve todos los avisos, incluso cuando el gateway los combina. */
export function getUpstreamCodes(
  upstream: UpstreamMetadata | null | undefined,
): string[] {
  if (!upstream) return [];
  return [...new Set([...(upstream.codes ?? []), ...(upstream.code ? [upstream.code] : [])])];
}

/**
 * Indica si una tabla puede unirse a las denuncias sin mezclar envelopes.
 *
 * Sin metadatos se conserva el comportamiento de las respuestas antiguas. Si
 * el gateway sí identifica el origen de las denuncias, una tabla sin origen o
 * de otro origen no se usa para enriquecerlas.
 */
export function isSameEnvelope(
  upstream: UpstreamMetadata | null | undefined,
  table: string,
  complaintTable = "h25_denuncias_bas",
): boolean {
  const sources = upstream?.tableSources;
  const complaintSource = sources?.[complaintTable];
  if (!sources || !complaintSource) return true;
  return sources[table] === complaintSource;
}

/**
 * Elige el valor que puede unirse a la denuncia sin mezclar snapshots.
 *
 * `matchingValue` solo debe proceder de `sameEnvelopeTables`, que el gateway
 * completa exclusivamente con candidates del origen de la denuncia. Si no hay
 * una alternativa segura, el resultado es `undefined`, no el valor del otro sobre.
 */
export function selectSameEnvelopeTable<T>(
  upstream: UpstreamMetadata | null | undefined,
  table: string,
  selectedValue: T | undefined,
  matchingValue: T | undefined,
): T | undefined {
  return isSameEnvelope(upstream, table) ? selectedValue : matchingValue;
}

/** Aplica el guardia de snapshot también cuando la tabla nested está ausente. */
export function selectViewTable<Tables, Value>(
  view: SelectedViewEnvelope<Tables>,
  table: string,
  selectedValue: Value | undefined,
  matchingValue: Value | undefined,
): Value | undefined {
  return selectSameEnvelopeTable(
    view.upstream,
    table,
    selectedValue,
    view.usedNested ? undefined : matchingValue,
  );
}
