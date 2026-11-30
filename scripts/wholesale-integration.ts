/**
 * Test d'intégration — Animation grossiste (migration 0064), sur une VRAIE base Postgres jetable (hors `npm test`).
 * Écrit dans des journaux en écriture seule (stock, pièces) : jamais sur la production.
 *
 *   GESTION_IT=1 DATABASE_URL=postgresql://…/base_jetable node --conditions=react-server --import tsx scripts/wholesale-integration.ts
 *
 * Couvre la recette de la phase 1 : moulinette chiffrée et recalculée au serveur ; alerte au-dessus de 6 % du PPH (feu,
 * motif obligatoire au rouge) ; validation par un valideur, second clic refusé (« déjà validée par … »), Sara notifiée ;
 * offre validée non modifiable ; lancement = BL de dotation qui décrémente le stock Matériel, sans nouvelle dépense de
 * gifts ; saisie multi-pharmacies idempotente avec création rapide ; suppression par l'auteur seulement ; vente après la
 * date de fin acceptée ; réassort par le même circuit ; clôture avec restants récupérés (retour au stock) et contrôle de
 * dotation qui détecte un écart ; bilan inchangé après modification de la fiche produit ; verdict ; nouvelle version.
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
  const W = await import("@/lib/wholesale/offers");
  const { recordMovement } = await import("@/lib/activations/inventory");
  const { getSettings, saveSettings } = await import("@/lib/settings");
  const { iso, today, addDays } = await import("@/lib/format");
  const one = async <T,>(q: ReturnType<typeof sql>) => (await db.execute(q)).rows[0] as T;
  const refused = async (label: string, f: () => Promise<unknown>, re: RegExp) => {
    await assert.rejects(f, (e: { message?: string }) => re.test(String(e.message)), label);
    console.log("✓ refusé :", label);
  };
  const ok = (label: string) => console.log("✓", label);

  const tag = Date.now().toString(36).toUpperCase();
  const day = iso(today());
  const yesterday = iso(addDays(today(), -1));

  // Comptes : Sara (Terrain « Créer », portée OWN, sans marges) et deux valideurs (administrateurs).
  const mkUser = async (name: string) => one<{ id: string }>(sql`insert into users (name, email, password_hash, role) values (${name}, ${`${name.toLowerCase()}.${tag}@test.local`}, 'x', 'TRADE') returning id::text as id`);
  const sara = await mkUser(`Sara${tag}`), hicham = await mkUser(`Hicham${tag}`), samy = await mkUser(`Samy${tag}`);
  await db.execute(sql`insert into user_permissions (user_id, module, can_view, can_create, can_edit, can_validate) values
    (${sara.id}::uuid, 'terrain', true, true, true, false), (${sara.id}::uuid, 'clients', true, false, false, false),
    (${hicham.id}::uuid, 'administration', true, true, true, true), (${samy.id}::uuid, 'administration', true, true, true, true),
    (${hicham.id}::uuid, 'livraisons', true, true, true, true), (${samy.id}::uuid, 'livraisons', true, true, true, true)`);
  await db.execute(sql`insert into user_scope (user_id, scope) values (${sara.id}::uuid, 'OWN'), (${hicham.id}::uuid, 'ALL'), (${samy.id}::uuid, 'ALL')`);
  await db.execute(sql`insert into user_flags (user_id, approve_spend, see_margins) values (${sara.id}::uuid, false, false), (${hicham.id}::uuid, true, true), (${samy.id}::uuid, true, true)`);
  const vSara = (await W.viewerFor(sara.id))!, vHicham = (await W.viewerFor(hicham.id))!, vSamy = (await W.viewerFor(samy.id))!;
  assert.ok(vSara.canCreate && !vSara.seeAll && !vSara.seeMargins, "droits de Sara");
  ok("droits : Sara crée et voit ses offres, Hicham et Samy voient tout");

  // Référentiel : marque, produit (PPH 120, coût 40), grossiste, gift (15 MAD, 20 en stock), budget de marque.
  const brand = await one<{ id: string }>(sql`insert into brands (name, slug) values (${"Auracos " + tag}, ${"auracos-" + tag.toLowerCase()}) returning id::text as id`);
  const prod = await one<{ id: string }>(sql`insert into products (name, name_key, brand_id, price_wholesale, cost_price, tax_rate_key) values (${"AURACOS 50 " + tag}, ${"AURACOS 50 " + tag}, ${brand.id}::uuid, 120, 40, 'TVA20') returning id::text as id`);
  const grossiste = await one<{ id: string }>(sql`insert into clients (name, name_key, type, city, legal_name) values (${"GROSSISTE " + tag}, ${"GROSSISTE " + tag}, 'GROSSISTE', 'CASABLANCA', ${"GROSSISTE " + tag}) returning id::text as id`);
  const pharma = await one<{ id: string }>(sql`insert into clients (name, name_key, type, city) values (${"PHARMACIE A " + tag}, ${"PHARMACIE A " + tag}, 'PHARMACIE', 'CASABLANCA') returning id::text as id`);
  const trousse = await one<{ id: string }>(sql`insert into inventory_items (name, category_key, brand_id, unit_cost) values (${"Trousse " + tag}, 'GOODIE', ${brand.id}::uuid, 15) returning id::text as id`);
  await recordMovement({ itemId: trousse.id, type: "ENTREE", quantity: 20, unitCost: 15, date: day, createdById: hicham.id });
  await db.execute(sql`insert into budgets (brand_id, year, amount) values (${brand.id}::uuid, ${Number(day.slice(0, 4))}, 100000)`);
  const s0 = await getSettings();
  await saveSettings({ ...s0, gestion: { ...s0.gestion, marketingOutputs: { ...s0.gestion.marketingOutputs, insufficientStock: "BLOCK" } } });
  const stock = async () => (await one<{ stock: number }>(sql`select stock from inventory_items where id = ${trousse.id}::uuid`)).stock;
  const expensesOfBrand = async () => Number((await one<{ n: string }>(sql`select coalesce(sum(amount), 0)::text as n from marketing_expenses where brand_id = ${brand.id}::uuid`)).n);

  // 1. Moulinette : 3 achetés = 1 trousse, objectif 30 → dotation 10, coût 150, 4,17 % du PPH, feu vert.
  const base = { clientId: grossiste.id, brandId: brand.id, productIds: [prod.id], palierBuy: 3, targetUnits: 30, primePerPalier: 5, startDate: yesterday, endDate: yesterday, gifts: [{ inventoryItemId: trousse.id, qtyPerPalier: 1 }] };
  await refused("palier nul", () => W.saveOffer({ ...base, palierBuy: 0 }, vSara), /entier/);
  await refused("client qui n'est pas un grossiste", () => W.saveOffer({ ...base, clientId: pharma.id }, vSara), /pas un grossiste/);
  const { id: offerId, light } = await W.saveOffer({ ...base, clientEventId: `evt-${tag}` }, vSara);
  const again = await W.saveOffer({ ...base, clientEventId: `evt-${tag}` }, vSara);
  assert.equal(again.id, offerId, "création rejouée sans doublon");
  const o = await one<{ planned_gift_cost: string; planned_prime_cost: string; planned_total: string; gift_pct_pph: string }>(sql`select planned_gift_cost::text, planned_prime_cost::text, planned_total::text, gift_pct_pph::text from wholesale_offers where id = ${offerId}::uuid`);
  assert.equal(Number(o.planned_gift_cost), 150); assert.equal(Number(o.planned_prime_cost), 50); assert.equal(Number(o.planned_total), 200); assert.equal(Number(o.gift_pct_pph), 4.17);
  assert.equal(light, "VERT");
  ok("moulinette : dotation 10, coût 200 MAD, 4,17 % du PPH, feu vert (recalcul serveur, création idempotente)");

  // 1 bis. Multimarque : produits de deux marques, la marque principale porte le budget ; elle doit être celle d'un produit.
  const brand2 = await one<{ id: string }>(sql`insert into brands (name, slug) values (${"Gamarde " + tag}, ${"gamarde-" + tag.toLowerCase()}) returning id::text as id`);
  const prod2 = await one<{ id: string }>(sql`insert into products (name, name_key, brand_id, price_wholesale, cost_price, tax_rate_key) values (${"GAMARDE SPF " + tag}, ${"GAMARDE SPF " + tag}, ${brand2.id}::uuid, 90, 30, 'TVA20') returning id::text as id`);
  await refused("marque principale sans produit", () => W.saveOffer({ ...base, brandId: brand2.id }, vSara), /marque principale/);
  const { id: multiId } = await W.saveOffer({ ...base, productIds: [prod.id, prod2.id] }, vSara);
  const multi = (await W.listOffers({}, vSara)).find((r) => r.id === multiId)!;
  assert.equal(multi.brand, `Auracos ${tag} + Gamarde ${tag}`, "marques de l'offre, la principale en tête");
  assert.ok((await W.listOffers({ brandId: brand2.id }, vHicham)).some((r) => r.id === multiId), "filtre par marque secondaire");
  const mo = await one<{ gift_pct_pph: string }>(sql`select gift_pct_pph::text from wholesale_offers where id = ${multiId}::uuid`);
  assert.equal(Number(mo.gift_pct_pph), 5.56, "part gift / PPH sur le PPH le plus bas (90)");
  await W.deleteOfferDraft(multiId, vSara);
  ok("multimarque : Auracos + Gamarde dans une offre, part sur le PPH le plus bas (5,56 %), marque principale contrôlée");

  // 2. Au-dessus de 6 % : alerte ; au-dessus du seuil rouge : motif obligatoire.
  const { id: richId, light: richLight } = await W.saveOffer({ ...base, gifts: [{ newName: `Pochette luxe ${tag}`, newUnitCost: 40, qtyPerPalier: 1 }] }, vSara);
  assert.equal(richLight, "ROUGE");
  await refused("feu rouge sans motif", () => W.submitOffer(richId, null, vSara), /motif/);
  const { light: orangeLight } = await W.saveOffer({ ...base, gifts: [{ newName: `Pochette ${tag}`, newUnitCost: 25, qtyPerPalier: 1 }] }, vSara);
  assert.equal(orangeLight, "ORANGE");
  ok("au-dessus de 6 % du PPH : feu orange ; au-delà du seuil rouge : motif exigé");

  // 3. Soumission, validation par Hicham, second clic de Samy refusé, Sara notifiée.
  await W.submitOffer(offerId, null, vSara);
  await refused("Sara ne valide pas", () => W.decideOffer(offerId, "VALIDER", null, vSara), /direction/);
  await refused("modification demandée sans commentaire", () => W.decideOffer(offerId, "MODIFIER", null, vHicham), /modifier/);
  await W.decideOffer(offerId, "VALIDER", "OK pour 30", vHicham);
  await refused("second valideur", () => W.decideOffer(offerId, "REFUSER", "non", vSamy), /déjà validée par/);
  const notif = await one<{ n: number }>(sql`select count(*)::int as n from notifications where user_id = ${sara.id}::uuid and type = 'OFFER_DECIDED' and entity_id = ${offerId}::uuid`);
  assert.ok(notif.n >= 1, "Sara notifiée");
  const samyNotif = await one<{ n: number }>(sql`select count(*)::int as n from notifications where user_id = ${samy.id}::uuid and type = 'OFFER_DECIDED' and entity_id = ${offerId}::uuid`);
  assert.ok(samyNotif.n >= 1, "l'autre valideur voit la décision");
  const act = await one<{ activation_id: string | null; status: string }>(sql`select activation_id::text, status from wholesale_offers where id = ${offerId}::uuid`);
  assert.equal(act.status, "VALIDEE"); assert.ok(act.activation_id, "activation liée créée");
  await refused("offre validée modifiée", () => W.saveOffer({ ...base, id: offerId, targetUnits: 60 }, vSara), /nouvelle version/);
  ok("validation : Hicham valide, Samy reçoit « déjà validée », Sara notifiée, activation créée, offre figée");

  // 4. Lancement : BL de dotation, stock Matériel 20 → 10, aucune dépense de gift (charge à l'achat).
  const expBefore = await expensesOfBrand();
  await refused("Sara ne lance pas (sortie de stock)", () => W.launchOffer(offerId, vSara), /direction ou magasin/);
  const { documentId } = await W.launchOffer(offerId, vHicham);
  assert.equal(await stock(), 10, "stock Matériel décrémenté");
  const mv = await one<{ n: number; client: string }>(sql`select count(*)::int as n, max(client_id::text) as client from inventory_movements where item_id = ${trousse.id}::uuid and document_line_id is not null`);
  assert.equal(mv.n, 1); assert.equal(mv.client, grossiste.id);
  const doc = await one<{ type: string; activation_id: string }>(sql`select type, activation_id::text from sales_documents where id = ${documentId}::uuid`);
  assert.equal(doc.type, "BL"); assert.equal(doc.activation_id, act.activation_id);
  const giftExpense = Number((await one<{ n: string }>(sql`select coalesce(sum(amount), 0)::text as n from marketing_expenses where brand_id = ${brand.id}::uuid and category = 'GOODIES'`)).n);
  assert.equal(giftExpense, 0, "aucune dépense de gifts (charge à l'achat)");
  const primeExpense = (await expensesOfBrand()) - expBefore;
  assert.ok(primeExpense >= 0);
  ok(`lancement : BL de dotation, stock 20 → 10, sortie tracée chez le grossiste, aucune dépense de gift (primes engagées : ${primeExpense} MAD)`);

  // 5. Saisie : plusieurs pharmacies, création rapide, rejeu sans doublon, vente après la date de fin.
  const lines = [
    { clientEventId: `s1-${tag}`, date: day, pharmacyId: pharma.id, productId: prod.id, quantity: 6, giftsGiven: 2 },
    { clientEventId: `s2-${tag}`, date: day, newPharmacy: { name: `PHARMACIE NOUVELLE ${tag}`, city: "RABAT" }, productId: prod.id, quantity: 3, giftsGiven: 1 },
  ];
  const t0 = Date.now();
  const r1 = await W.addSales(offerId, lines, vSara);
  const ms = Date.now() - t0;
  assert.equal(r1.inserted, 2); assert.equal(r1.created.length, 1);
  const r2 = await W.addSales(offerId, lines, vSara);
  assert.equal(r2.inserted, 0, "rejeu sans doublon");
  const newPh = await one<{ needs_review: boolean; type: string }>(sql`select needs_review, type from clients where name = ${`PHARMACIE NOUVELLE ${tag}`}`);
  assert.equal(newPh.type, "PHARMACIE"); assert.equal(newPh.needs_review, true);
  await refused("produit hors de l'offre", () => W.addSales(offerId, [{ ...lines[0], clientEventId: `x-${tag}`, productId: pharma.id }], vSara), /hors de l'offre/);
  ok(`saisie : 2 pharmacies dont une créée (à revoir), rejeu sans doublon, enregistrement en ${ms} ms, vente du jour après la date de fin acceptée`);

  // 6. Suppression : l'auteur seulement.
  const extra = await W.addSales(offerId, [{ clientEventId: `s3-${tag}`, date: day, pharmacyId: pharma.id, productId: prod.id, quantity: 1, giftsGiven: 0 }], vSara);
  const extraId = extra.ids[`s3-${tag}`];
  await refused("suppression par un autre", () => W.deleteSale(extraId, vHicham), /seule la personne/i);
  await W.deleteSale(extraId, vSara);
  ok("ligne de vente supprimée par son autrice seulement");

  // 7. Réassort : même circuit.
  const reaId = await W.requestReassort(offerId, [{ giftId: (await one<{ id: string }>(sql`select id::text from wholesale_offer_gifts where offer_id = ${offerId}::uuid`)).id, quantity: 4 }], "Épuisé", vSara);
  await refused("second réassort en attente", () => W.requestReassort(offerId, [{ giftId: "x", quantity: 1 }], null, vSara), /Indiquez|attend/);
  const dr = await W.decideReassort(reaId, true, null, vSamy);
  assert.equal(dr.delivered, true); assert.equal(await stock(), 6);
  ok("réassort : demandé par Sara, validé et livré par Samy (stock 10 → 6)");

  // 8. Clôture : 14 dotés, 3 remis déclarés pour 9 unités ; on compte 4 restants récupérés → 10 consommés = 30 unités justifiées pour 9 relevées.
  const g = await one<{ id: string }>(sql`select id::text from wholesale_offer_gifts where offer_id = ${offerId}::uuid`);
  await refused("restants sans destination", () => W.closeOffer(offerId, { counts: [{ giftId: g.id, counted: 4, destination: null }], realPrimeCost: 15 }, vSara), /récupérés ou laissés/);
  const { control } = await W.closeOffer(offerId, { counts: [{ giftId: g.id, counted: 4, destination: "RECUPERES" }], realPrimeCost: 15 }, vSara);
  assert.equal(control[0].consumed, 10); assert.equal(control[0].justifiedUnits, 30); assert.equal(control[0].gapUnits, 21); assert.equal(control[0].alert, true);
  assert.equal(await stock(), 10, "restants récupérés : retour au stock central");
  await refused("saisie après clôture", () => W.addSales(offerId, [{ ...lines[0], clientEventId: `late-${tag}` }], vSara), /clôturée/);
  const gap = await one<{ n: number }>(sql`select count(*)::int as n from notifications where user_id = ${hicham.id}::uuid and type = 'OFFER_GAP' and entity_id = ${offerId}::uuid`);
  assert.ok(gap.n >= 1, "écart signalé à la direction");
  ok("clôture : écart de dotation détecté (+21 unités, alerte), restants revenus au stock, saisie fermée");

  // 9. Bilan figé : la fiche produit change, le bilan non.
  const before = (await W.getOffer(offerId, vHicham))!.bilan;
  await db.execute(sql`update products set price_wholesale = 999, cost_price = 500 where id = ${prod.id}::uuid`);
  await db.execute(sql`update inventory_items set unit_cost = 99 where id = ${trousse.id}::uuid`);
  const after = (await W.getOffer(offerId, vHicham))!.bilan;
  assert.deepEqual(after, before);
  assert.equal(before.realCost, 165); // 10 trousses × 15 + 15 de primes
  ok(`bilan inchangé après modification des fiches (coût réel ${before.realCost} MAD, ${before.costPerUnit} MAD / unité)`);

  // 10. Verdict, nouvelle version.
  await refused("verdict par Sara", () => W.setVerdict(offerId, "RECONDUIRE", null, vSara), /direction/);
  await W.setVerdict(offerId, "AJUSTER", "Palier à 6", vHicham);
  const v2 = await W.newVersion(offerId, vSara);
  const nv = await one<{ version: number; previous_id: string; status: string }>(sql`select version, previous_id::text, status from wholesale_offers where id = ${v2}::uuid`);
  assert.equal(nv.version, 2); assert.equal(nv.previous_id, offerId); assert.equal(nv.status, "BROUILLON");
  ok("verdict « ajuster » par la direction, nouvelle version en brouillon liée à la première");

  // 11. Portée : Sara ne voit que ses offres, la file « À décider » contient les offres soumises.
  await W.submitOffer(v2, null, vSara).catch(() => {});
  const pending = await W.pendingOfferDecisions(vSamy);
  assert.ok(pending.some((p) => p.offerId === v2), "file À décider");
  assert.equal((await W.pendingOfferDecisions(vSara)).length, 0, "Sara ne voit pas la file de la direction");
  ok("file « À décider » : offre soumise visible des valideurs seulement");

  console.log("\nAnimation grossiste : tout est conforme.");
  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });
