// lib/nucleo-schema.ts
//
// Validación en tiempo de ejecución de la respuesta de NucleoDigital.
//
// Antes se aceptaba cualquier objeto (`z.record(z.string(), z.unknown())`), así
// que `{"h25_denuncias_bas":{}}` se devolvía como si fueran datos válidos y los
// consumidores rompían al hacer `.map()`/`.find()` sobre un objeto.
//
// Aquí se valida lo que la interfaz consume: cada tabla conocida, si viene,
// debe ser un array y cada fila se comprueba por separado. Una fila inválida se
// omite sin borrar las demás; un candidate sin ninguna fila válida se rechaza.
// Las tablas ausentes se toleran (la UI ya las trata como `?? []`) y los arrays
// vacíos siguen siendo válidos. Se aceptan las dos envolturas reales: tablas en
// la raíz o dentro de `datosTablas`.
//
// Los esquemas NO usan `.passthrough()`: los campos no declarados se descartan.
// Así una respuesta con estructuras anidadas enormes o con datos que la UI no
// necesita no se reenvía al navegador ni puede reventar la serialización.

import { z } from "zod";

import type { TableSource } from "@/lib/nucleo-provenance";
import { parseFolio } from "./folio.ts";

const servidorPublicoSchema = z
  .object({
    // Las vistas unen por denuncia_id y no leen id_sp. Ausente o null no debe
    // borrar el organismo; un tipo presente incorrecto sigue invalidando la fila.
    id_sp: z
      .number()
      .nullish()
      .transform((value) => value ?? undefined),
    denuncia_id: z.number(),
    organismo_alcaldia: z.string(),
    cargo_grado_servidor: z.string(),
    // La clasificación puede aportar el tipo sin borrar organismo y cargo.
    // Ausente o null se conserva; un tipo presente incorrecto invalida la fila.
    tipo_de_falta: z
      .string()
      .nullish()
      .transform((value) => value ?? undefined),
    // Admin no la lee y Tracking ya muestra "No disponible". Ausente o null
    // conserva los demás datos; un tipo presente incorrecto invalida la fila.
    unidad_investigadora: z
      .string()
      .nullish()
      .transform((value) => value ?? undefined),
  });

const denunciaBasicaSchema = z
  .object({
    // Conserva el caso decimal que Petitions ya mostraba, pero normaliza a
    // número seguro con la misma gramática de las rutas antes de hacer joins.
    folio_id: z.preprocess(
      (value) => (typeof value === "string" ? parseFolio(value) : value),
      z.number(),
    ),
    fecha_emision: z.string(),
    // Petitions solo necesita folio, fecha y estado. Una justificación
    // ausente no debe borrar una denuncia aprovechable; las vistas que sí la
    // muestran reciben una cadena vacía normalizada.
    razon_justificacion: z
      .string()
      .nullish()
      .transform((value) => value ?? ""),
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
    // Las vistas pueden mostrar el tipo con un placeholder de área. null se
    // normaliza como ausencia, pero un tipo presente incorrecto sigue fallando.
    area_proyecto_vinculado: z
      .string()
      .nullish()
      .transform((value) => value ?? undefined),
  });

const procesoSchema = z
  .object({
    denuncia_id: z.number(),
    // Tracking ya contempla su omisión: conserva la medida aunque no haya
    // plazo. null se normaliza como ausencia; un tipo presente incorrecto falla.
    plazos_legales_dias: z
      .number()
      .nullish()
      .transform((value) => value ?? undefined),
    medidas_cautelares: z
      .string()
      .nullish()
      .transform((value) => value ?? undefined),
  });

const resolucionSchema = z
  .object({
    denuncia_id: z.number(),
    fecha_resolucion_final: z.string().nullable().optional(),
    resultado_fallo: z.string().nullable().optional(),
    tipo_sancion_impuesta: z.string().nullable().optional(),
    monto_suspension: z.number().nullable().optional(),
  });

/** Esquema de fila de cada tabla conocida, validado de forma independiente. */
const ESQUEMAS_POR_TABLA = {
  h25_denuncias_bas: denunciaBasicaSchema,
  h25_sp: servidorPublicoSchema,
  h25_datos_sp: servidorPublicoSchema,
  h25_denunc_anon: denuncianteSchema,
  h25_falta_clasif: faltaSchema,
  h25_proc_inv: procesoSchema,
  h25_res_sanc: resolucionSchema,
} as const;

export const nucleoTablasSchema = z.object(
  Object.fromEntries(
    Object.entries(ESQUEMAS_POR_TABLA).map(([tabla, esquema]) => [
      tabla,
      z.array(esquema).optional(),
    ]),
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
  /** Filas omitidas de los candidates cuyos datos válidos sí se entregan. */
  filasInvalidas: Partial<Record<TablaConocida, number>>;
  /**
   * Tablas que la raíz y `datosTablas` traen válidas pero con contenido
   * distinto. Se resuelve con una regla determinista (gana la raíz) y se
   * informa, porque ninguna de las dos reviews puede saber cuál es el dato
   * bueno: ocultarlo sería peor que mostrarlo.
   */
  tablasEnConflicto: string[];
  /** Origen del valor seleccionado para cada tabla normalizada. */
  origenTablas: Partial<Record<TablaConocida, TableSource>>;
  /**
   * Tablas relacionadas cuyo origen difiere del de `h25_denuncias_bas`.
   * Se entregan para no perder datos, pero las vistas no deben unirlas a las
   * denuncias del otro envelope.
   */
  tablasDeOtroSobre: string[];
  /**
   * Alternativas relacionadas que sí comparten el origen de la denuncia
   * seleccionada. Solo contienen candidates no elegidos en `tablas`; permiten
   * recuperar datos del mismo snapshot sin mezclar los dos envelopes.
   */
  tablasDelMismoSobre: NucleoTablas;
}

export type TablaConocida = (typeof TABLAS_CONOCIDAS)[number];

const TABLAS_RELACIONADAS = TABLAS_CONOCIDAS.filter(
  (tabla) => tabla !== "h25_denuncias_bas",
);

interface CandidateValido {
  origen: TableSource;
  data: unknown[];
  filasInvalidas: number;
}

/** Acepta un array vacío o con al menos una fila válida; nunca reenvía una fila inválida. */
function parseFilas(
  tabla: TablaConocida,
  value: unknown,
): { data: unknown[]; filasInvalidas: number } | null {
  if (!Array.isArray(value)) return null;

  const esquema = ESQUEMAS_POR_TABLA[tabla];
  const data: unknown[] = [];
  let filasInvalidas = 0;
  for (const fila of value) {
    const parsed = esquema.safeParse(fila);
    if (parsed.success) data.push(parsed.data);
    else filasInvalidas += 1;
  }

  if (data.length === 0 && filasInvalidas > 0) return null;
  return { data, filasInvalidas };
}

/**
 * Valida la respuesta y devuelve las tablas aprovechables.
 *
 * La validación es POR FILA y no por payload completo: una fila malformada se
 * omite y se cuenta en `filasInvalidas`, sin borrar las filas aprovechables de
 * esa tabla ni sustituir todo por ejemplos. Si ningún candidate de una tabla
 * aporta al menos una fila válida (o un array vacío), la tabla se omite y se
 * informa en `tablasInvalidas`.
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

  const candidatos: { origen: TableSource; valores: Record<string, unknown> }[] = [
    { origen: "root", valores: payload },
  ];
  if (esObjeto(payload.datosTablas)) {
    candidatos.push({ origen: "nested", valores: payload.datosTablas });
  }

  const tablas: Record<string, unknown> = {};
  const tablasInvalidas = new Set<string>();
  const tablasEnConflicto = new Set<string>();
  const origenTablas: Partial<Record<TablaConocida, TableSource>> = {};
  const filasInvalidas: Partial<Record<TablaConocida, number>> = {};
  const validosPorTabla: Partial<Record<TablaConocida, CandidateValido[]>> = {};
  let validas = 0;

  for (const tabla of TABLAS_CONOCIDAS) {
    const validos: CandidateValido[] = [];
    let algunInvalido = false;

    // Primero se evalúan todos los candidatos. Así un candidato inválido no
    // puede ensuciar el resultado cuando el otro ya proporciona una tabla válida.
    for (const candidato of candidatos) {
      if (!(tabla in candidato.valores)) continue;

      const parsed = parseFilas(tabla, candidato.valores[tabla]);
      if (parsed === null) {
        algunInvalido = true;
        continue;
      }
      validos.push({
        origen: candidato.origen,
        data: parsed.data,
        filasInvalidas: parsed.filasInvalidas,
      });
    }

    // Solo es inválida si ningún candidato proporciona una versión válida.
    if (validos.length === 0) {
      if (algunInvalido) tablasInvalidas.add(tabla);
      continue;
    }

    validosPorTabla[tabla] = validos;

    // La raíz va primero: un array vacío también es un valor válido elegido.
    const seleccionado = validos[0];
    tablas[tabla] = seleccionado.data;
    origenTablas[tabla] = seleccionado.origen;
    validas += 1;
    if (seleccionado.filasInvalidas > 0) {
      filasInvalidas[tabla] = seleccionado.filasInvalidas;
    }

    for (const otro of validos.slice(1)) {
      if (JSON.stringify(seleccionado.data) !== JSON.stringify(otro.data)) {
        tablasEnConflicto.add(tabla);
      }
    }
  }

  if (validas === 0) return null;

  // La procedencia se conserva aunque la tabla se entrega normalizada. Las
  // vistas usan este dato para no atribuir una clasificación o resolución de
  // un snapshot a una denuncia del otro.
  const tablasDeOtroSobre = new Set<string>();
  const tablasDelMismoSobre: Record<string, unknown> = {};
  const origenDenuncias = origenTablas.h25_denuncias_bas;
  if (origenDenuncias) {
    for (const tabla of TABLAS_RELACIONADAS) {
      const origen = origenTablas[tabla];
      if (!origen || origen === origenDenuncias) continue;

      tablasDeOtroSobre.add(tabla);
      // La tabla normalizada conserva su precedencia root. Solo si existe un
      // candidate válido del origen de la denuncia se conserva también como
      // alternativa segura para las vistas; nunca se combinan ambos valores.
      const alternativo = validosPorTabla[tabla]?.find(
        (candidate) => candidate.origen === origenDenuncias,
      );
      if (alternativo) {
        tablasDelMismoSobre[tabla] = alternativo.data;
        if (alternativo.filasInvalidas > 0) {
          filasInvalidas[tabla] =
            (filasInvalidas[tabla] ?? 0) + alternativo.filasInvalidas;
        }
      }
    }
  }

  return {
    tablas: tablas as NucleoTablas,
    tablasInvalidas: [...tablasInvalidas],
    filasInvalidas,
    tablasEnConflicto: [...tablasEnConflicto],
    origenTablas,
    tablasDeOtroSobre: [...tablasDeOtroSobre],
    tablasDelMismoSobre: tablasDelMismoSobre as NucleoTablas,
  };
}
