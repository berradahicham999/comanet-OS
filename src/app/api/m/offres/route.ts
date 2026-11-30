import { revalidatePath } from "next/cache";
import { getAccess } from "@/lib/access";
import {
  OfferError, StaleOfferError, addSales, closeOffer, decideOffer, decideReassort, deleteOfferDraft, deleteSale, deliverPendingDotation, getOffer, launchOffer,
  listOffers, moulinetteData, newVersion, requestReassort, salePharmacies, saveOffer, setVerdict, submitOffer, type OfferDecision,
} from "@/lib/wholesale/offers";
import type { Verdict } from "@/lib/wholesale/offer-shared";

export const dynamic = "force-dynamic";

/**
 * Offres d'animation grossiste depuis le téléphone (et la page du bureau). En ligne : chiffrage, validation et sorties de
 * stock demandent le serveur. Saisie des ventes idempotente (`client_event_id` par ligne). Toute l'écriture et tous les
 * droits sont dans `src/lib/wholesale/offers.ts`.
 */
const NO_STORE = { "Cache-Control": "no-store" };
const isUuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const numOrNull = (v: unknown) => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(String(v).replace(/\s/g, "").replace(",", "."));
  return Number.isFinite(n) ? n : null;
};
const int = (v: unknown) => { const n = numOrNull(v); return n === null ? NaN : Math.round(n); };
const str = (v: unknown) => (typeof v === "string" ? v : null);

function refresh() {
  for (const p of ["/terrain/offres-grossiste", "/a-decider", "/", "/marketing/activations", "/marketing/materiel", "/gestion/pieces"]) revalidatePath(p);
}

export async function GET(req: Request) {
  const access = await getAccess();
  if (!access) return Response.json({ error: "Session expirée : reconnectez-vous." }, { status: 401 });
  const u = new URL(req.url).searchParams;
  try {
    const view = u.get("view");
    if (view === "offer") {
      const id = u.get("id");
      if (!isUuid(id)) return Response.json({ error: "Offre introuvable." }, { status: 400 });
      const offer = await getOffer(id);
      if (!offer) return Response.json({ error: "Offre introuvable ou hors de votre périmètre." }, { status: 404 });
      // Coûts de revient et marges : seulement avec l'interrupteur « Prix d'achat, marges ».
      if (!offer.can.seeMargins) {
        offer.products = offer.products.map((p) => ({ ...p, costPrice: null, netPrice: null }));
        offer.pricing = { ...offer.pricing, margins: offer.pricing.margins.map((m) => ({ ...m, marginPerUnit: null })), worstMargin: null };
      }
      return Response.json({ offer }, { headers: NO_STORE });
    }
    if (view === "moulinette") {
      const c = u.get("clientId"), b = u.get("brandId");
      return Response.json(await moulinetteData(isUuid(c) ? c : null, isUuid(b) ? b : null), { headers: NO_STORE });
    }
    if (view === "pharmacies") {
      const id = u.get("offerId");
      if (!isUuid(id)) return Response.json({ pharmacies: [] });
      return Response.json({ pharmacies: await salePharmacies(id, u.get("q") ?? "") }, { headers: NO_STORE });
    }
    const status = u.get("status");
    const rows = await listOffers({
      clientId: isUuid(u.get("clientId")) ? u.get("clientId") : null, brandId: isUuid(u.get("brandId")) ? u.get("brandId") : null,
      itemId: isUuid(u.get("itemId")) ? u.get("itemId") : null, mine: u.get("mine") === "1",
      status: status === "ACTIVES" || ["BROUILLON", "SOUMISE", "VALIDEE", "REFUSEE", "EN_COURS", "CLOTUREE", "REMPLACEE"].includes(status ?? "") ? (status as never) : null,
    });
    return Response.json({ offers: rows }, { headers: NO_STORE });
  } catch (e) {
    if (e instanceof OfferError) return Response.json({ error: e.message }, { status: 403 });
    console.error("api/m/offres GET", e);
    return Response.json({ error: "Erreur du serveur : réessayez." }, { status: 500 });
  }
}

function offerInput(b: Record<string, unknown>) {
  const gifts = Array.isArray(b.gifts) ? b.gifts.slice(0, 6) : [];
  return {
    id: isUuid(b.id) ? b.id : null, clientEventId: str(b.clientEventId)?.slice(0, 80) ?? null,
    clientId: String(b.clientId ?? ""), brandId: String(b.brandId ?? ""),
    productIds: Array.isArray(b.productIds) ? [...new Set(b.productIds.filter(isUuid))].slice(0, 40) : [],
    palierBuy: int(b.palierBuy), targetUnits: int(b.targetUnits), primePerPalier: numOrNull(b.primePerPalier),
    startDate: String(b.startDate ?? ""), endDate: String(b.endDate ?? ""), note: str(b.note),
    gifts: gifts.map((g: Record<string, unknown>) => ({
      inventoryItemId: isUuid(g.inventoryItemId) ? g.inventoryItemId : null, newName: str(g.newName), newUnitCost: numOrNull(g.newUnitCost),
      newSupplier: str(g.newSupplier), qtyPerPalier: int(g.qtyPerPalier),
    })),
  };
}

export async function POST(req: Request) {
  const access = await getAccess();
  if (!access) return Response.json({ error: "Session expirée : reconnectez-vous." }, { status: 401 });
  if (access.preview) return Response.json({ error: "Prévisualisation : lecture seule." }, { status: 403 });
  let b: Record<string, unknown>;
  try { b = await req.json(); } catch { return Response.json({ error: "Requête illisible." }, { status: 400 }); }
  const id = isUuid(b.id) ? b.id : null;
  const need = () => { if (!id) throw new OfferError("Offre introuvable."); return id; };
  try {
    let out: unknown = { ok: true };
    switch (b.action) {
      case "save": {
        if (!isUuid(b.clientId) || !isUuid(b.brandId)) throw new OfferError("Choisissez le grossiste et la marque.");
        out = await saveOffer(offerInput(b));
        break;
      }
      case "submit": out = await submitOffer(need(), str(b.redReason)); break;
      case "decide": {
        const d = b.decision as OfferDecision;
        if (!["VALIDER", "REFUSER", "MODIFIER"].includes(d)) throw new OfferError("Décision inconnue.");
        await decideOffer(need(), d, str(b.comment));
        break;
      }
      case "launch": out = await launchOffer(need()); break;
      case "reassort": {
        const lines = Array.isArray(b.lines) ? b.lines.map((l: Record<string, unknown>) => ({ giftId: String(l.giftId ?? ""), quantity: int(l.quantity) })) : [];
        out = { id: await requestReassort(need(), lines, str(b.reason)) };
        break;
      }
      case "decideReassort": out = await decideReassort(need(), b.approve === true, str(b.comment)); break;
      case "deliver": out = { documentId: await deliverPendingDotation(need()) }; break;
      case "sales": {
        const lines = Array.isArray(b.lines) ? b.lines.slice(0, 60).map((l: Record<string, unknown>) => {
          const np = l.newPharmacy as Record<string, unknown> | null | undefined;
          return {
            clientEventId: String(l.clientEventId ?? ""), date: String(l.date ?? ""), pharmacyId: isUuid(l.pharmacyId) ? l.pharmacyId : null,
            newPharmacy: np && typeof np.name === "string" ? { name: np.name, city: str(np.city) } : null,
            productId: String(l.productId ?? ""), quantity: int(l.quantity), giftsGiven: int(l.giftsGiven ?? 0),
          };
        }) : [];
        out = await addSales(need(), lines);
        break;
      }
      case "deleteSale": await deleteSale(need()); break;
      case "close": {
        const counts = Array.isArray(b.counts) ? b.counts.map((c: Record<string, unknown>) => ({
          giftId: String(c.giftId ?? ""), counted: int(c.counted), destination: (c.destination === "RECUPERES" || c.destination === "LAISSES" ? c.destination : null) as "RECUPERES" | "LAISSES" | null,
        })) : [];
        out = await closeOffer(need(), { counts, realPrimeCost: numOrNull(b.realPrimeCost) });
        break;
      }
      case "verdict": await setVerdict(need(), b.verdict as Verdict, str(b.note)); break;
      case "newVersion": out = { id: await newVersion(need()) }; break;
      case "deleteDraft": await deleteOfferDraft(need()); break;
      default: return Response.json({ error: "Action inconnue." }, { status: 400 });
    }
    refresh();
    return Response.json(out, { headers: NO_STORE });
  } catch (e) {
    if (e instanceof StaleOfferError) return Response.json({ error: e.message, stale: true }, { status: 409 });
    if (e instanceof OfferError) return Response.json({ error: e.message }, { status: 422 });
    const msg = e instanceof Error ? e.message : "";
    if (/Stock insuffisant/i.test(msg)) return Response.json({ error: msg }, { status: 422 });
    console.error("api/m/offres POST", e);
    return Response.json({ error: "Erreur du serveur : réessayez." }, { status: 500 });
  }
}
