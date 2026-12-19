import { redirect } from "next/navigation";

/**
 * Ruta heredada. `/denuncia/[id]` y `/denuncias/[id]` eran dos copias de la
 * misma página que ya habían empezado a divergir. La canónica es
 * `/denuncias/[id]`; aquí solo se redirige para no romper enlaces antiguos.
 */
export default async function LegacyDenunciaRedirect({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  redirect(`/denuncias/${encodeURIComponent(id)}`);
}
