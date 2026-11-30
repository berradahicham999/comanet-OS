import { getAccess } from "@/lib/access";
import { attachSalePhoto, OfferError } from "@/lib/wholesale/offers";

export const dynamic = "force-dynamic";

/** Photo du bon d'une ligne de vente : réduite sur le téléphone avant l'envoi, rangée avec les fichiers de l'opération liée. */
const MAX = 4 * 1024 * 1024;

export async function POST(req: Request) {
  const access = await getAccess();
  if (!access) return Response.json({ error: "Session expirée : reconnectez-vous." }, { status: 401 });
  if (access.preview) return Response.json({ error: "Prévisualisation : lecture seule." }, { status: 403 });
  const fd = await req.formData().catch(() => null);
  const id = String(fd?.get("saleId") ?? "");
  const file = fd?.get("file");
  if (!/^[0-9a-f-]{36}$/i.test(id) || !(file instanceof Blob)) return Response.json({ error: "Photo illisible." }, { status: 400 });
  if (!file.type.startsWith("image/")) return Response.json({ error: "Seules les photos sont acceptées." }, { status: 415 });
  if (file.size > MAX) return Response.json({ error: "Photo trop lourde (4 Mo au plus)." }, { status: 413 });
  try {
    await attachSalePhoto(id, { name: (file as File).name || `bon-${Date.now()}.jpg`, mime: file.type, data: Buffer.from(await file.arrayBuffer()) });
    return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    if (e instanceof OfferError) return Response.json({ error: e.message }, { status: 422 });
    console.error("api/m/offres/photo", e);
    return Response.json({ error: "Erreur du serveur : réessayez." }, { status: 500 });
  }
}
