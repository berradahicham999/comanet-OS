/**
 * Test d'intégration — un échantillon n'est jamais une vente (migration 0065), sur une VRAIE base Postgres jetable
 * (hors `npm test`). Écrit dans des journaux en écriture seule : jamais sur la production.
 *
 *   GESTION_IT=1 DATABASE_URL=postgresql://…/base_jetable node --conditions=react-server --import tsx scripts/echantillons-integration.ts
 *
 * Rejoue le cas de novembre 2026 sur une marque de test : 1 455 u vendues à une pharmacie (172 638,27 MAD HT) et 384 u
 * sorties par BL vers une fiche « ECHANTILLON » non marquée (projetées dans `sales` à 0 MAD). Avant : 1 839 u vendues.
 * Après passage de la fiche en client interne (nature ANIMATION) : 1 455 u vendues, CA identique, stock identique,
 * 384 u de sorties marketing au coût de revient passées en charge, aucune ligne de vente supprimée. Retour en client :
 * charges retirées, 1 839 u. Une nature sans « interne » est refusée en base.
 */
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";

const url = process.env.DATABASE_URL ?? "";
if (process.env.GESTION_IT !== "1" || /supabase|pooler/i.test(url)) {
  console.error("Refusé : ce test écrit dans des journaux non effaçables. Lancez-le sur une base jetable avec GESTION_IT=1.");
  process.exit(1);
}

async function main() {
  const { db } = await import("@/db");
  const D = await import("@/lib/gestion/documents");
  const { recordStockMovements, stockState } = await import("@/lib/gestion/ledger");
  const { setClientInternal } = await import("@/lib/gestion/clients");
  const { totals, byDim } = await import("@/lib/analytics");
  const { marketingOutputsSummary } = await import("@/lib/gestion/marketing-outputs");
  const { iso, today, startOfMonth, addMonths } = await import("@/lib/format");
  const one = async <T,>(q: ReturnType<typeof sql>) => (await db.execute(q)).rows[0] as T;

  const tag = Date.now().toString(36).toUpperCase();
  const u = await one<{ id: string; name: string }>(sql`select id, name from users order by created_at limit 1`);
  const who = { id: u.id, name: u.name };
  const day = iso(today());
  const month = { start: iso(startOfMonth(today())), end: iso(addMonths(startOfMonth(today()), 1)) };

  for (const k of ["ANIMATION", "COMMERCIAL", "ANIMATION_GROSSISTE", "CASSE"]) {
    assert.ok(await one(sql`select key from marketing_output_natures where key = ${k} and active`), `Nature ${k} (migrations 0052, 0065)`);
  }
  const brand = await one<{ id: string }>(sql`insert into brands (name, slug) values (${"GAMARDE IT " + tag}, ${"gamarde-it-" + tag.toLowerCase()}) returning id`);
  const p = await one<{ id: string }>(sql`insert into products (name, name_key, code, brand_id, cost_price, price_retail, tax_rate_key)
    values (${"CREME IT " + tag}, ${"CREME IT " + tag}, ${"GI" + tag}, ${brand.id}::uuid, 42.50, 150, 'TVA20') returning id`);
  await recordStockMovements([{ productId: p.id, type: "STOCK_INITIAL", quantity: "3000", unitCost: "42.50", date: day, sourceType: "MANUEL" }], { id: u.id });
  const available = async () => (await stockState({ productIds: [p.id] }))[0].available;
  const mkClient = async (name: string) => one<{ id: string }>(sql`
    insert into clients (name, name_key, legal_name, ice, billing_address, city) values (${name}, ${name.toUpperCase()}, ${name}, '001234567000089', '1 RUE TEST', 'CASABLANCA') returning id`);
  const pharmacy = await mkClient(`Pharmacie IT ${tag}`);
  const sample = await mkClient(`ECHANTILLON ${tag}`);

  // Ventes réelles du mois : 1 455 u, 172 638,27 MAD HT (lignes importées).
  await db.execute(sql`insert into sales (date, client_id, product_id, quantity, amount, line_hash, source, site)
    values (${day}::date, ${pharmacy.id}::uuid, ${p.id}::uuid, 1455, 172638.27, ${"it-" + tag}, 'SAGE', 'COMANET')`);

  // 384 u d'échantillons par BL sur la fiche « ECHANTILLON » encore non marquée ; la projection écrit une vente à 0 MAD.
  const bl = await D.saveDraft({ type: "BL", clientId: sample.id, date: day, site: "COMANET", deliveryAddress: null, salesRepId: null, paymentModeKey: null, globalDiscountPct: "0", notes: null,
    lines: [{ productId: p.id, quantity: "384", unitPriceHt: "0", discountPct: "0" }] }, who);
  await D.validateDocument(bl, who, { override: true });
  const blDoc = (await D.getDocument(bl))!;
  assert.equal(blDoc.lines[0].unitCost, null, "coût non figé : la fiche n'était pas interne à la validation");
  await db.execute(sql`insert into sales (date, client_id, product_id, quantity, amount, line_hash, source, site, document_line_id, lvc_ref)
    values (${day}::date, ${sample.id}::uuid, ${p.id}::uuid, 384, 0, ${"it-ech-" + tag}, 'COMANET_OS', 'COMANET', ${blDoc.lines[0].id}::uuid, ${blDoc.number})`);
  const stockAfterBl = await available();
  assert.equal(stockAfterBl, "2616.000", "le BL d'échantillons sort bien de l'entrepôt");
  const salesRows = async () => (await one<{ n: number }>(sql`select count(*)::int as n from sales where product_id = ${p.id}::uuid`)).n;

  // AVANT : l'échantillon est compté comme une vente.
  const before = await totals(month.start, month.end, { brandId: brand.id });
  assert.equal(before.quantity, 1839);
  assert.equal(before.amount, 172638.27);
  assert.equal(before.clients, 2);
  console.log(`✓ avant : ${before.quantity} u « vendues », ${before.amount} MAD HT, ${before.clients} clients actifs (l'échantillon gonfle les unités)`);

  // Une nature sans « interne » est refusée en base.
  await assert.rejects(() => db.execute(sql`update clients set output_nature_key = 'ANIMATION' where id = ${pharmacy.id}::uuid`), (e: { message?: string; cause?: { message?: string } }) => /output_nature_internal/.test(`${e.message} ${e.cause?.message ?? ""}`));
  console.log("✓ refusé : nature de sortie sur un client non interne");

  // La fiche devient interne, nature ANIMATION : rattrapage des charges de ses BL validés.
  const res = await setClientInternal(sample.id, true, "ANIMATION", who);
  assert.deepEqual(res, { lines: 1, charged: 1, amount: "16320.00", unvalued: 0, noBrand: 0 });
  assert.equal(await setClientInternal(sample.id, true, "ANIMATION", who), null, "idempotent");
  const charges = (await db.execute<{ amount: string; output_nature: string; category: string; date: string }>(sql`
    select amount::text, output_nature, category::text, date::text from marketing_expenses where document_line_id = ${blDoc.lines[0].id}::uuid`)).rows;
  assert.deepEqual(charges, [{ amount: "16320.00", output_nature: "ANIMATION", category: "ECHANTILLONS", date: day }]);

  // APRÈS : 1 455 u vendues, CA et stock inchangés, aucune ligne supprimée.
  const after = await totals(month.start, month.end, { brandId: brand.id });
  assert.equal(after.quantity, 1455);
  assert.equal(after.amount, before.amount, "le CA ne change pas");
  assert.equal(after.clients, 1, "l'échantillon n'est plus un client actif");
  const brandRow = (await byDim("brand", month.start, month.end)).find((r) => r.id === brand.id)!;
  assert.deepEqual([brandRow.quantity, brandRow.amount], [1455, 172638.27]);
  assert.equal(await available(), stockAfterBl, "le stock ne change pas");
  assert.equal(await salesRows(), 2, "aucune ligne de vente supprimée (règle de lecture)");
  const view = await one<{ fact: number; saleable: number }>(sql`select
    (select coalesce(sum(quantity), 0)::float8 from fact_sales where kind = 'SELL_IN' and product_id = ${p.id}::uuid) as fact,
    (select coalesce(sum(quantity), 0)::float8 from saleable_sales where product_id = ${p.id}::uuid) as saleable`);
  assert.deepEqual(view, { fact: 1455, saleable: 1455 });
  console.log(`✓ après : ${after.quantity} u vendues, CA ${after.amount} MAD HT inchangé, 1 client actif, stock ${await available()} inchangé, vues fact_sales et saleable_sales à 1 455 u`);

  // Indicateur « Sorties marketing » : 384 u × 42,50 = 16 320 MAD, passées en charge.
  const out = await marketingOutputsSummary({ from: month.start, to: month.end, brandIds: [brand.id] });
  assert.deepEqual([out.units, out.value, out.charged, out.unvaluedUnits], [384, 16320, 16320, 0]);
  assert.deepEqual(out.byNature.map((n) => [n.nature, n.units]), [["ANIMATION", 384]]);
  assert.equal(out.rows.filter((r) => r.source === "HISTORIQUE").length, 0, "la vente projetée (COMANET_OS) n'est pas recomptée");
  console.log(`✓ sorties marketing : ${out.units} u, ${out.value} MAD au coût de revient, ${out.charged} MAD passés en charge (nature Animation)`);

  // Un nouveau BL sur la fiche interne : coût figé, charge à la validation, toujours aucune vente.
  const bl2 = await D.saveDraft({ type: "BL", clientId: sample.id, date: day, site: "COMANET", deliveryAddress: null, salesRepId: null, paymentModeKey: null, globalDiscountPct: "0", notes: null,
    lines: [{ productId: p.id, quantity: "6", unitPriceHt: "0", discountPct: "0" }] }, who);
  await D.validateDocument(bl2, who);
  const out2 = await marketingOutputsSummary({ from: month.start, to: month.end, brandIds: [brand.id] });
  assert.deepEqual([out2.units, out2.charged], [390, 16575]);
  assert.equal((await totals(month.start, month.end, { brandId: brand.id })).quantity, 1455);
  console.log("✓ BL suivant sur la fiche interne : 6 u en charge à la validation (255 MAD), toujours 1 455 u vendues");

  // Changement de nature : les charges suivent.
  await setClientInternal(sample.id, true, "CASSE", who);
  const natures = (await db.execute<{ n: string }>(sql`select distinct output_nature as n from marketing_expenses e join sales_document_lines l on l.id = e.document_line_id join sales_documents d on d.id = l.document_id where d.client_id = ${sample.id}::uuid`)).rows.map((r) => r.n);
  assert.deepEqual(natures, ["CASSE"]);
  console.log("✓ changement de nature : les charges passent en « Échange casse »");

  // Retour en client : charges retirées, l'échantillon redevient une vente (aucune donnée perdue).
  await setClientInternal(sample.id, false, null, who);
  assert.equal((await one<{ n: number }>(sql`select count(*)::int as n from marketing_expenses e join sales_document_lines l on l.id = e.document_line_id join sales_documents d on d.id = l.document_id where d.client_id = ${sample.id}::uuid`)).n, 0);
  assert.equal((await totals(month.start, month.end, { brandId: brand.id })).quantity, 1839);
  console.log("✓ retour en client : charges retirées, 1 839 u (rien n'avait été supprimé)");

  console.log("\nIntégration échantillons ≠ ventes : OK");
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });
