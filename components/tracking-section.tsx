'use client';

import { useState } from 'react';
import PetitionResult from './petition-result';
import {
  getUpstreamCodes,
  selectViewEnvelope,
  selectViewTable,
  type UpstreamMetadata,
  type ValidatedNestedEnvelope,
} from '@/lib/nucleo-provenance';

type ApiDenunciaBasica = {
  folio_id: number;
  fecha_emision: string;
  razon_justificacion: string;
  estado_denuncia: string;
};

type ApiServidorPublico = {
  id_sp?: number;
  denuncia_id: number;
  organismo_alcaldia: string;
  cargo_grado_servidor: string;
  tipo_de_falta?: string;
  unidad_investigadora?: string;
};

type ApiDenunciante = {
  id_denunc_cal: number;
  denuncia_id: number;
  calidad_denunciante: string;
};

type ApiFaltaClasif = {
  id_falta: number;
  denuncia_id: number;
  tipo_falta: string;
  area_proyecto_vinculado?: string;
};

type ApiProcInv = {
  id_proceso: number;
  denuncia_id: number;
  plazos_legales_dias?: number;
  medidas_cautelares?: string;
};

type ApiResolucion = {
  id_resolucion: number;
  denuncia_id: number;
  fecha_resolucion_final?: string;
  resultado_fallo?: string;
  tipo_sancion_impuesta?: string;
  monto_suspension?: number;
};

type ApiTablas = {
  h25_denuncias_bas?: ApiDenunciaBasica[];
  h25_datos_sp?: ApiServidorPublico[];
  h25_sp?: ApiServidorPublico[];
  h25_denunc_anon?: ApiDenunciante[];
  h25_falta_clasif?: ApiFaltaClasif[];
  h25_proc_inv?: ApiProcInv[];
  h25_res_sanc?: ApiResolucion[];
};

type ApiResponse = ApiTablas & {
  // Estructura de la API real
  source?: 'api' | 'mock';
  isMock?: boolean;
  upstream?: UpstreamMetadata;
  nombreEquipo?: string;
  datosTablas?: ApiTablas;
  sameEnvelopeTables?: ApiTablas;
  nestedEnvelope?: ValidatedNestedEnvelope<ApiTablas>;
};

export default function TrackingSection() {
  const [folio, setFolio] = useState('');
  const [petition, setPetition] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [dataSource, setDataSource] = useState<'api' | 'mock' | null>(null);
  const [upstream, setUpstream] = useState<UpstreamMetadata | null>(null);
  const upstreamCode = upstream?.code ?? null;
  const upstreamCodes = getUpstreamCodes(upstream);
  const conflictSelection = upstream?.tableSources?.h25_denuncias_bas === 'nested'
    ? 'el snapshot anidado validado'
    : 'la tabla de la raíz';

  // Guarda últimos folios consultados en este navegador
  const saveFolioLocally = (folioNumber: number) => {
    if (typeof window === 'undefined') return;
    try {
      const storageKey = 'df4_recent_folios';
      const raw = window.localStorage.getItem(storageKey);
      let current: number[] = [];

      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          current = parsed.filter((v) => typeof v === 'number');
        }
      }

      // últimos 5, sin duplicados
      const updated = [folioNumber, ...current.filter((v) => v !== folioNumber)].slice(0, 5);
      window.localStorage.setItem(storageKey, JSON.stringify(updated));
    } catch (err) {
      console.error('No se pudo guardar el folio localmente', err);
    }
  };

  const handleSearch = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const folioClean = folio.trim();

    setError(null);
    setPetition(null);
    setDataSource(null);
    setUpstream(null);

    if (!folioClean) {
      setError('Ingresa un folio para poder buscar tu denuncia.');
      return;
    }

    const folioNumber = Number(folioClean);
    if (Number.isNaN(folioNumber)) {
      setError('El folio debe ser numérico, por ejemplo: 10001.');
      return;
    }

    try {
      setLoading(true);

      const res = await fetch('/api/denuncias', {
        method: 'GET',
        cache: 'no-store',
      });

      if (!res.ok) {
        throw new Error('Error al consultar la API de denuncias');
      }

      const raw: ApiResponse = await res.json();

      // El endpoint marca explícitamente cuándo sirve datos de ejemplo y por qué.
      const source = raw.isMock === true || raw.source !== 'api' ? 'mock' : 'api';
      setDataSource(source);

      // Tracking recupera la preferencia nested de la versión base solo con un
      // snapshot validado completo; el fallback conserva la selección actual.
      const fallbackTablas: ApiTablas = raw.upstream?.tableSources
        ? raw
        : (raw.datosTablas ?? raw);
      const view = selectViewEnvelope(raw.nestedEnvelope, fallbackTablas, raw.upstream);
      const tablas = view.tables;
      setUpstream(view.upstream ?? null);

      const delMismoSobre = <K extends keyof ApiTablas,>(
        tabla: K,
      ): ApiTablas[K] | undefined =>
        selectViewTable<ApiTablas, ApiTablas[K]>(
          view,
          tabla,
          tablas[tabla],
          raw.sameEnvelopeTables?.[tabla],
        );

      const basicosList: ApiDenunciaBasica[] = tablas.h25_denuncias_bas ?? [];
      // Un folio coincidente no basta para unir snapshots distintos.
      const spList: ApiServidorPublico[] =
        delMismoSobre('h25_sp') ?? delMismoSobre('h25_datos_sp') ?? [];
      const denuncianteList: ApiDenunciante[] = delMismoSobre('h25_denunc_anon') ?? [];
      const faltaList: ApiFaltaClasif[] = delMismoSobre('h25_falta_clasif') ?? [];
      const procList: ApiProcInv[] = delMismoSobre('h25_proc_inv') ?? [];
      const resolList: ApiResolucion[] = delMismoSobre('h25_res_sanc') ?? [];

      // Buscar la denuncia por folio
      const basicos = basicosList.find((d) => d.folio_id === folioNumber);

      if (!basicos) {
        setError(
          'No se encontró ninguna denuncia con ese folio. Verifica que esté bien escrito o que corresponda al sistema.'
        );
        return;
      }

      const denunciaId = basicos.folio_id;

      const servidorPublico = spList.find(
        (s) => s.denuncia_id === denunciaId
      );
      const denunciante = denuncianteList.find(
        (d) => d.denuncia_id === denunciaId
      );
      const falta = faltaList.find((f) => f.denuncia_id === denunciaId);
      const procInv = procList.find((p) => p.denuncia_id === denunciaId);
      const resol = resolList.find((r) => r.denuncia_id === denunciaId);

      const esAnonimo =
        (denunciante?.calidad_denunciante || '').toLowerCase().includes('anon');

      // Objeto que espera <PetitionResult />
      const petitionFromApi = {
        folio: String(basicos.folio_id),
        basicos: {
          fechaEmision: new Date(basicos.fecha_emision).toLocaleDateString(
            'es-MX',
            { day: '2-digit', month: '2-digit', year: 'numeric' }
          ),
          motivo: basicos.razon_justificacion,
          estadoActual: basicos.estado_denuncia,
        },
        servidorPublico: {
          alcaldiaOrganismo:
            servidorPublico?.organismo_alcaldia ?? 'No disponible',
          cargo: servidorPublico?.cargo_grado_servidor ?? 'No disponible',
          tipoFalta:
            falta?.tipo_falta ??
            servidorPublico?.tipo_de_falta ??
            'No disponible',
          unidadInvestigadora:
            servidorPublico?.unidad_investigadora ?? 'No disponible',
          idDenuncia: String(denunciaId),
        },
        denunciante: {
          calidad: denunciante?.calidad_denunciante ?? 'No especificado',
          esAnonimo,
        },
        clasificacion: {
          tipoFalta:
            falta?.tipo_falta ??
            servidorPublico?.tipo_de_falta ??
            'No especificado',
          areaProyecto:
            falta?.area_proyecto_vinculado ??
            servidorPublico?.organismo_alcaldia ??
            'Dependencia no especificada',
        },
        investigacion: {
          plazosLegales: procInv?.plazos_legales_dias
            ? `${procInv.plazos_legales_dias} días`
            : 'No especificado',
          medidasCautelares: procInv?.medidas_cautelares ?? 'No registradas',
          relacionConDenuncia: `Asociada al folio ${denunciaId}`,
          estadoInvestigacion:
            resol?.resultado_fallo ??
            basicos.estado_denuncia ??
            'En trámite',
          ultimaActualizacion: resol?.fecha_resolucion_final
            ? new Date(resol.fecha_resolucion_final).toLocaleDateString(
                'es-MX'
              )
            : new Date(basicos.fecha_emision).toLocaleDateString('es-MX'),
          avancePorcentaje: 'ND',
        },
        timeline: [
          {
            title: 'Denuncia registrada',
            description: basicos.razon_justificacion,
            date: new Date(basicos.fecha_emision).toLocaleString('es-MX'),
          },
          resol && {
            title: 'Resolución',
            description: `Resultado: ${
              resol.resultado_fallo ?? 'No especificado'
            }. Sanción: ${resol.tipo_sancion_impuesta ?? 'No especificada'}.`,
            date: resol.fecha_resolucion_final
              ? new Date(resol.fecha_resolucion_final).toLocaleString('es-MX')
              : '',
          },
          {
            title: 'Estado actual',
            description: `La denuncia se encuentra en estado: ${basicos.estado_denuncia}.`,
            date: new Date().toLocaleString('es-MX'),
          },
        ].filter(Boolean),
      };

      setPetition(petitionFromApi);
      saveFolioLocally(denunciaId);
    } catch (err) {
      console.error(err);
      setError(
        'Ocurrió un problema al consultar la API de denuncias. Intenta de nuevo más tarde.'
      );
      setDataSource(null);
    } finally {
      setLoading(false);
    }
  };

  return (
    <section id="tracking" className="py-16 bg-[#F5F7FA]">
      <div className="max-w-5xl mx-auto px-4">
        <div className="bg-white rounded-2xl shadow-sm p-6 md:p-8 border border-[#E5E7EB]">
          <h2 className="text-2xl md:text-3xl font-bold text-[#111827] mb-2">
            Rastrea el estado de tu denuncia
          </h2>
          <p className="text-sm md:text-base text-[#6B7280] mb-6">
            Ingresa el folio que se te proporcionó para consultar el avance de tu caso
            dentro del sistema.
          </p>

          <form
            onSubmit={handleSearch}
            className="flex flex-col md:flex-row gap-3 md:gap-4 items-stretch md:items-center"
          >
            <div className="flex-1">
              <label
                htmlFor="folio"
                className="block text-xs font-medium text-[#6B7280] mb-1"
              >
                Folio de denuncia
              </label>
              <input
                id="folio"
                type="text"
                value={folio}
                onChange={(e) => setFolio(e.target.value)}
                placeholder="Ejemplo: 10001"
                className="w-full px-3 py-2 rounded-lg border border-[#D1D5DB] text-sm focus:outline-none focus:ring-2 focus:ring-[#8B1538] focus:border-[#8B1538] bg-white"
              />
            </div>

            <button
              type="submit"
              disabled={loading}
              className="px-5 py-2.5 rounded-lg bg-[#8B1538] text-white font-semibold hover:bg-[#70102d] transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
            >
              {loading ? 'Buscando...' : 'Buscar denuncia'}
            </button>
          </form>

          {dataSource && (
            <div
              role="status"
              className={
                dataSource === 'api' && upstreamCodes.length === 0
                  ? 'mt-3 text-xs text-[#6B7280]'
                  : 'mt-3 text-xs bg-amber-50 border border-amber-200 text-amber-900 px-3 py-2 rounded'
              }
            >
              {dataSource === 'mock' ? (
                <>
                  <strong>Aviso:</strong> la consulta al sistema institucional no
                  está disponible{upstreamCode ? ` (${upstreamCode})` : ''}, así que
                  este resultado muestra <strong>datos de ejemplo</strong>. No
                  corresponde a una denuncia real.
                </>
              ) : upstreamCodes.length > 0 ? (
                <div className="space-y-1">
                  {upstreamCodes.includes('PARTIAL_TABLES') && (
                    <p>
                      <strong>Aviso:</strong> respuesta incompleta del sistema
                      institucional (PARTIAL_TABLES): faltan algunas tablas y este
                      resultado puede estar incompleto.
                    </p>
                  )}
                  {upstreamCodes.includes('PARTIAL_ROWS') && (
                    <p>
                      <strong>Aviso:</strong> algunas filas inválidas se omitieron
                      (PARTIAL_ROWS); se conservaron las filas válidas y este resultado
                      puede estar incompleto.
                    </p>
                  )}
                  {upstreamCodes.includes('CONFLICTING_TABLES') && (
                    <p>
                      <strong>Aviso:</strong> se encontraron tablas válidas con
                      contenido distinto (CONFLICTING_TABLES); se seleccionaron los
                      datos de {conflictSelection}.
                    </p>
                  )}
                  {upstreamCodes.includes('MIXED_ENVELOPES') && (
                    <p>
                      <strong>Aviso:</strong> hay datos relacionados de otro envelope
                      (MIXED_ENVELOPES); solo se usan los del mismo sobre que la denuncia.
                    </p>
                  )}
                  {!upstreamCodes.some((code) =>
                    ['PARTIAL_TABLES', 'PARTIAL_ROWS', 'CONFLICTING_TABLES', 'MIXED_ENVELOPES'].includes(code),
                  ) && (
                    <p>
                      <strong>Aviso:</strong> respuesta con advertencias ({upstreamCodes.join(', ')}).
                    </p>
                  )}
                </div>
              ) : (
                <>Resultado obtenido del sistema institucional.</>
              )}
            </div>
          )}

          {error && (
            <div className="mt-6 bg-red-50 border border-red-200 text-red-800 px-4 py-3 rounded text-sm">
              {error}
            </div>
          )}

          {petition && !error && <PetitionResult petition={petition} />}
        </div>
      </div>
    </section>
  );
}
