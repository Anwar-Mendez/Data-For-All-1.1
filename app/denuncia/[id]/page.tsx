import { redirect } from "next/navigation";

import DenunciaDetail from "@/components/denuncia-detail";
import { getDenunciaById } from "@/lib/api-mock-data";
import { parseFolio } from "@/lib/folio";

/**
 * Ruta heredada `/denuncia/[id]`.
 *
 * Históricamente resolvía folios numéricos (10001, 10002, ...) del dataset de
 * NucleoDigital, que es lo que enlaza el explorador y lo que la gente tiene
 * guardado en marcadores. Se mantiene ese comportamiento y solo se redirige a
 * la ruta canónica cuando el valor no corresponde a un folio, para no romper
 * los enlaces que apunten a los ids de `mockComplaints`.
 */
export default async function LegacyDenunciaPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;

  // Debe coincidir con la ruta canónica: solo folios completamente decimales.
  const folio = parseFolio(id);
  const denuncia = folio === null ? undefined : getDenunciaById(folio);

  if (denuncia) {
    return <DenunciaDetail denuncia={denuncia} />;
  }

  redirect(`/denuncias/${encodeURIComponent(id)}`);
}
