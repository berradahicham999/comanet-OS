-- Un échantillon n'est jamais une vente (demande d'Hicham, 02/12/2026). Les BL d'échantillons étaient saisis sur des
-- fiches non marquées internes : ils alimentaient `sales` (source COMANET_OS, montant 0) et gonflaient les unités vendues
-- (384 u Gamarde en novembre 2026). Règle de lecture : un client interne OU porteur d'une nature de sortie n'est pas un
-- client (`NON_COMMERCIAL_CLIENT_SQL`, `src/lib/analytics.ts`). Aucune ligne de vente n'est supprimée ni modifiée.
-- Retour arrière : `docs/migrations/0065_echantillons_sorties_marketing.down.sql`.

-- Natures demandées : animation grossiste et échange de casse (les quatre premières viennent de 0052).
INSERT INTO "marketing_output_natures" ("key", "label", "sort") VALUES
  ('ANIMATION_GROSSISTE', 'Animation grossiste', 5),
  ('CASSE', 'Échange casse', 6)
ON CONFLICT ("key") DO NOTHING;--> statement-breakpoint

-- Une nature de sortie n'existe que sur un client interne.
DO $$ BEGIN
  ALTER TABLE "clients" ADD CONSTRAINT "clients_output_nature_internal_ck" CHECK ("output_nature_key" IS NULL OR "is_internal");
EXCEPTION WHEN duplicate_object THEN NULL; END $$;--> statement-breakpoint

-- Vue du sell-in et du sell-out : le sell-in ne lit plus les clients non commerciaux (même condition que
-- `NON_COMMERCIAL_CLIENT_SQL`, recopiée à l'identique : `tests/definitions-uniques.test.ts`).
CREATE OR REPLACE VIEW "fact_sales" AS
SELECT 'SELL_IN'::text AS kind,
       s.date AS day,
       coalesce(b.merged_into_id, p.brand_id) AS brand_id,
       s.product_id,
       s.client_id,
       c.city,
       c.sector,
       c.channel AS client_channel,
       s.quantity::numeric AS quantity,
       s.amount::numeric AS amount,
       CASE WHEN p.cost_price IS NOT NULL THEN (s.amount - s.quantity * p.cost_price)::numeric END AS margin,
       s.site,
       s.id AS source_id
FROM sales s
JOIN products p ON p.id = s.product_id
LEFT JOIN brands b ON b.id = p.brand_id
JOIN clients c ON c.id = s.client_id
WHERE NOT EXISTS (SELECT 1 FROM clients nc WHERE nc.id = s.client_id AND (nc.is_internal or nc.output_nature_key is not null or nc.id = (select nullif(st.value->'gestion'->'bulkSales'->>'clientId', '')::uuid from settings st where st.key = 'comanet.rules')))
UNION ALL
SELECT 'SELL_OUT'::text,
       a.date,
       coalesce(b.merged_into_id, p.brand_id),
       al.product_id,
       a.client_id,
       a.city,
       c.sector,
       c.channel,
       al.quantity_sold::numeric,
       coalesce(al.amount, al.quantity_sold * al.unit_price, al.quantity_sold * p.price_retail)::numeric,
       NULL::numeric,
       NULL::text,
       al.id
FROM animation_lines al
JOIN animations a ON a.id = al.animation_id
JOIN products p ON p.id = al.product_id
LEFT JOIN brands b ON b.id = p.brand_id
JOIN clients c ON c.id = a.client_id;--> statement-breakpoint
ALTER VIEW "fact_sales" SET (security_invoker = true);--> statement-breakpoint

-- Les ventes vendables, pour les requêtes SQL écrites à la main (agents, MBR, Proposition IA, commande suggérée) :
-- `from saleable_sales s` au lieu de `from sales s`. Même condition, recopiée à l'identique.
CREATE OR REPLACE VIEW "saleable_sales" AS
SELECT s.*
FROM sales s
WHERE NOT EXISTS (SELECT 1 FROM clients nc WHERE nc.id = s.client_id AND (nc.is_internal or nc.output_nature_key is not null or nc.id = (select nullif(st.value->'gestion'->'bulkSales'->>'clientId', '')::uuid from settings st where st.key = 'comanet.rules')));--> statement-breakpoint
ALTER VIEW "saleable_sales" SET (security_invoker = true);
