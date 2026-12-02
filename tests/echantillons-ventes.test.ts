/**
 * Un échantillon n'est jamais une vente (migration 0065, demande d'Hicham du 02/12/2026).
 *
 * Règle unique : `saleableSalesFilter()` (src/lib/analytics.ts) — un client interne ou porteur d'une nature de sortie
 * n'est pas un client. Ces tests vérifient le helper sans base, sa recopie à l'identique dans les vues SQL, l'indicateur
 * « Sorties marketing » et qu'aucune lecture de `sales` ne le contourne (cockpit compris). Le scénario chiffré (novembre
 * 2026 Gamarde : 1 455 u vendues, 384 u de sorties, CA et stock inchangés) tourne sur une vraie base :
 * `scripts/echantillons-integration.ts`.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { NON_COMMERCIAL_CLIENT_SQL, marketingOutputClientSql, saleableSalesFilter } from "@/lib/analytics";
import { SETTINGS_KEY } from "@/lib/settings";
import { summarizeOutputs, type OutputRow } from "@/lib/gestion/marketing-outputs-shared";

const dialect = new PgDialect();
const render = (q: SQL) => dialect.sqlToQuery(q);
const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
/** SQL rendu avec ses paramètres remplacés par leurs littéraux (pour comparer avec une migration). */
const inline = (q: SQL) => {
  const r = render(q);
  return r.sql.replace(/\$(\d+)/g, (_, i) => `'${String(r.params[Number(i) - 1])}'`);
};

const ROOT = join(__dirname, "..");
const MIGRATION = readFileSync(join(ROOT, "drizzle", "0065_echantillons_sorties_marketing.sql"), "utf8");

describe("saleableSalesFilter() — la règle unique", () => {
  test("exclut un client interne, une fiche porteuse d'une nature de sortie et le client « vente en bloc »", () => {
    const q = render(saleableSalesFilter());
    assert.match(norm(q.sql), /^not exists \(select 1 from clients nc where nc\.id = s\.client_id and \(nc\.is_internal or nc\.output_nature_key is not null or nc\.id = \(select .*bulksales.*\)\)\)$/);
    assert.deepEqual(q.params, [SETTINGS_KEY]);
  });
  test("aucun filtre codé en dur sur le nom du client", () => {
    const s = norm(render(saleableSalesFilter()).sql);
    assert.doesNotMatch(s, /\bname\b|ilike|like|chantillon/);
  });
  test("alias de la table des ventes : par défaut `s`, sinon celui de la requête ; un alias douteux est refusé", () => {
    assert.match(render(saleableSalesFilter("x")).sql, /nc\.id = x\.client_id/);
    assert.match(render(saleableSalesFilter("sa")).sql, /nc\.id = sa\.client_id/);
    assert.throws(() => saleableSalesFilter("s; drop table sales"), /Alias SQL invalide/);
    assert.throws(() => marketingOutputClientSql("c.id"), /Alias SQL invalide/);
  });
  test("client de sorties marketing = interne OU nature de sortie (sans le client « vente en bloc »)", () => {
    assert.equal(norm(render(marketingOutputClientSql("c")).sql), "c.is_internal or c.output_nature_key is not null");
  });
});

describe("Vues SQL : la même condition, recopiée à l'identique", () => {
  const condition = norm(inline(NON_COMMERCIAL_CLIENT_SQL));
  const views = [...MIGRATION.matchAll(/CREATE OR REPLACE VIEW "(\w+)"[\s\S]*?;--> statement-breakpoint/g)];
  test("la migration recrée fact_sales et crée saleable_sales", () => {
    assert.deepEqual(views.map((v) => v[1]).sort(), ["fact_sales", "saleable_sales"]);
  });
  for (const v of views) {
    test(`${v[1]} filtre les ventes avec NON_COMMERCIAL_CLIENT_SQL`, () => {
      assert.ok(norm(v[0]).includes(`not exists (select 1 from clients nc where nc.id = s.client_id and (${condition}))`),
        `La vue ${v[1]} ne recopie pas NON_COMMERCIAL_CLIENT_SQL : ${condition}`);
    });
  }
  test("les deux vues restent en security_invoker (RLS Supabase, migration 0033)", () => {
    for (const v of ["fact_sales", "saleable_sales"]) assert.match(MIGRATION, new RegExp(`ALTER VIEW "${v}" SET \\(security_invoker = true\\)`));
  });
  test("natures ANIMATION_GROSSISTE et CASSE ajoutées, une nature n'existe que sur un client interne", () => {
    assert.match(MIGRATION, /'ANIMATION_GROSSISTE', 'Animation grossiste'/);
    assert.match(MIGRATION, /'CASSE', 'Échange casse'/);
    assert.match(MIGRATION, /CHECK \("output_nature_key" IS NULL OR "is_internal"\)/);
  });
  test("aucune ligne de vente n'est supprimée ni modifiée (règle de lecture)", () => {
    assert.doesNotMatch(MIGRATION, /(DELETE FROM|UPDATE|TRUNCATE)\s+"?sales"?\b/i);
  });
  test("la migration est au journal (sinon jamais appliquée)", () => {
    const journal = JSON.parse(readFileSync(join(ROOT, "drizzle", "meta", "_journal.json"), "utf8")) as { entries: { tag: string }[] };
    assert.ok(journal.entries.some((e) => e.tag === "0065_echantillons_sorties_marketing"));
  });
});

describe("Indicateur « Sorties marketing »", () => {
  const row = (over: Partial<OutputRow>): OutputRow => ({
    month: "2026-11", brandId: "G", brand: "Gamarde", nature: "ANIMATION", natureLabel: "Animation", source: "PIECE",
    units: 0, value: 0, unvaluedUnits: 0, charged: 0, ...over,
  });
  test("novembre 2026 Gamarde : 384 u de sorties, par nature, valorisées au coût de revient", () => {
    const s = summarizeOutputs([
      row({ units: 300, value: 300 * 42.5, charged: 300 * 42.5 }),
      row({ nature: "COMMERCIAL", natureLabel: "Commercial / trade", units: 80, value: 80 * 42.5, charged: 80 * 42.5 }),
      row({ nature: "CASSE", natureLabel: "Échange casse", units: 4, value: 0, unvaluedUnits: 4 }),
      row({ month: "2026-10", brandId: "A", brand: "Alphascience", units: 10, value: 250, source: "HISTORIQUE" }),
    ]);
    const g = s.byBrand.find((b) => b.brandId === "G")!;
    assert.equal(g.units, 384);
    assert.equal(g.value, 384 * 42.5 - 4 * 42.5);
    assert.equal(g.unvaluedUnits, 4);
    assert.deepEqual(s.byNature.map((n) => [n.nature, n.units]), [["ANIMATION", 310], ["COMMERCIAL", 80], ["CASSE", 4]]);
    assert.deepEqual(s.byMonth.map((m) => [m.month, m.units]), [["2026-10", 10], ["2026-11", 384]]);
    assert.equal(s.units, 394);
    assert.equal(s.charged, 380 * 42.5);
  });
  test("sans sortie : tout à zéro", () => {
    const s = summarizeOutputs([]);
    assert.deepEqual([s.units, s.value, s.charged, s.byBrand.length], [0, 0, 0, 0]);
  });
});

/* ------------------------------------------------------------------ garde-fou : aucune lecture de `sales` ne contourne la règle */

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx)$/.test(f) ? [p] : [];
  });
}

/**
 * Fichiers qui lisent `sales` sans calculer de CA, d'unités vendues, de clients actifs ni de tendance : imports et
 * annulation, projection des pièces, bascule et contrôles, statistiques techniques, historique d'UNE fiche demandée
 * par son id, résolution d'un nom, dates de référence, liens d'une fiche avant suppression, démo.
 */
const ALLOWED = new Set([
  "src/lib/import/rollback.ts", "src/lib/import/workbook.ts", "src/lib/import/sales-feed.ts", "src/lib/setup.ts", "src/db/seed-demo.ts",
  "src/lib/gestion/projection.ts", "src/lib/gestion/cutover.ts", "src/lib/gestion/readiness.ts", "src/lib/gestion/documents.ts",
  "src/lib/gestion/clients.ts", "src/lib/gestion/usual-products.ts", "src/lib/ref-date.ts", "src/lib/analytics-marketing/quality.ts",
  "src/lib/ai/tools/deps.ts", "src/lib/crm/timeline.ts", "src/lib/client-stock.ts", "src/lib/wholesale/offers.ts",
  // L'indicateur « Sorties marketing » lit justement les lignes des clients internes (historique Sage).
  "src/lib/gestion/marketing-outputs.ts",
  "src/app/(app)/imports/[id]/page.tsx", "src/app/(app)/gestion/bascule/page.tsx", "src/app/(app)/clients/[id]/page.tsx",
]);
const READS_SALES = /\b(?:from|join)\s+sales\b(?!_)/i;
const FILTERED = /saleableSalesFilter\(|isCommercialClientSql\(|whereClause\(/;

describe("Garde-fou : toute lecture de `sales` passe par la règle", () => {
  const files = walk(join(ROOT, "src")).map((p) => ({ rel: relative(ROOT, p).split("\\").join("/"), src: readFileSync(p, "utf8") }));
  test("chaque fichier qui lit `sales` pose saleableSalesFilter() (ou est une lecture technique listée)", () => {
    const missing = files.filter((f) => READS_SALES.test(f.src) && !ALLOWED.has(f.rel) && !FILTERED.test(f.src)).map((f) => f.rel);
    assert.deepEqual(missing, [], `Lecture de sales sans saleableSalesFilter() : ${missing.join(", ")}`);
  });
  test("aucun filtre codé en dur sur un nom de client échantillon", () => {
    const named = files.filter((f) => /ilike\s+'%?[eé]chant|name\s*(?:=|ilike|like)\s*'[^']*chantillon/i.test(f.src)).map((f) => f.rel);
    assert.deepEqual(named, []);
  });
  test("écran Cockpit : il ne lit les ventes que par les agrégats officiels, filtrés", () => {
    const cockpit = readFileSync(join(ROOT, "src", "lib", "cockpit.ts"), "utf8");
    const page = readFileSync(join(ROOT, "src", "app", "(app)", "page.tsx"), "utf8");
    assert.doesNotMatch(cockpit + page, READS_SALES, "Le cockpit ne doit pas requêter `sales` en direct");
    assert.match(cockpit, /import \{[^}]*\btotals\b[^}]*\} from "\.\/analytics"/);
    const analytics = readFileSync(join(ROOT, "src", "lib", "analytics.ts"), "utf8");
    // Toute requête bâtie sur FROM (sales s …) applique whereClause(), qui commence par saleableSalesFilter().
    const fromUses = analytics.split("\n").filter((l) => l.includes("${FROM}"));
    assert.ok(fromUses.length >= 4);
    for (const l of fromUses) assert.match(l, /whereClause\(/, l.trim());
    assert.match(analytics, /function whereClause[\s\S]{0,200}saleableSalesFilter\(\)/);
  });
});
