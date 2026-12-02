/**
 * SORTIES MARKETING PAR BL — règles pures (testées sans base). Écriture : `marketing-outputs.ts`.
 *
 * Un BL sur un client INTERNE (`clients.is_internal` : échantillons animation, médical, digital, commercial) ne
 * produit jamais de CA. Décisions d'Hicham (12/10/2026) :
 *  · ligne PRODUIT d'un client interne → charge marketing « échantillons » = (quantité + UG) × coût de revient de la
 *    fiche produit FIGÉ à la validation, de la nature du client, rattachée à la marque du produit ; simulation comprise
 *    (la marchandise est physiquement sortie) ;
 *  · ligne MATÉRIEL (goodie, PLV, print), sur un client interne ou sur un vrai client (cadeau à une pharmacie) → AUCUNE
 *    charge : le matériel est passé en charge à l'achat. La sortie reste tracée (stock, client, nature, valeur figée) ;
 *  · coût à 0 ou inconnu → pas de charge, alerte (jamais estimé) ; produit sans marque → validation refusée.
 */
import { SCALE, formatScaled, parseDecimal, valueOf } from "./money";

/** Nature d'une sortie de matériel offerte à un vrai client (point de vente). */
export const TRADE_NATURE = "COMMERCIAL";

export type OutputLineLike = {
  id: string;
  productId: string | null;
  inventoryItemId: string | null;
  brandId: string | null;
  designation: string;
  quantity: string;
  freeQuantity: string;
  /** Coût unitaire figé (numeric, 2 décimales) ; null = inconnu. */
  unitCost: string | null;
};

export type OutputClientLike = { isInternal: boolean; outputNatureKey: string | null };

export type OutputCharge = {
  documentLineId: string;
  productId: string;
  brandId: string;
  /** Montant HT (numeric, 2 décimales). */
  amount: string;
  label: string;
  nature: string;
};

export type CostIssue = { lineId: string; designation: string; kind: "PRODUIT" | "MATERIEL"; reason: "COUT_ZERO" | "COUT_INCONNU" };

const outQty = (l: OutputLineLike) => (parseDecimal(l.quantity, SCALE.qty) ?? 0n) + (parseDecimal(l.freeQuantity || "0", SCALE.qty) ?? 0n);

/** Lignes dont le coût figé est à surveiller : ligne produit d'un client interne, ou ligne de matériel. */
export function costIssues(client: OutputClientLike, lines: OutputLineLike[]): CostIssue[] {
  const out: CostIssue[] = [];
  for (const l of lines) {
    const watched = l.inventoryItemId !== null || (client.isInternal && l.productId !== null);
    if (!watched) continue;
    const c = l.unitCost === null ? null : parseDecimal(l.unitCost, SCALE.cost);
    if (c === null) out.push({ lineId: l.id, designation: l.designation, kind: l.inventoryItemId ? "MATERIEL" : "PRODUIT", reason: "COUT_INCONNU" });
    else if (c === 0n) out.push({ lineId: l.id, designation: l.designation, kind: l.inventoryItemId ? "MATERIEL" : "PRODUIT", reason: "COUT_ZERO" });
  }
  return out;
}

/** Libellé lisible d'une alerte de coût. */
export function costIssueLabel(i: CostIssue): string {
  return `${i.designation} : ${i.reason === "COUT_ZERO" ? "coût à 0" : "coût de revient inconnu"} — la sortie n'est pas valorisée.`;
}

/**
 * Charges marketing d'un BL validé. `errors` non vide = validation refusée (produit sans marque sur un client
 * interne, client interne sans nature).
 */
export function outputCharges(client: OutputClientLike, lines: OutputLineLike[], docLabel: string): { charges: OutputCharge[]; errors: string[] } {
  if (!client.isInternal) return { charges: [], errors: [] };
  const errors: string[] = [];
  if (!client.outputNatureKey) errors.push("Ce client interne n'a pas de nature de sortie (animation, médical, digital, commercial) : complétez sa fiche.");
  const charges: OutputCharge[] = [];
  for (const l of lines) {
    if (!l.productId) continue; // matériel : charge à l'achat ; ligne libre : rien
    if (!l.brandId) { errors.push(`${l.designation} : produit sans marque, la charge d'échantillon ne peut pas être rattachée.`); continue; }
    const cost = l.unitCost === null ? null : parseDecimal(l.unitCost, SCALE.cost);
    if (cost === null || cost === 0n) continue; // signalé par costIssues(), jamais estimé
    const amount = valueOf(outQty(l), cost);
    if (amount <= 0n) continue;
    charges.push({
      documentLineId: l.id, productId: l.productId, brandId: l.brandId, amount: formatScaled(amount, SCALE.money),
      label: `Échantillons — ${l.designation} (${docLabel})`, nature: client.outputNatureKey ?? "",
    });
  }
  return { charges, errors };
}

/* ------------------------------------------------------------------ indicateur « Sorties marketing » */

/**
 * Origine d'une sortie : PIECE = ligne produit d'un BL validé (simulation comprise) sur un client interne, valorisée au
 * coût figé de la ligne, sinon au coût de revient de la fiche ; HISTORIQUE = ligne de vente importée (Sage) d'un client
 * interne, valorisée au coût de revient de la fiche. Les lignes de vente COMANET_OS sont les projections des BL : elles
 * ne sont jamais recomptées.
 */
export type OutputSource = "PIECE" | "HISTORIQUE";

export type OutputRow = {
  month: string; // YYYY-MM
  brandId: string | null;
  brand: string;
  nature: string | null;
  natureLabel: string;
  source: OutputSource;
  units: number;
  /** Unités × coût de revient (MAD HT) ; les unités sans coût n'y entrent pas (`unvaluedUnits`). */
  value: number;
  unvaluedUnits: number;
  /** Charge d'échantillons passée au budget (`marketing_expenses.document_line_id`). */
  charged: number;
};

export type OutputTotals = { units: number; value: number; unvaluedUnits: number; charged: number };
export type OutputSummary = OutputTotals & {
  byBrand: (OutputTotals & { brandId: string | null; brand: string })[];
  byNature: (OutputTotals & { nature: string | null; natureLabel: string })[];
  byMonth: (OutputTotals & { month: string })[];
  rows: OutputRow[];
};

const zero = (): OutputTotals => ({ units: 0, value: 0, unvaluedUnits: 0, charged: 0 });
const add = (t: OutputTotals, r: OutputTotals) => { t.units += r.units; t.value += r.value; t.unvaluedUnits += r.unvaluedUnits; t.charged += r.charged; };

/** Totaux des sorties marketing par marque, nature et mois (tri : valeur décroissante, mois croissant). */
export function summarizeOutputs(rows: OutputRow[]): OutputSummary {
  const total = zero();
  const brands = new Map<string, OutputTotals & { brandId: string | null; brand: string }>();
  const natures = new Map<string, OutputTotals & { nature: string | null; natureLabel: string }>();
  const months = new Map<string, OutputTotals & { month: string }>();
  for (const r of rows) {
    add(total, r);
    const bk = r.brandId ?? "—";
    if (!brands.has(bk)) brands.set(bk, { ...zero(), brandId: r.brandId, brand: r.brand });
    add(brands.get(bk)!, r);
    const nk = r.nature ?? "—";
    if (!natures.has(nk)) natures.set(nk, { ...zero(), nature: r.nature, natureLabel: r.natureLabel });
    add(natures.get(nk)!, r);
    if (!months.has(r.month)) months.set(r.month, { ...zero(), month: r.month });
    add(months.get(r.month)!, r);
  }
  return {
    ...total,
    byBrand: [...brands.values()].sort((a, b) => b.value - a.value || b.units - a.units),
    byNature: [...natures.values()].sort((a, b) => b.value - a.value || b.units - a.units),
    byMonth: [...months.values()].sort((a, b) => a.month.localeCompare(b.month)),
    rows,
  };
}
