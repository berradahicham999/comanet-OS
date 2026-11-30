/**
 * ANIMATION GROSSISTE — règles pures (testées sans base, utilisées par le téléphone ET le serveur).
 *
 * Une offre : « n produits de la marque achetés (produits mélangés) = gifts offerts », payée par COMANET. Le grossiste ne
 * fournit aucune donnée : l'animatrice relève les ventes chez lui. Seule définition de :
 *  - la dotation (`dotationPlan()`) : paliers de l'objectif × gifts par palier ;
 *  - le chiffrage (`priceOffer()`) : coût des gifts, primes, total, coût par unité, part gift / PPH, marge restante ;
 *  - le feu tricolore (`trafficLight()`), le suivi (`offerProgress()`), le contrôle de dotation (`dotationControl()`),
 *    le bilan (`offerBilan()`), le ROI et le verdict proposé (`wholesaleRoi()`, `proposeVerdict()`).
 * Aucun seuil n'est écrit ici : ils arrivent de `settings.wholesaleOffers`. Une donnée manquante reste `null`
 * (« — », « non mesurable »), jamais estimée.
 */

export type OfferStatus = "BROUILLON" | "SOUMISE" | "VALIDEE" | "REFUSEE" | "EN_COURS" | "CLOTUREE" | "REMPLACEE";
export type Light = "VERT" | "ORANGE" | "ROUGE";
export type Verdict = "RECONDUIRE" | "AJUSTER" | "ARRETER";

export const OFFER_STATUS_LABELS: Record<OfferStatus, string> = {
  BROUILLON: "Brouillon", SOUMISE: "À valider", VALIDEE: "Validée", REFUSEE: "Refusée", EN_COURS: "En cours", CLOTUREE: "Clôturée", REMPLACEE: "Remplacée",
};
export const OFFER_STATUS_TONES: Record<OfferStatus, string> = {
  BROUILLON: "gray", SOUMISE: "yellow", VALIDEE: "blue", REFUSEE: "red", EN_COURS: "accent", CLOTUREE: "green", REMPLACEE: "gray",
};
export const LIGHT_LABELS: Record<Light, string> = { VERT: "Vert", ORANGE: "Orange", ROUGE: "Rouge" };
export const VERDICT_LABELS: Record<Verdict, string> = { RECONDUIRE: "Reconduire", AJUSTER: "Ajuster", ARRETER: "Arrêter" };

export type WholesaleThresholds = { maxGiftPctPph: number; redGiftPctPph: number; palierStep: number; dotationGapAlertPct: number };

const cents = (n: number) => Math.round(n * 100) / 100;
const isNum = (n: number | null | undefined): n is number => typeof n === "number" && Number.isFinite(n);

/** Seule une offre en brouillon se modifie ; après validation, il faut une nouvelle version. */
export function isEditable(status: OfferStatus): boolean {
  return status === "BROUILLON";
}

/**
 * Nouvelle version : d'une offre validée (pas encore lancée, elle sera remplacée à la validation de la nouvelle), refusée
 * ou clôturée (reconduire, ajuster). Une offre en cours se clôture d'abord.
 */
export function canNewVersion(status: OfferStatus): boolean {
  return status === "VALIDEE" || status === "REFUSEE" || status === "CLOTUREE";
}

/** Ventes saisissables : de la validation à la clôture, y compris après la date de fin. */
export function acceptsSales(status: OfferStatus): boolean {
  return status === "EN_COURS";
}

/** Le palier doit être un multiple positif du pas réglé (3 par défaut). Renvoie le motif du refus, ou `null`. */
export function palierError(palierBuy: number, step: number): string | null {
  if (!Number.isInteger(palierBuy) || palierBuy <= 0) return "Le palier doit être un nombre entier d'unités achetées.";
  if (step > 1 && palierBuy % step !== 0) return `Le palier doit être un multiple de ${step} (3, 6, 9…).`;
  return null;
}

/** Nombre de paliers contenus dans une quantité (une commande, ou l'objectif). */
export function paliersIn(units: number, palierBuy: number): number {
  if (!isNum(units) || units <= 0 || palierBuy <= 0) return 0;
  return Math.floor(units / palierBuy);
}

export type GiftInput = {
  key: string;
  name: string;
  qtyPerPalier: number;
  /** Coût unitaire HT (MAD) ; `null` = inconnu. */
  unitCost: number | null;
  /** Stock Matériel disponible ; `null` = nouveau gift (pas encore acheté). */
  stock: number | null;
};

/** Dotation à déposer chez le grossiste : objectif ÷ palier × gifts par palier (30 unités en 3+1 = 10 trousses). */
export function dotationPlan(targetUnits: number, palierBuy: number, gifts: Pick<GiftInput, "key" | "qtyPerPalier">[]): { paliers: number; perGift: Record<string, number>; total: number } {
  const paliers = paliersIn(targetUnits, palierBuy);
  const perGift: Record<string, number> = {};
  let total = 0;
  for (const g of gifts) { const q = paliers * Math.max(0, Math.round(g.qtyPerPalier)); perGift[g.key] = q; total += q; }
  return { paliers, perGift, total };
}

export type ProductPrice = {
  productId: string;
  name: string;
  /** PPH (prix public, tel que stocké sur la fiche) ; `null` = inconnu. */
  pph: number | null;
  /** Coût de revient ; `null` = inconnu. */
  costPrice: number | null;
  /** Prix encaissé HT après la remise du grossiste (`netSellingPrice()`) ; `null` = inconnu. */
  netPrice: number | null;
};

export type OfferPricing = {
  paliers: number;
  dotation: Record<string, number>;
  dotationTotal: number;
  /** Coût des gifts d'un palier (MAD) ; `null` si un coût est inconnu. */
  giftCostPerPalier: number | null;
  giftCost: number | null;
  primeCost: number;
  total: number | null;
  /** Coût de l'offre par unité de l'objectif. */
  costPerUnit: number | null;
  /** Part gift / PPH (%) : gifts d'un palier ÷ (palier × PPH le plus bas des produits) — le cas le plus défavorable. */
  giftPctPph: number | null;
  /** Produit retenu pour la part gift / PPH (PPH le plus bas). */
  pphRef: { productId: string; name: string; pph: number } | null;
  /** Marge COMANET restante par unité après l'offre, par produit : prix encaissé − coût de revient − coût de l'offre par unité. */
  margins: { productId: string; name: string; marginPerUnit: number | null }[];
  /** Marge restante la plus basse (produit le moins favorable). */
  worstMargin: number | null;
  /** Ce qui manque pour chiffrer (jamais estimé). */
  missing: string[];
};

/** Chiffrage d'une offre. Même fonction sur le téléphone (aperçu instantané) et au serveur (valeur enregistrée). */
export function priceOffer(input: { palierBuy: number; targetUnits: number; primePerPalier: number | null; gifts: GiftInput[]; products: ProductPrice[] }): OfferPricing {
  const missing: string[] = [];
  const plan = dotationPlan(input.targetUnits, input.palierBuy, input.gifts);
  let perPalier: number | null = input.gifts.length ? 0 : null;
  if (!input.gifts.length) missing.push("Aucun gift choisi.");
  for (const g of input.gifts) {
    if (!isNum(g.unitCost) || g.unitCost < 0) { missing.push(`${g.name} : coût unitaire inconnu.`); perPalier = null; continue; }
    if (perPalier !== null) perPalier += g.unitCost * Math.max(0, Math.round(g.qtyPerPalier));
  }
  const giftCostPerPalier = perPalier === null ? null : cents(perPalier);
  const giftCost = giftCostPerPalier === null ? null : cents(giftCostPerPalier * plan.paliers);
  const primeCost = isNum(input.primePerPalier) && input.primePerPalier > 0 ? cents(input.primePerPalier * plan.paliers) : 0;
  const total = giftCost === null ? null : cents(giftCost + primeCost);
  const costPerUnit = total === null || input.targetUnits <= 0 ? null : total / input.targetUnits;

  if (!input.products.length) missing.push("Aucun produit choisi.");
  const priced = input.products.filter((p) => isNum(p.pph) && p.pph > 0);
  for (const p of input.products) if (!(isNum(p.pph) && p.pph > 0)) missing.push(`${p.name} : PPH inconnu.`);
  const ref = priced.length ? priced.reduce((a, b) => (b.pph! < a.pph! ? b : a)) : null;
  const giftPctPph = ref && giftCostPerPalier !== null && input.palierBuy > 0 ? cents((giftCostPerPalier / (input.palierBuy * ref.pph!)) * 100) : null;

  const margins = input.products.map((p) => ({
    productId: p.productId, name: p.name,
    marginPerUnit: isNum(p.netPrice) && isNum(p.costPrice) && costPerUnit !== null ? cents(p.netPrice - p.costPrice - costPerUnit) : null,
  }));
  const known = margins.map((m) => m.marginPerUnit).filter(isNum);
  return {
    paliers: plan.paliers, dotation: plan.perGift, dotationTotal: plan.total,
    giftCostPerPalier, giftCost, primeCost, total, costPerUnit: costPerUnit === null ? null : cents(costPerUnit),
    giftPctPph, pphRef: ref ? { productId: ref.productId, name: ref.name, pph: ref.pph! } : null,
    margins, worstMargin: known.length ? Math.min(...known) : null, missing,
  };
}

export type LightContext = {
  /** Budget marketing restant de la marque sur l'année ; `null` = aucun budget défini. */
  budgetRemaining: number | null;
  /** Plafond mensuel restant du responsable ; `null` = aucun plafond réglé. */
  capRemaining: number | null;
  /** Gifts dont le stock Matériel ne couvre pas la dotation (nom). */
  stockShort: string[];
  /** Gifts nouveaux, à acheter avant le lancement. */
  newGifts: string[];
};

/**
 * Feu tricolore. ROUGE (motif obligatoire pour soumettre) : part gift / PPH au-dessus du seuil rouge, budget de la marque
 * ou plafond mensuel dépassés. ORANGE : au-dessus de la règle COMANET (6 % par défaut), stock de gifts insuffisant, gift à
 * acheter, budget non défini ou chiffrage incomplet. VERT sinon.
 */
export function trafficLight(p: Pick<OfferPricing, "giftPctPph" | "total" | "missing">, ctx: LightContext, t: Pick<WholesaleThresholds, "maxGiftPctPph" | "redGiftPctPph">): { light: Light; reasons: string[] } {
  const red: string[] = [], orange: string[] = [];
  const fmt = (n: number) => `${Math.round(n).toLocaleString("fr-FR")} MAD`;
  if (p.giftPctPph === null) orange.push("Part gift / PPH non mesurable (PPH ou coût du gift inconnu).");
  else if (p.giftPctPph > t.redGiftPctPph) red.push(`Gifts à ${p.giftPctPph} % du PPH : au-dessus du seuil rouge de ${t.redGiftPctPph} %.`);
  else if (p.giftPctPph > t.maxGiftPctPph) orange.push(`Gifts à ${p.giftPctPph} % du PPH : au-dessus de la règle de ${t.maxGiftPctPph} %.`);
  if (p.total !== null) {
    if (ctx.budgetRemaining === null) orange.push("Aucun budget marketing défini pour la marque cette année.");
    else if (p.total > ctx.budgetRemaining) red.push(`Coût ${fmt(p.total)} : au-dessus du budget restant de la marque (${fmt(ctx.budgetRemaining)}).`);
    if (ctx.capRemaining !== null && p.total > ctx.capRemaining) red.push(`Coût ${fmt(p.total)} : au-dessus du plafond mensuel restant (${fmt(ctx.capRemaining)}).`);
  }
  for (const n of ctx.stockShort) orange.push(`${n} : stock Matériel insuffisant pour la dotation.`);
  for (const n of ctx.newGifts) orange.push(`${n} : nouveau gift, à acheter avant le lancement.`);
  if (p.missing.length) orange.push(...p.missing);
  if (red.length) return { light: "ROUGE", reasons: [...red, ...orange] };
  if (orange.length) return { light: "ORANGE", reasons: orange };
  return { light: "VERT", reasons: [] };
}

export type SaleLine = { date: string; pharmacyId: string; productId: string; quantity: number; giftsGiven: number };

/**
 * Gifts dus par les ventes relevées : par commande (pharmacie × jour, produits mélangés), un palier par tranche de n
 * unités, × gifts par palier. C'est la référence du contrôle de dotation.
 */
export function giftsDue(sales: SaleLine[], palierBuy: number, qtyPerPalier: number): number {
  const orders = new Map<string, number>();
  for (const s of sales) orders.set(`${s.pharmacyId}|${s.date}`, (orders.get(`${s.pharmacyId}|${s.date}`) ?? 0) + s.quantity);
  let due = 0;
  for (const q of orders.values()) due += paliersIn(q, palierBuy) * qtyPerPalier;
  return due;
}

/** Jours calendaires de `from` à `to` inclus (0 si `to` < `from`). */
export function daysInclusive(from: string, to: string): number {
  const d = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;
  return Number.isFinite(d) && d >= 0 ? Math.floor(d) + 1 : 0;
}

export type OfferProgress = {
  units: number;
  /** Réalisé ÷ objectif (%). */
  pct: number;
  /** Écoulement de la dotation : gifts remis ÷ gifts dotés (%) ; `null` sans dotation. */
  sellThroughPct: number | null;
  giftsDoted: number;
  giftsGiven: number;
  /** Gifts restants théoriques chez le grossiste (dotés − remis déclarés). */
  giftsLeft: number;
  /** Unités par jour nécessaires d'ici la fin (jour compris) ; `null` après la fin ou objectif atteint. */
  dailyNeeded: number | null;
  daysLeft: number;
  pharmacies: number;
  newPharmacies: number;
};

/** Suivi en cours : réalisé vs objectif, écoulement, gifts restants, rythme nécessaire, pharmacies touchées (dont nouvelles). */
export function offerProgress(input: { targetUnits: number; endDate: string; today: string; sales: SaleLine[]; giftsDoted: number; newPharmacyIds: Set<string> }): OfferProgress {
  const units = input.sales.reduce((a, s) => a + s.quantity, 0);
  const given = input.sales.reduce((a, s) => a + s.giftsGiven, 0);
  const pharmacies = new Set(input.sales.map((s) => s.pharmacyId));
  const daysLeft = daysInclusive(input.today, input.endDate);
  const remaining = Math.max(0, input.targetUnits - units);
  return {
    units, pct: input.targetUnits > 0 ? cents((units / input.targetUnits) * 100) : 0,
    sellThroughPct: input.giftsDoted > 0 ? cents((given / input.giftsDoted) * 100) : null,
    giftsDoted: input.giftsDoted, giftsGiven: given, giftsLeft: input.giftsDoted - given,
    dailyNeeded: remaining > 0 && daysLeft > 0 ? cents(remaining / daysLeft) : null, daysLeft,
    pharmacies: pharmacies.size, newPharmacies: [...pharmacies].filter((p) => input.newPharmacyIds.has(p)).length,
  };
}

export type DotationControlRow = {
  key: string;
  name: string;
  doted: number;
  /** Restants comptés chez le grossiste ; `null` = pas encore comptés. */
  counted: number | null;
  /** Gifts réellement sortis = dotés − restants comptés. */
  consumed: number | null;
  /** Unités que ces gifts justifient : consommés ÷ gifts par palier × palier. */
  justifiedUnits: number | null;
  /** Écart en unités : justifiées − relevées (positif = plus de gifts partis que de ventes relevées). */
  gapUnits: number | null;
  /** Écart en % des unités relevées ; `null` sans vente relevée. */
  gapPct: number | null;
  alert: boolean;
};

/**
 * Contrôle de dotation à la clôture : (gifts consommés × palier) comparés aux unités relevées. Un écart au-delà du seuil
 * réglé (en % des unités) alerte ; des gifts partis sans aucune vente relevée alertent toujours.
 */
export function dotationControl(input: { palierBuy: number; unitsSold: number; gifts: { key: string; name: string; qtyPerPalier: number; doted: number; counted: number | null }[] }, alertPct: number): DotationControlRow[] {
  return input.gifts.map((g) => {
    if (g.counted === null) return { key: g.key, name: g.name, doted: g.doted, counted: null, consumed: null, justifiedUnits: null, gapUnits: null, gapPct: null, alert: false };
    const consumed = g.doted - g.counted;
    const justified = g.qtyPerPalier > 0 ? cents((consumed / g.qtyPerPalier) * input.palierBuy) : 0;
    const gap = cents(justified - input.unitsSold);
    const gapPct = input.unitsSold > 0 ? cents((gap / input.unitsSold) * 100) : null;
    const alert = consumed < 0 || (gapPct === null ? consumed > 0 : Math.abs(gapPct) > alertPct);
    return { key: g.key, name: g.name, doted: g.doted, counted: g.counted, consumed, justifiedUnits: justified, gapUnits: gap, gapPct, alert };
  });
}

export type OfferBilan = {
  units: number;
  pharmacies: number;
  /** Coût réel : gifts consommés (comptés) au coût figé + primes payées ; `null` tant qu'un gift n'est pas compté. */
  giftCost: number | null;
  primeCost: number;
  realCost: number | null;
  costPerUnit: number | null;
  /** Coût réel des gifts ÷ valeur PPH des unités relevées (PPH figés à la validation). */
  giftPctPph: number | null;
};

/** Bilan simple d'une offre clôturée. Tous les prix sont ceux figés à la validation : une fiche modifiée ensuite n'y change rien. */
export function offerBilan(input: {
  sales: Pick<SaleLine, "pharmacyId" | "productId" | "quantity">[];
  frozenPph: Record<string, number | null>;
  gifts: { consumed: number | null; unitCost: number | null }[];
  primeCost: number;
}): OfferBilan {
  const units = input.sales.reduce((a, s) => a + s.quantity, 0);
  const pharmacies = new Set(input.sales.map((s) => s.pharmacyId)).size;
  let giftCost: number | null = 0;
  for (const g of input.gifts) {
    if (g.consumed === null || !isNum(g.unitCost)) { giftCost = null; break; }
    giftCost += Math.max(0, g.consumed) * g.unitCost;
  }
  let pphValue: number | null = 0;
  for (const s of input.sales) {
    const p = input.frozenPph[s.productId];
    if (!isNum(p)) { pphValue = null; break; }
    pphValue += p * s.quantity;
  }
  const realCost = giftCost === null ? null : cents(giftCost + input.primeCost);
  return {
    units, pharmacies, giftCost: giftCost === null ? null : cents(giftCost), primeCost: cents(input.primeCost), realCost,
    costPerUnit: realCost !== null && units > 0 ? cents(realCost / units) : null,
    giftPctPph: giftCost !== null && pphValue ? cents((giftCost / pphValue) * 100) : null,
  };
}

/**
 * ROI d'une offre (phase 2, bilan J+30) : (marge COMANET de la recommande incrémentale − coût de l'offre) ÷ coût de l'offre.
 * Base = sell-in moyen des 3 mois avant l'offre. Base absente (grossiste sans historique) ou coût nul → `null` : aucun ROI
 * n'est inventé.
 */
export function wholesaleRoi(input: { baseMonthly: number | null; reorderAmount: number | null; marginPct: number | null; offerCost: number | null }): { incremental: number | null; incrementalMargin: number | null; roi: number | null } {
  if (!isNum(input.baseMonthly) || !isNum(input.reorderAmount)) return { incremental: null, incrementalMargin: null, roi: null };
  const incremental = cents(input.reorderAmount - input.baseMonthly);
  if (!isNum(input.marginPct)) return { incremental, incrementalMargin: null, roi: null };
  const incrementalMargin = cents((incremental * input.marginPct) / 100);
  if (!isNum(input.offerCost) || input.offerCost <= 0) return { incremental, incrementalMargin, roi: null };
  return { incremental, incrementalMargin, roi: cents((incrementalMargin - input.offerCost) / input.offerCost) };
}

/**
 * Verdict proposé : reconduire si ROI > 0 et recommande ≥ base ; arrêter si ROI < 0 et recommande < base ; ajuster sinon.
 * Sans ROI mesurable : aucun verdict proposé (`null`), la direction tranche seule.
 */
export function proposeVerdict(i: { roi: number | null; reorderAmount: number | null; baseMonthly: number | null }): Verdict | null {
  if (!isNum(i.roi) || !isNum(i.reorderAmount) || !isNum(i.baseMonthly)) return null;
  if (i.roi > 0 && i.reorderAmount >= i.baseMonthly) return "RECONDUIRE";
  if (i.roi < 0 && i.reorderAmount < i.baseMonthly) return "ARRETER";
  return "AJUSTER";
}

/** Plafond mensuel restant d'un responsable ; `null` = aucun plafond réglé. */
export function capRemaining(cap: number | null, usedThisMonth: number): number | null {
  return isNum(cap) ? cents(cap - usedThisMonth) : null;
}

/** Plafond du responsable : le sien s'il est réglé, sinon le plafond par défaut. */
export function capOf(userId: string, s: { monthlyCaps: Record<string, number>; defaultMonthlyCap: number | null }): number | null {
  const own = s.monthlyCaps[userId];
  return isNum(own) ? own : s.defaultMonthlyCap;
}

/* ------------------------------------------------------------------ */
/* Activation liée : étape suivante lue dans le référentiel             */
/* ------------------------------------------------------------------ */

export type StatusFlags = { key: string; active: boolean; awaitingValidation: boolean; isValidated: boolean; isRunning: boolean; isDone: boolean; isMeasured: boolean; isCancelled: boolean; isArchived: boolean };
export type Transition = { fromKey: string; toKey: string };
export type ActivationStep = "VALIDATED" | "RUNNING" | "DONE";

/**
 * Statut cible de l'activation liée pour une étape de l'offre, lu dans les transitions du référentiel (le code ne connaît
 * aucun nom de statut). Chemin le plus court (au plus trois transitions) jusqu'à un statut qui porte le drapeau voulu.
 * Renvoie la suite de statuts à franchir, vide si l'activation y est déjà, `null` si aucun chemin n'existe.
 */
export function activationPath(statuses: StatusFlags[], transitions: Transition[], from: string, step: ActivationStep): string[] | null {
  const by = new Map(statuses.map((s) => [s.key, s]));
  const ok = (k: string) => {
    const s = by.get(k);
    if (!s || !s.active || s.isCancelled || s.isArchived) return false;
    if (step === "VALIDATED") return s.isValidated && !s.isRunning && !s.isDone && !s.awaitingValidation;
    if (step === "RUNNING") return s.isRunning && !s.isDone;
    return s.isDone && !s.isMeasured;
  };
  if (ok(from)) return [];
  const queue: { key: string; path: string[] }[] = [{ key: from, path: [] }];
  const seen = new Set([from]);
  while (queue.length) {
    const cur = queue.shift()!;
    if (cur.path.length >= 3) continue;
    for (const t of transitions.filter((x) => x.fromKey === cur.key)) {
      const s = by.get(t.toKey);
      if (seen.has(t.toKey) || !s || !s.active || s.isCancelled || s.isArchived) continue;
      const path = [...cur.path, t.toKey];
      if (ok(t.toKey)) return path;
      seen.add(t.toKey);
      queue.push({ key: t.toKey, path });
    }
  }
  return null;
}
