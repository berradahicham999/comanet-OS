-- Animation grossiste (demande d'Hicham, 30/11/2026). Sara monte chez un grossiste une offre par palier (« 3 achetés = 1
-- trousse offerte »), payée par COMANET : moulinette, validation par la direction, dotation de gifts par BL de matériel,
-- ventes relevées chez le grossiste, contrôle de dotation à la clôture, verdict. Tables nouvelles seulement : aucune donnée
-- existante n'est modifiée. Le budget, le Command Center et les sorties de matériel passent par l'activation liée (type
-- « Action grossiste », migration 0061), créée à la validation. Seul `src/lib/wholesale/offers.ts` écrit ces tables.
-- Retour arrière : `docs/migrations/0064_offres_grossiste.down.sql`.
CREATE TABLE IF NOT EXISTS "wholesale_offers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"previous_id" uuid,
	"client_id" uuid NOT NULL,
	"brand_id" uuid NOT NULL,
	"responsible_id" uuid NOT NULL,
	"created_by_id" uuid,
	"status" text DEFAULT 'BROUILLON' NOT NULL,
	"start_date" date NOT NULL,
	"end_date" date NOT NULL,
	"palier_buy" integer NOT NULL,
	"target_units" integer NOT NULL,
	"prime_per_palier" numeric(12, 2),
	"planned_gift_cost" numeric(14, 2),
	"planned_prime_cost" numeric(14, 2),
	"planned_total" numeric(14, 2),
	"gift_pct_pph" numeric(7, 2),
	"light" text,
	"light_reasons" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"red_reason" text,
	"note" text,
	"submitted_at" timestamp with time zone,
	"decision" text,
	"decision_comment" text,
	"decided_by_id" uuid,
	"decided_at" timestamp with time zone,
	"activation_id" uuid,
	"launched_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"closed_by_id" uuid,
	"real_prime_cost" numeric(14, 2),
	"verdict" text,
	"verdict_note" text,
	"verdict_by_id" uuid,
	"verdict_at" timestamp with time zone,
	"client_event_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wholesale_offers_palier_ck" CHECK ("palier_buy" > 0),
	CONSTRAINT "wholesale_offers_target_ck" CHECK ("target_units" > 0),
	CONSTRAINT "wholesale_offers_dates_ck" CHECK ("end_date" >= "start_date"),
	CONSTRAINT "wholesale_offers_status_ck" CHECK ("status" IN ('BROUILLON', 'SOUMISE', 'VALIDEE', 'REFUSEE', 'EN_COURS', 'CLOTUREE', 'REMPLACEE')),
	CONSTRAINT "wholesale_offers_light_ck" CHECK ("light" IS NULL OR "light" IN ('VERT', 'ORANGE', 'ROUGE')),
	CONSTRAINT "wholesale_offers_decision_ck" CHECK ("decision" IS NULL OR "decision" IN ('VALIDEE', 'REFUSEE', 'MODIFICATION')),
	CONSTRAINT "wholesale_offers_verdict_ck" CHECK ("verdict" IS NULL OR "verdict" IN ('RECONDUIRE', 'AJUSTER', 'ARRETER'))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "wholesale_offer_products" (
	"offer_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"pph" numeric(12, 2),
	"cost_price" numeric(12, 2),
	"net_price" numeric(12, 4),
	CONSTRAINT "wholesale_offer_products_offer_id_product_id_pk" PRIMARY KEY ("offer_id", "product_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "wholesale_offer_gifts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"offer_id" uuid NOT NULL,
	"inventory_item_id" uuid,
	"is_new" boolean DEFAULT false NOT NULL,
	"new_name" text,
	"new_unit_cost" numeric(12, 2),
	"new_supplier" text,
	"qty_per_palier" integer DEFAULT 1 NOT NULL,
	"unit_cost" numeric(12, 2),
	"counted_remaining" integer,
	"remaining_destination" text,
	"sort" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "wholesale_offer_gifts_article_ck" CHECK ("inventory_item_id" IS NOT NULL OR ("is_new" AND "new_name" IS NOT NULL)),
	CONSTRAINT "wholesale_offer_gifts_qty_ck" CHECK ("qty_per_palier" > 0),
	CONSTRAINT "wholesale_offer_gifts_destination_ck" CHECK ("remaining_destination" IS NULL OR "remaining_destination" IN ('RECUPERES', 'LAISSES')),
	CONSTRAINT "wholesale_offer_gifts_counted_ck" CHECK ("counted_remaining" IS NULL OR "counted_remaining" >= 0)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "wholesale_offer_dotations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"offer_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'DEMANDEE' NOT NULL,
	"lines" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"reason" text,
	"requested_by_id" uuid,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_by_id" uuid,
	"decided_at" timestamp with time zone,
	"decision_comment" text,
	"document_id" uuid,
	"delivered_at" timestamp with time zone,
	CONSTRAINT "wholesale_offer_dotations_kind_ck" CHECK ("kind" IN ('INITIALE', 'REASSORT')),
	CONSTRAINT "wholesale_offer_dotations_status_ck" CHECK ("status" IN ('DEMANDEE', 'VALIDEE', 'REFUSEE', 'LIVREE', 'ANNULEE'))
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "wholesale_offer_sales" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"offer_id" uuid NOT NULL,
	"date" date NOT NULL,
	"pharmacy_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"quantity" integer NOT NULL,
	"gifts_given" integer DEFAULT 0 NOT NULL,
	"photo_asset_id" uuid,
	"created_by_id" uuid,
	"client_event_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wholesale_offer_sales_qty_ck" CHECK ("quantity" > 0 AND "gifts_given" >= 0)
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "wholesale_offers" ADD CONSTRAINT "wholesale_offers_previous_id_fk" FOREIGN KEY ("previous_id") REFERENCES "public"."wholesale_offers"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "wholesale_offers" ADD CONSTRAINT "wholesale_offers_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "wholesale_offers" ADD CONSTRAINT "wholesale_offers_brand_id_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."brands"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "wholesale_offers" ADD CONSTRAINT "wholesale_offers_responsible_id_fk" FOREIGN KEY ("responsible_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "wholesale_offers" ADD CONSTRAINT "wholesale_offers_created_by_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "wholesale_offers" ADD CONSTRAINT "wholesale_offers_decided_by_id_fk" FOREIGN KEY ("decided_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "wholesale_offers" ADD CONSTRAINT "wholesale_offers_activation_id_fk" FOREIGN KEY ("activation_id") REFERENCES "public"."activations"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "wholesale_offers" ADD CONSTRAINT "wholesale_offers_closed_by_id_fk" FOREIGN KEY ("closed_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "wholesale_offers" ADD CONSTRAINT "wholesale_offers_verdict_by_id_fk" FOREIGN KEY ("verdict_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "wholesale_offer_products" ADD CONSTRAINT "wholesale_offer_products_offer_id_fk" FOREIGN KEY ("offer_id") REFERENCES "public"."wholesale_offers"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "wholesale_offer_products" ADD CONSTRAINT "wholesale_offer_products_product_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "wholesale_offer_gifts" ADD CONSTRAINT "wholesale_offer_gifts_offer_id_fk" FOREIGN KEY ("offer_id") REFERENCES "public"."wholesale_offers"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "wholesale_offer_gifts" ADD CONSTRAINT "wholesale_offer_gifts_inventory_item_id_fk" FOREIGN KEY ("inventory_item_id") REFERENCES "public"."inventory_items"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "wholesale_offer_dotations" ADD CONSTRAINT "wholesale_offer_dotations_offer_id_fk" FOREIGN KEY ("offer_id") REFERENCES "public"."wholesale_offers"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "wholesale_offer_dotations" ADD CONSTRAINT "wholesale_offer_dotations_requested_by_id_fk" FOREIGN KEY ("requested_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "wholesale_offer_dotations" ADD CONSTRAINT "wholesale_offer_dotations_decided_by_id_fk" FOREIGN KEY ("decided_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "wholesale_offer_dotations" ADD CONSTRAINT "wholesale_offer_dotations_document_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."sales_documents"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "wholesale_offer_sales" ADD CONSTRAINT "wholesale_offer_sales_offer_id_fk" FOREIGN KEY ("offer_id") REFERENCES "public"."wholesale_offers"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "wholesale_offer_sales" ADD CONSTRAINT "wholesale_offer_sales_pharmacy_id_fk" FOREIGN KEY ("pharmacy_id") REFERENCES "public"."clients"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "wholesale_offer_sales" ADD CONSTRAINT "wholesale_offer_sales_product_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "wholesale_offer_sales" ADD CONSTRAINT "wholesale_offer_sales_photo_asset_id_fk" FOREIGN KEY ("photo_asset_id") REFERENCES "public"."content_assets"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "wholesale_offer_sales" ADD CONSTRAINT "wholesale_offer_sales_created_by_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "wholesale_offers_client_idx" ON "wholesale_offers" USING btree ("client_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "wholesale_offers_brand_idx" ON "wholesale_offers" USING btree ("brand_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "wholesale_offers_responsible_idx" ON "wholesale_offers" USING btree ("responsible_id", "start_date");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "wholesale_offers_status_idx" ON "wholesale_offers" USING btree ("status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "wholesale_offers_previous_idx" ON "wholesale_offers" USING btree ("previous_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "wholesale_offers_activation_idx" ON "wholesale_offers" USING btree ("activation_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "wholesale_offers_created_by_idx" ON "wholesale_offers" USING btree ("created_by_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "wholesale_offers_decided_by_idx" ON "wholesale_offers" USING btree ("decided_by_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "wholesale_offers_closed_by_idx" ON "wholesale_offers" USING btree ("closed_by_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "wholesale_offers_verdict_by_idx" ON "wholesale_offers" USING btree ("verdict_by_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "wholesale_offers_client_event_uq" ON "wholesale_offers" USING btree ("client_event_id") WHERE client_event_id is not null;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "wholesale_offer_products_product_idx" ON "wholesale_offer_products" USING btree ("product_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "wholesale_offer_gifts_offer_idx" ON "wholesale_offer_gifts" USING btree ("offer_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "wholesale_offer_gifts_item_idx" ON "wholesale_offer_gifts" USING btree ("inventory_item_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "wholesale_offer_dotations_offer_idx" ON "wholesale_offer_dotations" USING btree ("offer_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "wholesale_offer_dotations_status_idx" ON "wholesale_offer_dotations" USING btree ("status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "wholesale_offer_dotations_document_idx" ON "wholesale_offer_dotations" USING btree ("document_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "wholesale_offer_dotations_requested_by_idx" ON "wholesale_offer_dotations" USING btree ("requested_by_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "wholesale_offer_dotations_decided_by_idx" ON "wholesale_offer_dotations" USING btree ("decided_by_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "wholesale_offer_sales_offer_idx" ON "wholesale_offer_sales" USING btree ("offer_id", "date");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "wholesale_offer_sales_pharmacy_idx" ON "wholesale_offer_sales" USING btree ("pharmacy_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "wholesale_offer_sales_product_idx" ON "wholesale_offer_sales" USING btree ("product_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "wholesale_offer_sales_photo_idx" ON "wholesale_offer_sales" USING btree ("photo_asset_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "wholesale_offer_sales_created_by_idx" ON "wholesale_offer_sales" USING btree ("created_by_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "wholesale_offer_sales_client_event_uq" ON "wholesale_offer_sales" USING btree ("client_event_id") WHERE client_event_id is not null;
--> statement-breakpoint
ALTER TABLE "wholesale_offers" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "wholesale_offer_products" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "wholesale_offer_gifts" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "wholesale_offer_dotations" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "wholesale_offer_sales" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
INSERT INTO "activation_cost_items" ("key", "label", "budget_category", "sort", "reflects_expense") VALUES
  ('PRIME_GROSSISTE', 'Primes téléphonistes grossiste', 'TRADE', 15, true)
ON CONFLICT ("key") DO NOTHING;
