-- Retour arrière de 0065 : la vue fact_sales reprend sa définition de 0017 (sans filtre), la vue saleable_sales et la
-- contrainte disparaissent. Les natures ajoutées restent si un client les porte (clé étrangère).
DROP VIEW IF EXISTS "saleable_sales";
ALTER TABLE "clients" DROP CONSTRAINT IF EXISTS "clients_output_nature_internal_ck";
-- Recréer fact_sales depuis drizzle/0017_analytics_marketing.sql (bloc « CREATE OR REPLACE VIEW "fact_sales" »),
-- puis : ALTER VIEW "fact_sales" SET (security_invoker = true);
DELETE FROM "marketing_output_natures" n WHERE n."key" IN ('ANIMATION_GROSSISTE', 'CASSE')
  AND NOT EXISTS (SELECT 1 FROM "clients" c WHERE c."output_nature_key" = n."key")
  AND NOT EXISTS (SELECT 1 FROM "marketing_expenses" e WHERE e."output_nature" = n."key");
