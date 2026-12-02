import "server-only";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { recordMovement } from "@/lib/activations/inventory";
import { pgArray } from "@/lib/sql-array";
import { marketingOutputClientSql } from "@/lib/analytics";
import { SCALE, formatScaled, parseDecimal } from "./money";
import { outputCharges, summarizeOutputs, type OutputCharge, type OutputLineLike, type OutputRow, type OutputSummary } from "./marketing-outputs-shared";

/**
 * Sorties marketing par BL — SEUL écrivain des charges `marketing_expenses.document_line_id` et des mouvements de
 * matériel `inventory_movements.document_line_id` (garde-fou dans `tests/definitions-uniques.test.ts`). Appelé
 * par `documents.ts` dans la transaction de validation et d'annulation du BL. Règles : `marketing-outputs-shared.ts`.
 */

type DbLike = Pick<typeof db, "execute">;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export class OutputError extends Error {}

/** Sortie du matériel d'un BL : un mouvement SORTIE par ligne, au coût figé de la ligne, rattaché au client. */
export async function recordMaterialOutputs(
  tx: Tx,
  doc: { id: string; date: string; clientId: string; activationId: string | null },
  lines: { id: string; inventoryItemId: string; quantity: string; unitCost: string | null; designation: string }[],
  opts: { allowNegative: boolean; userId: string | null },
): Promise<number> {
  let n = 0;
  for (const l of lines) {
    const qty = Number(l.quantity);
    if (!Number.isInteger(qty) || qty <= 0) throw new OutputError(`${l.designation} : le matériel se sort à l'unité (quantité entière).`);
    try {
      await recordMovement({
        itemId: l.inventoryItemId, type: "SORTIE", quantity: -qty, unitCost: l.unitCost === null ? null : Number(l.unitCost),
        clientId: doc.clientId, activationId: doc.activationId, date: doc.date, createdById: opts.userId, reason: "Sortie par BL", documentLineId: l.id,
      }, tx, { allowNegative: opts.allowNegative });
    } catch (e) {
      throw new OutputError(e instanceof Error ? e.message : String(e));
    }
    n++;
  }
  return n;
}

/** Annulation d'un BL : un contre-mouvement ENTREE par sortie de matériel non encore annulée. */
export async function reverseMaterialOutputs(tx: Tx, lineIds: string[], date: string, userId: string | null, reason: string): Promise<number> {
  if (!lineIds.length) return 0;
  const moves = (await tx.execute<{ id: string; item_id: string; quantity: number; unit_cost: string | null; client_id: string | null; activation_id: string | null; document_line_id: string }>(sql`
    select m.id, m.item_id, m.quantity, m.unit_cost::text, m.client_id, m.activation_id, m.document_line_id from inventory_movements m
    where m.document_line_id = any(${pgArray(lineIds)}) and m.reversal_of is null and m.type = 'SORTIE'
      and not exists (select 1 from inventory_movements x where x.reversal_of = m.id)`)).rows;
  for (const m of moves) {
    await recordMovement({
      itemId: m.item_id, type: "ENTREE", quantity: -m.quantity, unitCost: m.unit_cost === null ? null : Number(m.unit_cost), clientId: m.client_id,
      activationId: m.activation_id, date, createdById: userId, reason, documentLineId: m.document_line_id, reversalOf: m.id,
    }, tx);
  }
  return moves.length;
}

/**
 * Charges d'échantillons d'un BL validé (client interne seulement) : une dépense SPENT par ligne produit valorisée.
 * Idempotent (clé `document_line_id`). Refuse la validation si une charge ne peut pas être rattachée.
 */
export async function recordOutputCharges(
  tx: DbLike,
  doc: { number: string; date: string; clientId: string; activationId: string | null },
  client: { isInternal: boolean; outputNatureKey: string | null },
  lines: OutputLineLike[],
): Promise<number> {
  const { charges, errors } = outputCharges(client, lines, doc.number);
  if (errors.length) throw new OutputError(errors.join(" "));
  await insertCharges(tx, doc, charges);
  return charges.length;
}

async function insertCharges(tx: DbLike, doc: { date: string; clientId: string; activationId: string | null }, charges: OutputCharge[]): Promise<void> {
  for (const c of charges) {
    await tx.execute(sql`
      insert into marketing_expenses (brand_id, activation_id, product_id, document_line_id, client_id, output_nature, category, label, amount, status, date)
      values (${c.brandId}::uuid, ${doc.activationId}::uuid, ${c.productId}::uuid, ${c.documentLineId}::uuid, ${doc.clientId}::uuid, ${c.nature},
        'ECHANTILLONS'::budget_category, ${c.label}, ${c.amount}::numeric, 'SPENT'::expense_status, ${doc.date}::date)
      on conflict (document_line_id) where document_line_id is not null do nothing`);
  }
}

/** `amount` : total HT des charges créées (numeric, 2 décimales). */
export type BackfillResult = { lines: number; charged: number; amount: string; unvalued: number; noBrand: number };

/**
 * Rattrapage quand une fiche devient interne (`setClientInternal()`, dans sa transaction) : ses BL déjà validés (simulation
 * comprise, annulés exclus) n'avaient pas de charge d'échantillons. Chaque ligne produit sans charge en reçoit une, à la
 * date du BL, valorisée au coût figé de la ligne, sinon au coût de revient de la fiche produit (le coût n'était pas figé :
 * la ligne était une vente). Coût inconnu ou nul : pas de charge, compté dans `unvalued` (jamais estimé) ; produit sans
 * marque : compté dans `noBrand`. Idempotent (clé `document_line_id`). La pièce elle-même n'est pas touchée.
 */
export async function backfillClientOutputCharges(tx: DbLike, clientId: string, nature: string): Promise<BackfillResult> {
  const rows = (await tx.execute<{
    id: string; product_id: string; brand_id: string | null; designation: string; quantity: string; free_quantity: string; unit_cost: string | null;
    number: string | null; date: string; activation_id: string | null; document_id: string;
  }>(sql`
    select l.id, l.product_id, p.brand_id, l.designation, l.quantity::text as quantity, l.free_quantity::text as free_quantity,
      coalesce(l.unit_cost, p.cost_price)::text as unit_cost, d.number, d.date::text as date, d.activation_id, d.id as document_id
    from sales_documents d join sales_document_lines l on l.document_id = d.id join products p on p.id = l.product_id
    where d.client_id = ${clientId}::uuid and d.type = 'BL' and d.status not in ('BROUILLON', 'ANNULE')
      and not exists (select 1 from marketing_expenses e where e.document_line_id = l.id)
    order by d.date, d.number, l.position`)).rows;
  const byDoc = new Map<string, typeof rows>();
  for (const r of rows) byDoc.set(r.document_id, [...(byDoc.get(r.document_id) ?? []), r]);
  const res: BackfillResult = { lines: rows.length, charged: 0, amount: "0.00", unvalued: 0, noBrand: 0 };
  let amount = 0n;
  for (const docRows of byDoc.values()) {
    const d = docRows[0];
    const lines: OutputLineLike[] = docRows.map((r) => ({
      id: r.id, productId: r.product_id, inventoryItemId: null, brandId: r.brand_id, designation: r.designation,
      quantity: r.quantity, freeQuantity: r.free_quantity, unitCost: r.unit_cost,
    }));
    const { charges } = outputCharges({ isInternal: true, outputNatureKey: nature }, lines, d.number ?? "BL");
    res.noBrand += lines.filter((l) => !l.brandId).length;
    res.unvalued += lines.length - charges.length - lines.filter((l) => !l.brandId).length;
    await insertCharges(tx, { date: d.date, clientId, activationId: d.activation_id }, charges);
    res.charged += charges.length;
    for (const c of charges) amount += parseDecimal(c.amount, SCALE.money) ?? 0n;
  }
  res.amount = formatScaled(amount, SCALE.money);
  return res;
}

/** La fiche n'est plus interne : les charges d'échantillons de ses BL disparaissent (ses BL redeviennent des ventes). */
export async function removeClientOutputCharges(tx: DbLike, clientId: string): Promise<number> {
  const r = await tx.execute(sql`
    delete from marketing_expenses e using sales_document_lines l, sales_documents d
    where e.document_line_id = l.id and l.document_id = d.id and d.client_id = ${clientId}::uuid`);
  return r.rowCount ?? 0;
}

/** La nature de la fiche change : ses charges d'échantillons suivent. */
export async function renameClientOutputNature(tx: DbLike, clientId: string, nature: string): Promise<number> {
  const r = await tx.execute(sql`
    update marketing_expenses e set output_nature = ${nature}
    from sales_document_lines l join sales_documents d on d.id = l.document_id
    where e.document_line_id = l.id and d.client_id = ${clientId}::uuid and e.output_nature is distinct from ${nature}`);
  return r.rowCount ?? 0;
}

/** Annulation d'un BL : ses charges d'échantillons disparaissent (la pièce reste, au statut Annulé). */
export async function removeOutputCharges(tx: DbLike, lineIds: string[]): Promise<number> {
  if (!lineIds.length) return 0;
  const r = await tx.execute(sql`delete from marketing_expenses where document_line_id = any(${pgArray(lineIds)})`);
  return r.rowCount ?? 0;
}

/* ------------------------------------------------------------------ lecture */

export type ActivationOutputRow = {
  documentId: string; number: string | null; date: string; client: string; kind: "PRODUIT" | "MATERIEL"; designation: string;
  quantity: number; unitCost: number | null; value: number | null; charged: number;
};

/** Sorties par BL rattachées à une activation (BL validés, non annulés) : produits passés en charge, matériel tracé. */
export async function activationOutputs(activationId: string): Promise<ActivationOutputRow[]> {
  const r = await db.execute<ActivationOutputRow>(sql`
    select d.id as "documentId", d.number, d.date::text as date, c.name as client,
      case when l.inventory_item_id is not null then 'MATERIEL' else 'PRODUIT' end as kind, l.designation,
      (l.quantity + l.free_quantity)::float8 as quantity, l.unit_cost::float8 as "unitCost",
      ((l.quantity + l.free_quantity) * l.unit_cost)::float8 as value,
      coalesce((select sum(e.amount) from marketing_expenses e where e.document_line_id = l.id), 0)::float8 as charged
    from sales_documents d join sales_document_lines l on l.document_id = d.id join clients c on c.id = d.client_id
    where d.activation_id = ${activationId}::uuid and d.type = 'BL' and d.status not in ('BROUILLON', 'ANNULE')
    order by d.date, d.number, l.position`);
  return r.rows;
}

/**
 * SORTIES MARKETING — indicateur officiel : unités × coût de revient par marque, nature et mois, sur [from, to[.
 * Pièces : lignes produit des BL validés (simulation comprise, annulés exclus) d'un client interne, au coût figé de la
 * ligne sinon au coût de la fiche ; historique : lignes de vente importées (Sage) d'un client interne, au coût de la fiche.
 * Le stock n'est pas concerné (la sortie a eu lieu : elle est dans le journal de l'entrepôt). Lecture seule.
 */
export async function marketingOutputsSummary(opts: { from: string; to: string; brandIds?: string[] | null }): Promise<OutputSummary> {
  const brandCond = opts.brandIds ? (opts.brandIds.length ? sql`and x.brand_id = any(${pgArray(opts.brandIds)})` : sql`and false`) : sql``;
  const r = await db.execute<OutputRow>(sql`
    with x as (
      select to_char(d.date, 'YYYY-MM') as month, p.brand_id, c.output_nature_key as nature, 'PIECE' as source,
        (l.quantity + l.free_quantity) as units, coalesce(l.unit_cost, p.cost_price) as unit_cost,
        coalesce((select sum(e.amount) from marketing_expenses e where e.document_line_id = l.id), 0) as charged
      from sales_documents d join sales_document_lines l on l.document_id = d.id join products p on p.id = l.product_id
      join clients c on c.id = d.client_id
      where d.type = 'BL' and d.status not in ('BROUILLON', 'ANNULE') and (${marketingOutputClientSql("c")})
        and d.date >= ${opts.from}::date and d.date < ${opts.to}::date
      union all
      select to_char(s.date, 'YYYY-MM'), p.brand_id, c.output_nature_key, 'HISTORIQUE',
        (s.quantity + coalesce(s.free_quantity, 0)), p.cost_price, 0
      from sales s join products p on p.id = s.product_id join clients c on c.id = s.client_id
      where s.source <> 'COMANET_OS' and (${marketingOutputClientSql("c")})
        and s.date >= ${opts.from}::date and s.date < ${opts.to}::date
    )
    select x.month, x.brand_id::text as "brandId", coalesce(b.name, 'Sans marque') as brand, x.nature,
      coalesce(n.label, 'Nature non renseignée') as "natureLabel", x.source,
      sum(x.units)::float8 as units,
      coalesce(sum(x.units * x.unit_cost) filter (where x.unit_cost > 0), 0)::float8 as value,
      coalesce(sum(x.units) filter (where x.unit_cost is null or x.unit_cost <= 0), 0)::float8 as "unvaluedUnits",
      sum(x.charged)::float8 as charged
    from x left join brands b on b.id = x.brand_id left join marketing_output_natures n on n.key = x.nature
    where true ${brandCond}
    group by x.month, x.brand_id, b.name, x.nature, n.label, x.source
    order by x.month, value desc`);
  return summarizeOutputs(r.rows);
}
