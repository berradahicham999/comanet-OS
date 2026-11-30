-- Retour arrière de la migration 0064 (Animation grossiste). À exécuter à la main, jamais par l'installation.
-- Supprime les offres, gifts, dotations et ventes relevées. Les activations liées, les BL de dotation, les mouvements de
-- matériel et les photos restent en place (ils appartiennent à leurs modules) : seul le lien vers l'offre disparaît.
-- Retirer ensuite l'entrée 0064 de `drizzle/meta/_journal.json` et la ligne correspondante de `drizzle.__drizzle_migrations`.
DROP TABLE IF EXISTS "wholesale_offer_sales";
DROP TABLE IF EXISTS "wholesale_offer_dotations";
DROP TABLE IF EXISTS "wholesale_offer_gifts";
DROP TABLE IF EXISTS "wholesale_offer_products";
DROP TABLE IF EXISTS "wholesale_offers";
-- Poste des primes téléphonistes : retiré seulement s'il n'est utilisé par aucune ligne de budget d'activation.
DELETE FROM "activation_cost_items" WHERE "key" = 'PRIME_GROSSISTE'
  AND NOT EXISTS (SELECT 1 FROM "activation_budget_lines" WHERE "cost_item_key" = 'PRIME_GROSSISTE');
