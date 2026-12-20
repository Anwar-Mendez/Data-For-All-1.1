// lib/nucleo-schema.ts
//
// Validación en tiempo de ejecución de la respuesta de NucleoDigital.
//
// Antes se aceptaba cualquier objeto (`z.record(z.string(), z.unknown())`), así
// que `{"h25_denuncias_bas":{}}` se devolvía como si fueran datos válidos y los
// consumidores rompían al hacer `.map()`/`.find()` sobre un objeto.
//
// Aquí se valida lo que la interfaz consume: cada tabla conocida, si viene,
// debe ser un array de filas con los campos que se leen. Las tablas ausentes se
// toleran (la UI ya las trata como `?? []`) y los arrays vacíos siguen siendo
// válidos. Se aceptan las dos envolturas reales: tablas en la raíz o dentro de
// `datosTablas`.
//
// Los esquemas NO usan `.passthrough()`: los campos no declarados se descartan.
// Así una respuesta con estructuras anidadas enormes o con datos que la UI no
// necesita no se reenvía al navegador ni puede reventar la serialización.

import { z } from "zod";

const servidorPublicoSchema = z
  .object({
    id_sp: z.number(),
    denuncia_id: z.number(),
    organismo_alcaldia: z.string(),
    cargo_grado_servidor: z.string(),
    tipo_de_falta: z.string(),
    unidad_investigadora: z.string(),
  });

const denunciaBasicaSchema = z
  .object({
    folio_id: z.number(),
    fecha_emision: z.string(),
    razon_justificacion: z.string(),
    estado_denuncia: z.string(),
  });

const denuncianteSchema = z
  .object({
    denuncia_id: z.number(),
    calidad_denunciante: z.string(),
  });

const faltaSchema = z
  .object({
    denuncia_id: z.number(),
    tipo_falta: z.string(),
    area_proyecto_vinculado: z.string(),
  });

const procesoSchema = z
  .object({
    denuncia_id: z.number(),
    plazos_legales_dias: z.number(),
    medidas_cautelares: z.string(),
  });

const resolucionSchema = z
  .object({
    denuncia_id: z.number(),
    fecha_resolucion_final: z.string().nullable().optional(),
    resultado_fallo: z.string().nullable().optional(),
    tipo_sancion_impuesta: z.string().nullable().optional(),
    monto_suspension: z.number().nullable().optional(),
  });

/** Tablas que la interfaz sabe leer, normalizadas en la raíz de la respuesta. */
/** Esquema de cada tabla conocida, para validarlas de forma independiente. */
const ESQUEMAS_POR_TABLA = {
  h25_denuncias_bas: z.array(denunciaBasicaSchema),
  h25_sp: z.array(servidorPublicoSchema),
  h25_datos_sp: z.array(servidorPublicoSchema),
  h25_denunc_anon: z.array(denuncianteSchema),
  h25_falta_clasif: z.array(faltaSchema),
  h25_proc_inv: z.array(procesoSchema),
  h25_res_sanc: z.array(resolucionSchema),
} as const;

export const nucleoTablasSchema = z.object(
  Object.fromEntries(
    Object.entries(ESQUEMAS_POR_TABLA).map(([tabla, esquema]) => [tabla, esquema.optional()]),
  ),
);

export type NucleoTablas = z.infer<typeof nucleoTablasSchema>;

const TABLAS_CONOCIDAS = [
  "h25_denuncias_bas",
  "h25_sp",
  "h25_datos_sp",
  "h25_denunc_anon",
  "h25_falta_clasif",
  "h25_proc_inv",
  "h25_res_sanc",
] as const;

function esObjeto(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export interface NucleoTablasResultado {
  tablas: NucleoTablas;
  /** Tablas conocidas cuya forma no era válida: se omiten y se informan. */
  tablasInvalidas: string[];
  /**
   * Tablas que la raíz y `datosTablas` traen válidas pero con contenido
   * distinto. Se resuelve con una regla determinista (gana la raíz) y se
   * informa, porque ninguna de las dos reviews puede saber cuál es el dato
   * bueno: ocultarlo sería peor que mostrarlo.
   */
  tablasEnConflicto: string[];
}

type TablaConocida = (typeof TABLAS_CONOCIDAS)[number];

/**
 * Valida la respuesta y devuelve las tablas aprovechables.
 *
 * La validación es POR TABLA y no por payload completo: si `h25_proc_inv`
 * viene malformado pero las denuncias y clasificaciones están bien, se entregan
 * estas últimas en lugar de sustituir todo por ejemplos (que es lo que hacía el
 * rechazo global). Las tablas inválidas nunca se reenvían: se omiten y se
 * informan en `tablasInvalidas`.
 *
 * Cuando la respuesta trae una tabla tanto en la raíz como en `datosTablas`,
 * gana la de la raíz si es válida; si la raíz no la trae o no es válida, se usa
 * la del sobre. Un array vacío de la raíz cuenta como valor válido (significa
 * "cero registros"), así que prevalece sobre un sobre poblado: es una regla
 * determinista, y el conflicto se informa en `tablasEnConflicto` en lugar de
 * esconderse.
 *
 * Devuelve `null` solo si NINGUNA tabla conocida es válida: ahí sí corresponde
 * el fallback marcado como `INVALID_SHAPE`.
 */
export function parseNucleoTablas(payload: unknown): NucleoTablasResultado | null {
  if (!esObjeto(payload)) return null;

  const candidatos: Record<string, unknown>[] = [payload];
  if (esObjeto(payload.datosTablas)) candidatos.push(payload.datosTablas);

  const tablas: Record<string, unknown> = {};
  const tablasInvalidas = new Set<string>();
  const tablasEnConflicto = new Set<string>();
  let validas = 0;

  for (const tabla of TABLAS_CONOCIDAS) {
    const esquema = ESQUEMAS_POR_TABLA[tabla as TablaConocida];
    let aceptado = false;

    // Se revisan TODOS los candidatos, no solo el primero: hace falta comparar
    // los demás para detectar si discrepan con el valor aceptado.
    for (const candidato of candidatos) {
      if (!(tabla in candidato)) continue;

      const parsed = esquema.safeParse(candidato[tabla]);
      if (!parsed.success) {
        tablasInvalidas.add(tabla);
        continue;
      }
      tablasInvalidas.delete(tabla);

      if (!aceptado) {
        // El primer candidato válido gana; la raíz va primero.
        tablas[tabla] = parsed.data;
        aceptado = true;
        validas += 1;
      } else if (JSON.stringify(tablas[tabla]) !== JSON.stringify(parsed.data)) {
        tablasEnConflicto.add(tabla);
      }
    }
  }

  if (validas === 0) return null;

  return {
    tablas: tablas as NucleoTablas,
    tablasInvalidas: [...tablasInvalidas],
    tablasEnConflicto: [...tablasEnConflicto],
  };
}
