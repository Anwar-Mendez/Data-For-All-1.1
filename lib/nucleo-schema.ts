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
export const nucleoTablasSchema = z
  .object({
    h25_denuncias_bas: z.array(denunciaBasicaSchema).optional(),
    h25_sp: z.array(servidorPublicoSchema).optional(),
    h25_datos_sp: z.array(servidorPublicoSchema).optional(),
    h25_denunc_anon: z.array(denuncianteSchema).optional(),
    h25_falta_clasif: z.array(faltaSchema).optional(),
    h25_proc_inv: z.array(procesoSchema).optional(),
    h25_res_sanc: z.array(resolucionSchema).optional(),
  });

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

/** Número total de filas conocidas: mide qué conjunto de tablas es más rico. */
function puntuarTablas(tablas: NucleoTablas): number {
  let filas = 0;
  for (const tabla of TABLAS_CONOCIDAS) {
    const valor = (tablas as Record<string, unknown>)[tabla];
    if (Array.isArray(valor)) filas += valor.length;
  }
  return filas;
}

/**
 * Devuelve las tablas validadas o `null` si el payload no sirve.
 *
 * Se exige que el candidato contenga al menos una tabla conocida: sin eso, un
 * objeto como `{ "datosTablas": {} }` pasaría por válido por tener todas las
 * propiedades opcionales.
 *
 * Cuando la respuesta trae tablas tanto en la raíz como en `datosTablas` se
 * elige el conjunto con más filas, no el primero que valide: una raíz válida
 * pero vacía no debe tapar los registros reales del sobre anidado (era el
 * orden que usaban el seguimiento y el panel). En empate gana la raíz.
 */
export function parseNucleoTablas(payload: unknown): NucleoTablas | null {
  if (!esObjeto(payload)) return null;

  const candidatos: Record<string, unknown>[] = [payload];
  if (esObjeto(payload.datosTablas)) candidatos.push(payload.datosTablas);

  let mejor: { tablas: NucleoTablas; filas: number } | null = null;

  for (const candidato of candidatos) {
    const tieneTablaConocida = TABLAS_CONOCIDAS.some((tabla) => tabla in candidato);
    if (!tieneTablaConocida) continue;

    const parsed = nucleoTablasSchema.safeParse(candidato);
    if (!parsed.success) continue;

    const filas = puntuarTablas(parsed.data);
    if (mejor === null || filas > mejor.filas) {
      mejor = { tablas: parsed.data, filas };
    }
  }

  return mejor?.tablas ?? null;
}
