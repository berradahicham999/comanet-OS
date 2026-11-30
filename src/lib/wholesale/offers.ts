import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  activations, clients, inventoryItems, wholesaleOfferDotations, wholesaleOfferGifts, wholesaleOfferProducts, wholesaleOfferSales, wholesaleOffers,
  activationBudgetLines,
} from "@/db/schema";
import { pgArray } from "@/lib/sql-array";
import { getAccess, can, isAdmin, resolveAccessFor, type Access } from "@/lib/permissions";
import { getSettings, type WholesaleOfferSettings } from "@/lib/settings";
import { iso, today } from "@/lib/format";
import { normKey } from "@/lib/import/normalize";
import { netSellingPrice } from "@/lib/stock-math";
import { budgetConsumption } from "@/lib/budget";
import { audit } from "@/lib/audit";
import { notify } from "@/lib/content/notify";
import { cityToSector } from "@/lib/sectors";
import { activationValidators } from "@/lib/activations/access";
import { activationRefs } from "@/lib/activations/refs";
import { insertActivation } from "@/lib/activations/operations";
import { transitionActivation } from "@/lib/activations/workflow";
import { recordMovement } from "@/lib/activations/inventory";
import { syncActivationExpenses } from "@/lib/activations/budget";
import { deleteDraft, saveDraft, validateDocument, CommercialBlockError } from "@/lib/gestion/documents";
import {
  activationPath, capOf, capRemaining, dotationControl, isEditable, offerBilan, offerProgress, palierError, priceOffer, trafficLight,
  canNewVersion, acceptsSales, type ActivationStep, type DotationControlRow, type GiftInput, type Light, type OfferBilan, type OfferPricing,
  type OfferProgress, type OfferStatus, type ProductPrice, type Verdict,
} from "./offer-shared";

/**
 * ANIMATION GROSSISTE — seule écriture des tables `wholesale_*` (migration 0064). Les calculs sont dans `offer-shared.ts`.
 *
 * Cycle : brouillon (moulinette) → soumise (la direction est notifiée) → validée (valeurs figées, activation « Action
 * grossiste » créée et validée) | refusée | modification demandée (retour en brouillon) → en cours (BL de dotation : les
 * gifts sortent du stock Matériel par `validateDocument()`) → clôturée (restants comptés, contrôle de dotation) → verdict.
 *
 * Charge des gifts (décision d'Hicham, 30/11/2026) : le matériel est passé en charge à l'achat ; la dotation est tracée et
 * valorisée au coût figé, sans nouvelle dépense (poste « Offre / UG » de l'activation, non reflété). Les primes
 * téléphonistes sont une dépense TRADE de la marque (poste réglé `primeCostItemKey`, reflété dès la validation).
 *
 * Droits : créer, saisir et voir ses offres = droit de créer une opération (Terrain « Créer » suffit) ; valider, tout
 * voir et rendre le verdict = valideur de la marque (`isValidator()`, même définition que `canValidateActivation()`). Le
 * premier valideur qui répond décide : la ligne est verrouillée et son statut revérifié, l'autre voit la décision.
 * Chaque écriture accepte un `viewer` explicite (test d'intégration) ; sans lui, c'est la personne connectée.
 */

export class OfferError extends Error {}
/** La décision a déjà été prise par quelqu'un d'autre : l'écran doit se recharger. */
export class StaleOfferError extends OfferError {}

export type Actor = { id: string; name: string };
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type DbLike = Tx | typeof db;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number.isFinite(Number(v)) ? Number(v) : null);
const madTxt = (n: number) => `${Math.round(n).toLocaleString("fr-FR")} MAD`;
const money = (n: number | null) => (n === null ? null : String(Math.round(n * 100) / 100));

/* ------------------------------------------------------------------ */
/* Droits                                                              */
/* ------------------------------------------------------------------ */

export type OfferViewer = {
  access: Access;
  actor: Actor;
  /** Voit toutes les offres (direction, valideurs, portée « tous » sur Clients ou Marketing). */
  seeAll: boolean;
  /** Peut créer une offre et relever des ventes. */
  canCreate: boolean;
  /** Coûts de revient et marges (interrupteur « Prix d'achat, marges »). */
  seeMargins: boolean;
};

/**
 * Mêmes droits que les opérations (`src/lib/activations/access.ts`) : voir / créer par Marketing, Clients ou Terrain (où
 * « Créer » suffit). Calculés depuis la matrice de la personne, sans relire la session : le même code sert aux routes et
 * au test d'intégration (`viewerFor()`).
 */
function viewerOf(access: Access): OfferViewer | null {
  const admin = isAdmin(access.perms);
  const canCreate = can(access.perms, "marketing", "create") || can(access.perms, "clients", "create") || can(access.perms, "terrain", "create");
  const canView = canCreate || can(access.perms, "marketing", "view") || can(access.perms, "clients", "view");
  const validatorAll = admin || access.flags.approveSpend;
  const seeAll = validatorAll || (access.scope === "ALL" && (can(access.perms, "clients", "view") || can(access.perms, "marketing", "view")));
  if (!canView && !validatorAll) return null;
  return { access, actor: { id: access.user.id, name: access.user.name }, seeAll, canCreate, seeMargins: admin || access.flags.seeMargins };
}

/** Personne connectée. */
export async function offerViewer(): Promise<OfferViewer | null> {
  const access = await getAccess();
  return access ? viewerOf(access) : null;
}

/** Compte donné, hors requête (test d'intégration, tâches planifiées). */
export async function viewerFor(userId: string): Promise<OfferViewer | null> {
  const u = (await db.execute<{ id: string; name: string; email: string; role: string }>(sql`select id::text, name, email, role from users where id = ${userId}::uuid and active`)).rows[0];
  if (!u) return null;
  const resolved = await resolveAccessFor(u.id);
  return viewerOf({ ...resolved, user: { id: u.id, name: u.name, email: u.email, role: u.role } as Access["user"], preview: null });
}

/**
 * Qui valide une offre de cette marque — définition de `canValidateActivation()` : administrateur, « Valider une
 * dépense », droit Valider sur Marketing, ou validateur de la marque (`brand_validators`).
 */
async function isValidator(v: OfferViewer | null, brandId: string): Promise<boolean> {
  if (!v) return false;
  const p = v.access.perms;
  if (isAdmin(p) || v.access.flags.approveSpend || can(p, "marketing", "validate")) return true;
  const r = await db.execute(sql`select 1 from brand_validators where brand_id = ${brandId}::uuid and user_id = ${v.actor.id}::uuid limit 1`);
  return r.rows.length > 0;
}

async function mustView(): Promise<OfferViewer> {
  const v = await offerViewer();
  if (!v) throw new OfferError("Accès refusé : les offres grossiste demandent le droit de créer une opération (Terrain, Clients ou Marketing).");
  if (v.access.preview) throw new OfferError("Prévisualisation : lecture seule.");
  return v;
}

function isOwner(o: { responsibleId: string; createdById: string | null }, userId: string) {
  return o.responsibleId === userId || o.createdById === userId;
}

/** Marques d'une offre, la principale en tête (« Auracos + Gamarde ») : multimarque quand les produits viennent de plusieurs marques. */
const offerBrandsSql = sql`(select string_agg(b2.name, ' + ' order by (b2.id = o.brand_id) desc, b2.name) from brands b2
  where b2.id = o.brand_id or b2.id in (select p.brand_id from wholesale_offer_products wp join products p on p.id = wp.product_id where wp.offer_id = o.id))`;

/* ------------------------------------------------------------------ */
/* Lecture des données de chiffrage                                     */
/* ------------------------------------------------------------------ */

/** Prix des produits pour un grossiste : PPH, coût de revient, prix encaissé HT avec SA remise (marque, sinon fiche, sinon moyenne produit). */
async function productPrices(t: DbLike, clientId: string, productIds: string[], taxKey?: string): Promise<(ProductPrice & { brandId: string | null; active: boolean })[]> {
  if (!productIds.length) return [];
  // Dans une transaction, l'appelant passe le taux par défaut : aucune seconde connexion tant que la transaction est ouverte.
  const defaultTaxRateKey = taxKey ?? (await getSettings()).gestion.defaultTaxRateKey;
  const rows = await t.execute<{ id: string; name: string; brand_id: string | null; active: boolean; pph: string | null; cost: string | null; tax: string | null; disc: string | null }>(sql`
    select p.id::text, p.name, p.brand_id::text, p.active, p.price_wholesale::text as pph, p.cost_price::text as cost, tr.rate::text as tax,
      coalesce(cbd.discount_pct, c.default_discount_pct, p.avg_client_discount_pct)::text as disc
    from products p
    left join tax_rates tr on tr.key = coalesce(p.tax_rate_key, ${defaultTaxRateKey})
    left join clients c on c.id = ${clientId}::uuid
    left join client_brand_discounts cbd on cbd.client_id = c.id and cbd.brand_id = p.brand_id
    where p.id = any(${pgArray(productIds)})`);
  const by = new Map(rows.rows.map((r) => [r.id, r]));
  return productIds.map((id) => by.get(id)).filter((r): r is NonNullable<typeof r> => !!r).map((r) => ({
    productId: r.id, name: r.name, brandId: r.brand_id, active: r.active,
    pph: num(r.pph), costPrice: num(r.cost), netPrice: netSellingPrice(num(r.pph), num(r.tax), num(r.disc)),
  }));
}

type GiftRow = typeof wholesaleOfferGifts.$inferSelect;

/** Gifts avec leur stock central et leur coût : figé s'il l'est, sinon coût de l'article, sinon prix d'achat saisi (nouveau gift). */
async function giftInputs(t: DbLike, gifts: GiftRow[]): Promise<(GiftInput & { inventoryItemId: string | null; isNew: boolean })[]> {
  const ids = gifts.map((g) => g.inventoryItemId).filter((x): x is string => !!x);
  const items = ids.length ? new Map((await t.execute<{ id: string; name: string; stock: number; cost: string }>(sql`
    select id::text, name, stock, unit_cost::text as cost from inventory_items where id = any(${pgArray(ids)})`)).rows.map((r) => [r.id, r])) : new Map();
  return gifts.map((g) => {
    const it = g.inventoryItemId ? items.get(g.inventoryItemId) : undefined;
    return {
      key: g.id, inventoryItemId: g.inventoryItemId, isNew: g.isNew && !g.inventoryItemId,
      name: it?.name ?? g.newName ?? "Gift",
      qtyPerPalier: g.qtyPerPalier,
      unitCost: g.unitCost !== null ? Number(g.unitCost) : it ? Number(it.cost) : num(g.newUnitCost),
      stock: it ? Number(it.stock) : null,
    };
  });
}

export type OfferContext = {
  /** Dernière commande du grossiste (ventes directes et pièces COMANET). `null` = aucune. */
  lastOrder: { date: string; amountHt: number; brandDate: string | null } | null;
  /** Budget marketing restant de la marque sur l'année de début ; `null` = aucun budget défini. */
  budgetRemaining: number | null;
  budgetAnnual: number | null;
  /** Plafond mensuel du responsable ; `null` = aucun plafond. */
  cap: number | null;
  capUsed: number;
  capRemaining: number | null;
  /** Gifts laissés chez ce grossiste à la fin d'offres précédentes. */
  leftovers: { itemId: string; name: string; quantity: number }[];
};

/** Contexte affiché dans la moulinette et repris par le feu tricolore. */
export async function offerContext(input: { clientId: string; brandId: string; responsibleId: string; startDate: string; excludeOfferId?: string | null }): Promise<OfferContext> {
  const s = await getSettings();
  const direct = s.pnl.directSites;
  const year = Number(input.startDate.slice(0, 4));
  const month = input.startDate.slice(0, 7);
  const [last, consumption, used, left] = await Promise.all([
    db.execute<{ date: string | null; amount: string | null; brand_date: string | null }>(sql`
      with d as (select max(date) as date from sales where client_id = ${input.clientId}::uuid and site = any(${pgArray(direct, "text")}))
      select d.date::text as date,
        (select sum(amount)::text from sales s where s.client_id = ${input.clientId}::uuid and s.site = any(${pgArray(direct, "text")}) and s.date = d.date) as amount,
        (select max(s.date)::text from sales s join products p on p.id = s.product_id where s.client_id = ${input.clientId}::uuid and s.site = any(${pgArray(direct, "text")}) and p.brand_id = ${input.brandId}::uuid) as brand_date
      from d`),
    budgetConsumption(year, input.brandId),
    db.execute<{ used: string | null }>(sql`
      select coalesce(sum(planned_total), 0)::text as used from wholesale_offers
      where responsible_id = ${input.responsibleId}::uuid and status in ('VALIDEE', 'EN_COURS', 'CLOTUREE') and to_char(start_date, 'YYYY-MM') = ${month}
      ${input.excludeOfferId ? sql`and id <> ${input.excludeOfferId}::uuid` : sql``}`),
    db.execute<{ item_id: string; name: string; q: number }>(sql`
      select g.inventory_item_id::text as item_id, i.name, sum(g.counted_remaining)::int as q
      from wholesale_offer_gifts g join wholesale_offers o on o.id = g.offer_id join inventory_items i on i.id = g.inventory_item_id
      where o.client_id = ${input.clientId}::uuid and o.status = 'CLOTUREE' and g.remaining_destination = 'LAISSES' and g.counted_remaining > 0
      ${input.excludeOfferId ? sql`and o.id <> ${input.excludeOfferId}::uuid` : sql``}
      group by g.inventory_item_id, i.name`),
  ]);
  const l = last.rows[0];
  const cap = capOf(input.responsibleId, s.wholesaleOffers);
  const capUsed = Number(used.rows[0]?.used ?? 0);
  return {
    lastOrder: l?.date ? { date: l.date, amountHt: Number(l.amount ?? 0), brandDate: l.brand_date } : null,
    budgetRemaining: consumption.hasBudget ? consumption.remaining : null,
    budgetAnnual: consumption.hasBudget ? consumption.annual : null,
    cap, capUsed, capRemaining: capRemaining(cap, capUsed),
    leftovers: left.rows.map((r) => ({ itemId: r.item_id, name: r.name, quantity: Number(r.q) })),
  };
}

/** Chiffrage + feu d'une offre telle qu'elle est en base (valeurs figées si validée, valeurs du moment sinon). */
async function evaluate(t: DbLike, offer: typeof wholesaleOffers.$inferSelect, settings: WholesaleOfferSettings, taxKey?: string) {
  const prodRows = await t.select().from(wholesaleOfferProducts).where(eq(wholesaleOfferProducts.offerId, offer.id));
  const live = await productPrices(t, offer.clientId, prodRows.map((p) => p.productId), taxKey);
  const frozen = prodRows.some((p) => p.pph !== null || p.costPrice !== null || p.netPrice !== null);
  const products: ProductPrice[] = live.map((p) => {
    const f = prodRows.find((x) => x.productId === p.productId);
    return frozen && f ? { productId: p.productId, name: p.name, pph: num(f.pph), costPrice: num(f.costPrice), netPrice: num(f.netPrice) } : p;
  });
  const giftRows = await t.select().from(wholesaleOfferGifts).where(eq(wholesaleOfferGifts.offerId, offer.id)).orderBy(wholesaleOfferGifts.sort);
  const gifts = await giftInputs(t, giftRows);
  const pricing = priceOffer({ palierBuy: offer.palierBuy, targetUnits: offer.targetUnits, primePerPalier: num(offer.primePerPalier), gifts, products });
  return { products, gifts, giftRows, pricing, settings };
}

function lightFor(pricing: OfferPricing, gifts: (GiftInput & { isNew: boolean })[], ctx: OfferContext, s: WholesaleOfferSettings) {
  const stockShort = gifts.filter((g) => !g.isNew && g.stock !== null && g.stock < (pricing.dotation[g.key] ?? 0)).map((g) => g.name);
  return trafficLight(pricing, { budgetRemaining: ctx.budgetRemaining, capRemaining: ctx.capRemaining, stockShort, newGifts: gifts.filter((g) => g.isNew).map((g) => g.name) }, s);
}

/* ------------------------------------------------------------------ */
/* Brouillon (moulinette)                                               */
/* ------------------------------------------------------------------ */

export type OfferGiftInput = { inventoryItemId?: string | null; newName?: string | null; newUnitCost?: number | null; newSupplier?: string | null; qtyPerPalier: number };
export type OfferInput = {
  id?: string | null;
  clientEventId?: string | null;
  clientId: string;
  brandId: string;
  productIds: string[];
  palierBuy: number;
  targetUnits: number;
  primePerPalier?: number | null;
  startDate: string;
  endDate: string;
  gifts: OfferGiftInput[];
  note?: string | null;
};

/**
 * Contrôle d'une moulinette. Multimarque : les produits peuvent venir de plusieurs marques (palier sur produits mélangés) ;
 * `brandId` est la marque principale, celle qui porte le budget, les primes et la validation, et doit être l'une d'elles.
 * `allowedBrands` : marques assignées au compte (`null` = toutes).
 */
async function checkInput(input: OfferInput, allowedBrands: string[] | null) {
  if (!ISO_DATE.test(input.startDate) || !ISO_DATE.test(input.endDate)) throw new OfferError("Dates invalides.");
  if (input.endDate < input.startDate) throw new OfferError("La date de fin précède la date de début.");
  const pe = palierError(Math.round(input.palierBuy));
  if (pe) throw new OfferError(pe);
  if (!Number.isInteger(input.targetUnits) || input.targetUnits <= 0) throw new OfferError("L'objectif doit être un nombre d'unités positif.");
  if (input.targetUnits < input.palierBuy) throw new OfferError("L'objectif est inférieur au palier : aucune dotation possible.");
  if (input.primePerPalier !== null && input.primePerPalier !== undefined && (!Number.isFinite(input.primePerPalier) || input.primePerPalier < 0)) throw new OfferError("Prime téléphoniste invalide.");
  const client = (await db.execute<{ id: string; type: string; active: boolean }>(sql`select id::text, type, active from clients where id = ${input.clientId}::uuid`)).rows[0];
  if (!client || !client.active) throw new OfferError("Grossiste introuvable ou archivé.");
  if (client.type !== "GROSSISTE") throw new OfferError("Le client choisi n'est pas un grossiste (type de la fiche client).");
  const brand = (await db.execute<{ id: string }>(sql`select id::text from brands where id = ${input.brandId}::uuid and active`)).rows[0];
  if (!brand) throw new OfferError("Marque introuvable.");
  const productIds = [...new Set(input.productIds)];
  if (!productIds.length) throw new OfferError("Choisissez au moins un produit.");
  const prods = await productPrices(db, input.clientId, productIds);
  if (prods.length !== productIds.length) throw new OfferError("Produit introuvable.");
  for (const p of prods) {
    if (allowedBrands && (!p.brandId || !allowedBrands.includes(p.brandId))) throw new OfferError(`${p.name} : marque hors de vos marques assignées.`);
    if (!p.active) throw new OfferError(`${p.name} est archivé.`);
  }
  if (!prods.some((p) => p.brandId === input.brandId)) throw new OfferError("La marque principale doit être celle d'au moins un produit de l'offre.");
  if (!input.gifts.length) throw new OfferError("Choisissez au moins un gift.");
  const itemIds = input.gifts.map((g) => g.inventoryItemId).filter((x): x is string => !!x);
  if (new Set(itemIds).size !== itemIds.length) throw new OfferError("Le même gift est choisi deux fois.");
  if (itemIds.length) {
    const found = (await db.execute<{ id: string }>(sql`select id::text from inventory_items where id = any(${pgArray(itemIds)}) and active`)).rows;
    if (found.length !== itemIds.length) throw new OfferError("Gift introuvable dans le stock Matériel.");
  }
  for (const g of input.gifts) {
    if (!Number.isInteger(g.qtyPerPalier) || g.qtyPerPalier <= 0) throw new OfferError("Quantité de gifts par palier invalide.");
    if (!g.inventoryItemId) {
      if (!g.newName?.trim()) throw new OfferError("Nouveau gift : le nom est obligatoire.");
      if (g.newUnitCost === null || g.newUnitCost === undefined || !Number.isFinite(g.newUnitCost) || g.newUnitCost < 0) throw new OfferError(`Nouveau gift « ${g.newName.trim()} » : prix d'achat obligatoire.`);
    }
  }
  return { productIds };
}

/** Enregistre la moulinette (création ou modification d'un brouillon), recalcule le chiffrage et le feu côté serveur. */
export async function saveOffer(input: OfferInput, viewer?: OfferViewer): Promise<{ id: string; light: Light | null }> {
  const v = viewer ?? (await mustView());
  if (!v.canCreate) throw new OfferError("Accès refusé : créer une offre demande le droit de créer une opération.");
  const settings = (await getSettings()).wholesaleOffers;
  if (!input.id && input.clientEventId) {
    const done = (await db.execute<{ id: string; light: Light | null }>(sql`select id::text, light from wholesale_offers where client_event_id = ${input.clientEventId}`)).rows[0];
    if (done) return { id: done.id, light: done.light };
  }
  const { productIds } = await checkInput(input, v.access.scope === "ALL" || !v.access.brandIds.length ? null : v.access.brandIds);
  const id = await db.transaction(async (tx) => {
    let offerId = input.id ?? null;
    if (offerId) {
      const [o] = await tx.select().from(wholesaleOffers).where(eq(wholesaleOffers.id, offerId)).for("update");
      if (!o) throw new OfferError("Offre introuvable.");
      if (!isEditable(o.status as OfferStatus)) throw new OfferError("Une offre soumise ou validée ne se modifie plus : créez une nouvelle version.");
      if (!isOwner(o, v.actor.id) && !(await isValidator(v, o.brandId))) throw new OfferError("Seule la personne qui porte l'offre la modifie.");
      await tx.update(wholesaleOffers).set({
        clientId: input.clientId, brandId: input.brandId, palierBuy: Math.round(input.palierBuy), targetUnits: input.targetUnits,
        primePerPalier: money(input.primePerPalier ?? null), startDate: input.startDate, endDate: input.endDate, note: input.note?.trim() || null, updatedAt: new Date(),
      }).where(eq(wholesaleOffers.id, offerId));
      await tx.delete(wholesaleOfferProducts).where(eq(wholesaleOfferProducts.offerId, offerId));
      await tx.delete(wholesaleOfferGifts).where(eq(wholesaleOfferGifts.offerId, offerId));
    } else {
      const [row] = await tx.insert(wholesaleOffers).values({
        clientId: input.clientId, brandId: input.brandId, responsibleId: v.actor.id, createdById: v.actor.id, palierBuy: Math.round(input.palierBuy),
        targetUnits: input.targetUnits, primePerPalier: money(input.primePerPalier ?? null), startDate: input.startDate, endDate: input.endDate,
        note: input.note?.trim() || null, clientEventId: input.clientEventId || null,
      }).returning({ id: wholesaleOffers.id });
      offerId = row.id;
    }
    await tx.insert(wholesaleOfferProducts).values(productIds.map((productId) => ({ offerId: offerId!, productId })));
    await tx.insert(wholesaleOfferGifts).values(input.gifts.map((g, i) => ({
      offerId: offerId!, inventoryItemId: g.inventoryItemId || null, isNew: !g.inventoryItemId, newName: g.inventoryItemId ? null : g.newName!.trim().slice(0, 120),
      newUnitCost: g.inventoryItemId ? null : money(g.newUnitCost ?? null), newSupplier: g.inventoryItemId ? null : g.newSupplier?.trim().slice(0, 120) || null,
      qtyPerPalier: g.qtyPerPalier, sort: i,
    })));
    return offerId!;
  });
  const light = await refreshPricing(id, settings);
  return { id, light };
}

/** Recalcule et enregistre chiffrage et feu d'une offre non figée. */
async function refreshPricing(id: string, settings: WholesaleOfferSettings): Promise<Light | null> {
  const [o] = await db.select().from(wholesaleOffers).where(eq(wholesaleOffers.id, id));
  if (!o) return null;
  const ev = await evaluate(db, o, settings);
  const ctx = await offerContext({ clientId: o.clientId, brandId: o.brandId, responsibleId: o.responsibleId, startDate: o.startDate, excludeOfferId: o.id });
  const l = lightFor(ev.pricing, ev.gifts, ctx, settings);
  await db.update(wholesaleOffers).set({
    plannedGiftCost: money(ev.pricing.giftCost), plannedPrimeCost: money(ev.pricing.primeCost), plannedTotal: money(ev.pricing.total),
    giftPctPph: money(ev.pricing.giftPctPph), light: l.light, lightReasons: l.reasons,
  }).where(eq(wholesaleOffers.id, id));
  return l.light;
}

/** Supprime un brouillon jamais soumis (son auteur seulement). */
export async function deleteOfferDraft(id: string, viewer?: OfferViewer): Promise<void> {
  const v = viewer ?? (await mustView());
  await db.transaction(async (tx) => {
    const [o] = await tx.select().from(wholesaleOffers).where(eq(wholesaleOffers.id, id)).for("update");
    if (!o) throw new OfferError("Offre introuvable.");
    if (o.status !== "BROUILLON" || o.submittedAt) throw new OfferError("Seul un brouillon jamais soumis se supprime.");
    if (!isOwner(o, v.actor.id)) throw new OfferError("Seule la personne qui porte l'offre la supprime.");
    await tx.delete(wholesaleOffers).where(eq(wholesaleOffers.id, id));
  });
}

/* ------------------------------------------------------------------ */
/* Soumission et décision                                              */
/* ------------------------------------------------------------------ */

/** « Demander la validation » : chiffrage recalculé, motif obligatoire au feu rouge, dotation initiale demandée, direction notifiée. */
export async function submitOffer(id: string, redReason: string | null, viewer?: OfferViewer): Promise<{ light: Light }> {
  const v = viewer ?? (await mustView());
  const settings = (await getSettings()).wholesaleOffers;
  const light = await refreshPricing(id, settings);
  const [o] = await db.select().from(wholesaleOffers).where(eq(wholesaleOffers.id, id));
  if (!o) throw new OfferError("Offre introuvable.");
  if (o.status !== "BROUILLON") throw new OfferError("Cette offre a déjà été soumise.");
  if (!isOwner(o, v.actor.id) && !(await isValidator(v, o.brandId))) throw new OfferError("Seule la personne qui porte l'offre la soumet.");
  if (o.plannedTotal === null) throw new OfferError(`Chiffrage incomplet : ${(o.lightReasons ?? []).join(" ") || "coût d'un gift inconnu."}`);
  const reason = redReason?.trim() || null;
  if (light === "ROUGE" && !reason) throw new OfferError("Feu rouge : indiquez le motif pour demander la validation.");
  const ev = await evaluate(db, o, settings);
  const lines = ev.gifts.map((g) => ({ giftId: g.key, quantity: ev.pricing.dotation[g.key] ?? 0 })).filter((l) => l.quantity > 0);
  await db.transaction(async (tx) => {
    const [locked] = await tx.select({ status: wholesaleOffers.status }).from(wholesaleOffers).where(eq(wholesaleOffers.id, id)).for("update");
    if (locked?.status !== "BROUILLON") throw new StaleOfferError("Cette offre a déjà été soumise.");
    await tx.update(wholesaleOffers).set({ status: "SOUMISE", submittedAt: new Date(), redReason: light === "ROUGE" ? reason : null, updatedAt: new Date() }).where(eq(wholesaleOffers.id, id));
    await tx.update(wholesaleOfferDotations).set({ status: "ANNULEE" }).where(and(eq(wholesaleOfferDotations.offerId, id), eq(wholesaleOfferDotations.kind, "INITIALE"), eq(wholesaleOfferDotations.status, "DEMANDEE")));
    await tx.insert(wholesaleOfferDotations).values({ offerId: id, kind: "INITIALE", lines, requestedById: v.actor.id });
    await audit({ actor: v.actor, action: "SUBMIT", module: "terrain", entity: "wholesale_offer", entityId: id, label: await offerLabel(tx, id), after: { light, total: o.plannedTotal, redReason: reason } }, tx);
  });
  const label = await offerLabel(db, id);
  await notify(await activationValidators(o.brandId, null), {
    type: "OFFER_SUBMITTED", title: `Offre grossiste à valider — ${label}`,
    body: `${v.actor.name} · ${madTxt(Number(o.plannedTotal))} · feu ${light?.toLowerCase()}${reason ? ` · motif : ${reason}` : ""}`,
    href: `/m/offre?id=${id}`, entityType: "wholesale_offer", entityId: id,
  }, { except: v.actor.id });
  return { light: light ?? "ORANGE" };
}

async function offerLabel(t: DbLike, id: string): Promise<string> {
  const r = (await t.execute<{ c: string; b: string }>(sql`select c.name as c, b.name as b from wholesale_offers o join clients c on c.id = o.client_id join brands b on b.id = o.brand_id where o.id = ${id}::uuid`)).rows[0];
  return r ? `${r.c} · ${r.b}` : "offre";
}

export type OfferDecision = "VALIDER" | "REFUSER" | "MODIFIER";

/**
 * Décision de la direction. Le premier valideur qui répond décide : la ligne est verrouillée et son statut revérifié ;
 * un second clic reçoit « déjà décidée par … ». Valider fige PPH, coûts de revient, prix encaissés et coûts des gifts,
 * crée les nouveaux gifts comme articles du stock Matériel, puis crée et valide l'activation liée.
 */
export async function decideOffer(id: string, decision: OfferDecision, comment: string | null, viewer?: OfferViewer): Promise<void> {
  const v = viewer ?? (await mustView());
  const text = comment?.trim() || null;
  if (decision !== "VALIDER" && !text) throw new OfferError(decision === "REFUSER" ? "Un motif de refus est obligatoire." : "Dites ce qu'il faut modifier.");
  const [pre] = await db.select({ brandId: wholesaleOffers.brandId }).from(wholesaleOffers).where(eq(wholesaleOffers.id, id));
  if (!pre) throw new OfferError("Offre introuvable.");
  if (!(await isValidator(v, pre.brandId))) throw new OfferError("Accès refusé : seule la direction valide une offre grossiste.");
  // Lus avant la transaction : une seule connexion pendant qu'elle est ouverte.
  const all = await getSettings();
  const settings = all.wholesaleOffers, taxKey = all.gestion.defaultTaxRateKey;
  const refs = await activationRefs();

  const result = await db.transaction(async (tx) => {
    const [o] = await tx.select().from(wholesaleOffers).where(eq(wholesaleOffers.id, id)).for("update");
    if (!o) throw new OfferError("Offre introuvable.");
    if (o.status !== "SOUMISE") {
      const by = o.decidedById ? (await tx.execute<{ name: string }>(sql`select name from users where id = ${o.decidedById}::uuid`)).rows[0]?.name : null;
      throw new StaleOfferError(`Offre déjà ${o.decision === "VALIDEE" ? "validée" : o.decision === "REFUSEE" ? "refusée" : o.decision === "MODIFICATION" ? "renvoyée en modification" : "traitée"}${by ? ` par ${by}` : ""}.`);
    }
    const now = new Date();
    if (decision !== "VALIDER") {
      await tx.update(wholesaleOffers).set({
        status: decision === "REFUSER" ? "REFUSEE" : "BROUILLON", decision: decision === "REFUSER" ? "REFUSEE" : "MODIFICATION",
        decisionComment: text, decidedById: v.actor.id, decidedAt: now, updatedAt: now,
      }).where(eq(wholesaleOffers.id, id));
      await tx.update(wholesaleOfferDotations).set({ status: decision === "REFUSER" ? "REFUSEE" : "ANNULEE", decidedById: v.actor.id, decidedAt: now, decisionComment: text })
        .where(and(eq(wholesaleOfferDotations.offerId, id), eq(wholesaleOfferDotations.kind, "INITIALE"), eq(wholesaleOfferDotations.status, "DEMANDEE")));
      await audit({ actor: v.actor, action: decision === "REFUSER" ? "REFUSE" : "RETURN", module: "terrain", entity: "wholesale_offer", entityId: id, label: await offerLabel(tx, id), after: { comment: text } }, tx);
      return { o, previous: null as string | null };
    }

    // Valeurs figées : produits (PPH, coût de revient, prix encaissé avec la remise du grossiste).
    const prods = await productPrices(tx, o.clientId, (await tx.select({ p: wholesaleOfferProducts.productId }).from(wholesaleOfferProducts).where(eq(wholesaleOfferProducts.offerId, id))).map((r) => r.p), taxKey);
    for (const p of prods) {
      await tx.update(wholesaleOfferProducts).set({ pph: money(p.pph), costPrice: money(p.costPrice), netPrice: p.netPrice === null ? null : String(Math.round(p.netPrice * 10_000) / 10_000) })
        .where(and(eq(wholesaleOfferProducts.offerId, id), eq(wholesaleOfferProducts.productId, p.productId)));
    }
    // Gifts : un nouveau gift devient un article du stock Matériel (stock 0, à acheter) ; coût unitaire figé.
    const giftRows = await tx.select().from(wholesaleOfferGifts).where(eq(wholesaleOfferGifts.offerId, id));
    const category = refs.inventoryCategories.find((c) => c.active && c.budgetCategory === "GOODIES")?.key
      ?? refs.inventoryCategories.find((c) => c.active)?.key;
    for (const g of giftRows) {
      let itemId = g.inventoryItemId;
      if (!itemId) {
        if (!category) throw new OfferError("Aucune catégorie de matériel active : à créer dans Paramètres → Opérations.");
        const existing = (await tx.execute<{ id: string }>(sql`select id::text from inventory_items where lower(name) = lower(${g.newName}) and coalesce(brand_id, '00000000-0000-0000-0000-000000000000'::uuid) = ${o.brandId}::uuid`)).rows[0];
        if (existing) itemId = existing.id;
        else {
          const [it] = await tx.insert(inventoryItems).values({
            name: g.newName!, categoryKey: category, brandId: o.brandId, unitCost: g.newUnitCost ?? "0", stock: 0,
            notes: `Nouveau gift de l'offre grossiste (validée le ${iso(today())})${g.newSupplier ? ` — fournisseur : ${g.newSupplier}` : ""}. À acheter avant le lancement.`,
          }).returning({ id: inventoryItems.id });
          itemId = it.id;
          await audit({ actor: v.actor, action: "CREATE", module: "marketing", entity: "inventory_item", entityId: itemId, label: g.newName, after: { unitCost: g.newUnitCost, supplier: g.newSupplier, from: "offre grossiste" } }, tx);
        }
      }
      const cost = (await tx.execute<{ c: string }>(sql`select unit_cost::text as c from inventory_items where id = ${itemId}::uuid`)).rows[0]?.c ?? null;
      await tx.update(wholesaleOfferGifts).set({ inventoryItemId: itemId, unitCost: g.isNew && g.newUnitCost !== null ? g.newUnitCost : cost }).where(eq(wholesaleOfferGifts.id, g.id));
    }
    const fresh = (await tx.select().from(wholesaleOffers).where(eq(wholesaleOffers.id, id)))[0];
    const ev = await evaluate(tx, fresh, settings, taxKey);
    await tx.update(wholesaleOffers).set({
      status: "VALIDEE", decision: "VALIDEE", decisionComment: text, decidedById: v.actor.id, decidedAt: now, updatedAt: now,
      plannedGiftCost: money(ev.pricing.giftCost), plannedPrimeCost: money(ev.pricing.primeCost), plannedTotal: money(ev.pricing.total), giftPctPph: money(ev.pricing.giftPctPph),
    }).where(eq(wholesaleOffers.id, id));
    // La dotation initiale est recalculée sur les gifts figés (mêmes quantités, articles désormais connus).
    const lines = ev.gifts.map((g) => ({ giftId: g.key, quantity: ev.pricing.dotation[g.key] ?? 0 })).filter((l) => l.quantity > 0);
    await tx.update(wholesaleOfferDotations).set({ status: "VALIDEE", lines, decidedById: v.actor.id, decidedAt: now, decisionComment: text })
      .where(and(eq(wholesaleOfferDotations.offerId, id), eq(wholesaleOfferDotations.kind, "INITIALE"), eq(wholesaleOfferDotations.status, "DEMANDEE")));
    // Nouvelle version : l'ancienne, validée mais pas lancée, est remplacée.
    let previous: string | null = null;
    if (o.previousId) {
      const [p] = await tx.select({ status: wholesaleOffers.status, activationId: wholesaleOffers.activationId }).from(wholesaleOffers).where(eq(wholesaleOffers.id, o.previousId)).for("update");
      if (p?.status === "VALIDEE") {
        await tx.update(wholesaleOffers).set({ status: "REMPLACEE", updatedAt: now }).where(eq(wholesaleOffers.id, o.previousId));
        await tx.update(wholesaleOfferDotations).set({ status: "ANNULEE" }).where(and(eq(wholesaleOfferDotations.offerId, o.previousId), eq(wholesaleOfferDotations.status, "VALIDEE")));
        previous = p.activationId;
      }
    }
    await audit({ actor: v.actor, action: "VALIDATE", module: "terrain", entity: "wholesale_offer", entityId: id, label: await offerLabel(tx, id), after: { total: ev.pricing.total, giftPctPph: ev.pricing.giftPctPph, comment: text } }, tx);
    return { o: fresh, previous };
  });

  if (decision === "VALIDER") {
    await ensureActivation(id, v.actor).catch((e) => console.error("offre grossiste : activation", id, e));
    if (result.previous) await cancelActivation(result.previous, v.actor, "Remplacée par une nouvelle version de l'offre grossiste.").catch((e) => console.error("offre grossiste : ancienne activation", e));
  }
  const label = await offerLabel(db, id);
  const verb = decision === "VALIDER" ? "validée" : decision === "REFUSER" ? "refusée" : "à modifier";
  await notify([result.o.responsibleId, result.o.createdById], {
    type: "OFFER_DECIDED", title: `Offre ${verb} — ${label}`, body: `${v.actor.name}${text ? ` : ${text}` : ""}`,
    href: `/m/offre?id=${id}`, entityType: "wholesale_offer", entityId: id,
  }, { except: v.actor.id });
  // L'autre valideur voit la décision.
  await notify(await activationValidators(result.o.brandId, null), {
    type: "OFFER_DECIDED", title: `Offre ${verb} par ${v.actor.name} — ${label}`, body: text, href: `/m/offre?id=${id}`, entityType: "wholesale_offer", entityId: id,
  }, { except: v.actor.id });
}

/* ------------------------------------------------------------------ */
/* Activation liée                                                     */
/* ------------------------------------------------------------------ */

/** Fait avancer l'activation liée jusqu'à l'étape voulue, par les seules transitions du référentiel. N'échoue jamais l'offre. */
async function advanceActivation(activationId: string, step: ActivationStep, actor: Actor, comment: string): Promise<void> {
  const [a] = await db.select({ status: activations.status }).from(activations).where(eq(activations.id, activationId));
  if (!a) return;
  const refs = await activationRefs();
  const path = activationPath(refs.statuses, refs.transitions, a.status, step);
  if (!path) { console.error(`offre grossiste : aucun chemin de ${a.status} vers ${step} pour l'activation ${activationId}`); return; }
  for (const to of path) {
    const r = await transitionActivation(activationId, to, actor, comment, { isValidator: true });
    if (!r.ok) { console.error("offre grossiste : transition", activationId, to, r.reason); return; }
  }
}

async function cancelActivation(activationId: string, actor: Actor, comment: string) {
  const [a] = await db.select({ status: activations.status }).from(activations).where(eq(activations.id, activationId));
  if (!a) return;
  const refs = await activationRefs();
  const to = refs.transitions.find((t) => t.fromKey === a.status && refs.statuses.find((s) => s.key === t.toKey)?.isCancelled);
  if (to) await transitionActivation(activationId, to.toKey, actor, comment, { isValidator: true });
}

/** Activation « Action grossiste » de l'offre : créée une fois (budget : gifts au poste « Offre / UG », primes au poste réglé), puis validée. */
async function ensureActivation(id: string, actor: Actor): Promise<string | null> {
  const [o] = await db.select().from(wholesaleOffers).where(eq(wholesaleOffers.id, id));
  if (!o) return null;
  if (o.activationId) { await advanceActivation(o.activationId, "VALIDATED", actor, "Offre grossiste validée"); return o.activationId; }
  const s = (await getSettings()).wholesaleOffers;
  const refs = await activationRefs();
  const type = refs.types.find((t) => t.key === s.activationTypeKey && t.active) ?? refs.types.find((t) => t.active);
  if (!type) throw new OfferError("Aucun type d'opération actif.");
  const info = (await db.execute<{ client: string; city: string | null; brand: string }>(sql`
    select c.name as client, c.city, b.name as brand from clients c, brands b where c.id = ${o.clientId}::uuid and b.id = ${o.brandId}::uuid`)).rows[0];
  const gifts = await giftInputs(db, await db.select().from(wholesaleOfferGifts).where(eq(wholesaleOfferGifts.offerId, id)));
  const productIds = (await db.select({ p: wholesaleOfferProducts.productId }).from(wholesaleOfferProducts).where(eq(wholesaleOfferProducts.offerId, id))).map((r) => r.p);
  // Multimarque : l'opération est rattachée à toutes les marques des produits (la principale en tête).
  const productBrands = (await db.execute<{ b: string }>(sql`select distinct brand_id::text as b from products where id = any(${pgArray(productIds)}) and brand_id is not null`)).rows.map((r) => r.b);
  const linkBrands = [o.brandId, ...productBrands.filter((b) => b !== o.brandId)];
  const offerKey = refs.costItems.find((c) => c.active && c.reflectsExpense === false)?.key ?? null;
  const primeKey = refs.costItems.find((c) => c.active && c.key === s.primeCostItemKey)?.key ?? null;
  const lines: { costItemKey: string; label: string; planned: number; brandId: string | null; sort: number }[] = [];
  if (offerKey && Number(o.plannedGiftCost ?? 0) > 0) lines.push({ costItemKey: offerKey, label: "Gifts de l'offre (chargés à l'achat)", planned: Number(o.plannedGiftCost), brandId: o.brandId, sort: 0 });
  if (Number(o.plannedPrimeCost ?? 0) > 0) {
    if (!primeKey) throw new OfferError(`Poste budgétaire « ${s.primeCostItemKey} » des primes téléphonistes introuvable (Paramètres → Animation grossiste).`);
    lines.push({ costItemKey: primeKey, label: "Primes téléphonistes", planned: Number(o.plannedPrimeCost), brandId: o.brandId, sort: 1 });
  }
  const offerText = `${o.palierBuy} achetés = ${gifts.map((g) => `${g.qtyPerPalier} ${g.name}`).join(" + ")}`;
  const { id: activationId } = await insertActivation({
    values: {
      name: `Offre grossiste — ${info?.client ?? ""} — ${info?.brand ?? ""}`.slice(0, 200), type: type.key, date: o.startDate, endDate: o.endDate,
      city: info?.city ?? null, place: info?.client ?? null, responsibleId: o.responsibleId, offerLabel: offerText.slice(0, 200),
      description: `Offre grossiste v${o.version} : objectif ${o.targetUnits} unités, ${offerText}.`, plannedMaterials: [],
    },
    links: { brandIds: linkBrands, productIds, clientIds: [o.clientId] },
    budgetLines: lines,
    checklist: type.defaultChecklist.map((label, i) => ({ label, sort: i })),
    historyComment: "Création par la validation d'une offre grossiste",
  }, actor);
  const claimed = await db.update(wholesaleOffers).set({ activationId }).where(and(eq(wholesaleOffers.id, id), sql`activation_id is null`)).returning({ id: wholesaleOffers.id });
  if (!claimed.length) return o.activationId;
  await advanceActivation(activationId, "VALIDATED", actor, "Offre grossiste validée");
  return activationId;
}

/* ------------------------------------------------------------------ */
/* Lancement, dotations, réassorts                                      */
/* ------------------------------------------------------------------ */

/** Lancer et livrer une dotation : la direction (valideurs) ou le magasin (Livraisons « Valider »). */
async function canDeliver(v: OfferViewer, brandId: string) {
  return can(v.access.perms, "livraisons", "validate") || (await isValidator(v, brandId));
}

/** BL de matériel sur le grossiste pour une dotation validée : les gifts sortent du stock Matériel, au coût figé de l'article. */
async function deliverDotation(dotationId: string, actor: Actor): Promise<string> {
  const [d] = await db.select().from(wholesaleOfferDotations).where(eq(wholesaleOfferDotations.id, dotationId));
  if (!d) throw new OfferError("Dotation introuvable.");
  if (d.status !== "VALIDEE") throw new OfferError(d.status === "LIVREE" ? "Dotation déjà livrée." : "Dotation non validée.");
  const [o] = await db.select().from(wholesaleOffers).where(eq(wholesaleOffers.id, d.offerId));
  const gifts = await db.select().from(wholesaleOfferGifts).where(eq(wholesaleOfferGifts.offerId, d.offerId));
  const byId = new Map(gifts.map((g) => [g.id, g]));
  const lines = d.lines.filter((l) => l.quantity > 0).map((l) => {
    const g = byId.get(l.giftId);
    if (!g?.inventoryItemId) throw new OfferError("Gift sans article du stock Matériel : validez d'abord l'offre.");
    return { productId: null, inventoryItemId: g.inventoryItemId, quantity: String(l.quantity), unitPriceHt: "0", discountPct: "0" };
  });
  if (!lines.length) throw new OfferError("Dotation vide.");
  const activationId = o.activationId ?? (await ensureActivation(o.id, actor));
  const docId = await saveDraft({
    type: "BL", clientId: o.clientId, date: iso(today()), site: "COMANET", deliveryAddress: null, salesRepId: null, paymentModeKey: null,
    globalDiscountPct: "0", notes: `${d.kind === "INITIALE" ? "Dotation" : "Réassort"} de gifts — offre grossiste (payée par COMANET)`, activationId, lines,
  }, actor);
  try {
    await validateDocument(docId, actor);
  } catch (e) {
    await deleteDraft(docId, actor).catch(() => {});
    if (e instanceof CommercialBlockError) throw new OfferError(`BL de dotation bloqué : ${e.issues.map((i) => i.label).join(" ")}`);
    throw new OfferError(e instanceof Error ? e.message : "BL de dotation impossible.");
  }
  try { const { storedPdf } = await import("@/lib/gestion/pdf"); await storedPdf(docId, actor.id); } catch (e) { console.error("PDF du BL de dotation", docId, e); }
  await db.update(wholesaleOfferDotations).set({ status: "LIVREE", documentId: docId, deliveredAt: new Date() }).where(eq(wholesaleOfferDotations.id, dotationId));
  return docId;
}

/** Lancement : BL de la dotation initiale (stock Matériel décrémenté), offre en cours, activation démarrée. */
export async function launchOffer(id: string, viewer?: OfferViewer): Promise<{ documentId: string }> {
  const v = viewer ?? (await mustView());
  const [o] = await db.select().from(wholesaleOffers).where(eq(wholesaleOffers.id, id));
  if (!o) throw new OfferError("Offre introuvable.");
  if (o.status !== "VALIDEE") throw new OfferError(o.status === "EN_COURS" ? "Offre déjà lancée." : "Seule une offre validée se lance.");
  if (!(await canDeliver(v, o.brandId))) throw new OfferError("Accès refusé : le lancement fait sortir le stock Matériel (direction ou magasin).");
  const [d] = await db.select().from(wholesaleOfferDotations).where(and(eq(wholesaleOfferDotations.offerId, id), eq(wholesaleOfferDotations.kind, "INITIALE"), eq(wholesaleOfferDotations.status, "VALIDEE")));
  if (!d) throw new OfferError("Aucune dotation initiale validée.");
  const documentId = await deliverDotation(d.id, v.actor);
  await db.update(wholesaleOffers).set({ status: "EN_COURS", launchedAt: new Date(), updatedAt: new Date() }).where(and(eq(wholesaleOffers.id, id), eq(wholesaleOffers.status, "VALIDEE")));
  const [after] = await db.select({ a: wholesaleOffers.activationId }).from(wholesaleOffers).where(eq(wholesaleOffers.id, id));
  if (after?.a) await advanceActivation(after.a, "RUNNING", v.actor, "Offre grossiste lancée : dotation livrée");
  await audit({ actor: v.actor, action: "LAUNCH", module: "terrain", entity: "wholesale_offer", entityId: id, label: await offerLabel(db, id), after: { documentId } });
  await notify([o.responsibleId], { type: "OFFER_DECIDED", title: `Offre lancée — ${await offerLabel(db, id)}`, body: "La dotation est livrée au grossiste : la saisie des ventes est ouverte.", href: `/m/offre?id=${id}`, entityType: "wholesale_offer", entityId: id }, { except: v.actor.id });
  return { documentId };
}

/** Réassort en cours d'offre (gift épuisé avant la fin) : nouvelle demande, même circuit de validation. */
export async function requestReassort(offerId: string, lines: { giftId: string; quantity: number }[], reason: string | null, viewer?: OfferViewer): Promise<string> {
  const v = viewer ?? (await mustView());
  const [o] = await db.select().from(wholesaleOffers).where(eq(wholesaleOffers.id, offerId));
  if (!o) throw new OfferError("Offre introuvable.");
  if (o.status !== "EN_COURS") throw new OfferError("Un réassort se demande sur une offre en cours.");
  if (!isOwner(o, v.actor.id) && !(await isValidator(v, o.brandId))) throw new OfferError("Seule la personne qui porte l'offre demande un réassort.");
  const gifts = new Set((await db.select({ id: wholesaleOfferGifts.id }).from(wholesaleOfferGifts).where(eq(wholesaleOfferGifts.offerId, offerId))).map((g) => g.id));
  const clean = lines.filter((l) => gifts.has(l.giftId) && Number.isInteger(l.quantity) && l.quantity > 0);
  if (!clean.length) throw new OfferError("Indiquez au moins une quantité de réassort.");
  const pending = (await db.execute<{ n: number }>(sql`select count(*)::int as n from wholesale_offer_dotations where offer_id = ${offerId}::uuid and kind = 'REASSORT' and status = 'DEMANDEE'`)).rows[0];
  if (Number(pending?.n ?? 0) > 0) throw new OfferError("Un réassort attend déjà la direction.");
  const [row] = await db.insert(wholesaleOfferDotations).values({ offerId, kind: "REASSORT", lines: clean, reason: reason?.trim() || null, requestedById: v.actor.id }).returning({ id: wholesaleOfferDotations.id });
  await notify(await activationValidators(o.brandId, null), {
    type: "OFFER_SUBMITTED", title: `Réassort de gifts à valider — ${await offerLabel(db, offerId)}`,
    body: `${v.actor.name} · ${clean.reduce((a, l) => a + l.quantity, 0)} gifts${reason?.trim() ? ` · ${reason.trim()}` : ""}`, href: `/m/offre?id=${offerId}`, entityType: "wholesale_offer", entityId: offerId,
  }, { except: v.actor.id });
  return row.id;
}

/** Décision sur un réassort ; validé, il est livré aussitôt (BL) si le stock le permet, sinon il reste « à livrer ». */
export async function decideReassort(dotationId: string, approve: boolean, comment: string | null, viewer?: OfferViewer): Promise<{ delivered: boolean; error: string | null }> {
  const v = viewer ?? (await mustView());
  const text = comment?.trim() || null;
  if (!approve && !text) throw new OfferError("Un motif de refus est obligatoire.");
  const [d0] = await db.select().from(wholesaleOfferDotations).where(eq(wholesaleOfferDotations.id, dotationId));
  if (!d0) throw new OfferError("Réassort introuvable.");
  const [o] = await db.select().from(wholesaleOffers).where(eq(wholesaleOffers.id, d0.offerId));
  if (!(await isValidator(v, o.brandId))) throw new OfferError("Accès refusé : seule la direction valide un réassort.");
  await db.transaction(async (tx) => {
    const [d] = await tx.select().from(wholesaleOfferDotations).where(eq(wholesaleOfferDotations.id, dotationId)).for("update");
    if (d.status !== "DEMANDEE") throw new StaleOfferError("Ce réassort a déjà été traité.");
    await tx.update(wholesaleOfferDotations).set({ status: approve ? "VALIDEE" : "REFUSEE", decidedById: v.actor.id, decidedAt: new Date(), decisionComment: text }).where(eq(wholesaleOfferDotations.id, dotationId));
    await audit({ actor: v.actor, action: approve ? "VALIDATE" : "REFUSE", module: "terrain", entity: "wholesale_dotation", entityId: dotationId, label: await offerLabel(tx, o.id), after: { lines: d.lines, comment: text } }, tx);
  });
  let delivered = false, error: string | null = null;
  if (approve) {
    try { await deliverDotation(dotationId, v.actor); delivered = true; } catch (e) { error = e instanceof Error ? e.message : "Livraison impossible."; }
  }
  await notify([o.responsibleId], {
    type: "OFFER_DECIDED", title: `Réassort ${approve ? (delivered ? "validé et livré" : "validé, à livrer") : "refusé"} — ${await offerLabel(db, o.id)}`,
    body: `${v.actor.name}${text ? ` : ${text}` : ""}${error ? ` · ${error}` : ""}`, href: `/m/offre?id=${o.id}`, entityType: "wholesale_offer", entityId: o.id,
  }, { except: v.actor.id });
  return { delivered, error };
}

/** Livrer une dotation validée restée « à livrer » (stock insuffisant au moment de la validation). */
export async function deliverPendingDotation(dotationId: string, viewer?: OfferViewer): Promise<string> {
  const v = viewer ?? (await mustView());
  const [d] = await db.select().from(wholesaleOfferDotations).where(eq(wholesaleOfferDotations.id, dotationId));
  if (!d) throw new OfferError("Dotation introuvable.");
  const [o] = await db.select().from(wholesaleOffers).where(eq(wholesaleOffers.id, d.offerId));
  if (d.kind === "INITIALE") throw new OfferError("La dotation initiale part avec le lancement.");
  if (o.status !== "EN_COURS") throw new OfferError("L'offre n'est plus en cours.");
  if (!(await canDeliver(v, o.brandId))) throw new OfferError("Accès refusé : livrer fait sortir le stock Matériel (direction ou magasin).");
  return deliverDotation(dotationId, v.actor);
}

/* ------------------------------------------------------------------ */
/* Ventes relevées chez le grossiste                                    */
/* ------------------------------------------------------------------ */

export type SaleInput = {
  clientEventId: string;
  date: string;
  pharmacyId?: string | null;
  /** Pharmacie inconnue : création rapide (fiche marquée « à revoir »). */
  newPharmacy?: { name: string; city: string | null } | null;
  productId: string;
  quantity: number;
  giftsGiven: number;
};

/** Pharmacie créée depuis la saisie : nom + ville, type PHARMACIE, à revoir par la direction. Un nom déjà connu renvoie la fiche existante. */
async function quickPharmacy(tx: Tx, p: { name: string; city: string | null }, actor: Actor): Promise<{ id: string; created: boolean }> {
  const name = p.name.trim().replace(/\s+/g, " ").slice(0, 160);
  const key = normKey(name);
  if (key.length < 3) throw new OfferError("Nom de pharmacie trop court.");
  const hit = (await tx.execute<{ id: string }>(sql`select id::text from clients where name_key = ${key} union all select client_id::text from client_aliases where alias = ${key} limit 1`)).rows[0];
  if (hit) return { id: hit.id, created: false };
  const city = p.city?.trim().slice(0, 80) || null;
  const [row] = await tx.insert(clients).values({ name, nameKey: key, type: "PHARMACIE", city, sector: city ? cityToSector(city) : null, needsReview: true, active: true }).returning({ id: clients.id });
  await audit({ actor, action: "CREATE", module: "clients", entity: "client", entityId: row.id, label: name, after: { type: "PHARMACIE", city, from: "saisie offre grossiste" } }, tx);
  return { id: row.id, created: true };
}

/** Saisie de ventes (plusieurs pharmacies à la fois). Rejouer une ligne déjà reçue ne crée rien (`client_event_id`). */
export async function addSales(offerId: string, lines: SaleInput[], viewer?: OfferViewer): Promise<{ inserted: number; created: string[]; ids: Record<string, string> }> {
  const v = viewer ?? (await mustView());
  if (!v.canCreate) throw new OfferError("Accès refusé.");
  if (!lines.length) throw new OfferError("Aucune ligne à enregistrer.");
  if (lines.length > 60) throw new OfferError("60 lignes au plus par envoi.");
  const [o] = await db.select().from(wholesaleOffers).where(eq(wholesaleOffers.id, offerId));
  if (!o) throw new OfferError("Offre introuvable.");
  if (!acceptsSales(o.status as OfferStatus)) throw new OfferError(o.status === "CLOTUREE" ? "Offre clôturée : la saisie est fermée." : "La saisie s'ouvre au lancement de l'offre.");
  if (!isOwner(o, v.actor.id) && !(await isValidator(v, o.brandId))) throw new OfferError("Seule la personne qui porte l'offre relève ses ventes.");
  const products = new Set((await db.select({ p: wholesaleOfferProducts.productId }).from(wholesaleOfferProducts).where(eq(wholesaleOfferProducts.offerId, offerId))).map((r) => r.p));
  const todayIso = iso(today());
  for (const [i, l] of lines.entries()) {
    const n = `Ligne ${i + 1}`;
    if (!l.clientEventId || l.clientEventId.length > 80) throw new OfferError(`${n} : identifiant de saisie manquant.`);
    if (!ISO_DATE.test(l.date) || l.date > todayIso) throw new OfferError(`${n} : date invalide ou future.`);
    if (l.date < o.startDate) throw new OfferError(`${n} : vente antérieure au début de l'offre (${o.startDate}).`);
    if (!products.has(l.productId)) throw new OfferError(`${n} : produit hors de l'offre.`);
    if (!Number.isInteger(l.quantity) || l.quantity <= 0 || l.quantity > 100_000) throw new OfferError(`${n} : quantité invalide.`);
    if (!Number.isInteger(l.giftsGiven) || l.giftsGiven < 0 || l.giftsGiven > 10_000) throw new OfferError(`${n} : nombre de gifts invalide.`);
    if (!l.pharmacyId && !l.newPharmacy?.name?.trim()) throw new OfferError(`${n} : choisissez la pharmacie.`);
  }
  return db.transaction(async (tx) => {
    const created: string[] = [];
    const newIds = new Map<string, string>();
    let inserted = 0;
    for (const l of lines) {
      let pharmacyId = l.pharmacyId ?? null;
      if (!pharmacyId) {
        const k = normKey(l.newPharmacy!.name);
        pharmacyId = newIds.get(k) ?? null;
        if (!pharmacyId) {
          const r = await quickPharmacy(tx, l.newPharmacy!, v.actor);
          pharmacyId = r.id; newIds.set(k, r.id);
          if (r.created) created.push(l.newPharmacy!.name.trim());
        }
      } else {
        const ok = (await tx.execute<{ id: string }>(sql`select id::text from clients where id = ${pharmacyId}::uuid and active`)).rows[0];
        if (!ok) throw new OfferError("Pharmacie introuvable ou archivée.");
      }
      const r = await tx.insert(wholesaleOfferSales).values({
        offerId, date: l.date, pharmacyId, productId: l.productId, quantity: l.quantity, giftsGiven: l.giftsGiven, createdById: v.actor.id, clientEventId: l.clientEventId,
      }).onConflictDoNothing().returning({ id: wholesaleOfferSales.id });
      inserted += r.length;
    }
    // Identifiants des lignes (nouvelles ou déjà reçues) : le téléphone y rattache ensuite la photo du bon.
    const keys = lines.map((l) => l.clientEventId);
    const ids = Object.fromEntries((await tx.execute<{ id: string; k: string }>(sql`
      select id::text, client_event_id as k from wholesale_offer_sales where offer_id = ${offerId}::uuid and client_event_id = any(${pgArray(keys, "text")})`)).rows.map((r) => [r.k, r.id]));
    return { inserted, created, ids };
  });
}

/** Une ligne de vente ne se supprime que par son auteur, tant que l'offre n'est pas clôturée. */
export async function deleteSale(saleId: string, viewer?: OfferViewer): Promise<void> {
  const v = viewer ?? (await mustView());
  await db.transaction(async (tx) => {
    const r = (await tx.execute<{ created_by_id: string | null; status: string }>(sql`
      select s.created_by_id::text, o.status from wholesale_offer_sales s join wholesale_offers o on o.id = s.offer_id where s.id = ${saleId}::uuid for update of s`)).rows[0];
    if (!r) throw new OfferError("Ligne introuvable.");
    if (r.created_by_id !== v.actor.id) throw new OfferError("Seule la personne qui a saisi la ligne peut la supprimer.");
    if (r.status === "CLOTUREE") throw new OfferError("Offre clôturée : ses ventes ne se modifient plus.");
    await tx.delete(wholesaleOfferSales).where(eq(wholesaleOfferSales.id, saleId));
  });
}

/** Photo du bon : rangée avec les fichiers de l'activation liée (`content_assets`), rattachée à la ligne. */
export async function attachSalePhoto(saleId: string, file: { name: string; mime: string; data: Buffer }, viewer?: OfferViewer): Promise<void> {
  const v = viewer ?? (await mustView());
  const r = (await db.execute<{ created_by_id: string | null; activation_id: string | null; status: string }>(sql`
    select s.created_by_id::text, o.activation_id::text, o.status from wholesale_offer_sales s join wholesale_offers o on o.id = s.offer_id where s.id = ${saleId}::uuid`)).rows[0];
  if (!r) throw new OfferError("Ligne introuvable.");
  if (r.created_by_id !== v.actor.id) throw new OfferError("Seule la personne qui a saisi la ligne y joint une photo.");
  if (!r.activation_id) throw new OfferError("Offre sans opération liée : photo impossible.");
  const { storeAsset } = await import("@/lib/content/assets");
  const asset = await storeAsset({ owner: { activationId: r.activation_id }, kind: "PHOTO", name: file.name, mime: file.mime, data: file.data, uploadedById: v.actor.id });
  const assetId = (asset as { id?: string } | null)?.id ?? null;
  if (assetId) await db.update(wholesaleOfferSales).set({ photoAssetId: assetId }).where(eq(wholesaleOfferSales.id, saleId));
}

/* ------------------------------------------------------------------ */
/* Clôture, contrôle de dotation, verdict, nouvelle version             */
/* ------------------------------------------------------------------ */

export type CloseInput = { counts: { giftId: string; counted: number; destination: "RECUPERES" | "LAISSES" | null }[]; realPrimeCost: number | null };

/**
 * Clôture : Sara compte les gifts restants chez le grossiste. Récupérés : ils reviennent au stock central (mouvement
 * ENTREE) ; laissés : ils restent chez le grossiste pour l'offre suivante (affichés dans sa prochaine moulinette).
 * Les ventes saisies après la date de fin restent acceptées jusqu'ici. Écart de dotation au-delà du seuil : la direction
 * est prévenue.
 */
export async function closeOffer(id: string, input: CloseInput, viewer?: OfferViewer): Promise<{ control: DotationControlRow[] }> {
  const v = viewer ?? (await mustView());
  const settings = (await getSettings()).wholesaleOffers;
  const [o] = await db.select().from(wholesaleOffers).where(eq(wholesaleOffers.id, id));
  if (!o) throw new OfferError("Offre introuvable.");
  if (o.status !== "EN_COURS") throw new OfferError("Seule une offre en cours se clôture.");
  if (!isOwner(o, v.actor.id) && !(await isValidator(v, o.brandId))) throw new OfferError("Seule la personne qui porte l'offre la clôture.");
  if (input.realPrimeCost !== null && (!Number.isFinite(input.realPrimeCost) || input.realPrimeCost < 0)) throw new OfferError("Montant des primes invalide.");
  const detail = await offerDetailRaw(id);
  for (const g of detail.gifts) {
    const c = input.counts.find((x) => x.giftId === g.id);
    if (!c || !Number.isInteger(c.counted) || c.counted < 0) throw new OfferError(`${g.name} : comptez les gifts restants chez le grossiste (0 si aucun).`);
    if (c.counted > g.doted) throw new OfferError(`${g.name} : ${c.counted} restants pour ${g.doted} dotés — recomptez.`);
    if (c.counted > 0 && !c.destination) throw new OfferError(`${g.name} : dites si les restants sont récupérés ou laissés pour l'offre suivante.`);
  }
  const todayIso = iso(today());
  await db.transaction(async (tx) => {
    const [locked] = await tx.select({ status: wholesaleOffers.status }).from(wholesaleOffers).where(eq(wholesaleOffers.id, id)).for("update");
    if (locked?.status !== "EN_COURS") throw new StaleOfferError("Offre déjà clôturée.");
    for (const g of detail.gifts) {
      const c = input.counts.find((x) => x.giftId === g.id)!;
      await tx.update(wholesaleOfferGifts).set({ countedRemaining: c.counted, remainingDestination: c.counted > 0 ? c.destination : null }).where(eq(wholesaleOfferGifts.id, g.id));
      if (c.counted > 0 && c.destination === "RECUPERES" && g.inventoryItemId) {
        await recordMovement({ itemId: g.inventoryItemId, type: "ENTREE", quantity: c.counted, unitCost: g.unitCost, clientId: o.clientId, activationId: o.activationId, date: todayIso, createdById: v.actor.id, reason: "Gifts restants récupérés chez le grossiste (offre clôturée)" }, tx);
      }
    }
    await tx.update(wholesaleOffers).set({ status: "CLOTUREE", closedAt: new Date(), closedById: v.actor.id, realPrimeCost: money(input.realPrimeCost ?? Number(o.plannedPrimeCost ?? 0)), updatedAt: new Date() }).where(eq(wholesaleOffers.id, id));
    await audit({ actor: v.actor, action: "CLOSE", module: "terrain", entity: "wholesale_offer", entityId: id, label: await offerLabel(tx, id), after: { counts: input.counts, realPrimeCost: input.realPrimeCost } }, tx);
  });
  // Réel de l'activation : primes payées (dépense TRADE), gifts consommés au coût figé (poste « Offre / UG », non reflété).
  const after = await offerDetailRaw(id);
  if (o.activationId) {
    const lines = await db.select().from(activationBudgetLines).where(eq(activationBudgetLines.activationId, o.activationId));
    const refs = await activationRefs();
    for (const l of lines) {
      const offerLine = refs.costItems.find((c) => c.key === l.costItemKey)?.reflectsExpense === false;
      const spent = offerLine ? after.bilan.giftCost : l.costItemKey === settings.primeCostItemKey ? after.bilan.primeCost : null;
      if (spent !== null) await db.update(activationBudgetLines).set({ spent: String(spent) }).where(eq(activationBudgetLines.id, l.id));
    }
    await syncActivationExpenses(o.activationId);
    await advanceActivation(o.activationId, "DONE", v.actor, "Offre grossiste clôturée");
  }
  if (after.control.some((c) => c.alert)) {
    const worst = after.control.find((c) => c.alert)!;
    await notify(await activationValidators(o.brandId, null), {
      type: "OFFER_GAP", title: `Écart de dotation — ${await offerLabel(db, id)}`,
      body: `${worst.name} : ${worst.consumed ?? "—"} gifts consommés pour ${after.progress.units} unités relevées (écart ${worst.gapUnits ?? "—"} unités${worst.gapPct !== null ? `, ${worst.gapPct} %` : ""}).`,
      href: `/m/offre?id=${id}`, entityType: "wholesale_offer", entityId: id,
    }, { except: v.actor.id });
  }
  return { control: after.control };
}

/** Verdict de la direction sur une offre clôturée. */
export async function setVerdict(id: string, verdict: Verdict, note: string | null, viewer?: OfferViewer): Promise<void> {
  const v = viewer ?? (await mustView());
  const [o] = await db.select().from(wholesaleOffers).where(eq(wholesaleOffers.id, id));
  if (!o) throw new OfferError("Offre introuvable.");
  if (!(await isValidator(v, o.brandId))) throw new OfferError("Accès refusé : le verdict appartient à la direction.");
  if (o.status !== "CLOTUREE") throw new OfferError("Le verdict se rend sur une offre clôturée.");
  if (!["RECONDUIRE", "AJUSTER", "ARRETER"].includes(verdict)) throw new OfferError("Verdict inconnu.");
  await db.update(wholesaleOffers).set({ verdict, verdictNote: note?.trim() || null, verdictById: v.actor.id, verdictAt: new Date(), updatedAt: new Date() }).where(eq(wholesaleOffers.id, id));
  await audit({ actor: v.actor, action: "VERDICT", module: "terrain", entity: "wholesale_offer", entityId: id, label: await offerLabel(db, id), after: { verdict, note } });
  await notify([o.responsibleId], { type: "OFFER_DECIDED", title: `Verdict « ${verdict.toLowerCase()} » — ${await offerLabel(db, id)}`, body: note, href: `/m/offre?id=${id}`, entityType: "wholesale_offer", entityId: id }, { except: v.actor.id });
}

/** Nouvelle version d'une offre validée, refusée ou clôturée : copie en brouillon, liée à la précédente. Une offre en cours se clôture d'abord. */
export async function newVersion(id: string, viewer?: OfferViewer): Promise<string> {
  const v = viewer ?? (await mustView());
  if (!v.canCreate) throw new OfferError("Accès refusé.");
  const [o] = await db.select().from(wholesaleOffers).where(eq(wholesaleOffers.id, id));
  if (!o) throw new OfferError("Offre introuvable.");
  if (!canNewVersion(o.status as OfferStatus)) throw new OfferError(o.status === "EN_COURS" ? "Offre en cours : clôturez-la avant d'en créer une nouvelle version." : "Ce brouillon se modifie directement.");
  if (!isOwner(o, v.actor.id) && !(await isValidator(v, o.brandId))) throw new OfferError("Seule la personne qui porte l'offre en crée une nouvelle version.");
  const open = (await db.execute<{ id: string }>(sql`select id::text from wholesale_offers where previous_id = ${id}::uuid and status in ('BROUILLON', 'SOUMISE') limit 1`)).rows[0];
  if (open) return open.id;
  return db.transaction(async (tx) => {
    const [row] = await tx.insert(wholesaleOffers).values({
      version: o.version + 1, previousId: o.id, clientId: o.clientId, brandId: o.brandId, responsibleId: o.responsibleId, createdById: v.actor.id,
      startDate: o.startDate < iso(today()) ? iso(today()) : o.startDate, endDate: o.endDate < iso(today()) ? iso(today()) : o.endDate,
      palierBuy: o.palierBuy, targetUnits: o.targetUnits, primePerPalier: o.primePerPalier, note: o.note,
    }).returning({ id: wholesaleOffers.id });
    const prods = await tx.select({ p: wholesaleOfferProducts.productId }).from(wholesaleOfferProducts).where(eq(wholesaleOfferProducts.offerId, id));
    if (prods.length) await tx.insert(wholesaleOfferProducts).values(prods.map((p) => ({ offerId: row.id, productId: p.p })));
    const gifts = await tx.select().from(wholesaleOfferGifts).where(eq(wholesaleOfferGifts.offerId, id)).orderBy(wholesaleOfferGifts.sort);
    if (gifts.length) await tx.insert(wholesaleOfferGifts).values(gifts.map((g) => ({
      offerId: row.id, inventoryItemId: g.inventoryItemId, isNew: g.inventoryItemId ? false : g.isNew, newName: g.inventoryItemId ? null : g.newName,
      newUnitCost: g.inventoryItemId ? null : g.newUnitCost, newSupplier: g.inventoryItemId ? null : g.newSupplier, qtyPerPalier: g.qtyPerPalier, sort: g.sort,
    })));
    return row.id;
  }).then(async (newId) => { await refreshPricing(newId, (await getSettings()).wholesaleOffers); return newId; });
}

/* ------------------------------------------------------------------ */
/* Lecture                                                             */
/* ------------------------------------------------------------------ */

export type OfferGiftView = {
  id: string; inventoryItemId: string | null; name: string; isNew: boolean; newSupplier: string | null; qtyPerPalier: number; unitCost: number | null;
  stock: number | null; doted: number; given: number; countedRemaining: number | null; remainingDestination: "RECUPERES" | "LAISSES" | null;
};

async function offerDetailRaw(id: string) {
  const settings = (await getSettings()).wholesaleOffers;
  const [o] = await db.select().from(wholesaleOffers).where(eq(wholesaleOffers.id, id));
  if (!o) throw new OfferError("Offre introuvable.");
  const ev = await evaluate(db, o, settings);
  const dots = await db.select().from(wholesaleOfferDotations).where(eq(wholesaleOfferDotations.offerId, id)).orderBy(wholesaleOfferDotations.requestedAt);
  const doted = new Map<string, number>();
  for (const d of dots) if (d.status === "LIVREE") for (const l of d.lines) doted.set(l.giftId, (doted.get(l.giftId) ?? 0) + l.quantity);
  const sales = (await db.execute<{ id: string; date: string; pharmacy_id: string; pharmacy: string; city: string | null; product_id: string; product: string; quantity: number; gifts_given: number; created_by_id: string | null; author: string | null; photo: string | null; needs_review: boolean }>(sql`
    select s.id::text, s.date::text, s.pharmacy_id::text, c.name as pharmacy, c.city, s.product_id::text, p.name as product, s.quantity, s.gifts_given,
      s.created_by_id::text, u.name as author, s.photo_asset_id::text as photo, c.needs_review
    from wholesale_offer_sales s join clients c on c.id = s.pharmacy_id join products p on p.id = s.product_id left join users u on u.id = s.created_by_id
    where s.offer_id = ${id}::uuid order by s.date desc, s.created_at desc`)).rows;
  // Nouvelle pharmacie : aucun achat direct COMANET ni aucune offre précédente de ce grossiste avant le début.
  const pharmacyIds = [...new Set(sales.map((s) => s.pharmacy_id))];
  const known = pharmacyIds.length ? new Set((await db.execute<{ id: string }>(sql`
    select distinct client_id::text as id from sales where client_id = any(${pgArray(pharmacyIds)}) and date < ${o.startDate}::date
    union select distinct s.pharmacy_id::text from wholesale_offer_sales s join wholesale_offers x on x.id = s.offer_id
      where s.pharmacy_id = any(${pgArray(pharmacyIds)}) and x.client_id = ${o.clientId}::uuid and x.id <> ${id}::uuid and s.date < ${o.startDate}::date`)).rows.map((r) => r.id)) : new Set<string>();
  const newPharmacyIds = new Set(pharmacyIds.filter((p) => !known.has(p)));
  const saleLines = sales.map((s) => ({ date: s.date, pharmacyId: s.pharmacy_id, productId: s.product_id, quantity: Number(s.quantity), giftsGiven: Number(s.gifts_given) }));
  const totalDoted = [...doted.values()].reduce((a, b) => a + b, 0);
  const progress = offerProgress({ targetUnits: o.targetUnits, endDate: o.endDate, today: iso(today()), sales: saleLines, giftsDoted: totalDoted, newPharmacyIds });
  const givenTotal = progress.giftsGiven;
  const gifts: OfferGiftView[] = ev.gifts.map((g) => {
    const row = ev.giftRows.find((r) => r.id === g.key)!;
    return {
      id: g.key, inventoryItemId: g.inventoryItemId, name: g.name, isNew: g.isNew, newSupplier: row.newSupplier, qtyPerPalier: g.qtyPerPalier, unitCost: g.unitCost,
      stock: g.stock, doted: doted.get(g.key) ?? 0,
      // Gifts remis déclarés : répartis au prorata du nombre de gifts par palier (cas courant : un seul gift).
      given: ev.gifts.length === 1 ? givenTotal : Math.round((givenTotal * g.qtyPerPalier) / Math.max(1, ev.gifts.reduce((a, x) => a + x.qtyPerPalier, 0))),
      countedRemaining: row.countedRemaining, remainingDestination: row.remainingDestination,
    };
  });
  const control = dotationControl({ palierBuy: o.palierBuy, unitsSold: progress.units, gifts: gifts.map((g) => ({ key: g.id, name: g.name, qtyPerPalier: g.qtyPerPalier, doted: g.doted, counted: g.countedRemaining })) }, settings.dotationGapAlertPct);
  const frozenPph = Object.fromEntries(ev.products.map((p) => [p.productId, p.pph]));
  const bilan: OfferBilan = offerBilan({
    sales: saleLines, frozenPph,
    gifts: gifts.map((g) => ({ consumed: g.countedRemaining === null ? null : g.doted - g.countedRemaining, unitCost: g.unitCost })),
    primeCost: o.realPrimeCost !== null ? Number(o.realPrimeCost) : Number(o.plannedPrimeCost ?? 0),
  });
  return { offer: o, products: ev.products, pricing: ev.pricing, gifts, dotations: dots, sales, newPharmacyIds, progress, control, bilan, settings };
}

export type OfferDetail = Omit<Awaited<ReturnType<typeof offerDetailRaw>>, "newPharmacyIds"> & {
  /** Pharmacies jamais servies avant l'offre (ni achat direct COMANET, ni offre précédente de ce grossiste). */
  newPharmacyIds: string[];
  client: { id: string; name: string; city: string | null };
  brand: { id: string; name: string };
  responsible: string;
  decidedBy: string | null;
  context: OfferContext;
  lightNow: { light: Light; reasons: string[] } | null;
  documents: { id: string; number: string | null; date: string }[];
  /** Compte connecté : ses propres lignes de vente se suppriment. */
  me: string;
  can: { edit: boolean; submit: boolean; decide: boolean; launch: boolean; sell: boolean; close: boolean; verdict: boolean; reassort: boolean; decideReassort: boolean; newVersion: boolean; seeMargins: boolean; deliver: boolean; deleteDraft: boolean };
};

/** Fiche d'une offre pour la personne connectée ; `null` si hors de son périmètre. */
export async function getOffer(id: string, viewer?: OfferViewer | null): Promise<OfferDetail | null> {
  const v = viewer ?? (await offerViewer());
  if (!v) return null;
  const raw = await offerDetailRaw(id).catch(() => null);
  if (!raw) return null;
  const o = raw.offer;
  const validator = await isValidator(v, o.brandId);
  const owner = isOwner(o, v.actor.id);
  if (!v.seeAll && !validator && !owner) return null;
  const info = (await db.execute<{ client: string; city: string | null; brand: string; resp: string; decided: string | null }>(sql`
    select c.name as client, c.city, ${offerBrandsSql} as brand, r.name as resp, d.name as decided from wholesale_offers o join clients c on c.id = o.client_id
    join users r on r.id = o.responsible_id left join users d on d.id = o.decided_by_id where o.id = ${id}::uuid`)).rows[0];
  const context = await offerContext({ clientId: o.clientId, brandId: o.brandId, responsibleId: o.responsibleId, startDate: o.startDate, excludeOfferId: o.id });
  const status = o.status as OfferStatus;
  const lightNow = status === "BROUILLON" || status === "SOUMISE" ? lightFor(raw.pricing, raw.gifts.map((g) => ({ key: g.id, name: g.name, qtyPerPalier: g.qtyPerPalier, unitCost: g.unitCost, stock: g.stock, isNew: g.isNew })), context, raw.settings) : null;
  const docIds = raw.dotations.map((d) => d.documentId).filter((x): x is string => !!x);
  const documents = docIds.length ? (await db.execute<{ id: string; number: string | null; date: string }>(sql`select id::text, number, date::text from sales_documents where id = any(${pgArray(docIds)}) order by date`)).rows : [];
  const deliver = !v.access.preview && (await canDeliver(v, o.brandId));
  const act = !v.access.preview;
  return {
    ...raw,
    newPharmacyIds: [...raw.newPharmacyIds],
    client: { id: o.clientId, name: info?.client ?? "", city: info?.city ?? null }, brand: { id: o.brandId, name: info?.brand ?? "" },
    responsible: info?.resp ?? "", decidedBy: info?.decided ?? null, context, lightNow, documents, me: v.actor.id,
    can: {
      decideReassort: act && validator && raw.dotations.some((d) => d.kind === "REASSORT" && d.status === "DEMANDEE"),
      deleteDraft: act && status === "BROUILLON" && !o.submittedAt && owner,
      edit: act && status === "BROUILLON" && (owner || validator), submit: act && status === "BROUILLON" && (owner || validator),
      decide: act && status === "SOUMISE" && validator, launch: act && status === "VALIDEE" && deliver,
      sell: act && status === "EN_COURS" && (owner || validator) && v.canCreate, close: act && status === "EN_COURS" && (owner || validator),
      verdict: act && status === "CLOTUREE" && validator, reassort: act && status === "EN_COURS" && (owner || validator),
      newVersion: act && canNewVersion(status) && (owner || validator) && v.canCreate, seeMargins: v.seeMargins, deliver,
    },
  };
}

export type OfferListRow = {
  id: string; version: number; status: OfferStatus; client: string; clientId: string; brand: string; brandId: string; responsible: string; startDate: string; endDate: string;
  palierBuy: number; targetUnits: number; gifts: string; giftItemIds: string[]; plannedTotal: number | null; giftPctPph: number | null; light: Light | null;
  units: number; pharmacies: number; realCost: number | null; verdict: Verdict | null; pendingReassort: boolean;
};

/** Liste et historique comparatif (filtres grossiste / marque / gift / statut). La portée est appliquée ici. */
export async function listOffers(f: { clientId?: string | null; brandId?: string | null; itemId?: string | null; status?: OfferStatus | "ACTIVES" | null; mine?: boolean } = {}, viewer?: OfferViewer | null): Promise<OfferListRow[]> {
  const v = viewer ?? (await offerViewer());
  if (!v) return [];
  const own = !v.seeAll || f.mine;
  const rows = (await db.execute<Record<string, unknown>>(sql`
    select o.id::text, o.version, o.status, c.name as client, o.client_id::text as client_id, ${offerBrandsSql} as brand, o.brand_id::text as brand_id, u.name as responsible,
      o.start_date::text as start_date, o.end_date::text as end_date, o.palier_buy, o.target_units, o.planned_total::text as planned_total, o.gift_pct_pph::text as gift_pct,
      o.light, o.verdict, o.real_prime_cost::text as real_prime, o.planned_prime_cost::text as planned_prime,
      (select string_agg(coalesce(i.name, g.new_name) || ' ×' || g.qty_per_palier, ', ' order by g.sort) from wholesale_offer_gifts g left join inventory_items i on i.id = g.inventory_item_id where g.offer_id = o.id) as gifts,
      (select coalesce(array_agg(g.inventory_item_id::text), '{}') from wholesale_offer_gifts g where g.offer_id = o.id and g.inventory_item_id is not null) as item_ids,
      (select coalesce(sum(s.quantity), 0)::int from wholesale_offer_sales s where s.offer_id = o.id) as units,
      (select count(distinct s.pharmacy_id)::int from wholesale_offer_sales s where s.offer_id = o.id) as pharmacies,
      (select case when bool_and(g.counted_remaining is not null and g.unit_cost is not null) then sum(greatest(0, coalesce(dl.q, 0) - g.counted_remaining) * g.unit_cost)::text end
        from wholesale_offer_gifts g left join lateral (
          select sum((l->>'quantity')::int) as q from wholesale_offer_dotations d, jsonb_array_elements(d.lines) l where d.offer_id = o.id and d.status = 'LIVREE' and l->>'giftId' = g.id::text
        ) dl on true where g.offer_id = o.id) as real_gift,
      exists (select 1 from wholesale_offer_dotations d where d.offer_id = o.id and d.kind = 'REASSORT' and d.status = 'DEMANDEE') as pending_reassort
    from wholesale_offers o join clients c on c.id = o.client_id join users u on u.id = o.responsible_id
    where true
    ${own ? sql`and (o.responsible_id = ${v.actor.id}::uuid or o.created_by_id = ${v.actor.id}::uuid)` : sql``}
    ${f.clientId ? sql`and o.client_id = ${f.clientId}::uuid` : sql``}
    ${f.brandId ? sql`and (o.brand_id = ${f.brandId}::uuid or exists (select 1 from wholesale_offer_products wp join products p on p.id = wp.product_id where wp.offer_id = o.id and p.brand_id = ${f.brandId}::uuid))` : sql``}
    ${f.itemId ? sql`and exists (select 1 from wholesale_offer_gifts g where g.offer_id = o.id and g.inventory_item_id = ${f.itemId}::uuid)` : sql``}
    ${f.status === "ACTIVES" ? sql`and o.status in ('BROUILLON', 'SOUMISE', 'VALIDEE', 'EN_COURS')` : f.status ? sql`and o.status = ${f.status}` : sql``}
    order by case o.status when 'SOUMISE' then 0 when 'EN_COURS' then 1 when 'VALIDEE' then 2 when 'BROUILLON' then 3 else 4 end, o.start_date desc
    limit 300`)).rows;
  return rows.map((r) => {
    const realGift = num(r.real_gift);
    const prime = r.status === "CLOTUREE" ? Number(r.real_prime ?? r.planned_prime ?? 0) : 0;
    return {
      id: String(r.id), version: Number(r.version), status: r.status as OfferStatus, client: String(r.client), clientId: String(r.client_id), brand: String(r.brand), brandId: String(r.brand_id),
      responsible: String(r.responsible), startDate: String(r.start_date), endDate: String(r.end_date), palierBuy: Number(r.palier_buy), targetUnits: Number(r.target_units),
      gifts: String(r.gifts ?? ""), giftItemIds: (r.item_ids as string[]) ?? [], plannedTotal: num(r.planned_total), giftPctPph: num(r.gift_pct), light: (r.light as Light) ?? null,
      units: Number(r.units), pharmacies: Number(r.pharmacies), realCost: r.status === "CLOTUREE" && realGift !== null ? Math.round((realGift + prime) * 100) / 100 : null,
      verdict: (r.verdict as Verdict) ?? null, pendingReassort: Boolean(r.pending_reassort),
    };
  });
}

/**
 * Ce que la moulinette propose : grossistes, marques, produits de TOUTES les marques du compte (multimarque, prix selon le
 * grossiste), gifts de tout le stock Matériel. `brandId` = marque principale, pour le contexte (budget, dernier achat).
 */
export async function moulinetteData(clientId: string | null, brandId: string | null, viewer?: OfferViewer | null) {
  const v = viewer ?? (await offerViewer());
  if (!v || !v.canCreate) throw new OfferError("Accès refusé.");
  const a = v.access;
  const brandIds = a.scope === "ALL" || !a.brandIds.length ? null : a.brandIds;
  const [wholesalers, brands, items] = await Promise.all([
    db.execute<{ id: string; name: string; city: string | null }>(sql`select id::text, name, city from clients where active and type = 'GROSSISTE' order by name`),
    db.execute<{ id: string; name: string }>(sql`select id::text, name from brands where active and merged_into_id is null ${brandIds ? sql`and id = any(${pgArray(brandIds)})` : sql``} order by name`),
    db.execute<{ id: string; name: string; brand_id: string | null; category: string; stock: number; cost: string }>(sql`
      select i.id::text, i.name, i.brand_id::text, i.category_key as category, i.stock, i.unit_cost::text as cost from inventory_items i
      where i.active order by i.name`),
  ]);
  const ids = (await db.execute<{ id: string }>(sql`
    select p.id::text from products p join brands b on b.id = p.brand_id
    where p.active and b.active and b.merged_into_id is null ${brandIds ? sql`and p.brand_id = any(${pgArray(brandIds)})` : sql``}
    order by b.name, p.name`)).rows.map((r) => r.id);
  const products = await productPrices(db, clientId ?? "00000000-0000-0000-0000-000000000000", ids);
  const context = clientId && brandId ? await offerContext({ clientId, brandId, responsibleId: v.actor.id, startDate: iso(today()) }) : null;
  const s = (await getSettings()).wholesaleOffers;
  return {
    today: iso(today()),
    thresholds: { maxGiftPctPph: s.maxGiftPctPph, redGiftPctPph: s.redGiftPctPph, dotationGapAlertPct: s.dotationGapAlertPct },
    wholesalers: wholesalers.rows, brands: brands.rows,
    products: products.map((p) => ({ productId: p.productId, brandId: p.brandId, name: p.name, pph: p.pph, costPrice: v.seeMargins ? p.costPrice : null, netPrice: v.seeMargins ? p.netPrice : null })),
    items: items.rows.map((i) => ({ id: i.id, name: i.name, brandId: i.brand_id, category: i.category, stock: Number(i.stock), unitCost: Number(i.cost) })),
    context, seeMargins: v.seeMargins,
  };
}

/** Pharmacies proposées à la saisie : celles déjà relevées sur les offres de ce grossiste d'abord, puis recherche. */
export async function salePharmacies(offerId: string, q: string): Promise<{ id: string; name: string; city: string | null; recent: boolean }[]> {
  const k = normKey(q);
  const recent = (await db.execute<{ id: string; name: string; city: string | null }>(sql`
    select distinct c.id::text, c.name, c.city from wholesale_offer_sales s join wholesale_offers o on o.id = s.offer_id join clients c on c.id = s.pharmacy_id
    where o.client_id = (select client_id from wholesale_offers where id = ${offerId}::uuid) and c.active order by c.name limit 200`)).rows;
  if (k.length < 2) return recent.slice(0, 40).map((r) => ({ ...r, recent: true }));
  const hits = recent.filter((r) => normKey(r.name).includes(k) || normKey(r.city ?? "").includes(k)).map((r) => ({ ...r, recent: true }));
  const others = (await db.execute<{ id: string; name: string; city: string | null }>(sql`
    select id::text, name, city from clients where active and type in ('PHARMACIE', 'PARAPHARMACIE', 'AUTRE') and (name_key like ${`%${k}%`} or upper(coalesce(city, '')) like ${`%${k}%`}) order by name limit 30`)).rows;
  return [...hits, ...others.filter((o) => !hits.some((h) => h.id === o.id)).map((o) => ({ ...o, recent: false }))].slice(0, 30);
}

/** File « À décider » : offres soumises et réassorts demandés, pour les marques que la personne valide. */
export async function pendingOfferDecisions(viewer?: OfferViewer | null): Promise<{ kind: "OFFRE" | "REASSORT"; id: string; offerId: string; title: string; context: string; why: string; lines: string[]; amount: number | null; dueDate: string }[]> {
  const v = viewer ?? (await offerViewer());
  if (!v) return [];
  const rows = (await db.execute<{ id: string; offer_id: string; kind: string; client: string; brand: string; brand_id: string; resp: string; start: string; total: string | null; pct: string | null; light: string | null; red: string | null; reasons: string[]; lines: { giftId: string; quantity: number }[] | null; reason: string | null; target: number; palier: number }>(sql`
    select o.id::text, o.id::text as offer_id, 'OFFRE' as kind, c.name as client, b.name as brand, o.brand_id::text, u.name as resp, o.start_date::text as start,
      o.planned_total::text as total, o.gift_pct_pph::text as pct, o.light, o.red_reason as red, o.light_reasons as reasons, null::jsonb as lines, null as reason, o.target_units as target, o.palier_buy as palier
    from wholesale_offers o join clients c on c.id = o.client_id join brands b on b.id = o.brand_id join users u on u.id = o.responsible_id where o.status = 'SOUMISE'
    union all
    select d.id::text, o.id::text, 'REASSORT', c.name, b.name, o.brand_id::text, u.name, o.start_date::text, null, null, null, null, '[]'::jsonb, d.lines, d.reason, o.target_units, o.palier_buy
    from wholesale_offer_dotations d join wholesale_offers o on o.id = d.offer_id join clients c on c.id = o.client_id join brands b on b.id = o.brand_id join users u on u.id = d.requested_by_id
    where d.kind = 'REASSORT' and d.status = 'DEMANDEE'`)).rows;
  const out = [];
  const allowed = new Map<string, boolean>();
  for (const r of rows) {
    if (!allowed.has(r.brand_id)) allowed.set(r.brand_id, await isValidator(v, r.brand_id));
    if (!allowed.get(r.brand_id)) continue;
    if (r.kind === "OFFRE") {
      out.push({
        kind: "OFFRE" as const, id: r.id, offerId: r.offer_id, title: `${r.client} · ${r.brand}`,
        context: `Offre grossiste · ${r.resp} · feu ${String(r.light ?? "—").toLowerCase()}`,
        why: r.red ? `Feu rouge, motif : ${r.red}` : (r.reasons?.[0] ?? `${r.palier} achetés = gifts, objectif ${r.target} unités.`),
        lines: [`Objectif ${r.target} unités, palier ${r.palier}`, `Gifts : ${r.pct ?? "—"} % du PPH`, ...(r.reasons ?? []).slice(0, 3)],
        amount: num(r.total), dueDate: r.start,
      });
    } else {
      const q = (r.lines ?? []).reduce((a, l) => a + l.quantity, 0);
      out.push({ kind: "REASSORT" as const, id: r.id, offerId: r.offer_id, title: `${r.client} · ${r.brand}`, context: `Réassort de gifts · ${r.resp}`, why: r.reason ?? `${q} gifts supplémentaires demandés.`, lines: [`${q} gifts`], amount: null, dueDate: iso(today()) });
    }
  }
  return out;
}

export type { OfferPricing, OfferProgress, DotationControlRow, OfferBilan, Light, OfferStatus, Verdict };
