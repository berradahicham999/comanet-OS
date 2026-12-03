/**
 * COMANET OS — modèle de données central.
 *
 * Principes :
 *  - Deux sources de pièces : les imports (Sage de COMANET jusqu'à la bascule, distributeurs
 *    ensuite) alimentent `sales` et `stock_snapshots` ; la gestion commerciale de COMANET OS
 *    (`src/lib/gestion/`) tient les référentiels étendus, le journal de stock `stock_movements`
 *    et, à partir du lot 2, les pièces de vente. Rien n'est jamais renvoyé vers Sage.
 *  - Identifiants UUID stables sur toutes les entités.
 *  - Aucune règle métier ici : les seuils vivent dans `settings`,
 *    les règles dans `src/lib/rules`.
 */
import {
  pgTable,
  pgEnum,
  uuid,
  text,
  varchar,
  integer,
  bigint,
  numeric,
  boolean,
  date,
  time,
  timestamp,
  jsonb,
  index,
  uniqueIndex,
  primaryKey,
  customType,
  check,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { relations, sql } from "drizzle-orm";

/* ------------------------------------------------------------------ */
/* Enums                                                               */
/* ------------------------------------------------------------------ */

/**
 * Rôle « legacy » : conservé pour la session et les contraintes existantes,
 * tenu à jour sur le rôle système prioritaire. Les permissions réelles
 * viennent de `user_roles` → `role_permissions`, jamais de cette colonne.
 */
export const userRoleEnum = pgEnum("user_role", [
  "ADMIN",
  "MARKETING",
  "REGLEMENTAIRE",
  "TRADE",
  "ANIMATRICE",
  "DELEGUE_MEDICAL",
  "MANAGER_MEDICAL",
]);

/** Étendue des données visibles : toutes, celles de son équipe, ou les siennes seules. */
export const dataScopeEnum = pgEnum("data_scope", ["ALL", "TEAM", "OWN"]);

export const clientTypeEnum = pgEnum("client_type", [
  "PHARMACIE",
  "PARAPHARMACIE",
  "GROSSISTE",
  "AUTRE",
]);

export const importTypeEnum = pgEnum("import_type", [
  "SALES",
  "CLIENTS",
  "PRODUCTS",
  "STOCK",
  "OBJECTIVES",
  "BUDGETS",
  "REGULATORY",
  "ANIMATIONS",
  "ANIM_OBJECTIVES",
  "ADS",
  "MEDECINS",
  "INVENTORY",
  "INFLUENCERS",
  "STOCK_INITIAL",
  "PRESCRIPTIONS",
  "VISITES_MEDICALES",
]);

export const importStatusEnum = pgEnum("import_status", [
  "PENDING",
  "DONE",
  "FAILED",
]);

export const taskStatusEnum = pgEnum("task_status", [
  "TODO",
  "IN_PROGRESS",
  "BLOCKED",
  "DONE",
  "CANCELLED",
  /** Proposée par le copilote IA : n'entre ni dans les compteurs ni dans les retards tant qu'elle n'est pas acceptée. */
  "PROPOSED",
]);

export const taskPriorityEnum = pgEnum("task_priority", [
  "LOW",
  "MEDIUM",
  "HIGH",
  "CRITICAL",
]);

export const taskSourceEnum = pgEnum("task_source", [
  "MANUAL",
  "ACTION_CENTER",
  "REGLEMENTAIRE",
  "STOCK",
  "MARKETING",
  "TERRAIN",
  "COMMERCIAL",
  "MEDICAL",
  /** Copilote IA (outil `propose_task`). */
  "AI",
]);

export const regulatoryStatusEnum = pgEnum("regulatory_status", [
  "A_DEPOSER",
  "EN_COURS",
  "VALIDE",
  "RENOUVELLEMENT",
  "EXPIRE",
]);

export const budgetCategoryEnum = pgEnum("budget_category", [
  "META",
  "TIKTOK",
  "GOOGLE",
  "DIGITAL",
  "INFLUENCE",
  "UGC",
  "CREATION",
  "SHOOTING",
  "EVENEMENT",
  "SPONSORING",
  "TRADE",
  "PLV",
  "ANIMATION",
  "GOODIES",
  "ECHANTILLONS",
  "PRESCRIPTEURS",
  "CONGRES",
  "AGENCE",
  "AUTRES",
]);

export const expenseStatusEnum = pgEnum("expense_status", [
  "PLANNED",
  "COMMITTED",
  "SPENT",
]);

export const animationStatusEnum = pgEnum("animation_status", [
  "PLANNED",
  "DONE",
  "CANCELLED",
]);

export const campaignChannelEnum = pgEnum("campaign_channel", [
  "META",
  "TIKTOK",
  "GOOGLE",
  "INFLUENCE",
  "TRADE",
  "EVENEMENT",
  "AUTRE",
]);

export const campaignStatusEnum = pgEnum("campaign_status", ["DRAFT", "PLANNED", "ACTIVE", "PAUSED", "DONE", "ANALYZED"]);

export const doctorStatusEnum = pgEnum("doctor_status", ["NOUVEAU", "ACTIF", "A_REACTIVER", "INACTIF"]);

export const doctorPotentialEnum = pgEnum("doctor_potential", ["A", "B", "C"]);

export const medicalVisitStatusEnum = pgEnum("medical_visit_status", [
  "PLANIFIEE",
  "EN_COURS",
  "REALISEE",
  "ANNULEE",
  "REPORTEE",
  "NON_EFFECTUEE",
]);

export const doctorInterestEnum = pgEnum("doctor_interest", ["FAIBLE", "MOYEN", "FORT"]);

export const sampleMovementTypeEnum = pgEnum("sample_movement_type", [
  "ENTREE",
  "SORTIE_VISITE",
  "TRANSFERT",
  "AJUSTEMENT",
]);

/* ------------------------------------------------------------------ */
/* Collaborateurs                                                      */
/* ------------------------------------------------------------------ */

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  role: userRoleEnum("role").notNull().default("TRADE"),
  /** Ville de rattachement (animatrices : sert au rapprochement avec les objectifs par ville). */
  city: text("city"),
  phone: text("phone"),
  jobTitle: text("job_title"),
  /** Responsable hiérarchique — rend le périmètre « équipe » calculable pour tous les modules. */
  managerId: uuid("manager_id").references((): AnyPgColumn => users.id, { onDelete: "set null" }),
  /** `false` = compte suspendu : ses données et sa configuration de droits restent intactes. */
  active: boolean("active").notNull().default(true),
  lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/* ------------------------------------------------------------------ */
/* Rôles, permissions, périmètres                                      */
/* ------------------------------------------------------------------ */

/**
 * Rôles administrables depuis Paramètres. Les 7 rôles système (`isSystem`)
 * reprennent les valeurs de `user_role` : renommables, jamais supprimables.
 * `priority` départage la page d'accueil quand une personne cumule des rôles.
 */
export const roles = pgTable("roles", {
  id: uuid("id").primaryKey().defaultRandom(),
  key: varchar("key", { length: 50 }).notNull().unique(),
  name: text("name").notNull(),
  description: text("description"),
  homePath: text("home_path").notNull().default("/"),
  priority: integer("priority").notNull().default(0),
  isSystem: boolean("is_system").notNull().default(false),
  active: boolean("active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const rolePermissions = pgTable(
  "role_permissions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    roleId: uuid("role_id")
      .notNull()
      .references(() => roles.id, { onDelete: "cascade" }),
    module: varchar("module", { length: 50 }).notNull(),
    canView: boolean("can_view").notNull().default(false),
    canCreate: boolean("can_create").notNull().default(false),
    canEdit: boolean("can_edit").notNull().default(false),
    canDelete: boolean("can_delete").notNull().default(false),
    canExport: boolean("can_export").notNull().default(false),
    canAdmin: boolean("can_admin").notNull().default(false),
  },
  (t) => [
    uniqueIndex("role_permissions_role_module_uq").on(t.roleId, t.module),
    index("role_permissions_role_idx").on(t.roleId),
  ],
);

/** Une personne peut cumuler plusieurs rôles : ses droits sont l'union des leurs. */
export const userRoles = pgTable(
  "user_roles",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    roleId: uuid("role_id")
      .notNull()
      .references(() => roles.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.roleId] }), index("user_roles_role_idx").on(t.roleId)],
);

/**
 * Périmètre de données. `module` à NULL = périmètre global de la personne ;
 * une valeur = exception pour ce module précis. Tableaux vides = aucune restriction.
 */
export const userScopes = pgTable(
  "user_scopes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    module: varchar("module", { length: 50 }),
    dataScope: dataScopeEnum("data_scope").notNull().default("ALL"),
    brandIds: uuid("brand_ids").array().notNull().default(sql`'{}'::uuid[]`),
    cities: text("cities").array().notNull().default(sql`'{}'::text[]`),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("user_scopes_user_module_uq").on(
      t.userId,
      sql`coalesce(${t.module}, '*')`,
    ),
    index("user_scopes_user_idx").on(t.userId),
  ],
);

/* ------------------------------------------------------------------ */
/* Permissions modulaires par utilisateur (remplace rôles → user_roles) */
/* ------------------------------------------------------------------ */

/**
 * Portée des données d'une personne : ses propres données, ses marques et
 * clients assignés, ou tout. Enum distinct de `data_scope` (legacy, avec TEAM)
 * pour que la migration n'ait pas à étendre un type en cours d'utilisation.
 */
export const userDataScopeEnum = pgEnum("user_data_scope", ["OWN", "ASSIGNED", "ALL"]);

/**
 * Matrice de droits d'un utilisateur : une ligne par module, quatre cases.
 * C'est la SEULE source de vérité des droits ; les modèles de rôle ne servent
 * qu'à pré-remplir cette table. Créer / Modifier / Valider impliquent Voir
 * (contrainte SQL dans la migration, dépendance aussi gérée par l'interface).
 */
export const userPermissions = pgTable(
  "user_permissions",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    module: varchar("module", { length: 50 }).notNull(),
    canView: boolean("can_view").notNull().default(false),
    canCreate: boolean("can_create").notNull().default(false),
    canEdit: boolean("can_edit").notNull().default(false),
    canValidate: boolean("can_validate").notNull().default(false),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.module] })],
);

/** Portée globale de la personne (une seule valeur, tous modules confondus). */
export const userScope = pgTable("user_scope", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  scope: userDataScopeEnum("scope").notNull().default("ALL"),
  /** Toutes les marques, y compris celles créées plus tard (remplace la liste `user_brand_assignments`). */
  allBrands: boolean("all_brands").notNull().default(false),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Marques rattachées à la personne — utilisées par la portée « assignés ». */
export const userBrandAssignments = pgTable(
  "user_brand_assignments",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    brandId: uuid("brand_id")
      .notNull()
      .references(() => brands.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.userId, t.brandId] }), index("user_brand_assignments_brand_idx").on(t.brandId)],
);

/**
 * Villes rattachées à la personne : tous les clients de la ville entrent dans sa portée,
 * y compris ceux importés plus tard. Rapprochement par `cityKey()` (accents et alias ignorés).
 */
export const userCityAssignments = pgTable(
  "user_city_assignments",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    city: text("city").notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.city] })],
);

/** Clients rattachés à la personne — utilisés par la portée « assignés ». */
export const userClientAssignments = pgTable(
  "user_client_assignments",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    clientId: uuid("client_id")
      .notNull()
      .references(() => clients.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.userId, t.clientId] }), index("user_client_assignments_client_idx").on(t.clientId)],
);

/**
 * Interrupteurs transverses : contrôlent une information quel que soit le
 * module qui l'affiche. Un commercial peut voir tout le module Ventes sans
 * jamais voir une marge.
 */
export const userFlags = pgTable("user_flags", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  /** Prix d'achat, marges, prix COMANET. */
  seeMargins: boolean("see_margins").notNull().default(false),
  /** Totaux d'enveloppes toutes marques. */
  seeGlobalBudgets: boolean("see_global_budgets").notNull().default(false),
  /** Cachets d'influenceuses, rémunération des animatrices. */
  seeInternalCosts: boolean("see_internal_costs").notNull().default(false),
  /** Engager / valider une dépense. */
  approveSpend: boolean("approve_spend").notNull().default(false),
  /** Tout export xlsx / csv / impression. */
  exportData: boolean("export_data").notNull().default(false),
  /** Journal d'activité et journal des droits. */
  readActivityLog: boolean("read_activity_log").notNull().default(false),
  /** Lever un blocage commercial : remise hors plafond, client bloqué, encours dépassé, vente à perte. */
  overrideCommercial: boolean("override_commercial").notNull().default(false),
  /** Factures fournisseurs (FF) : confidentielles, en plus du module Achats qui ouvre commandes, réceptions et retours. */
  seeSupplierInvoices: boolean("see_supplier_invoices").notNull().default(false),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Modèles de rôle : simples raccourcis de pré-remplissage, éditables par
 * l'administrateur. Appliquer un modèle cumule (OR) ses cases avec la matrice
 * courante ; aucun lien n'est conservé ensuite avec l'utilisateur.
 */
/**
 * Une session par appareil (migration 0055) : le jeton porte son identifiant, ce qui permet de révoquer un téléphone
 * à distance sans toucher au compte. Seul `src/lib/sessions.ts` écrit ici.
 */
export const userSessions = pgTable(
  "user_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    deviceLabel: text("device_label"),
    userAgent: text("user_agent"),
    /** Minutes d'inactivité tolérées, figées à la connexion (`settings.mobile`). NULL = pas de limite. */
    idleMinutes: integer("idle_minutes"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedById: uuid("revoked_by_id").references(() => users.id, { onDelete: "set null" }),
    /** DECONNEXION, ADMIN ou INACTIVITE. */
    revokedReason: text("revoked_reason"),
  },
  (t) => [index("user_sessions_user_idx").on(t.userId, t.revokedAt)],
);

/** Un abonnement Web Push par navigateur. Seul `src/lib/mobile/push.ts` écrit ici. Disparaît avec sa session (révocation à distance). */
export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    sessionId: uuid("session_id").references(() => userSessions.id, { onDelete: "cascade" }),
    endpoint: text("endpoint").notNull(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    deviceLabel: text("device_label"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    lastSuccessAt: timestamp("last_success_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("push_subscriptions_endpoint_uq").on(t.endpoint), index("push_subscriptions_user_idx").on(t.userId)],
);

/**
 * Contrôle Internet d'une position (migration 0058) : résultat de la recherche Google Maps (nom + ville) d'un
 * cabinet médical ou d'un point de vente. Une ligne par fiche, remplacée à chaque nouvelle recherche ; seul
 * `src/lib/places/web-check.ts` écrit ici. Le verdict (concorde / écart) n'est pas stocké : il se calcule à la
 * lecture contre la position actuelle de la fiche (`compareWithWeb()`), qui peut changer.
 */
export const placeWebChecks = pgTable(
  "place_web_checks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    entityType: text("entity_type").notNull().$type<"doctor" | "client">(),
    entityId: uuid("entity_id").notNull(),
    provider: text("provider").notNull().default("GOOGLE"),
    query: text("query").notNull(),
    /** TROUVE : un lieu nettement reconnu ; AMBIGU : des lieux, aucun sûr ; INTROUVABLE : rien ; ERREUR : appel refusé. */
    status: text("status").notNull().$type<"TROUVE" | "AMBIGU" | "INTROUVABLE" | "ERREUR">(),
    placeId: text("place_id"),
    placeName: text("place_name"),
    placeAddress: text("place_address"),
    lat: numeric("lat", { precision: 9, scale: 6 }),
    lng: numeric("lng", { precision: 9, scale: 6 }),
    /** Ressemblance du nom trouvé avec celui de la fiche (0-1). */
    nameScore: numeric("name_score", { precision: 4, scale: 3 }),
    /** Les meilleurs lieux renvoyés (nom, adresse, position, score), pour trancher à la main un cas ambigu. */
    candidates: jsonb("candidates"),
    error: text("error"),
    checkedAt: timestamp("checked_at", { withTimezone: true }).notNull().defaultNow(),
    checkedBy: uuid("checked_by").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [uniqueIndex("place_web_checks_entity_uq").on(t.entityType, t.entityId), index("place_web_checks_status_idx").on(t.status)],
);

export const roleTemplates = pgTable("role_templates", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  description: text("description"),
  /** Page d'accueil proposée à l'application du modèle. */
  homePath: text("home_path").notNull().default("/"),
  scope: userDataScopeEnum("scope").notNull().default("ALL"),
  flags: jsonb("flags").$type<Record<string, boolean>>().notNull().default({}),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const roleTemplatePermissions = pgTable(
  "role_template_permissions",
  {
    templateId: uuid("template_id")
      .notNull()
      .references(() => roleTemplates.id, { onDelete: "cascade" }),
    module: varchar("module", { length: 50 }).notNull(),
    canView: boolean("can_view").notNull().default(false),
    canCreate: boolean("can_create").notNull().default(false),
    canEdit: boolean("can_edit").notNull().default(false),
    canValidate: boolean("can_validate").notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.templateId, t.module] })],
);

/**
 * Journal des modifications de droits : qui a changé quoi, pour qui, quand.
 * Noms dénormalisés pour rester lisible après suppression d'un compte.
 */
export const permissionAuditLogs = pgTable(
  "permission_audit_logs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
    actorName: text("actor_name").notNull(),
    targetUserId: uuid("target_user_id").references(() => users.id, { onDelete: "set null" }),
    targetUserName: text("target_user_name").notNull(),
    /**
     * Étiquettes concaténées par « + » : PERMISSIONS, SCOPE, ASSIGNMENTS, FLAGS, SUSPEND, REACTIVATE,
     * TEMPLATE_APPLIED, DUPLICATED, CREATED, TEMPLATE_EDITED, TEMPLATE_DELETED. Sans limite de
     * longueur : une modification complète en cumule cinq.
     */
    change: text("change").notNull(),
    before: jsonb("before"),
    after: jsonb("after"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("permission_audit_logs_created_idx").on(t.createdAt.desc()),
    index("permission_audit_logs_target_idx").on(t.targetUserId),
  ],
);

/**
 * Journal d'activité. `actorName` est dénormalisé pour que le journal reste
 * lisible après la suppression d'un utilisateur.
 */
export const auditLogs = pgTable(
  "audit_logs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
    actorName: text("actor_name").notNull(),
    action: varchar("action", { length: 50 }).notNull(),
    module: varchar("module", { length: 50 }),
    entity: varchar("entity", { length: 50 }).notNull(),
    entityId: uuid("entity_id"),
    entityLabel: text("entity_label"),
    oldValue: jsonb("old_value"),
    newValue: jsonb("new_value"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("audit_logs_created_idx").on(t.createdAt.desc()),
    index("audit_logs_actor_idx").on(t.actorId),
    index("audit_logs_entity_idx").on(t.entity, t.entityId),
    index("audit_logs_action_idx").on(t.action),
  ],
);

/* ------------------------------------------------------------------ */
/* Marques & produits                                                  */
/* ------------------------------------------------------------------ */

export const brands = pgTable("brands", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  color: text("color").notNull().default("#0f766e"),
  aliases: jsonb("aliases").$type<string[]>().notNull().default([]), // ex: CYGNE, CYGNE LAB pour CygneLab
  active: boolean("active").notNull().default(true),
  positioning: text("positioning"),
  target: text("target"),
  objectives: text("objectives"),
  /**
   * Marque fusionnée dans une autre (doublon de référentiel, ex. un compte publicitaire nommé
   * autrement). La fiche est conservée désactivée ; toute la couche analytique lit ses lignes
   * sous la marque cible. Rien n'est supprimé.
   */
  mergedIntoId: uuid("merged_into_id").references((): AnyPgColumn => brands.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const products = pgTable(
  "products",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    brandId: uuid("brand_id").references(() => brands.id, { onDelete: "set null" }),
    sku: text("sku"), // code article Sage (facultatif : absent sur certaines sources)
    nameKey: text("name_key").notNull().unique(), // désignation canonique normalisée
    name: text("name").notNull(), // désignation canonique (affichage)
    shortName: text("short_name"), // nom court (ex: fiche stock)
    /** Import qui a créé la fiche automatiquement (NULL : saisie manuelle). Sert à l'annulation. */
    importId: uuid("import_id").references(() => imports.id, { onDelete: "set null" }),
    category: text("category"),
    priceRetail: numeric("price_retail", { precision: 12, scale: 2 }), // PVC
    priceWholesale: numeric("price_wholesale", { precision: 12, scale: 2 }), // prix COMANET → client
    costPrice: numeric("cost_price", { precision: 12, scale: 2 }), // prix d'achat
    /** Conditions fournisseur (migration 0040) : prix Exwork HT en euros, tel que facturé par la marque. */
    exwPriceEur: numeric("exw_price_eur", { precision: 12, scale: 4 }),
    /** Remise client moyenne accordée sur le prix public, en % (ex. 25). Repère de marge, jamais appliqué automatiquement. */
    avgClientDiscountPct: numeric("avg_client_discount_pct", { precision: 5, scale: 2 }),
    /** Taux de gratuités fournisseur (FOC, free of charge), en % (ex. 10). */
    focRatePct: numeric("foc_rate_pct", { precision: 5, scale: 2 }),
    leadTimeDays: integer("lead_time_days").notNull().default(60),
    moq: integer("moq"),
    safetyStockDays: integer("safety_stock_days").notNull().default(30),
    active: boolean("active").notNull().default(true),
    needsReview: boolean("needs_review").notNull().default(false), // créé automatiquement par import
    benefits: text("benefits"),
    claims: text("claims"),
    actives: text("actives"),
    target: text("target"),
    marketingAngle: text("marketing_angle"),
    imageUrl: text("image_url"),
    /*
     * Gestion commerciale (migration 0025). Le matériel marketing (PLV, goodies) n'est PAS un
     * article : il reste dans `inventory_items` (module Activations).
     */
    /** Référence article du Sage de COMANET (ex. « CYG01 ») — distincte de `sku`, qui vient des fichiers distributeurs. */
    code: text("code"),
    ean: text("ean"),
    /** PRODUIT (stocké) | SERVICE (jamais en stock). */
    kind: text("kind").notNull().default("PRODUIT"),
    /** Taux de TVA de l'article ; vide = taux par défaut de `settings.gestion`. */
    taxRateKey: text("tax_rate_key").references((): AnyPgColumn => taxRates.key, { onUpdate: "cascade" }),
    unit: text("unit").notNull().default("unité"),
    /** Colisage (unités par carton). */
    packSize: integer("pack_size"),
    /** Suivi des lots et dates de péremption. */
    trackLots: boolean("track_lots").notNull().default(false),
    lastPurchasePrice: numeric("last_purchase_price", { precision: 12, scale: 2 }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("products_brand_idx").on(t.brandId), uniqueIndex("products_sku_uq").on(t.sku).where(sql`sku is not null`),
    uniqueIndex("products_code_uq").on(t.code).where(sql`code is not null`),
    uniqueIndex("products_ean_uq").on(t.ean).where(sql`ean is not null`),
  ],
);

/** Variantes de désignation (ventes, stock, objectifs…) rattachées à un produit canonique. */
export const productAliases = pgTable(
  "product_aliases",
  {
    alias: text("alias").primaryKey(), // désignation normalisée
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    source: text("source").notNull().default("IMPORT"),
    importId: uuid("import_id").references(() => imports.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("product_aliases_product_idx").on(t.productId)],
);

/* ------------------------------------------------------------------ */
/* Clients (= points de vente)                                         */
/* ------------------------------------------------------------------ */

/** Groupe (enseigne) : rassemble plusieurs raisons sociales distinctes sous une même entité commerciale. */
/**
 * Natures de sortie marketing (migrations 0052, 0065) : ANIMATION, MEDICAL, DIGITAL (influence + UGC), COMMERCIAL,
 * ANIMATION_GROSSISTE, CASSE (échange de produits cassés)…
 * Référentiel modifiable dans Paramètres → Gestion. Porté par un client interne (`clients.output_nature_key`) et
 * par chaque charge d'échantillon née d'un BL (`marketing_expenses.output_nature`).
 */
export const marketingOutputNatures = pgTable("marketing_output_natures", {
  key: text("key").primaryKey(),
  label: text("label").notNull(),
  sort: integer("sort").notNull().default(0),
  active: boolean("active").notNull().default(true),
});

export const clientGroups = pgTable("client_groups", {
  id: uuid("id").primaryKey().defaultRandom(),
  nameKey: text("name_key").notNull().unique(),
  name: text("name").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const clients = pgTable(
  "clients",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    code: text("code"), // code client Sage (facultatif)
    nameKey: text("name_key").notNull().unique(), // nom fonctionnel normalisé
    name: text("name").notNull(), // client fonctionnel (affichage)
    /** Import qui a créé la fiche automatiquement (NULL : saisie manuelle). Sert à l'annulation. */
    importId: uuid("import_id").references(() => imports.id, { onDelete: "set null" }),
    type: clientTypeEnum("type").notNull().default("AUTRE"),
    city: text("city"),
    /** Secteur commercial (maille d'analyse des ventes) — déduit de la ville, corrigeable à la main. Voir `src/lib/sectors.ts`. */
    sector: text("sector"),
    channel: text("channel"), // ex: pharmacie / parapharmacie / grossiste / e-commerce
    salesRep: text("sales_rep"), // commercial
    phone: text("phone"),
    /** Archivage : un client archivé disparaît des listes et des sélecteurs, son historique reste. */
    active: boolean("active").notNull().default(true),
    needsReview: boolean("needs_review").notNull().default(false),
    /*
     * Gestion commerciale (migration 0025). Le client reste le point de vente fonctionnel ; ces
     * colonnes portent son identité légale et ses conditions. Chaque pièce validée en garde une
     * copie figée : modifier la fiche ne change jamais une facture émise.
     */
    /** Code client du Sage de COMANET (ex. « 056 ») — distinct de `code`, qui vient des fichiers distributeurs. */
    accountCode: text("account_code"),
    /** Raison sociale imprimée sur les pièces ; `name` reste le nom du point de vente (clé des imports). */
    legalName: text("legal_name"),
    /** Groupe (enseigne) du client : plusieurs raisons sociales peuvent partager le même groupe. */
    groupId: uuid("group_id").references((): AnyPgColumn => clientGroups.id, { onDelete: "set null" }),
    ice: text("ice"),
    ifNumber: text("if_number"),
    rc: text("rc"),
    patente: text("patente"),
    billingAddress: text("billing_address"),
    postalCode: text("postal_code"),
    email: text("email"),
    contactName: text("contact_name"),
    /** Commercial COMANET attitré (compte utilisateur) ; `salesRep` reste le libellé venu des imports. */
    accountManagerId: uuid("account_manager_id").references((): AnyPgColumn => users.id, { onDelete: "set null" }),
    defaultDiscountPct: numeric("default_discount_pct", { precision: 5, scale: 2 }),
    paymentModeKey: text("payment_mode_key").references((): AnyPgColumn => paymentModes.key, { onUpdate: "cascade" }),
    paymentDays: integer("payment_days"),
    creditLimit: numeric("credit_limit", { precision: 14, scale: 2 }),
    blocked: boolean("blocked").notNull().default(false),
    blockedReason: text("blocked_reason"),
    /*
     * CRM commercial (migration 0045). Fréquence de visite attendue par mois (NULL = non définie : hors
     * barre de progression ; 0 = ne pas visiter). Position du point de vente : proposée au premier
     * « Démarrer » d'une visite, validée par la direction ou le manager (`src/lib/crm/visits.ts`).
     */
    visitFrequencyMonthly: integer("visit_frequency_monthly"),
    gpsLat: numeric("gps_lat", { precision: 9, scale: 6 }),
    gpsLng: numeric("gps_lng", { precision: 9, scale: 6 }),
    gpsSource: text("gps_source").$type<"PREMIERE_VISITE" | "MANUELLE" | "INTERNET">(),
    gpsStatus: text("gps_status").$type<"A_CONFIRMER" | "VALIDEE">(),
    gpsValidatedAt: timestamp("gps_validated_at", { withTimezone: true }),
    gpsValidatedBy: uuid("gps_validated_by").references((): AnyPgColumn => users.id, { onDelete: "set null" }),
    /*
     * Client interne « sorties marketing » (migration 0052) : un BL sur ce client ne produit jamais de CA ; ses lignes
     * produit deviennent des charges d'échantillons de la nature ci-dessous (`src/lib/gestion/marketing-outputs.ts`).
     * Exclu des ventes, segments et classements (`nonCommercialClientIds()`).
     */
    isInternal: boolean("is_internal").notNull().default(false),
    outputNatureKey: text("output_nature_key").references((): AnyPgColumn => marketingOutputNatures.key, { onUpdate: "cascade" }),
    updatedAt: timestamp("updated_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("clients_city_idx").on(t.city), index("clients_sector_idx").on(t.sector), index("clients_rep_idx").on(t.salesRep), index("clients_code_idx").on(t.code),
    uniqueIndex("clients_account_code_uq").on(t.accountCode).where(sql`account_code is not null`),
    index("clients_ice_idx").on(t.ice),
    index("clients_account_manager_idx").on(t.accountManagerId),
    index("clients_group_idx").on(t.groupId),
    // Une nature de sortie n'existe que sur un client interne (migration 0065) : échantillon ≠ vente.
    check("clients_output_nature_internal_ck", sql`${t.outputNatureKey} is null or ${t.isInternal}`),
  ],
);

/** Raisons sociales / libellés bruts rattachés à un client fonctionnel. */
export const clientAliases = pgTable(
  "client_aliases",
  {
    alias: text("alias").primaryKey(), // raison sociale normalisée
    clientId: uuid("client_id")
      .notNull()
      .references(() => clients.id, { onDelete: "cascade" }),
    source: text("source").notNull().default("IMPORT"),
    importId: uuid("import_id").references(() => imports.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("client_aliases_client_idx").on(t.clientId)],
);

/* ------------------------------------------------------------------ */
/* Imports Sage                                                        */
/* ------------------------------------------------------------------ */

export const imports = pgTable(
  "imports",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    type: importTypeEnum("type").notNull(),
    fileName: text("file_name").notNull(),
    mapping: jsonb("mapping").$type<Record<string, string>>().notNull(),
    totalRows: integer("total_rows").notNull().default(0),
    insertedRows: integer("inserted_rows").notNull().default(0),
    updatedRows: integer("updated_rows").notNull().default(0),
    duplicateRows: integer("duplicate_rows").notNull().default(0),
    errorRows: integer("error_rows").notNull().default(0),
    errors: jsonb("errors").$type<{ row: number; message: string }[]>().notNull().default([]),
    warnings: jsonb("warnings").$type<string[]>().notNull().default([]),
    status: importStatusEnum("status").notNull().default("PENDING"),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("imports_user_idx").on(t.userId)],
);

/** Fichiers téléversés en attente de mapping (stockés en base pour fonctionner sans disque persistant). */
export const importFiles = pgTable(
  "import_files",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    data: customType<{ data: Buffer; driverData: Buffer }>({ dataType() { return "bytea"; } })("data").notNull(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("import_files_user_idx").on(t.userId)],
);

/* ------------------------------------------------------------------ */
/* Ventes (sell-in Sage)                                               */
/* ------------------------------------------------------------------ */

export const sales = pgTable(
  "sales",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    date: date("date").notNull(),
    clientId: uuid("client_id")
      .notNull()
      .references(() => clients.id, { onDelete: "cascade" }),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    quantity: numeric("quantity", { precision: 12, scale: 2 }).notNull(),
    amount: numeric("amount", { precision: 14, scale: 2 }).notNull(), // HT, MAD
    invoiceRef: text("invoice_ref"),
    lvcRef: text("lvc_ref"), // n° de bon de livraison
    site: text("site"), // canal / site de facturation (COS, CAS, COMANET, PHARMAFIRST…)
    salesRep: text("sales_rep"),
    unitPrice: numeric("unit_price", { precision: 12, scale: 4 }),
    rawClient: text("raw_client"), // raison sociale d'origine
    rawProduct: text("raw_product"), // désignation d'origine
    lineHash: text("line_hash").notNull(), // détection des doublons
    importId: uuid("import_id").references(() => imports.id, { onDelete: "set null" }),
    /**
     * SAGE : ligne importée (Sage, fichiers distributeurs). COMANET_OS : ligne projetée d'une pièce
     * validée par la gestion commerciale — seul `src/lib/gestion/projection.ts` les écrit.
     */
    source: text("source").notNull().default("SAGE"),
    documentLineId: uuid("document_line_id").references((): AnyPgColumn => salesDocumentLines.id, { onDelete: "restrict" }),
    /** Unités gratuites (UG) de la ligne : sorties du stock, à 0 MAD. */
    freeQuantity: numeric("free_quantity", { precision: 12, scale: 3 }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("sales_line_hash_uq").on(t.lineHash),
    uniqueIndex("sales_document_line_uq").on(t.documentLineId).where(sql`document_line_id is not null`),
    index("sales_source_idx").on(t.source),
    index("sales_date_idx").on(t.date),
    index("sales_client_idx").on(t.clientId),
    index("sales_product_idx").on(t.productId),
    index("sales_site_idx").on(t.site),
    index("sales_import_idx").on(t.importId),
  ],
);

/* ------------------------------------------------------------------ */
/* Stock                                                               */
/* ------------------------------------------------------------------ */

export const stockSnapshots = pgTable(
  "stock_snapshots",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    quantity: numeric("quantity", { precision: 12, scale: 2 }).notNull(),
    onOrder: numeric("on_order", { precision: 12, scale: 2 }).notNull().default("0"), // commande fournisseur en cours
    date: date("date").notNull(),
    source: text("source").notNull().default("IMPORT"),
    /** Dépôt photographié (dépôt externe d'un distributeur) ; vide = photo globale d'avant la bascule. */
    warehouseKey: text("warehouse_key").references((): AnyPgColumn => warehouses.key, { onUpdate: "cascade" }),
    importId: uuid("import_id").references(() => imports.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("stock_product_date_idx").on(t.productId, t.date), index("stock_snapshots_import_idx").on(t.importId)],
);

/* ------------------------------------------------------------------ */
/* Gestion commerciale — référentiels, journal de stock, numérotation  */
/* ------------------------------------------------------------------ */

/** Taux de TVA (modifiables dans /parametres/gestion). Une pièce copie le taux sur chaque ligne. */
export const taxRates = pgTable("tax_rates", {
  key: text("key").primaryKey(),
  label: text("label").notNull(),
  rate: numeric("rate", { precision: 5, scale: 2 }).notNull(),
  sort: integer("sort").notNull().default(0),
  active: boolean("active").notNull().default(true),
});

export const paymentModes = pgTable("payment_modes", {
  key: text("key").primaryKey(),
  label: text("label").notNull(),
  /** Effet / LCN : le règlement porte sa propre échéance. */
  requiresDueDate: boolean("requires_due_date").notNull().default(false),
  /** Virement, espèces : encaissé dès la réception ; sinon le règlement passe par le portefeuille. */
  collectedOnReceipt: boolean("collected_on_receipt").notNull().default(false),
  sort: integer("sort").notNull().default(0),
  active: boolean("active").notNull().default(true),
});

/**
 * Dépôts. INTERNE : stock suivi mouvement par mouvement dans `stock_movements`.
 * EXTERNE : stock confié à un distributeur (Cospharma, Pharmafirst), connu seulement par les
 * photos importées dans `stock_snapshots` — aucun mouvement n'y est écrit.
 */
export const warehouses = pgTable("warehouses", {
  key: text("key").primaryKey(),
  label: text("label").notNull(),
  kind: text("kind").notNull().default("INTERNE"),
  /** Faux pour le dépôt « non vendable » : son stock n'est pas disponible à la vente. */
  sellable: boolean("sellable").notNull().default(true),
  notes: text("notes"),
  sort: integer("sort").notNull().default(0),
  active: boolean("active").notNull().default(true),
});

export const clientDeliveryAddresses = pgTable(
  "client_delivery_addresses",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    clientId: uuid("client_id").notNull().references(() => clients.id, { onDelete: "cascade" }),
    label: text("label").notNull(),
    address: text("address").notNull(),
    city: text("city"),
    isDefault: boolean("is_default").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("client_delivery_addresses_client_idx").on(t.clientId)],
);

/**
 * Raisons sociales supplémentaires d'un client (migration 0034). Le point de vente reste UN client :
 * ventes, animations, stock et encours lui sont rattachés ; seules les pièces choisissent l'entité
 * facturée. L'identité portée par la fiche (`clients.legal_name`, `ice`…) reste l'entité principale ;
 * une pièce sans `legal_entity_id` la facture. On archive une entité, on ne la supprime pas si une
 * pièce la cite. Écritures : `src/lib/gestion/clients.ts` seulement.
 */
export const clientLegalEntities = pgTable(
  "client_legal_entities",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    clientId: uuid("client_id").notNull().references(() => clients.id, { onDelete: "cascade" }),
    legalName: text("legal_name").notNull(),
    accountCode: text("account_code"),
    ice: text("ice"),
    ifNumber: text("if_number"),
    rc: text("rc"),
    patente: text("patente"),
    billingAddress: text("billing_address"),
    postalCode: text("postal_code"),
    city: text("city"),
    active: boolean("active").notNull().default(true),
    updatedAt: timestamp("updated_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("client_legal_entities_client_idx").on(t.clientId)],
);

/** Remise d'un client sur une marque : remplace sa remise par défaut pour les articles de cette marque. */
export const clientBrandDiscounts = pgTable(
  "client_brand_discounts",
  {
    clientId: uuid("client_id").notNull().references(() => clients.id, { onDelete: "cascade" }),
    brandId: uuid("brand_id").notNull().references(() => brands.id, { onDelete: "cascade" }),
    discountPct: numeric("discount_pct", { precision: 5, scale: 2 }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.clientId, t.brandId] })],
);

/**
 * Fournisseurs. MARCHANDISES : laboratoires et marques, leurs réceptions entrent dans le journal
 * de stock. HORS_STOCK : PLV, goodies, impression, transport, services — leurs achats alimentent
 * l'inventaire marketing (`inventory_items`) ou restent de simples dépenses.
 */
export const suppliers = pgTable(
  "suppliers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    code: text("code"),
    legalName: text("legal_name").notNull(),
    nameKey: text("name_key").notNull(),
    nature: text("nature").notNull().default("MARCHANDISES"),
    ice: text("ice"),
    ifNumber: text("if_number"),
    rc: text("rc"),
    country: text("country").notNull().default("Maroc"),
    currency: text("currency").notNull().default("MAD"),
    address: text("address"),
    city: text("city"),
    contactName: text("contact_name"),
    email: text("email"),
    phone: text("phone"),
    paymentDays: integer("payment_days"),
    paymentModeKey: text("payment_mode_key").references(() => paymentModes.key, { onUpdate: "cascade" }),
    notes: text("notes"),
    active: boolean("active").notNull().default(true),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("suppliers_code_uq").on(t.code).where(sql`code is not null`), index("suppliers_name_key_idx").on(t.nameKey)],
);

export const supplierBrands = pgTable(
  "supplier_brands",
  {
    supplierId: uuid("supplier_id").notNull().references(() => suppliers.id, { onDelete: "cascade" }),
    brandId: uuid("brand_id").notNull().references(() => brands.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.supplierId, t.brandId] }), index("supplier_brands_brand_idx").on(t.brandId)],
);

export const stockLots = pgTable(
  "stock_lots",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    productId: uuid("product_id").notNull().references(() => products.id, { onDelete: "restrict" }),
    lotNumber: text("lot_number").notNull(),
    expiryDate: date("expiry_date"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("stock_lots_product_lot_uq").on(t.productId, t.lotNumber), index("stock_lots_expiry_idx").on(t.expiryDate)],
);

/**
 * Journal de stock : stock d'un article = somme de ses mouvements, jamais un champ écrasé.
 * Écriture seule (triggers de la migration 0025 : ni UPDATE, ni DELETE, ni TRUNCATE) ; une
 * erreur se corrige par un contre-mouvement (`reversalOf`). Seul `src/lib/gestion/ledger.ts`
 * y écrit. Chaque mouvement pointe vers ce qui l'a créé (`sourceType` + `sourceId`).
 */
/** Dernière alerte envoyée pour une référence en tension : pas plus d'une par semaine (`src/lib/mobile/reminders.ts`). */
export const stockAlertLog = pgTable("stock_alert_log", {
  productId: uuid("product_id").primaryKey().references(() => products.id, { onDelete: "cascade" }),
  lastAlertAt: timestamp("last_alert_at", { withTimezone: true }).notNull().defaultNow(),
});

export const stockMovements = pgTable(
  "stock_movements",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Ordre d'écriture : plusieurs mouvements d'une même transaction partagent leur horodatage. */
    seq: bigint("seq", { mode: "number" }).notNull().generatedAlwaysAsIdentity(),
    productId: uuid("product_id").notNull().references(() => products.id, { onDelete: "restrict" }),
    lotId: uuid("lot_id").references(() => stockLots.id, { onDelete: "restrict" }),
    warehouseKey: text("warehouse_key").notNull().default("PRINCIPAL").references(() => warehouses.key, { onDelete: "restrict" }),
    /** Transfert : dépôt d'en face (un envoi vers un dépôt externe n'a qu'une ligne, la sortie). */
    counterpartWarehouseKey: text("counterpart_warehouse_key").references(() => warehouses.key, { onDelete: "restrict" }),
    type: text("type").notNull(),
    /** Signée : positive = entrée, négative = sortie. */
    quantity: numeric("quantity", { precision: 12, scale: 3 }).notNull(),
    /** Coût unitaire du mouvement (achat, stock initial) ou CMUP du moment (sorties). */
    unitCost: numeric("unit_cost", { precision: 14, scale: 4 }),
    /** CMUP de l'article juste après ce mouvement (fait daté, jamais réécrit). */
    cmupAfter: numeric("cmup_after", { precision: 14, scale: 4 }),
    date: date("date").notNull(),
    /** IMPORT | MANUEL | pièce (BL, RECEPTION, AVOIR, RETOUR, INVENTAIRE) — voir `ledger-shared.ts`. */
    sourceType: text("source_type").notNull(),
    sourceId: uuid("source_id"),
    sourceLineId: uuid("source_line_id"),
    reversalOf: uuid("reversal_of").references((): AnyPgColumn => stockMovements.id, { onDelete: "restrict" }),
    comment: text("comment"),
    importId: uuid("import_id").references(() => imports.id, { onDelete: "restrict" }),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "restrict" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("stock_movements_product_date_idx").on(t.productId, t.date),
    index("stock_movements_product_seq_idx").on(t.productId, t.seq),
    index("stock_movements_lot_idx").on(t.lotId),
    index("stock_movements_source_idx").on(t.sourceType, t.sourceId),
    index("stock_movements_import_idx").on(t.importId),
    uniqueIndex("stock_movements_reversal_uq").on(t.reversalOf).where(sql`reversal_of is not null`),
    check("stock_movements_quantity_ck", sql`${t.quantity} <> 0`),
  ],
);

/** Série de numérotation d'un type de pièce : format réglable (ex. `FA{AAAA}{N:5}` → FA202600198). */
export const documentSeries = pgTable("document_series", {
  key: text("key").primaryKey(),
  label: text("label").notNull(),
  pattern: text("pattern").notNull(),
  sort: integer("sort").notNull().default(0),
  active: boolean("active").notNull().default(true),
});

/**
 * Compteur d'une série pour une année. Seul `src/lib/gestion/numbering.ts` y écrit : le numéro
 * est pris dans la transaction de validation de la pièce, donc sans trou. `issuedMax` = plus
 * haut numéro réellement attribué ; tant qu'il vaut 0, le « prochain numéro » reste réglable
 * (reprise de la séquence Sage à la bascule).
 */
export const documentSequences = pgTable(
  "document_sequences",
  {
    seriesKey: text("series_key").notNull().references(() => documentSeries.key, { onDelete: "restrict", onUpdate: "cascade" }),
    year: integer("year").notNull(),
    lastValue: integer("last_value").notNull().default(0),
    issuedMax: integer("issued_max").notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.seriesKey, t.year] })],
);

/**
 * Motifs d'avoir (modifiables). `returnWarehouseKey` : dépôt interne où rentre la marchandise rendue (retour en bon
 * état → entrepôt vendable, périmé ou abîmé → non vendable) ; NULL = aucun mouvement (financier, crédité sans retour).
 * `withReturn` suit toujours le dépôt (contrainte en base, migration 0053).
 */
export const creditReasons = pgTable("credit_reasons", {
  key: text("key").primaryKey(),
  label: text("label").notNull(),
  withReturn: boolean("with_return").notNull().default(false),
  returnWarehouseKey: text("return_warehouse_key").references(() => warehouses.key, { onUpdate: "cascade" }),
  sort: integer("sort").notNull().default(0),
  active: boolean("active").notNull().default(true),
});

/**
 * Pièces de vente : commande client, BL, facture, avoir. Brouillon modifiable ; une fois validée, la pièce est
 * numérotée, figée (triggers de la migration 0026) et son statut n'évolue que par
 * `src/lib/gestion/documents.ts`. `isSimulation` : pièce de test ou de période parallèle, série
 * SIM…, jamais projetée dans les ventes. Identité client et société copiées à la validation.
 */
export const salesDocuments = pgTable(
  "sales_documents",
  {
    /** App mobile : brouillon de commande saisi hors connexion ; le rejouer ne crée pas une seconde pièce. */
    clientEventId: text("client_event_id"),
    id: uuid("id").primaryKey().defaultRandom(),
    type: text("type").notNull(),
    status: text("status").notNull().default("BROUILLON"),
    number: text("number"),
    seriesKey: text("series_key").references(() => documentSeries.key, { onDelete: "restrict", onUpdate: "cascade" }),
    fiscalYear: integer("fiscal_year"),
    isSimulation: boolean("is_simulation").notNull().default(true),
    date: date("date").notNull(),
    clientId: uuid("client_id").notNull().references(() => clients.id, { onDelete: "restrict" }),
    /** Raison sociale facturée (NULL : identité principale de la fiche client). Copiée dans `client_snapshot` à la validation. */
    legalEntityId: uuid("legal_entity_id").references((): AnyPgColumn => clientLegalEntities.id, { onDelete: "restrict" }),
    clientSnapshot: jsonb("client_snapshot"),
    companySnapshot: jsonb("company_snapshot"),
    deliveryAddress: text("delivery_address"),
    site: text("site").notNull().default("COMANET"),
    salesRepId: uuid("sales_rep_id").references(() => users.id, { onDelete: "set null" }),
    salesRepName: text("sales_rep_name"),
    paymentModeKey: text("payment_mode_key").references(() => paymentModes.key, { onUpdate: "cascade" }),
    paymentDays: integer("payment_days"),
    dueDate: date("due_date"),
    globalDiscountPct: numeric("global_discount_pct", { precision: 5, scale: 2 }).notNull().default("0"),
    grossHt: numeric("gross_ht", { precision: 14, scale: 2 }).notNull().default("0"),
    netHt: numeric("net_ht", { precision: 14, scale: 2 }).notNull().default("0"),
    vatTotal: numeric("vat_total", { precision: 14, scale: 2 }).notNull().default("0"),
    ttc: numeric("ttc", { precision: 14, scale: 2 }).notNull().default("0"),
    vatBreakdown: jsonb("vat_breakdown").$type<{ rate: string; base: string; vat: string }[]>().notNull().default([]),
    amountInWords: text("amount_in_words"),
    reasonKey: text("reason_key").references(() => creditReasons.key, { onUpdate: "cascade" }),
    originDocumentId: uuid("origin_document_id").references((): AnyPgColumn => salesDocuments.id, { onDelete: "restrict" }),
    /** Activation que ce BL de sortie marketing alimente (facultatif, migration 0052). */
    activationId: uuid("activation_id").references((): AnyPgColumn => activations.id, { onDelete: "set null" }),
    notes: text("notes"),
    approvals: jsonb("approvals").$type<{ code: string; label: string; by: string; byId: string | null; at: string }[]>().notNull().default([]),
    approvalRequestedAt: timestamp("approval_requested_at", { withTimezone: true }),
    approvalRequestedById: uuid("approval_requested_by_id").references(() => users.id, { onDelete: "set null" }),
    source: text("source").notNull().default("COMANET_OS"),
    /** Facture reprise de Sage à la bascule (source SAGE_REPRISE) : déjà réglée avant la reprise. */
    reprisePaid: numeric("reprise_paid", { precision: 14, scale: 2 }).notNull().default("0"),
    pdfAssetId: uuid("pdf_asset_id"),
    contentHash: text("content_hash"),
    /* Facturation électronique DGI : prévue, pas encore implémentée. */
    einvoiceUid: text("einvoice_uid"),
    einvoiceStatus: text("einvoice_status"),
    einvoicePayload: jsonb("einvoice_payload"),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    validatedById: uuid("validated_by_id").references(() => users.id, { onDelete: "set null" }),
    validatedAt: timestamp("validated_at", { withTimezone: true }),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    cancelledById: uuid("cancelled_by_id"),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    cancelReason: text("cancel_reason"),
  },
  (t) => [
    uniqueIndex("sales_documents_number_uq").on(t.number).where(sql`number is not null`),
    index("sales_documents_client_idx").on(t.clientId, t.date),
    index("sales_documents_type_status_idx").on(t.type, t.status, t.date),
    index("sales_documents_origin_idx").on(t.originDocumentId),
  ],
);

export const salesDocumentLines = pgTable(
  "sales_document_lines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    documentId: uuid("document_id").notNull().references(() => salesDocuments.id, { onDelete: "cascade" }),
    position: integer("position").notNull().default(0),
    productId: uuid("product_id").references(() => products.id, { onDelete: "restrict" }),
    /** Article de matériel marketing (PLV, goodie, print…) : une ligne porte un produit OU un article, jamais les deux (contrainte en base). */
    inventoryItemId: uuid("inventory_item_id").references((): AnyPgColumn => inventoryItems.id, { onDelete: "restrict" }),
    /** Coût unitaire figé à la validation (sorties marketing et matériel) ; NULL = non figé ou inconnu. */
    unitCost: numeric("unit_cost", { precision: 12, scale: 2 }),
    lotId: uuid("lot_id").references(() => stockLots.id, { onDelete: "restrict" }),
    warehouseKey: text("warehouse_key").notNull().default("PRINCIPAL").references(() => warehouses.key, { onUpdate: "cascade" }),
    ref: text("ref"),
    designation: text("designation").notNull(),
    unit: text("unit"),
    quantity: numeric("quantity", { precision: 12, scale: 3 }).notNull(),
    freeQuantity: numeric("free_quantity", { precision: 12, scale: 3 }).notNull().default("0"),
    unitPriceHt: numeric("unit_price_ht", { precision: 12, scale: 2 }).notNull().default("0"),
    publicPriceTtc: numeric("public_price_ttc", { precision: 12, scale: 2 }),
    discountPct: numeric("discount_pct", { precision: 5, scale: 2 }).notNull().default("0"),
    grossHt: numeric("gross_ht", { precision: 14, scale: 2 }).notNull().default("0"),
    netHt: numeric("net_ht", { precision: 14, scale: 2 }).notNull().default("0"),
    taxRate: numeric("tax_rate", { precision: 5, scale: 2 }).notNull().default("20"),
    vatAmount: numeric("vat_amount", { precision: 14, scale: 2 }).notNull().default("0"),
    ttc: numeric("ttc", { precision: 14, scale: 2 }).notNull().default("0"),
    sourceLineId: uuid("source_line_id").references((): AnyPgColumn => salesDocumentLines.id, { onDelete: "restrict" }),
    sourceNumber: text("source_number"),
    sourceDate: date("source_date"),
    invoicedQty: numeric("invoiced_qty", { precision: 12, scale: 3 }).notNull().default("0"),
    creditedQty: numeric("credited_qty", { precision: 12, scale: 3 }).notNull().default("0"),
    /** Ligne de commande client : quantité déjà livrée par des BL validés (le reste à livrer = quantité − livré). */
    deliveredQty: numeric("delivered_qty", { precision: 12, scale: 3 }).notNull().default("0"),
    returnWarehouseKey: text("return_warehouse_key").references(() => warehouses.key, { onUpdate: "cascade" }),
    lotAllocations: jsonb("lot_allocations").$type<{ lotId: string | null; lotNumber: string; expiryDate: string | null; qty: string }[]>().notNull().default([]),
  },
  (t) => [
    index("sales_document_lines_document_idx").on(t.documentId, t.position),
    index("sales_document_lines_product_idx").on(t.productId),
    index("sales_document_lines_source_idx").on(t.sourceLineId),
    index("sales_document_lines_item_idx").on(t.inventoryItemId),
    check("sales_document_lines_product_or_item_ck", sql`${t.productId} is null or ${t.inventoryItemId} is null`),
  ],
);

/* ------------------------------------------------------------------ */
/* Gestion commerciale — achats (lot 3)                                */
/* ------------------------------------------------------------------ */

/**
 * Pièces d'achat : commande fournisseur (CF), réception (BR, entrée en stock au coût de revient),
 * facture fournisseur (FF, rapprochée des réceptions), retour fournisseur (RF). Montants en devise
 * de la pièce ET en dirhams, au taux saisi sur la pièce. Figées par triggers dès la validation ;
 * seul `src/lib/gestion/purchases.ts` écrit ces tables.
 */
export const purchaseDocuments = pgTable(
  "purchase_documents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    type: text("type").notNull(),
    status: text("status").notNull().default("BROUILLON"),
    number: text("number"),
    seriesKey: text("series_key").references(() => documentSeries.key, { onDelete: "restrict", onUpdate: "cascade" }),
    fiscalYear: integer("fiscal_year"),
    supplierId: uuid("supplier_id").notNull().references(() => suppliers.id, { onDelete: "restrict" }),
    supplierSnapshot: jsonb("supplier_snapshot"),
    /** N° de la pièce du fournisseur (sa facture, son BL). Unique par fournisseur pour une facture validée. */
    supplierRef: text("supplier_ref"),
    date: date("date").notNull(),
    /** Commande : livraison attendue. */
    expectedDate: date("expected_date"),
    dueDate: date("due_date"),
    currency: text("currency").notNull().default("MAD"),
    /** Dirhams pour 1 unité de la devise, saisi sur la pièce. */
    exchangeRate: numeric("exchange_rate", { precision: 14, scale: 6 }).notNull().default("1"),
    warehouseKey: text("warehouse_key").notNull().default("PRINCIPAL").references(() => warehouses.key, { onUpdate: "cascade" }),
    originDocumentId: uuid("origin_document_id").references((): AnyPgColumn => purchaseDocuments.id, { onDelete: "restrict" }),
    netHtCurrency: numeric("net_ht_currency", { precision: 14, scale: 2 }).notNull().default("0"),
    netHtMad: numeric("net_ht_mad", { precision: 14, scale: 2 }).notNull().default("0"),
    landedMad: numeric("landed_mad", { precision: 14, scale: 2 }).notNull().default("0"),
    vatMad: numeric("vat_mad", { precision: 14, scale: 2 }).notNull().default("0"),
    ttcMad: numeric("ttc_mad", { precision: 14, scale: 2 }).notNull().default("0"),
    vatBreakdown: jsonb("vat_breakdown").$type<{ rate: string; base: string; vat: string }[]>().notNull().default([]),
    /** Facture : écarts de rapprochement avec les réceptions, figés à la validation. */
    gaps: jsonb("gaps").$type<{ kind: string; label: string }[]>().notNull().default([]),
    notes: text("notes"),
    pdfAssetId: uuid("pdf_asset_id"),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    validatedById: uuid("validated_by_id").references(() => users.id, { onDelete: "set null" }),
    validatedAt: timestamp("validated_at", { withTimezone: true }),
    closedById: uuid("closed_by_id"),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    closeReason: text("close_reason"),
  },
  (t) => [
    uniqueIndex("purchase_documents_number_uq").on(t.number).where(sql`number is not null`),
    index("purchase_documents_supplier_idx").on(t.supplierId, t.date),
    index("purchase_documents_type_status_idx").on(t.type, t.status, t.date),
  ],
);

export const purchaseDocumentLines = pgTable(
  "purchase_document_lines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    documentId: uuid("document_id").notNull().references(() => purchaseDocuments.id, { onDelete: "cascade" }),
    position: integer("position").notNull().default(0),
    productId: uuid("product_id").references(() => products.id, { onDelete: "restrict" }),
    /** Matériel marketing (PLV, goodies) : son stock reste tenu par `recordMovement()` (Activations). */
    inventoryItemId: uuid("inventory_item_id").references(() => inventoryItems.id, { onDelete: "restrict" }),
    ref: text("ref"),
    designation: text("designation").notNull(),
    quantity: numeric("quantity", { precision: 12, scale: 3 }).notNull(),
    /** Prix unitaire HT dans la devise de la pièce. */
    unitPrice: numeric("unit_price", { precision: 14, scale: 4 }).notNull().default("0"),
    discountPct: numeric("discount_pct", { precision: 5, scale: 2 }).notNull().default("0"),
    taxRate: numeric("tax_rate", { precision: 5, scale: 2 }).notNull().default("20"),
    netHtCurrency: numeric("net_ht_currency", { precision: 14, scale: 2 }).notNull().default("0"),
    netHtMad: numeric("net_ht_mad", { precision: 14, scale: 2 }).notNull().default("0"),
    landedMad: numeric("landed_mad", { precision: 14, scale: 2 }).notNull().default("0"),
    vatMad: numeric("vat_mad", { precision: 14, scale: 2 }).notNull().default("0"),
    /** Réception : coût de revient unitaire (MAD HT, frais d'approche compris) entré dans le CMUP. */
    unitCostMad: numeric("unit_cost_mad", { precision: 14, scale: 4 }),
    lotNumber: text("lot_number"),
    expiryDate: date("expiry_date"),
    sourceLineId: uuid("source_line_id").references((): AnyPgColumn => purchaseDocumentLines.id, { onDelete: "restrict" }),
    receivedQty: numeric("received_qty", { precision: 12, scale: 3 }).notNull().default("0"),
    invoicedQty: numeric("invoiced_qty", { precision: 12, scale: 3 }).notNull().default("0"),
    returnedQty: numeric("returned_qty", { precision: 12, scale: 3 }).notNull().default("0"),
  },
  (t) => [
    index("purchase_document_lines_document_idx").on(t.documentId, t.position),
    index("purchase_document_lines_product_idx").on(t.productId),
    index("purchase_document_lines_source_idx").on(t.sourceLineId),
  ],
);

/** Frais d'approche d'une réception, répartis à la valeur ou à la quantité sur ses lignes. */
export const landedCosts = pgTable(
  "landed_costs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    documentId: uuid("document_id").notNull().references(() => purchaseDocuments.id, { onDelete: "cascade" }),
    label: text("label").notNull(),
    amountMad: numeric("amount_mad", { precision: 14, scale: 2 }).notNull(),
    allocation: text("allocation").notNull().default("VALEUR"),
    supplierId: uuid("supplier_id").references(() => suppliers.id, { onDelete: "set null" }),
    ref: text("ref"),
  },
  (t) => [index("landed_costs_document_idx").on(t.documentId)],
);

/* ------------------------------------------------------------------ */
/* Gestion commerciale — inventaires (lot 4)                           */
/* ------------------------------------------------------------------ */

/** Motifs d'écart d'inventaire (modifiables dans /parametres/gestion). */
export const countGapReasons = pgTable("count_gap_reasons", {
  key: text("key").primaryKey(),
  label: text("label").notNull(),
  sort: integer("sort").notNull().default(0),
  active: boolean("active").notNull().default(true),
});

/**
 * Session d'inventaire : un dépôt interne, un périmètre de marques (vide = tout), comptage à
 * l'aveugle ou non. Au démarrage, le théorique et le CMUP de chaque article × lot sont figés ; à la
 * validation, chaque écart devient un mouvement AJUSTEMENT_INVENTAIRE. Seul
 * `src/lib/gestion/counts.ts` écrit ces tables ; un inventaire validé est figé par la base.
 */
export const stockCounts = pgTable(
  "stock_counts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    number: text("number"),
    seriesKey: text("series_key").references(() => documentSeries.key, { onDelete: "restrict", onUpdate: "cascade" }),
    fiscalYear: integer("fiscal_year"),
    title: text("title").notNull(),
    status: text("status").notNull().default("BROUILLON"),
    warehouseKey: text("warehouse_key").notNull().default("PRINCIPAL").references(() => warehouses.key, { onUpdate: "cascade" }),
    brandIds: jsonb("brand_ids").$type<string[]>().notNull().default([]),
    /** Compteurs désignés (magasiniers) : notifiés à la préparation et à l'ouverture du comptage (migration 0060). */
    counterIds: jsonb("counter_ids").$type<string[]>().notNull().default([]),
    /** Le matériel marketing (goodies, PLV, print : `inventory_items`) est compté avec les produits. */
    includeMaterials: boolean("include_materials").notNull().default(true),
    /** À l'aveugle : les compteurs ne voient pas le théorique. */
    blind: boolean("blind").notNull().default(true),
    countDate: date("count_date").notNull(),
    notes: text("notes"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    startedById: uuid("started_by_id"),
    validatedAt: timestamp("validated_at", { withTimezone: true }),
    validatedById: uuid("validated_by_id"),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    cancelReason: text("cancel_reason"),
    /** Chiffres figés à la validation : lignes, écarts, fiabilité, valeurs. */
    stats: jsonb("stats"),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("stock_counts_number_uq").on(t.number).where(sql`number is not null`), index("stock_counts_status_idx").on(t.status, t.countDate)],
);

export const stockCountLines = pgTable(
  "stock_count_lines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    countId: uuid("count_id").notNull().references(() => stockCounts.id, { onDelete: "cascade" }),
    /** Un produit OU un article de matériel marketing (contrainte en base, migration 0060). */
    productId: uuid("product_id").references(() => products.id, { onDelete: "restrict" }),
    inventoryItemId: uuid("inventory_item_id").references(() => inventoryItems.id, { onDelete: "restrict" }),
    lotNumber: text("lot_number"),
    expiryDate: date("expiry_date"),
    theoreticalQty: numeric("theoretical_qty", { precision: 12, scale: 3 }).notNull().default("0"),
    cmup: numeric("cmup", { precision: 14, scale: 4 }),
    countedQty: numeric("counted_qty", { precision: 12, scale: 3 }),
    gapQty: numeric("gap_qty", { precision: 12, scale: 3 }),
    gapValue: numeric("gap_value", { precision: 14, scale: 2 }),
    reasonKey: text("reason_key").references(() => countGapReasons.key, { onUpdate: "cascade" }),
    comment: text("comment"),
    /** Article ou lot trouvé en rayon sans théorique (créé par une saisie). */
    addedDuringCount: boolean("added_during_count").notNull().default(false),
  },
  (t) => [
    uniqueIndex("stock_count_lines_uq").on(t.countId, sql`coalesce(${t.productId}, ${t.inventoryItemId})`, sql`coalesce(${t.lotNumber}, '')`),
    index("stock_count_lines_product_idx").on(t.productId),
    index("stock_count_lines_item_idx").on(t.inventoryItemId),
    check("stock_count_lines_article_ck", sql`num_nonnulls(${t.productId}, ${t.inventoryItemId}) = 1`),
  ],
);

export const stockCountEntries = pgTable(
  "stock_count_entries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    countId: uuid("count_id").notNull().references(() => stockCounts.id, { onDelete: "cascade" }),
    productId: uuid("product_id").references(() => products.id, { onDelete: "restrict" }),
    inventoryItemId: uuid("inventory_item_id").references(() => inventoryItems.id, { onDelete: "restrict" }),
    lotNumber: text("lot_number"),
    expiryDate: date("expiry_date"),
    quantity: numeric("quantity", { precision: 12, scale: 3 }).notNull(),
    counterId: uuid("counter_id").references(() => users.id, { onDelete: "set null" }),
    counterName: text("counter_name"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("stock_count_entries_count_idx").on(t.countId, t.productId), check("stock_count_entries_article_ck", sql`num_nonnulls(${t.productId}, ${t.inventoryItemId}) = 1`)],
);

/* ------------------------------------------------------------------ */
/* Gestion commerciale — règlements (lot 5)                            */
/* ------------------------------------------------------------------ */

/**
 * Règlement client (RG) : chèque, effet / LCN, virement, espèces. Statut : portefeuille → remis →
 * encaissé / impayé ; annulé depuis le portefeuille. Client, montant, date et mode sont figés par la
 * base. Seul `src/lib/gestion/payments.ts` écrit règlements, imputations et relances.
 */
export const payments = pgTable(
  "payments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    number: text("number").notNull(),
    seriesKey: text("series_key").references(() => documentSeries.key, { onDelete: "restrict", onUpdate: "cascade" }),
    fiscalYear: integer("fiscal_year"),
    clientId: uuid("client_id").notNull().references(() => clients.id, { onDelete: "restrict" }),
    date: date("date").notNull(),
    modeKey: text("mode_key").notNull().references(() => paymentModes.key, { onUpdate: "cascade" }),
    amount: numeric("amount", { precision: 14, scale: 2 }).notNull(),
    /** N° de chèque, d'effet ou de LCN, référence du virement. */
    reference: text("reference"),
    bank: text("bank"),
    /** Échéance d'un effet / LCN. */
    dueDate: date("due_date"),
    status: text("status").notNull(),
    isSimulation: boolean("is_simulation").notNull().default(true),
    depositedAt: date("deposited_at"),
    collectedAt: date("collected_at"),
    bouncedAt: date("bounced_at"),
    statusReason: text("status_reason"),
    notes: text("notes"),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("payments_number_uq").on(t.number), index("payments_client_idx").on(t.clientId, t.date), index("payments_status_idx").on(t.status, t.dueDate)],
);

/** Imputation (lettrage) : un règlement ou un avoir solde tout ou partie d'une facture. */
export const paymentAllocations = pgTable(
  "payment_allocations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    invoiceId: uuid("invoice_id").notNull().references(() => salesDocuments.id, { onDelete: "restrict" }),
    paymentId: uuid("payment_id").references(() => payments.id, { onDelete: "restrict" }),
    creditNoteId: uuid("credit_note_id").references(() => salesDocuments.id, { onDelete: "restrict" }),
    amount: numeric("amount", { precision: 14, scale: 2 }).notNull(),
    createdById: uuid("created_by_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("payment_allocations_invoice_idx").on(t.invoiceId), index("payment_allocations_payment_idx").on(t.paymentId), index("payment_allocations_credit_idx").on(t.creditNoteId)],
);

/** Relance d'un client : niveau, canal, factures et montant relancés. */
export const paymentReminders = pgTable(
  "payment_reminders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    clientId: uuid("client_id").notNull().references(() => clients.id, { onDelete: "cascade" }),
    level: integer("level").notNull(),
    channel: text("channel").notNull(),
    amount: numeric("amount", { precision: 14, scale: 2 }).notNull(),
    invoices: jsonb("invoices").$type<{ id: string; number: string; dueDate: string | null; balance: string }[]>().notNull().default([]),
    notes: text("notes"),
    sentById: uuid("sent_by_id"),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("payment_reminders_client_idx").on(t.clientId, t.sentAt)],
);

/* ------------------------------------------------------------------ */
/* Terrain : animations & saisies animatrices                          */
/* ------------------------------------------------------------------ */

export const animations = pgTable(
  "animations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Dernier jour de l'animation : celui du relevé des ventes. Porte la clé de déduplication. */
    date: date("date").notNull(),
    /**
     * Premier jour d'une animation sur plusieurs jours (saisie « Du … au … »). `null` = période
     * inconnue : lignes importées (le fichier ne donne que le nombre de jours) et historique.
     * Jamais déduite de `date - days`.
     */
    startDate: date("start_date"),
    clientId: uuid("client_id")
      .notNull()
      .references(() => clients.id, { onDelete: "cascade" }),
    animatriceId: uuid("animatrice_id").references(() => users.id, { onDelete: "set null" }),
    brandId: uuid("brand_id").references(() => brands.id, { onDelete: "set null" }),
    status: animationStatusEnum("status").notNull().default("PLANNED"),
    /** Nombre de jours d'animation couverts par la ligne (colonne « NB JOUR ANIMATION »). */
    days: integer("days").notNull().default(1),
    /** Ville dénormalisée (celle du point de vente au moment de l'animation). */
    city: text("city"),
    cost: numeric("cost", { precision: 12, scale: 2 }).notNull().default("0"),
    durationHours: numeric("duration_hours", { precision: 5, scale: 1 }),
    customersAdvised: integer("customers_advised").notNull().default(0),
    samples: integer("samples").notNull().default(0),
    comment: text("comment"),
    photoUrl: text("photo_url"),
    /** Identité d'une ligne du fichier quotidien : date | ville | point de vente | animatrice. */
    dedupeKey: text("dedupe_key"),
    /**
     * Qui a écrit cette ligne EN DERNIER : 'saisie' (un humain, dans l'application) ou
     * 'import' (le fichier quotidien). L'import ne remplace jamais une ligne 'saisie' —
     * il journalise le conflit. `import_id` ne suffisait pas : une animation importée puis
     * corrigée dans l'application garde son `import_id`.
     */
    source: text("source").notNull().default("import"),
    importId: uuid("import_id").references(() => imports.id, { onDelete: "set null" }),
    /** App mobile : identifiant posé par le téléphone. Rejouer la même saisie ne crée rien (`src/lib/mobile/mutations.ts`). */
    clientEventId: text("client_event_id"),
    /** App mobile : heure du téléphone à l'enregistrement (la saisie peut arriver plus tard, au retour du réseau). */
    deviceTime: timestamp("device_time", { withTimezone: true }),
    /** Position lue une seule fois, au moment d'enregistrer. Sans position : `gps_error` dit pourquoi. */
    gpsLat: numeric("gps_lat", { precision: 9, scale: 6 }),
    gpsLng: numeric("gps_lng", { precision: 9, scale: 6 }),
    gpsAccuracyM: integer("gps_accuracy_m"),
    gpsError: text("gps_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("animations_client_event_uq").on(t.clientEventId).where(sql`client_event_id is not null`),
    index("animations_date_idx").on(t.date),
    index("animations_city_idx").on(t.city),
    uniqueIndex("animations_dedupe_uq").on(t.dedupeKey).where(sql`dedupe_key is not null`),
    index("animations_client_idx").on(t.clientId),
    index("animations_animatrice_idx").on(t.animatriceId),
    index("animations_brand_idx").on(t.brandId),
    index("animations_import_idx").on(t.importId),
    index("animations_source_date_idx").on(t.source, t.date),
  ],
);

export const animationLines = pgTable(
  "animation_lines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    animationId: uuid("animation_id")
      .notNull()
      .references(() => animations.id, { onDelete: "cascade" }),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    quantitySold: integer("quantity_sold").notNull().default(0), // sell-out constaté
    /** Prix unitaire TTC appliqué (repris du fichier d'animation, sinon prix public du produit). */
    unitPrice: numeric("unit_price", { precision: 12, scale: 2 }),
    /** Valeur TTC de la ligne = quantité × prix unitaire. */
    amount: numeric("amount", { precision: 14, scale: 2 }),
    stockObserved: integer("stock_observed"), // stock rayon constaté
  },
  (t) => [index("animation_lines_animation_idx").on(t.animationId)],
);

/**
 * Historique d'un rapport d'animation : qui l'a créé, corrigé ou supprimé, et quoi exactement.
 * Pas de clé étrangère sur `animation_id` : l'historique survit à la suppression du rapport
 * (la ligne SUPPRESSION garde le contenu effacé). Noms dénormalisés, lisibles après coup.
 * Seule écriture : `src/lib/terrain/save-animation.ts`.
 */
export const animationRevisions = pgTable(
  "animation_revisions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    animationId: uuid("animation_id").notNull(),
    actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
    actorName: text("actor_name").notNull(),
    /** CREATION, MODIFICATION ou SUPPRESSION. */
    action: text("action").notNull(),
    /** Rappel du rapport (point de vente, période, animatrice) — sert surtout après suppression. */
    summary: text("summary").notNull(),
    /** Champs modifiés : `{ label, before, after }`, valeurs déjà mises en forme pour l'écran. */
    changes: jsonb("changes").$type<{ label: string; before: string | null; after: string | null }[]>().notNull().default([]),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("animation_revisions_animation_idx").on(t.animationId, t.createdAt),
    index("animation_revisions_created_idx").on(t.createdAt.desc()),
  ],
);

/* ------------------------------------------------------------------ */
/* Stock chez le client (relevés terrain)                              */
/* ------------------------------------------------------------------ */

/** Par quel canal un relevé de stock a été fait. */
export const clientStockChannelEnum = pgEnum("client_stock_channel", ["ANIMATION", "TOURNEE_COMMERCIALE", "IMPORT"]);

/**
 * Relevé du stock constaté CHEZ un client (le point de vente est le client : il n'existe
 * pas de second référentiel). Une ligne par relevé, jamais d'écrasement : l'historique
 * est conservé et le « stock actuel » est le dernier relevé par produit
 * (`src/lib/client-stock.ts`, seul module autorisé à écrire ici).
 *
 * Donnée terrain, distincte du stock COMANET (`stock_snapshots`) et jamais renvoyée
 * vers Sage. Deux populations alimentent la même table : les animatrices depuis la
 * saisie terrain (`channel = ANIMATION`, `animation_id` renseigné) et les commerciaux
 * depuis la fiche client (`channel = TOURNEE_COMMERCIALE`).
 */
export const clientStockReadings = pgTable(
  "client_stock_readings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    clientId: uuid("client_id")
      .notNull()
      .references(() => clients.id, { onDelete: "cascade" }),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    /** Unités constatées en rayon + réserve du point de vente. */
    quantity: integer("quantity").notNull(),
    /** Jour du relevé (jour de l'animation, ou jour de la tournée). */
    readAt: date("read_at").notNull(),
    /** Qui a relevé (animatrice ou commercial). */
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    channel: clientStockChannelEnum("channel").notNull(),
    /** Journée d'animation d'origine : une correction de l'animation remplace SES relevés, pas ceux des autres. */
    animationId: uuid("animation_id").references(() => animations.id, { onDelete: "set null" }),
    comment: text("comment"),
    /** App mobile : un relevé rejoué par la file hors connexion n'ajoute pas de ligne. */
    clientEventId: text("client_event_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("client_stock_readings_event_uq").on(t.clientEventId, t.productId).where(sql`client_event_id is not null`),
    index("client_stock_readings_client_product_date_idx").on(t.clientId, t.productId, t.readAt),
    index("client_stock_readings_animation_idx").on(t.animationId),
    index("client_stock_readings_user_idx").on(t.userId),
  ],
);

/* ------------------------------------------------------------------ */
/* Réglementaire                                                       */
/* ------------------------------------------------------------------ */

/** Objectifs de sell-out animation, par marque × ville. `month` nul = objectif annuel. */
export const animationObjectives = pgTable(
  "animation_objectives",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    brandId: uuid("brand_id").notNull().references(() => brands.id, { onDelete: "cascade" }),
    city: text("city").notNull(),
    year: integer("year").notNull(),
    month: integer("month"),
    units: numeric("units", { precision: 12, scale: 2 }).notNull(),
    amount: numeric("amount", { precision: 14, scale: 2 }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("animation_objectives_uq").on(t.brandId, t.city, t.year, sql`coalesce(${t.month}, 0)`)],
);

export const regulatoryFiles = pgTable(
  "regulatory_files",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    productId: uuid("product_id").references(() => products.id, { onDelete: "cascade" }),
    brandId: uuid("brand_id").references(() => brands.id, { onDelete: "set null" }),
    dossier: text("dossier").notNull(), // libellé du dossier (ex: Enregistrement produit cosmétique DMP)
    /** Référence telle que déposée (utile quand aucun produit du référentiel n'est lié). */
    reference: text("reference"),
    /** MODELE_VENTE | ECHANTILLON | MINIDOSE | TRAVEL_SIZE | DECLARATION | TRANSFERT | AUTRE */
    variantType: text("variant_type").notNull().default("MODELE_VENTE"),
    /** Contenance déposée : « 30 ml », « 40 g »… (une contenance = un dossier). */
    size: text("size"),
    /** Format / conditionnement normalisé : TUBE, FLACON, POT, SACHET, SPRAY… */
    packaging: text("packaging"),
    /** Pièce délivrée : ATD (attestation de dépôt) | CE | ATTESTATION | TRANSFERT | AUCUN */
    documentType: text("document_type").notNull().default("ATD"),
    authorizationNumber: text("authorization_number"), // n° ATD
    filingDate: date("filing_date"), // date de dépôt DMP
    validationDate: date("validation_date"),
    expiryDate: date("expiry_date"), // fin de validité de l'ATD
    status: regulatoryStatusEnum("status").notNull().default("EN_COURS"),
    /** Étape Certificat d'Enregistrement : NON_APPLICABLE | A_DEMANDER | EN_ATTENTE | DOCS_LABO | OBTENU */
    certificateStatus: text("certificate_status").notNull().default("A_DEMANDER"),
    certificateNumber: text("certificate_number"),
    certificateDate: date("certificate_date"),
    /** Échantillon physique déposé / disponible (null = inconnu). */
    physicalProduct: boolean("physical_product"),
    /** Dossier bloqué (formule non conforme, ingrédient interdit…). */
    blocked: boolean("blocked").notNull().default(false),
    blockedReason: text("blocked_reason"),
    missingDocuments: text("missing_documents"),
    responsibleId: uuid("responsible_id").references(() => users.id, { onDelete: "set null" }),
    notes: text("notes"),
    /** Clé d'identité pour l'import (marque|référence|type|contenance) — évite les doublons. */
    dedupeKey: text("dedupe_key"),
    importId: uuid("import_id").references(() => imports.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("regulatory_expiry_idx").on(t.expiryDate),
    index("regulatory_brand_idx").on(t.brandId),
    index("regulatory_certificate_idx").on(t.certificateStatus),
    uniqueIndex("regulatory_dedupe_uq").on(t.dedupeKey).where(sql`dedupe_key is not null`),
    index("regulatory_files_product_idx").on(t.productId),
    index("regulatory_files_responsible_idx").on(t.responsibleId),
    index("regulatory_files_import_idx").on(t.importId),
  ],
);

/** Historique d'un dossier : dépôts successifs, ATD, CE, renouvellements, notes datées. */
export const regulatoryEvents = pgTable(
  "regulatory_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    fileId: uuid("file_id").notNull().references(() => regulatoryFiles.id, { onDelete: "cascade" }),
    date: date("date").notNull(),
    /** DEPOT | ATD | CE | RENOUVELLEMENT | EXPIRATION | BLOCAGE | NOTE | IMPORT */
    kind: text("kind").notNull(),
    label: text("label"),
    reference: text("reference"),
    expiryDate: date("expiry_date"),
    notes: text("notes"),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("regulatory_events_file_idx").on(t.fileId, t.date), index("regulatory_events_user_idx").on(t.userId)],
);

export const documents = pgTable(
  "documents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    url: text("url").notNull(),
    entityType: text("entity_type").notNull(), // regulatory_file | task | product | ...
    entityId: uuid("entity_id").notNull(),
    uploadedById: uuid("uploaded_by_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("documents_uploaded_by_idx").on(t.uploadedById)],
);

/* ------------------------------------------------------------------ */
/* Médical : délégués, médecins, visites, échantillons                 */
/* ------------------------------------------------------------------ */

export const medicalSpecialties = pgTable("medical_specialties", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull().unique(),
  active: boolean("active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const medicalSectors = pgTable("medical_sectors", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  city: text("city"),
  active: boolean("active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Profil complémentaire d'un délégué médical — n'existe que pour un `users.role = DELEGUE_MEDICAL` / `MANAGER_MEDICAL`. */
export const medicalDelegates = pgTable(
  "medical_delegates",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .unique()
      .references(() => users.id, { onDelete: "cascade" }),
    zone: text("zone"),
    monthlyVisitObjective: integer("monthly_visit_objective").notNull().default(0),
    weeklyVisitObjective: integer("weekly_visit_objective").notNull().default(0),
    managerId: uuid("manager_id").references(() => users.id, { onDelete: "set null" }),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("medical_delegates_manager_idx").on(t.managerId)],
);

export const medicalDelegateSectors = pgTable(
  "medical_delegate_sectors",
  {
    delegateId: uuid("delegate_id")
      .notNull()
      .references(() => medicalDelegates.id, { onDelete: "cascade" }),
    sectorId: uuid("sector_id")
      .notNull()
      .references(() => medicalSectors.id, { onDelete: "cascade" }),
  },
  (t) => [
    primaryKey({ columns: [t.delegateId, t.sectorId] }),
    index("medical_delegate_sectors_sector_idx").on(t.sectorId),
  ],
);

export const doctors = pgTable(
  "doctors",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    firstName: text("first_name").notNull(),
    lastName: text("last_name").notNull(),
    phone: text("phone"),
    email: text("email"),
    specialtyId: uuid("specialty_id").references(() => medicalSpecialties.id, { onDelete: "set null" }),
    subSpecialty: text("sub_specialty"),
    addressLine: text("address_line"),
    city: text("city"),
    sectorId: uuid("sector_id").references(() => medicalSectors.id, { onDelete: "set null" }),
    gpsLat: numeric("gps_lat", { precision: 9, scale: 6 }),
    gpsLng: numeric("gps_lng", { precision: 9, scale: 6 }),
    delegateId: uuid("delegate_id").references(() => users.id, { onDelete: "set null" }),
    status: doctorStatusEnum("status").notNull().default("NOUVEAU"),
    /** Classification A/B/C — éditable manuellement ; suggérée par `doctorFlags()` mais jamais écrasée automatiquement. */
    potential: doctorPotentialEnum("potential"),
    /** Fréquence de visite recommandée en jours. Null = utilise `settings.medicalDefaultVisitFrequencyDays`. */
    visitFrequencyDays: integer("visit_frequency_days"),
    lastVisitAt: timestamp("last_visit_at", { withTimezone: true }),
    /** Origine de la position du cabinet : PREMIERE_VISITE (proposée au premier « Démarrer »), MANUELLE, ADRESSE, HISTORIQUE, INTERNET (Google Maps, `src/lib/places/`). */
    gpsSource: text("gps_source").$type<"PREMIERE_VISITE" | "MANUELLE" | "ADRESSE" | "HISTORIQUE" | "INTERNET">(),
    /** A_CONFIRMER (à valider) tant que le manager ou la direction n'a pas validé la position ; seule une position VALIDEE prouve une présence. */
    gpsStatus: text("gps_status").$type<"A_CONFIRMER" | "VALIDEE">(),
    gpsValidatedAt: timestamp("gps_validated_at", { withTimezone: true }),
    gpsValidatedBy: uuid("gps_validated_by").references(() => users.id, { onDelete: "set null" }),
    /** MANUELLE = saisi sur la fiche, prime toujours ; AUTO = calculé depuis les ordonnances (`doctorPotential()`). */
    potentialSource: text("potential_source").$type<"MANUELLE" | "AUTO">(),
    /** Justification du dernier potentiel calculé (observations, motifs). */
    potentialDetail: jsonb("potential_detail"),
    comments: text("comments"),
    notes: text("notes"),
    dedupeKey: text("dedupe_key"),
    importId: uuid("import_id").references(() => imports.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("doctors_sector_idx").on(t.sectorId),
    index("doctors_delegate_idx").on(t.delegateId),
    index("doctors_specialty_idx").on(t.specialtyId),
    index("doctors_import_idx").on(t.importId),
    uniqueIndex("doctors_dedupe_uq").on(t.dedupeKey).where(sql`dedupe_key is not null`),
  ],
);

/** Marques concernées par un prescripteur (celles qu'il prescrit ou pourrait prescrire). */
export const doctorBrands = pgTable(
  "doctor_brands",
  {
    doctorId: uuid("doctor_id")
      .notNull()
      .references(() => doctors.id, { onDelete: "cascade" }),
    brandId: uuid("brand_id")
      .notNull()
      .references(() => brands.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.doctorId, t.brandId] }), index("doctor_brands_brand_idx").on(t.brandId)],
);

export const doctorVisits = pgTable(
  "doctor_visits",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    doctorId: uuid("doctor_id")
      .notNull()
      .references(() => doctors.id, { onDelete: "cascade" }),
    delegateId: uuid("delegate_id").references(() => users.id, { onDelete: "set null" }),
    date: date("date").notNull(),
    durationMinutes: integer("duration_minutes"),
    gpsLat: numeric("gps_lat", { precision: 9, scale: 6 }),
    gpsLng: numeric("gps_lng", { precision: 9, scale: 6 }),
    visitType: text("visit_type").notNull().default("VISITE"),
    objective: text("objective"),
    result: text("result"),
    doctorInterest: doctorInterestEnum("doctor_interest"),
    comment: text("comment"),
    nextAction: text("next_action"),
    nextVisitDate: date("next_visit_date"),
    /** Objections rencontrées chez le praticien (texte libre). */
    objections: text("objections"),
    /** Documentation laissée (brochures, fiches, argumentaires). */
    documentation: text("documentation"),
    status: medicalVisitStatusEnum("status").notNull().default("PLANIFIEE"),
    /** Chrono : heure serveur (ou appareil si synchro différée) de « Démarrer » / « Terminer ». Écrits par `chrono.ts` seulement. */
    startedAt: timestamp("started_at", { withTimezone: true }),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    /** CHRONO (Démarrer / Terminer), SAISIE_MANUELLE (formulaire), AVANT_CHRONO (saisie antérieure à la migration 0037), HISTORIQUE (reprise d'un CRM). */
    timingSource: text("timing_source").$type<"CHRONO" | "SAISIE_MANUELLE" | "AVANT_CHRONO" | "HISTORIQUE">().notNull().default("SAISIE_MANUELLE"),
    /** Nom de la VM quand elle n'a pas de compte COMANET OS (visites reprises d'un CRM) ; aucun compte n'est créé. */
    delegateLabel: text("delegate_label"),
    /** Compte rendu : A_COMPLETER après « Terminer », VALIDE une fois envoyé. */
    reportStatus: text("report_status").$type<"A_COMPLETER" | "VALIDE">(),
    /** App mobile : un compte rendu rejoué par la file hors connexion ne réécrit rien. */
    reportClientEventId: text("report_client_event_id"),
    autoClosed: boolean("auto_closed").notNull().default(false),
    syncedLate: boolean("synced_late").notNull().default(false),
    notDoneReason: text("not_done_reason"),
    /** Contrôle de présence (`verifyVisit()`), recalculé à chaque événement. */
    verificationStatus: text("verification_status").$type<"VERIFIEE" | "A_VERIFIER" | "NON_VERIFIEE" | "HORS_CONTROLE">().notNull().default("HORS_CONTROLE"),
    verificationReasons: jsonb("verification_reasons").$type<string[]>().notNull().default([]),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    dedupeKey: text("dedupe_key"),
    importId: uuid("import_id").references(() => imports.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("doctor_visits_doctor_idx").on(t.doctorId),
    index("doctor_visits_delegate_idx").on(t.delegateId),
    index("doctor_visits_date_idx").on(t.date),
    uniqueIndex("doctor_visits_dedupe_uq").on(t.dedupeKey).where(sql`dedupe_key is not null`),
  ],
);

export const visitProducts = pgTable(
  "visit_products",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    visitId: uuid("visit_id")
      .notNull()
      .references(() => doctorVisits.id, { onDelete: "cascade" }),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
  },
  (t) => [index("visit_products_visit_idx").on(t.visitId)],
);

export const visitSamples = pgTable(
  "visit_samples",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    visitId: uuid("visit_id")
      .notNull()
      .references(() => doctorVisits.id, { onDelete: "cascade" }),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    quantity: integer("quantity").notNull().default(1),
  },
  (t) => [index("visit_samples_visit_idx").on(t.visitId)],
);

/**
 * Journal des événements de visite (Démarrer, Terminer, non effectuée, clôture auto, correction) avec la
 * position GPS du moment. Écriture seule (triggers) : seul `src/lib/medical/chrono.ts` y écrit.
 * `client_event_id` rend l'envoi idempotent (file hors connexion rejouée sans doublon).
 */
export const visitEvents = pgTable(
  "visit_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Visite médicale… */
    visitId: uuid("visit_id").references(() => doctorVisits.id, { onDelete: "restrict" }),
    /** …ou visite commerciale (CRM, migration 0045) : exactement l'une des deux (contrainte `visit_events_one_visit_ck`). */
    clientVisitId: uuid("client_visit_id").references((): AnyPgColumn => clientVisits.id, { onDelete: "restrict" }),
    delegateId: uuid("delegate_id").references(() => users.id, { onDelete: "restrict" }),
    type: text("type").$type<"START" | "STOP" | "NON_EFFECTUEE" | "CLOTURE_AUTO" | "CORRECTION">().notNull(),
    lat: numeric("lat", { precision: 9, scale: 6 }),
    lng: numeric("lng", { precision: 9, scale: 6 }),
    accuracyM: integer("accuracy_m"),
    gpsError: text("gps_error").$type<"REFUSE" | "INDISPONIBLE" | "DELAI" | "NON_SUPPORTE">(),
    deviceTime: timestamp("device_time", { withTimezone: true }),
    serverTime: timestamp("server_time", { withTimezone: true }).notNull().defaultNow(),
    distanceCabinetM: integer("distance_cabinet_m"),
    syncedLate: boolean("synced_late").notNull().default(false),
    userAgent: text("user_agent"),
    clientEventId: text("client_event_id").notNull(),
    actorId: uuid("actor_id").references(() => users.id, { onDelete: "restrict" }),
    actorName: text("actor_name"),
    reason: text("reason"),
    payload: jsonb("payload"),
  },
  (t) => [
    uniqueIndex("visit_events_client_uq").on(t.clientEventId),
    index("visit_events_visit_idx").on(t.visitId, t.serverTime),
    index("visit_events_delegate_idx").on(t.delegateId, t.serverTime),
    index("visit_events_client_visit_idx").on(t.clientVisitId, t.serverTime).where(sql`client_visit_id is not null`),
  ],
);

/**
 * CRM commercial — visite d'une commerciale chez un client (point de vente). Une visite effectuée compte
 * pour le mois de sa date ; seules les visites physiques (`kind` VISITE, réglable dans `settings.crm`)
 * alimentent la progression. Heures, statut et contrôle de présence : `src/lib/crm/visits.ts` seulement.
 */
export const clientVisits = pgTable(
  "client_visits",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    clientId: uuid("client_id").notNull().references((): AnyPgColumn => clients.id, { onDelete: "restrict" }),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    date: date("date").notNull(),
    status: text("status").$type<"PLANIFIEE" | "EN_COURS" | "EFFECTUEE" | "NON_EFFECTUEE" | "ANNULEE">().notNull().default("PLANIFIEE"),
    kind: text("kind").$type<"VISITE" | "APPEL" | "MESSAGE">().notNull().default("VISITE"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    durationMinutes: integer("duration_minutes"),
    timingSource: text("timing_source").$type<"CHRONO" | "SAISIE_MANUELLE" | "HISTORIQUE">().notNull().default("SAISIE_MANUELLE"),
    objective: text("objective"),
    result: text("result"),
    comment: text("comment"),
    nextAction: text("next_action"),
    nextVisitDate: date("next_visit_date"),
    notDoneReason: text("not_done_reason"),
    reportStatus: text("report_status").$type<"A_COMPLETER" | "VALIDE">(),
    autoClosed: boolean("auto_closed").notNull().default(false),
    syncedLate: boolean("synced_late").notNull().default(false),
    verificationStatus: text("verification_status").$type<"VERIFIEE" | "A_VERIFIER" | "NON_VERIFIEE" | "HORS_CONTROLE">().notNull().default("HORS_CONTROLE"),
    verificationReasons: jsonb("verification_reasons").$type<string[]>().notNull().default([]),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    dedupeKey: text("dedupe_key"),
    importId: uuid("import_id").references(() => imports.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }),
  },
  (t) => [
    index("client_visits_client_date_idx").on(t.clientId, t.date),
    index("client_visits_user_date_idx").on(t.userId, t.date),
    index("client_visits_status_idx").on(t.status),
    uniqueIndex("client_visits_dedupe_uq").on(t.dedupeKey).where(sql`dedupe_key is not null`),
  ],
);

/** Prise de connaissance de l'information GPS, horodatée (une ligne par lecture). */
export const medicalGpsConsents = pgTable(
  "medical_gps_consents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    noticeVersion: text("notice_version").notNull(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }).notNull().defaultNow(),
    userAgent: text("user_agent"),
  },
  (t) => [index("medical_gps_consents_user_idx").on(t.userId, t.noticeVersion)],
);

/** Mouvements de stock d'échantillons par délégué × produit. Le solde courant = somme des `quantity` signées. */
export const sampleMovements = pgTable(
  "sample_movements",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    delegateId: uuid("delegate_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    type: sampleMovementTypeEnum("type").notNull(),
    /** Signée : positive pour ENTREE, négative pour SORTIE_VISITE/AJUSTEMENT négatif. */
    quantity: integer("quantity").notNull(),
    visitId: uuid("visit_id").references(() => doctorVisits.id, { onDelete: "set null" }),
    date: date("date").notNull(),
    comment: text("comment"),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("sample_movements_delegate_product_idx").on(t.delegateId, t.productId),
    index("sample_movements_visit_idx").on(t.visitId),
  ],
);

/**
 * Ordonnances collectées (Médical v2). AUCUNE donnée patient : le moteur d'import ne lit que les champs
 * de la liste blanche (`FIELDS.PRESCRIPTIONS`). Le médecin est rapproché de `doctors` (`doctor_aliases`,
 * `src/lib/medical/matching.ts`) ; non rapproché, il attend dans la file de résolution.
 */
export const prescriptions = pgTable(
  "prescriptions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    date: date("date").notNull(),
    doctorId: uuid("doctor_id").references(() => doctors.id, { onDelete: "set null" }),
    doctorRawName: text("doctor_raw_name").notNull(),
    /** Clé du libellé médecin (`doctorAliasKey()`), commune à toutes les lignes du même libellé. */
    doctorRawKey: text("doctor_raw_key").notNull(),
    doctorMatch: text("doctor_match").$type<"ALIAS" | "AUTO" | "MANUEL" | "NON_RAPPROCHE" | "IGNORE">().notNull().default("NON_RAPPROCHE"),
    doctorMatchScore: numeric("doctor_match_score", { precision: 4, scale: 3 }),
    specialtyRaw: text("specialty_raw"),
    city: text("city"),
    clientId: uuid("client_id").references(() => clients.id, { onDelete: "set null" }),
    pharmacyRaw: text("pharmacy_raw"),
    productId: uuid("product_id").references(() => products.id, { onDelete: "set null" }),
    productRaw: text("product_raw").notNull(),
    productRawKey: text("product_raw_key").notNull(),
    quantity: integer("quantity").notNull().default(1),
    source: text("source").notNull().default("IMPORT"),
    importId: uuid("import_id").references(() => imports.id, { onDelete: "set null" }),
    dedupeKey: text("dedupe_key").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("prescriptions_dedupe_uq").on(t.dedupeKey),
    index("prescriptions_doctor_idx").on(t.doctorId, t.date),
    index("prescriptions_product_idx").on(t.productId, t.date),
    index("prescriptions_import_idx").on(t.importId),
  ],
);

/** Variantes de nom rattachées à un médecin (modèle `client_aliases` / `product_aliases`). */
export const doctorAliases = pgTable(
  "doctor_aliases",
  {
    alias: text("alias").primaryKey(),
    doctorId: uuid("doctor_id").notNull().references(() => doctors.id, { onDelete: "cascade" }),
    source: text("source").notNull().default("IMPORT"),
    importId: uuid("import_id").references(() => imports.id, { onDelete: "set null" }),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("doctor_aliases_doctor_idx").on(t.doctorId)],
);

/** Libellés écartés de la file de rapprochement (médecin hors fichier, produit concurrent…). */
export const prescriptionIgnoredLabels = pgTable(
  "prescription_ignored_labels",
  {
    kind: text("kind").$type<"DOCTOR" | "PRODUCT" | "PHARMACY">().notNull(),
    alias: text("alias").notNull(),
    label: text("label").notNull(),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.kind, t.alias] })],
);

/* ------------------------------------------------------------------ */
/* Tâches                                                              */
/* ------------------------------------------------------------------ */

export const tasks = pgTable(
  "tasks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    title: text("title").notNull(),
    description: text("description"),
    status: taskStatusEnum("status").notNull().default("TODO"),
    priority: taskPriorityEnum("priority").notNull().default("MEDIUM"),
    dueDate: date("due_date"),
    assigneeId: uuid("assignee_id").references(() => users.id, { onDelete: "set null" }),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    brandId: uuid("brand_id").references(() => brands.id, { onDelete: "set null" }),
    source: taskSourceEnum("source").notNull().default("MANUAL"),
    sourceKey: text("source_key"), // clé stable de la recommandation qui a généré la tâche
    entityType: text("entity_type"),
    entityId: uuid("entity_id"),
    expectedImpact: text("expected_impact"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => [
    index("tasks_assignee_idx").on(t.assigneeId),
    index("tasks_status_idx").on(t.status),
    index("tasks_source_key_idx").on(t.sourceKey),
    index("tasks_brand_idx").on(t.brandId),
    index("tasks_created_by_idx").on(t.createdById),
  ],
);

export const taskComments = pgTable(
  "task_comments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    body: text("body").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("task_comments_task_idx").on(t.taskId), index("task_comments_user_idx").on(t.userId)],
);

/**
 * Recommandations de l'Action Center écartées à la main (la réponse est connue hors du logiciel : congés,
 * accord verbal…). Une ligne par clé de recommandation ; elle revient d'elle-même à `until` ou si sa priorité
 * s'aggrave. Seul `src/lib/rules/dismissals.ts` écrit cette table.
 */
export const recommendationDismissals = pgTable("recommendation_dismissals", {
  key: text("key").primaryKey(),
  rule: text("rule").notNull(),
  title: text("title").notNull(),
  priority: taskPriorityEnum("priority").notNull(),
  reason: text("reason"),
  until: timestamp("until", { withTimezone: true }).notNull(),
  dismissedById: uuid("dismissed_by_id").references(() => users.id, { onDelete: "set null" }),
  dismissedByName: text("dismissed_by_name").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/* ------------------------------------------------------------------ */
/* Marketing : budgets, dépenses, campagnes, contenus                  */
/* ------------------------------------------------------------------ */

export const budgets = pgTable(
  "budgets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    brandId: uuid("brand_id")
      .notNull()
      .references(() => brands.id, { onDelete: "cascade" }),
    year: integer("year").notNull(),
    amount: numeric("amount", { precision: 14, scale: 2 }).notNull(), // budget marketing total
    referenceRevenue: numeric("reference_revenue", { precision: 14, scale: 2 }), // CA de référence
    pctOfRevenue: numeric("pct_of_revenue", { precision: 6, scale: 2 }), // % budget / CA
    notes: text("notes"),
  },
  (t) => [uniqueIndex("budgets_brand_year_uq").on(t.brandId, t.year)],
);

/** Répartition prévisionnelle du budget par catégorie (plan). */
export const budgetLines = pgTable(
  "budget_lines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    brandId: uuid("brand_id")
      .notNull()
      .references(() => brands.id, { onDelete: "cascade" }),
    year: integer("year").notNull(),
    label: text("label").notNull(), // libellé d'origine (ex: "Com digitale", "Influenceuse")
    category: budgetCategoryEnum("category").notNull().default("AUTRES"),
    amount: numeric("amount", { precision: 14, scale: 2 }).notNull(),
  },
  (t) => [index("budget_lines_brand_year_idx").on(t.brandId, t.year)],
);

export const campaigns = pgTable(
  "campaigns",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    brandId: uuid("brand_id")
      .notNull()
      .references(() => brands.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** Nature de la campagne : AWARENESS, ACQUISITION, LANCEMENT, RAMADAN, 360… (voir lib/marketing-shared). */
    type: text("type").notNull().default("AWARENESS"),
    channel: campaignChannelEnum("channel").notNull().default("META"),
    objective: text("objective"),
    startDate: date("start_date"),
    endDate: date("end_date"),
    budget: numeric("budget", { precision: 14, scale: 2 }),
    status: campaignStatusEnum("status").notNull().default("DRAFT"),
    audience: text("audience"),
    message: text("message"),
    offer: text("offer"),
    kpiTarget: text("kpi_target"),
    kpiActual: text("kpi_actual"),
    responsibleId: uuid("responsible_id").references(() => users.id, { onDelete: "set null" }),
    /** Axe du plan marketing (Marketing OS) ; NULL pour les campagnes antérieures au plan, jamais fabriqué. */
    axisId: uuid("axis_id").references((): AnyPgColumn => marketingAxes.id, { onDelete: "set null" }),
    notes: text("notes"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("campaigns_brand_idx").on(t.brandId, t.startDate), index("campaigns_responsible_idx").on(t.responsibleId), index("campaigns_axis_idx").on(t.axisId)],
);

/** Produits poussés par une campagne (référentiel produits existant, pas de duplication). */
export const campaignProducts = pgTable(
  "campaign_products",
  {
    campaignId: uuid("campaign_id").notNull().references(() => campaigns.id, { onDelete: "cascade" }),
    productId: uuid("product_id").notNull().references(() => products.id, { onDelete: "cascade" }),
  },
  (t) => [
    primaryKey({ name: "campaign_products_pk", columns: [t.campaignId, t.productId] }),
    index("campaign_products_product_idx").on(t.productId),
  ],
);

/* ------------------------------------------------------------------ */
/* Régie publicitaire (Meta / TikTok / Google)                         */
/* ------------------------------------------------------------------ */

/** Compte publicitaire + état de synchronisation (import manuel aujourd'hui, API demain). */
export const adAccounts = pgTable(
  "ad_accounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    platform: text("platform").notNull(), // META | TIKTOK | GOOGLE | AUTRE
    name: text("name").notNull(),
    externalId: text("external_id"),
    brandId: uuid("brand_id").references(() => brands.id, { onDelete: "set null" }),
    currency: text("currency").notNull().default("MAD"),
    /** Business Manager propriétaire — un jeton ne couvre que les comptes de son business. */
    businessId: text("business_id"),
    businessName: text("business_name"),
    /** Fuseau du compte publicitaire : les journées de la régie y sont découpées, PAS en Africa/Casablanca. */
    timezone: text("timezone"),
    /** Synchronisation automatique activée (nécessite external_id + un jeton valide). */
    syncEnabled: boolean("sync_enabled").notNull().default(false),
    lastSyncAt: timestamp("last_sync_at", { withTimezone: true }),
    /**
     * Verrou : posé au début d'une synchronisation, levé à la fin. Le cron horaire et le
     * bouton « Actualiser » peuvent tomber en même temps sur le même compte ; sans verrou,
     * deux passages liraient la même fenêtre et doubleraient la consommation de quota.
     */
    syncStartedAt: timestamp("sync_started_at", { withTimezone: true }),
    syncStatus: text("sync_status").notNull().default("MANUAL"), // MANUAL | OK | ERROR
    lastError: text("last_error"),
    importedRows: integer("imported_rows").notNull().default(0),
    /**
     * Rattrapage historique (2023 →). `backfill_cursor` = premier jour du prochain mois à lire ;
     * `null` tant que rien n'a été lancé. Le rattrapage est reprenable : chaque passage lit
     * quelques mois puis avance le curseur, pour tenir dans la durée d'une fonction serveur.
     */
    backfillCursor: date("backfill_cursor"),
    backfillStatus: text("backfill_status").notNull().default("IDLE"), // IDLE | RUNNING | DONE | ERROR
    backfillError: text("backfill_error"),
    backfillUpdatedAt: timestamp("backfill_updated_at", { withTimezone: true }),
    /** Mois refusés par Meta (rétention 37 mois, permission…) : « Historique indisponible pour cette période ». */
    backfillGaps: jsonb("backfill_gaps").$type<{ month: string; reason: string }[]>().notNull().default([]),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("ad_accounts_uq").on(t.platform, t.name),
    // Un compte est identifié par son id de régie, pas par son nom : renommer un compte dans
    // Ads Manager doit mettre à jour la ligne existante, pas en créer une seconde.
    uniqueIndex("ad_accounts_external_uq").on(t.platform, t.externalId),
    index("ad_accounts_brand_idx").on(t.brandId),
  ],
);

/** Une ligne = une journée × une publicité (ou campagne si le fichier n'a pas le détail). */
export const adMetrics = pgTable(
  "ad_metrics",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    date: date("date").notNull(),
    platform: text("platform").notNull(),
    accountId: uuid("account_id").references(() => adAccounts.id, { onDelete: "set null" }),
    brandId: uuid("brand_id").references(() => brands.id, { onDelete: "set null" }),
    campaignId: uuid("campaign_id").references(() => campaigns.id, { onDelete: "set null" }),
    campaignName: text("campaign_name").notNull(),
    adsetName: text("adset_name"),
    adName: text("ad_name"),
    spend: numeric("spend", { precision: 14, scale: 2 }).notNull().default("0"),
    impressions: integer("impressions").notNull().default(0),
    reach: integer("reach").notNull().default(0),
    clicks: integer("clicks").notNull().default(0),
    linkClicks: integer("link_clicks").notNull().default(0),
    landingPageViews: integer("landing_page_views").notNull().default(0),
    leads: integer("leads").notNull().default(0),
    purchases: integer("purchases").notNull().default(0),
    /** Conversations démarrées (Messenger/WhatsApp) — le résultat des campagnes « Messages ». */
    messagingStarted: integer("messaging_started").notNull().default(0),
    revenue: numeric("revenue", { precision: 14, scale: 2 }).notNull().default("0"),
    /** Identifiants Meta/TikTok/Google : stables même si la campagne est renommée dans la régie. */
    externalCampaignId: text("external_campaign_id"),
    externalAdsetId: text("external_adset_id"),
    externalAdId: text("external_ad_id"),
    /** Créative Meta diffusée par la publicité ce jour-là (clé vers `ad_entities` niveau CREATIVE). */
    externalCreativeId: text("external_creative_id"),
    /** Vues vidéo (3 s) et engagements sur la publication : lus dans `actions`, 0 si absents. */
    videoViews: integer("video_views").notNull().default(0),
    postEngagement: integer("post_engagement").notNull().default(0),
    /** Devise d'origine du compte publicitaire (EUR, USD…). `spend` et `revenue` sont TOUJOURS en MAD. */
    currency: text("currency").notNull().default("MAD"),
    /** Montants tels que remontés par la régie, avant conversion — trace d'audit. */
    spendOriginal: numeric("spend_original", { precision: 14, scale: 2 }),
    revenueOriginal: numeric("revenue_original", { precision: 14, scale: 2 }),
    /** Taux appliqué pour obtenir les MAD (1 si la devise est déjà le MAD). Jamais deviné : saisi en Paramètres. */
    fxRate: numeric("fx_rate", { precision: 12, scale: 6 }),
    /** IMPORT (fichier de régie) | API (synchronisation automatique). */
    source: text("source").notNull().default("IMPORT"),
    /** Fenêtre d'attribution demandée à la régie (ex. « 7d_click,1d_view ») : sans elle, un CA n'est pas comparable. */
    attributionWindow: text("attribution_window"),
    /**
     * Journée non close au moment de la lecture. Une ligne partielle n'entre JAMAIS dans une
     * moyenne, un écart ou un CPA de référence : la dépense de la journée est déjà là, les
     * conversions arrivent après. Elle s'affiche à part, avec son heure de relevé.
     */
    isPartial: boolean("is_partial").notNull().default(false),
    /** Heure du dernier relevé de cette ligne — c'est la fraîcheur affichée à l'écran. */
    syncedAt: timestamp("synced_at", { withTimezone: true }),
    dedupeKey: text("dedupe_key").notNull(),
    importId: uuid("import_id").references(() => imports.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("ad_metrics_dedupe_uq").on(t.dedupeKey),
    index("ad_metrics_partial_idx").on(t.date, t.isPartial),
    index("ad_metrics_external_campaign_idx").on(t.platform, t.externalCampaignId),
    index("ad_metrics_source_idx").on(t.accountId, t.date, t.source),
    index("ad_metrics_date_idx").on(t.date),
    index("ad_metrics_brand_idx").on(t.brandId, t.date),
    index("ad_metrics_campaign_idx").on(t.campaignName),
    index("ad_metrics_account_idx").on(t.accountId),
    index("ad_metrics_campaign_id_idx").on(t.campaignId),
    index("ad_metrics_import_idx").on(t.importId),
  ],
);

/**
 * État de diffusion courant d'une campagne de régie — un instantané, pas un historique.
 *
 * `ad_metrics` est le journal des métriques par jour ; il ne dit pas si une campagne tourne
 * encore à cet instant. C'est pourtant la question de la journée en cours : une campagne en
 * pause ou à budget épuisé n'apparaît nulle part dans les chiffres, elle apparaît par son
 * absence. Une ligne par campagne de régie, remplacée à chaque passage.
 */
export const adCampaignStates = pgTable(
  "ad_campaign_states",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    platform: text("platform").notNull(),
    externalCampaignId: text("external_campaign_id").notNull(),
    accountId: uuid("account_id").references(() => adAccounts.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** Ce que l'annonceur a demandé (ACTIVE | PAUSED | ARCHIVED…). */
    status: text("status").notNull(),
    /** Ce que Meta applique réellement — un compte impayé met en pause sans changer `status`. */
    effectiveStatus: text("effective_status"),
    objective: text("objective"),
    /** Budgets convertis en MAD avec le taux saisi, comme les dépenses. Jamais devinés. */
    dailyBudget: numeric("daily_budget", { precision: 14, scale: 2 }),
    lifetimeBudget: numeric("lifetime_budget", { precision: 14, scale: 2 }),
    budgetRemaining: numeric("budget_remaining", { precision: 14, scale: 2 }),
    /** Budget quotidien tel que remonté par la régie, avant conversion — trace d'audit. */
    dailyBudgetOriginal: numeric("daily_budget_original", { precision: 14, scale: 2 }),
    currency: text("currency").notNull().default("MAD"),
    fxRate: numeric("fx_rate", { precision: 12, scale: 6 }),
    startTime: timestamp("start_time", { withTimezone: true }),
    stopTime: timestamp("stop_time", { withTimezone: true }),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("ad_campaign_states_uq").on(t.platform, t.externalCampaignId),
    index("ad_campaign_states_account_idx").on(t.accountId),
  ],
);

/** Enrichissement d'une publicité : format, accroche, produit, contenu du planning éditorial. */
export const adCreatives = pgTable(
  "ad_creatives",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    platform: text("platform").notNull(),
    adName: text("ad_name").notNull(),
    format: text("format"),
    hook: text("hook"),
    productId: uuid("product_id").references(() => products.id, { onDelete: "set null" }),
    contentId: uuid("content_id").references(() => contentItems.id, { onDelete: "set null" }),
    notes: text("notes"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("ad_creatives_uq").on(t.platform, t.adName),
    index("ad_creatives_product_idx").on(t.productId),
    index("ad_creatives_content_idx").on(t.contentId),
  ],
);

/**
 * Rattachement d'une campagne de régie à une campagne COMANET.
 *
 * Une campagne COMANET couvre souvent plusieurs campagnes Meta (prospection + retargeting),
 * et les noms de régie ne suivent aucune convention (« gamarde », « Post: "…" »). On rattache
 * donc sur l'identifiant externe quand il est connu (stable au renommage), sur le nom normalisé
 * sinon — d'où `match_key`, qui porte l'un ou l'autre.
 */
export const campaignAdLinks = pgTable(
  "campaign_ad_links",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    campaignId: uuid("campaign_id").notNull().references(() => campaigns.id, { onDelete: "cascade" }),
    platform: text("platform").notNull(), // META | TIKTOK | GOOGLE
    /** Identifiant de campagne dans la régie, s'il est connu (synchronisation API). */
    externalCampaignId: text("external_campaign_id"),
    /** Libellé au moment du rattachement, pour l'affichage. */
    externalCampaignName: text("external_campaign_name").notNull(),
    /** `external_campaign_id` s'il existe, sinon le nom normalisé. Une campagne de régie ne peut être rattachée qu'une fois. */
    matchKey: text("match_key").notNull(),
    accountId: uuid("account_id").references(() => adAccounts.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("campaign_ad_links_uq").on(t.platform, t.matchKey),
    index("campaign_ad_links_campaign_idx").on(t.campaignId),
    index("campaign_ad_links_account_idx").on(t.accountId),
  ],
);

/* ------------------------------------------------------------------ */
/* Influence                                                           */
/* ------------------------------------------------------------------ */

export const influencers = pgTable(
  "influencers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    instagram: text("instagram"),
    tiktok: text("tiktok"),
    followers: integer("followers"),
    engagementRate: numeric("engagement_rate", { precision: 6, scale: 2 }),
    audience: text("audience"),
    city: text("city"),
    country: text("country").default("Maroc"),
    category: text("category"),
    usualRate: numeric("usual_rate", { precision: 12, scale: 2 }),
    contact: text("contact"),
    active: boolean("active").notNull().default(true),
    notes: text("notes"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("influencers_name_uq").on(sql`lower(${t.name})`)],
);

export const collaborations = pgTable(
  "collaborations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    influencerId: uuid("influencer_id").notNull().references(() => influencers.id, { onDelete: "cascade" }),
    brandId: uuid("brand_id").notNull().references(() => brands.id, { onDelete: "cascade" }),
    productId: uuid("product_id").references(() => products.id, { onDelete: "set null" }),
    campaignId: uuid("campaign_id").references(() => campaigns.id, { onDelete: "set null" }),
    /** Axe du plan marketing (facultatif). */
    axisId: uuid("axis_id").references((): AnyPgColumn => marketingAxes.id, { onDelete: "set null" }),
    /** Début de la collaboration. */
    date: date("date").notNull(),
    /** Fin de la collaboration (bornes incluses) ; NULL = un seul jour. Contrainte : `end_date >= date`. */
    endDate: date("end_date"),
    contentType: text("content_type"),
    stories: integer("stories").notNull().default(0),
    reels: integer("reels").notNull().default(0),
    posts: integer("posts").notNull().default(0),
    fee: numeric("fee", { precision: 12, scale: 2 }).notNull().default("0"),
    productValue: numeric("product_value", { precision: 12, scale: 2 }).notNull().default("0"),
    /** PROSPECT | CONTACTEE | NEGOCIATION | CONFIRMEE | CONTENU_RECU | PUBLIE | ANALYSE | TERMINE */
    status: text("status").notNull().default("PROSPECT"),
    reach: integer("reach"),
    impressions: integer("impressions"),
    views: integer("views"),
    likes: integer("likes"),
    comments: integer("comments"),
    shares: integer("shares"),
    saves: integer("saves"),
    linkClicks: integer("link_clicks"),
    promoCode: text("promo_code"),
    conversions: integer("conversions"),
    attributedRevenue: numeric("attributed_revenue", { precision: 14, scale: 2 }),
    notes: text("notes"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("collaborations_date_idx").on(t.date),
    index("collaborations_influencer_idx").on(t.influencerId),
    index("collaborations_brand_idx").on(t.brandId),
    index("collaborations_campaign_idx").on(t.campaignId),
    index("collaborations_product_idx").on(t.productId),
    index("collaborations_axis_idx").on(t.axisId),
  ],
);

/* ------------------------------------------------------------------ */
/* Activations marketing                                               */
/* ------------------------------------------------------------------ */

/* Référentiels du module Activations : tout est modifiable depuis /parametres/activations. */

export const activationTypes = pgTable("activation_types", {
  key: text("key").primaryKey(),
  label: text("label").notNull(),
  icon: text("icon"),
  sort: integer("sort").notNull().default(0),
  active: boolean("active").notNull().default(true),
  /** Module qui pilote ce type par défaut : `marketing` (équipe marketing) ou `clients` (trade). */
  defaultModule: text("default_module").notNull().default("marketing"),
  defaultBudgetCategory: budgetCategoryEnum("default_budget_category").notNull().default("AUTRES"),
  /** Checklist de préparation par défaut, une entrée par étape. */
  defaultChecklist: jsonb("default_checklist").$type<string[]>().notNull().default([]),
});

export const activationStatuses = pgTable("activation_statuses", {
  key: text("key").primaryKey(),
  label: text("label").notNull(),
  tone: text("tone").notNull().default("gray"),
  sort: integer("sort").notNull().default(0),
  active: boolean("active").notNull().default(true),
  awaitingValidation: boolean("awaiting_validation").notNull().default(false),
  /** Le budget de l'activation est engagé dans le Command Center. */
  isValidated: boolean("is_validated").notNull().default(false),
  isRunning: boolean("is_running").notNull().default(false),
  isDone: boolean("is_done").notNull().default(false),
  isMeasured: boolean("is_measured").notNull().default(false),
  isArchived: boolean("is_archived").notNull().default(false),
  isCancelled: boolean("is_cancelled").notNull().default(false),
});

export const activationStatusTransitions = pgTable(
  "activation_status_transitions",
  {
    fromKey: text("from_key").notNull().references(() => activationStatuses.key, { onDelete: "cascade" }),
    toKey: text("to_key").notNull().references(() => activationStatuses.key, { onDelete: "cascade" }),
    requiresValidator: boolean("requires_validator").notNull().default(false),
    requiresComment: boolean("requires_comment").notNull().default(false),
    label: text("label"),
  },
  (t) => [primaryKey({ columns: [t.fromKey, t.toKey] })],
);

export const activationObjectives = pgTable("activation_objectives", {
  key: text("key").primaryKey(),
  label: text("label").notNull(),
  sort: integer("sort").notNull().default(0),
  active: boolean("active").notNull().default(true),
});

export const activationTargets = pgTable("activation_targets", {
  key: text("key").primaryKey(),
  label: text("label").notNull(),
  sort: integer("sort").notNull().default(0),
  active: boolean("active").notNull().default(true),
});

/** Postes budgétaires d'une activation, chacun rattaché à une catégorie du budget marketing. */
export const activationCostItems = pgTable("activation_cost_items", {
  key: text("key").primaryKey(),
  label: text("label").notNull(),
  budgetCategory: budgetCategoryEnum("budget_category").notNull().default("AUTRES"),
  sort: integer("sort").notNull().default(0),
  active: boolean("active").notNull().default(true),
  /**
   * Le poste devient une dépense marketing quand l'opération est validée. Faux pour « Offre / UG » (migration 0061) :
   * chiffré dans le budget de l'opération et compté dans le seuil de validation, mais les UG d'un BL sont déjà dans le
   * coût des ventes du P&L — le refléter le compterait deux fois.
   */
  reflectsExpense: boolean("reflects_expense").notNull().default(true),
});

/** Catégories d'articles d'inventaire (PLV, échantillon, goodie, print). */
export const inventoryCategories = pgTable("inventory_categories", {
  key: text("key").primaryKey(),
  label: text("label").notNull(),
  budgetCategory: budgetCategoryEnum("budget_category").notNull().default("PLV"),
  sort: integer("sort").notNull().default(0),
  active: boolean("active").notNull().default(true),
});

export type ActivationTemplateDefaults = {
  objectiveKey?: string; targetKey?: string; description?: string;
  /** Jours de préparation avant la date de début. */
  prepOffsetDays?: number;
  /** Durée par défaut, en jours (1 = une journée). */
  durationDays?: number;
  budgetLines?: { costItemKey: string; label?: string; planned?: number }[];
  checklist?: string[];
};

export const activationTemplates = pgTable(
  "activation_templates",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    typeKey: text("type_key").references(() => activationTypes.key, { onDelete: "set null" }),
    brandId: uuid("brand_id").references(() => brands.id, { onDelete: "set null" }),
    defaults: jsonb("defaults").$type<ActivationTemplateDefaults>().notNull().default({}),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("activation_templates_type_idx").on(t.typeKey)],
);

/**
 * Activations marketing hors digital (événement, PLV, sampling, salon…).
 *
 * `type` et `status` sont des CLÉS vers les tables de référence ci-dessus. `brand_id`,
 * `product_id` et `client_id` restent le « principal » (compatibilité des vues existantes),
 * la liste complète vit dans `activation_brands` / `activation_products` / `activation_clients`.
 * Le statut n'est modifié que par `src/lib/activations/workflow.ts`.
 */
export const activations = pgTable(
  "activations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    type: text("type").notNull().default("AUTRE").references(() => activationTypes.key),
    brandId: uuid("brand_id").references(() => brands.id, { onDelete: "set null" }),
    productId: uuid("product_id").references(() => products.id, { onDelete: "set null" }),
    campaignId: uuid("campaign_id").references(() => campaigns.id, { onDelete: "set null" }),
    /** Axe du plan marketing (facultatif). */
    axisId: uuid("axis_id").references((): AnyPgColumn => marketingAxes.id, { onDelete: "set null" }),
    clientId: uuid("client_id").references(() => clients.id, { onDelete: "set null" }),
    /** Début (date de l'activation). */
    date: date("date").notNull(),
    endDate: date("end_date"),
    /** Début de la préparation (checklist). */
    prepDate: date("prep_date"),
    place: text("place"),
    city: text("city"),
    responsibleId: uuid("responsible_id").references(() => users.id, { onDelete: "set null" }),
    validatorId: uuid("validator_id").references(() => users.id, { onDelete: "set null" }),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    /** Texte libre historique (compatibilité) ; l'objectif structuré est `objective_key`. */
    objective: text("objective"),
    objectiveKey: text("objective_key").references(() => activationObjectives.key, { onDelete: "set null" }),
    targetKey: text("target_key").references(() => activationTargets.key, { onDelete: "set null" }),
    description: text("description"),
    templateId: uuid("template_id").references(() => activationTemplates.id, { onDelete: "set null" }),
    /** Animation Terrain liée (lien, jamais une copie). */
    linkedAnimationId: uuid("linked_animation_id").references(() => animations.id, { onDelete: "set null" }),
    /** Offre proposée au client, texte libre (« 10 + 2 », « -15 % sur Gamarde SPF50 ») — migration 0061. */
    offerLabel: text("offer_label"),
    /** Goodies prévus à la création (article × quantité) ; rien ne sort du stock avant le compte rendu. */
    plannedMaterials: jsonb("planned_materials").$type<{ itemId: string; quantity: number }[]>().notNull().default([]),
    /** Somme des lignes budgétaires prévues (maintenue par `src/lib/activations/budget.ts`). */
    budgetPlanned: numeric("budget_planned", { precision: 14, scale: 2 }).notNull().default("0"),
    status: text("status").notNull().default("IDEE").references(() => activationStatuses.key),
    /* Résultats saisis après l'activation — légers, jamais obligatoires. */
    participants: integer("participants"),
    leads: integer("leads"),
    samples: integer("samples"),
    newClients: integer("new_clients"),
    pharmaciesReached: integer("pharmacies_reached"),
    ordersOnSite: integer("orders_on_site"),
    ordersAmount: numeric("orders_amount", { precision: 14, scale: 2 }),
    pressMentions: integer("press_mentions"),
    /** CA réellement mesuré (commandes prises sur place, code promo…). Jamais estimé. */
    attributedRevenue: numeric("attributed_revenue", { precision: 14, scale: 2 }),
    results: text("results"),
    publishedLink: text("published_link"),
    resultsAt: timestamp("results_at", { withTimezone: true }),
    notes: text("notes"),
    validatedAt: timestamp("validated_at", { withTimezone: true }),
    measuredAt: timestamp("measured_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("activations_date_idx").on(t.date),
    index("activations_status_idx").on(t.status, t.date),
    index("activations_type_idx").on(t.type),
    index("activations_city_idx").on(t.city),
    index("activations_brand_idx").on(t.brandId),
    index("activations_product_idx").on(t.productId),
    index("activations_campaign_idx").on(t.campaignId),
    index("activations_axis_idx").on(t.axisId),
    index("activations_client_idx").on(t.clientId),
    index("activations_responsible_idx").on(t.responsibleId),
    index("activations_validator_idx").on(t.validatorId),
    index("activations_created_by_idx").on(t.createdById),
    index("activations_animation_idx").on(t.linkedAnimationId),
  ],
);

export const activationBrands = pgTable(
  "activation_brands",
  {
    activationId: uuid("activation_id").notNull().references(() => activations.id, { onDelete: "cascade" }),
    brandId: uuid("brand_id").notNull().references(() => brands.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.activationId, t.brandId] }), index("activation_brands_brand_idx").on(t.brandId)],
);

export const activationProducts = pgTable(
  "activation_products",
  {
    activationId: uuid("activation_id").notNull().references(() => activations.id, { onDelete: "cascade" }),
    productId: uuid("product_id").notNull().references(() => products.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.activationId, t.productId] }), index("activation_products_product_idx").on(t.productId)],
);

export const activationClients = pgTable(
  "activation_clients",
  {
    activationId: uuid("activation_id").notNull().references(() => activations.id, { onDelete: "cascade" }),
    clientId: uuid("client_id").notNull().references(() => clients.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.activationId, t.clientId] }), index("activation_clients_client_idx").on(t.clientId)],
);

export const activationContributors = pgTable(
  "activation_contributors",
  {
    activationId: uuid("activation_id").notNull().references(() => activations.id, { onDelete: "cascade" }),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.activationId, t.userId] }), index("activation_contributors_user_idx").on(t.userId)],
);

/**
 * Lignes budgétaires d'une activation : prévu (proposition), engagé (devis / bon de commande),
 * dépensé (facture). Chaque ligne est reflétée dans `marketing_expenses` par
 * `src/lib/activations/budget.ts` (`activation_ref = 'LINE:<id>'`) dès que l'activation est validée.
 */
export const activationBudgetLines = pgTable(
  "activation_budget_lines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    activationId: uuid("activation_id").notNull().references(() => activations.id, { onDelete: "cascade" }),
    costItemKey: text("cost_item_key").notNull().references(() => activationCostItems.key),
    /** Marque imputée (par défaut la marque principale de l'activation). */
    brandId: uuid("brand_id").references(() => brands.id, { onDelete: "set null" }),
    label: text("label").notNull(),
    planned: numeric("planned", { precision: 14, scale: 2 }).notNull().default("0"),
    committed: numeric("committed", { precision: 14, scale: 2 }).notNull().default("0"),
    spent: numeric("spent", { precision: 14, scale: 2 }).notNull().default("0"),
    supplier: text("supplier"),
    quoteRef: text("quote_ref"),
    invoiceRef: text("invoice_ref"),
    date: date("date"),
    notes: text("notes"),
    sort: integer("sort").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("activation_budget_lines_activation_idx").on(t.activationId, t.sort), index("activation_budget_lines_brand_idx").on(t.brandId)],
);

export const activationChecklistItems = pgTable(
  "activation_checklist_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    activationId: uuid("activation_id").notNull().references(() => activations.id, { onDelete: "cascade" }),
    label: text("label").notNull(),
    done: boolean("done").notNull().default(false),
    doneAt: timestamp("done_at", { withTimezone: true }),
    doneById: uuid("done_by_id").references(() => users.id, { onDelete: "set null" }),
    dueDate: date("due_date"),
    assigneeId: uuid("assignee_id").references(() => users.id, { onDelete: "set null" }),
    sort: integer("sort").notNull().default(0),
  },
  (t) => [
    index("activation_checklist_activation_idx").on(t.activationId, t.sort),
    index("activation_checklist_assignee_idx").on(t.assigneeId),
    index("activation_checklist_done_by_idx").on(t.doneById),
  ],
);

export const activationComments = pgTable(
  "activation_comments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    activationId: uuid("activation_id").notNull().references(() => activations.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    body: text("body").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("activation_comments_activation_idx").on(t.activationId, t.createdAt), index("activation_comments_user_idx").on(t.userId)],
);

/** Historique des statuts d'une activation : qui, quand, commentaire. Jamais purgé. */
export const activationStatusHistory = pgTable(
  "activation_status_history",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    activationId: uuid("activation_id").notNull().references(() => activations.id, { onDelete: "cascade" }),
    fromStatus: text("from_status"),
    toStatus: text("to_status").notNull(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    comment: text("comment"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("activation_status_history_activation_idx").on(t.activationId, t.createdAt), index("activation_status_history_user_idx").on(t.userId)],
);

/* ------------------------------------------------------------------ */
/* Inventaire matériel (PLV, échantillons, goodies, print)             */
/* ------------------------------------------------------------------ */

/**
 * Article d'inventaire. `stock` est le stock courant, maintenu à chaque mouvement dans la
 * même transaction (`src/lib/activations/inventory.ts`). Distinct des échantillons médicaux
 * des délégués (`sample_movements`), qui suivent une logique par délégué.
 */
export const inventoryItems = pgTable(
  "inventory_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    sku: text("sku"),
    categoryKey: text("category_key").notNull().references(() => inventoryCategories.key),
    brandId: uuid("brand_id").references(() => brands.id, { onDelete: "set null" }),
    productId: uuid("product_id").references(() => products.id, { onDelete: "set null" }),
    unit: text("unit").notNull().default("pièce"),
    unitCost: numeric("unit_cost", { precision: 12, scale: 2 }).notNull().default("0"),
    stock: integer("stock").notNull().default(0),
    alertThreshold: integer("alert_threshold"),
    location: text("location"),
    notes: text("notes"),
    active: boolean("active").notNull().default(true),
    importId: uuid("import_id").references(() => imports.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("inventory_items_name_uq").on(sql`lower(${t.name})`, sql`coalesce(${t.brandId}, '00000000-0000-0000-0000-000000000000'::uuid)`),
    index("inventory_items_brand_idx").on(t.brandId),
    index("inventory_items_product_idx").on(t.productId),
    index("inventory_items_category_idx").on(t.categoryKey),
    index("inventory_items_import_idx").on(t.importId),
  ],
);

/**
 * Mouvement signé : ENTREE (+), SORTIE (−, liée à une activation ou libre), AJUSTEMENT (±), TRANSFERT (− chez qui donne,
 * + chez qui reçoit, deux lignes reliées par `transfer_id`). `holder_user_id` NULL = stock central (migration 0062) :
 * `inventory_items.stock` est le stock central, le stock d'une personne est la somme de ses mouvements.
 */
export const inventoryMovements = pgTable(
  "inventory_movements",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    itemId: uuid("item_id").notNull().references(() => inventoryItems.id, { onDelete: "cascade" }),
    type: text("type").notNull(), // ENTREE | SORTIE | AJUSTEMENT
    quantity: integer("quantity").notNull(),
    unitCost: numeric("unit_cost", { precision: 12, scale: 2 }),
    activationId: uuid("activation_id").references(() => activations.id, { onDelete: "set null" }),
    clientId: uuid("client_id").references(() => clients.id, { onDelete: "set null" }),
    reason: text("reason"),
    date: date("date").notNull(),
    /** Ligne de BL qui a fait sortir l'article (migration 0052). */
    documentLineId: uuid("document_line_id").references((): AnyPgColumn => salesDocumentLines.id, { onDelete: "restrict" }),
    /** Contre-mouvement : annulation du mouvement visé (BL annulé). */
    reversalOf: uuid("reversal_of").references((): AnyPgColumn => inventoryMovements.id, { onDelete: "restrict" }),
    /** Détenteur du stock mouvementé : NULL = stock central, sinon la personne (animatrice) qui a les goodies en main. */
    holderUserId: uuid("holder_user_id").references(() => users.id, { onDelete: "restrict" }),
    /** Les deux lignes d'un même transfert partagent cet identifiant. */
    transferId: uuid("transfer_id"),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    importId: uuid("import_id").references(() => imports.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("inventory_movements_item_idx").on(t.itemId, t.date),
    index("inventory_movements_holder_idx").on(t.holderUserId, t.itemId).where(sql`${t.holderUserId} is not null`),
    index("inventory_movements_transfer_idx").on(t.transferId).where(sql`${t.transferId} is not null`),
    index("inventory_movements_document_line_idx").on(t.documentLineId),
    index("inventory_movements_activation_idx").on(t.activationId),
    index("inventory_movements_client_idx").on(t.clientId),
    index("inventory_movements_user_idx").on(t.createdById),
    index("inventory_movements_import_idx").on(t.importId),
  ],
);

/** Matériel consommé par une activation : article × quantité, valorisé au coût du moment. */
export const activationMaterials = pgTable(
  "activation_materials",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    activationId: uuid("activation_id").notNull().references(() => activations.id, { onDelete: "cascade" }),
    itemId: uuid("item_id").notNull().references(() => inventoryItems.id, { onDelete: "cascade" }),
    quantity: integer("quantity").notNull(),
    unitCost: numeric("unit_cost", { precision: 12, scale: 2 }).notNull().default("0"),
    movementId: uuid("movement_id").references(() => inventoryMovements.id, { onDelete: "set null" }),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("activation_materials_activation_idx").on(t.activationId),
    index("activation_materials_item_idx").on(t.itemId),
    index("activation_materials_movement_idx").on(t.movementId),
    index("activation_materials_user_idx").on(t.createdById),
  ],
);

export const marketingExpenses = pgTable(
  "marketing_expenses",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    brandId: uuid("brand_id")
      .notNull()
      .references(() => brands.id, { onDelete: "cascade" }),
    campaignId: uuid("campaign_id").references(() => campaigns.id, { onDelete: "set null" }),
    activationId: uuid("activation_id").references(() => activations.id, { onDelete: "set null" }),
    /** Origine dans l'activation (`LINE:<id>`) : synchronisation idempotente. */
    activationRef: text("activation_ref"),
    collaborationId: uuid("collaboration_id").references(() => collaborations.id, { onDelete: "set null" }),
    /** Action du plan marketing que cette dépense réalise (Marketing OS) ; NULL pour les dépenses antérieures. */
    actionId: uuid("action_id").references((): AnyPgColumn => marketingActions.id, { onDelete: "set null" }),
    productId: uuid("product_id").references(() => products.id, { onDelete: "set null" }),
    /*
     * Charge d'échantillon née d'un BL de sortie marketing (migration 0052) — seul écrivain :
     * `src/lib/gestion/marketing-outputs.ts`. Client servi et nature de la sortie (ANIMATION, MEDICAL…).
     */
    documentLineId: uuid("document_line_id").references((): AnyPgColumn => salesDocumentLines.id, { onDelete: "restrict" }),
    clientId: uuid("client_id").references((): AnyPgColumn => clients.id, { onDelete: "set null" }),
    outputNature: text("output_nature"),
    /** Charge du matériel marketing née d'une facture fournisseur (migration 0062) — seul écrivain : `recordMaterialPurchaseCharges()`. */
    purchaseLineId: uuid("purchase_line_id").references((): AnyPgColumn => purchaseDocumentLines.id, { onDelete: "restrict" }),
    category: budgetCategoryEnum("category").notNull(),
    label: text("label").notNull(),
    amount: numeric("amount", { precision: 14, scale: 2 }).notNull(),
    status: expenseStatusEnum("status").notNull().default("PLANNED"),
    date: date("date").notNull(),
    attributedRevenue: numeric("attributed_revenue", { precision: 14, scale: 2 }), // CA attribué (ROI)
    conversions: integer("conversions"), // pour CPA
    notes: text("notes"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("expenses_brand_date_idx").on(t.brandId, t.date),
    index("marketing_expenses_campaign_idx").on(t.campaignId),
    index("marketing_expenses_activation_idx").on(t.activationId),
    uniqueIndex("marketing_expenses_activation_ref_uq").on(t.activationId, t.activationRef).where(sql`${t.activationRef} is not null`),
    index("marketing_expenses_collaboration_idx").on(t.collaborationId),
    index("marketing_expenses_product_idx").on(t.productId),
    index("marketing_expenses_action_idx").on(t.actionId),
    uniqueIndex("marketing_expenses_document_line_uq").on(t.documentLineId).where(sql`${t.documentLineId} is not null`),
    uniqueIndex("marketing_expenses_purchase_line_uq").on(t.purchaseLineId).where(sql`${t.purchaseLineId} is not null`),
    index("marketing_expenses_client_idx").on(t.clientId),
  ],
);

/**
 * Contenus du planning éditorial.
 *
 * Plateforme, format, objectif et statut sont des CLÉS vers les tables de référence
 * (`content_platforms`, `content_formats`, `content_objectives`, `content_statuses`),
 * modifiables depuis /parametres. Le cycle de vie est piloté par `content_status_transitions`
 * et la fonction unique `transition()` de `src/lib/content/workflow.ts`.
 * Un contenu archivé n'est jamais supprimé : il garde brief, fichiers et historique.
 */
export const contentItems = pgTable(
  "content_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    date: date("date").notNull(),
    publishTime: time("publish_time"),
    /** Date de livraison du livrable, distincte de la date de publication. */
    deadline: date("deadline"),
    brandId: uuid("brand_id")
      .notNull()
      .references(() => brands.id, { onDelete: "cascade" }),
    /** Produit principal ; la liste complète vit dans `content_products`. */
    productId: uuid("product_id").references(() => products.id, { onDelete: "set null" }),
    title: text("title").notNull(),
    format: text("format").references(() => contentFormats.key, { onDelete: "set null" }),
    platform: text("platform").references(() => contentPlatforms.key, { onDelete: "set null" }),
    objective: text("objective").references(() => contentObjectives.key, { onDelete: "set null" }),
    /** Brief libre (V1) — conservé comme « notes de brief ». */
    brief: text("brief"),
    keyMessage: text("key_message"),
    angle: text("angle"),
    hook: text("hook"),
    caption: text("caption"),
    hashtags: text("hashtags"),
    cta: text("cta"),
    constraints: text("constraints"),
    mandatoryMentions: text("mandatory_mentions"),
    forbiddenClaims: text("forbidden_claims"),
    /** Références / inspirations : [{ url, label }]. Les images uploadées vont dans `content_assets` (kind REFERENCE). */
    references: jsonb("references").$type<{ url: string; label?: string }[]>().notNull().default([]),
    deliverables: text("deliverables"),
    templateId: uuid("template_id").references(() => briefTemplates.id, { onDelete: "set null" }),
    responsibleId: uuid("responsible_id").references(() => users.id, { onDelete: "set null" }),
    validatorId: uuid("validator_id").references(() => users.id, { onDelete: "set null" }),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    status: text("status").notNull().default("IDEE").references(() => contentStatuses.key),
    campaignId: uuid("campaign_id").references((): any => campaigns.id, { onDelete: "set null" }),
    activationId: uuid("activation_id").references((): any => activations.id, { onDelete: "set null" }),
    influencerId: uuid("influencer_id").references((): any => influencers.id, { onDelete: "set null" }),
    /** Axe du plan marketing (facultatif) ; un contenu peut servir plusieurs campagnes, l'axe reste unique. */
    axisId: uuid("axis_id").references((): AnyPgColumn => marketingAxes.id, { onDelete: "set null" }),
    budget: numeric("budget", { precision: 12, scale: 2 }),
    /** Lien du post publié. */
    link: text("link"),
    /** Performance saisie à la main (facultative) en attendant les connecteurs. */
    reach: integer("reach"),
    engagement: integer("engagement"),
    perfNotes: text("perf_notes"),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("content_date_idx").on(t.date),
    index("content_items_brand_idx").on(t.brandId),
    index("content_items_brand_date_idx").on(t.brandId, t.date),
    index("content_items_status_idx").on(t.status),
    index("content_items_platform_idx").on(t.platform),
    index("content_items_deadline_idx").on(t.deadline),
    index("content_items_product_idx").on(t.productId),
    index("content_items_responsible_idx").on(t.responsibleId),
    index("content_items_validator_idx").on(t.validatorId),
    index("content_items_created_by_idx").on(t.createdById),
    index("content_items_template_idx").on(t.templateId),
    index("content_items_campaign_idx").on(t.campaignId),
    index("content_items_activation_idx").on(t.activationId),
    index("content_items_influencer_idx").on(t.influencerId),
    index("content_items_axis_idx").on(t.axisId),
  ],
);

/* Référentiels du planning éditorial (configurables dans /parametres) */

export const contentPlatforms = pgTable("content_platforms", {
  key: text("key").primaryKey(),
  label: text("label").notNull(),
  icon: text("icon"),
  sort: integer("sort").notNull().default(0),
  active: boolean("active").notNull().default(true),
  specs: jsonb("specs").$type<{ ratios?: string[]; maxDurationSec?: number; notes?: string }>().notNull().default({}),
});

export const contentFormats = pgTable("content_formats", {
  key: text("key").primaryKey(),
  label: text("label").notNull(),
  sort: integer("sort").notNull().default(0),
  active: boolean("active").notNull().default(true),
  defaultDeliverable: text("default_deliverable"),
});

export const contentObjectives = pgTable("content_objectives", {
  key: text("key").primaryKey(),
  label: text("label").notNull(),
  sort: integer("sort").notNull().default(0),
  active: boolean("active").notNull().default(true),
});

export const contentStatuses = pgTable("content_statuses", {
  key: text("key").primaryKey(),
  label: text("label").notNull(),
  tone: text("tone").notNull().default("gray"),
  sort: integer("sort").notNull().default(0),
  active: boolean("active").notNull().default(true),
  isPublished: boolean("is_published").notNull().default(false),
  isArchived: boolean("is_archived").notNull().default(false),
  awaitingValidation: boolean("awaiting_validation").notNull().default(false),
  inProduction: boolean("in_production").notNull().default(false),
});

export const contentStatusTransitions = pgTable(
  "content_status_transitions",
  {
    fromKey: text("from_key").notNull().references(() => contentStatuses.key, { onDelete: "cascade" }),
    toKey: text("to_key").notNull().references(() => contentStatuses.key, { onDelete: "cascade" }),
    requiresValidator: boolean("requires_validator").notNull().default(false),
    requiresComment: boolean("requires_comment").notNull().default(false),
    label: text("label"),
  },
  (t) => [primaryKey({ columns: [t.fromKey, t.toKey] })],
);

export type BriefTemplateDefaults = {
  keyMessage?: string; angle?: string; hook?: string; caption?: string; hashtags?: string; cta?: string;
  constraints?: string; mandatoryMentions?: string; forbiddenClaims?: string; deliverables?: string; deadlineOffsetDays?: number;
};

export const briefTemplates = pgTable(
  "brief_templates",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    brandId: uuid("brand_id").references(() => brands.id, { onDelete: "set null" }),
    objectiveKey: text("objective_key").references(() => contentObjectives.key, { onDelete: "set null" }),
    platformKey: text("platform_key").references(() => contentPlatforms.key, { onDelete: "set null" }),
    formatKey: text("format_key").references(() => contentFormats.key, { onDelete: "set null" }),
    defaults: jsonb("defaults").$type<BriefTemplateDefaults>().notNull().default({}),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("brief_templates_brand_idx").on(t.brandId)],
);

export const brandValidators = pgTable(
  "brand_validators",
  {
    brandId: uuid("brand_id").notNull().references(() => brands.id, { onDelete: "cascade" }),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.brandId, t.userId] }), index("brand_validators_user_idx").on(t.userId)],
);

export const contentProducts = pgTable(
  "content_products",
  {
    contentId: uuid("content_id").notNull().references(() => contentItems.id, { onDelete: "cascade" }),
    productId: uuid("product_id").notNull().references(() => products.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.contentId, t.productId] }), index("content_products_product_idx").on(t.productId)],
);

/** Historique des changements de statut : qui, quand, commentaire. Jamais purgé. */
export const contentStatusHistory = pgTable(
  "content_status_history",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    contentId: uuid("content_id").notNull().references(() => contentItems.id, { onDelete: "cascade" }),
    fromStatus: text("from_status"),
    toStatus: text("to_status").notNull(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    comment: text("comment"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("content_status_history_content_idx").on(t.contentId, t.createdAt), index("content_status_history_user_idx").on(t.userId)],
);

export const contentComments = pgTable(
  "content_comments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    contentId: uuid("content_id").notNull().references(() => contentItems.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    body: text("body").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("content_comments_content_idx").on(t.contentId, t.createdAt), index("content_comments_user_idx").on(t.userId)],
);

/**
 * Fichiers versionnés (livrables, références, devis, factures, photos…). Le fichier est stocké
 * en base (`data`). Table polymorphe : exactement un propriétaire parmi contenu, activation,
 * article d'inventaire (contrainte `content_assets_owner_ck`). Seul `src/lib/content/assets.ts`
 * lit ou écrit `data`.
 */
export const contentAssets = pgTable(
  "content_assets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    contentId: uuid("content_id").references(() => contentItems.id, { onDelete: "cascade" }),
    activationId: uuid("activation_id").references(() => activations.id, { onDelete: "cascade" }),
    inventoryItemId: uuid("inventory_item_id").references(() => inventoryItems.id, { onDelete: "cascade" }),
    /** Fichier de la société (LOGO | CACHET), imprimé sur les pièces. */
    companySlot: text("company_slot"),
    /** PDF figé d'une pièce de vente validée. */
    salesDocumentId: uuid("sales_document_id").references((): AnyPgColumn => salesDocuments.id, { onDelete: "cascade" }),
    purchaseDocumentId: uuid("purchase_document_id").references((): AnyPgColumn => purchaseDocuments.id, { onDelete: "cascade" }),
    kind: text("kind").notNull().default("LIVRABLE"), // BRIEF | LIVRABLE | REFERENCE | DEVIS | FACTURE | VISUEL | PHOTO | COMPTE_RENDU
    name: text("name").notNull(),
    mime: text("mime").notNull().default("application/octet-stream"),
    size: integer("size").notNull().default(0),
    version: integer("version").notNull().default(1),
    data: customType<{ data: Buffer; driverData: Buffer }>({ dataType() { return "bytea"; } })("data"),
    uploadedById: uuid("uploaded_by_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("content_assets_content_idx").on(t.contentId, t.kind, t.version),
    index("content_assets_activation_idx").on(t.activationId, t.kind, t.version),
    index("content_assets_inventory_idx").on(t.inventoryItemId, t.kind, t.version),
    index("content_assets_user_idx").on(t.uploadedById),
    index("content_assets_company_idx").on(t.companySlot, t.kind, t.version),
    index("content_assets_sales_document_idx").on(t.salesDocumentId, t.kind, t.version),
    index("content_assets_purchase_document_idx").on(t.purchaseDocumentId, t.kind, t.version),
    check("content_assets_owner_ck", sql`((${t.contentId} is not null)::int + (${t.activationId} is not null)::int + (${t.inventoryItemId} is not null)::int + (${t.companySlot} is not null)::int + (${t.salesDocumentId} is not null)::int + (${t.purchaseDocumentId} is not null)::int) = 1`),
  ],
);

/* ------------------------------------------------------------------ */
/* Notifications in-app                                                */
/* ------------------------------------------------------------------ */

export const notifications = pgTable(
  "notifications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    title: text("title").notNull(),
    body: text("body"),
    href: text("href"),
    entityType: text("entity_type"),
    entityId: uuid("entity_id"),
    readAt: timestamp("read_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("notifications_user_unread_idx").on(t.userId, t.readAt, t.createdAt)],
);

/* ------------------------------------------------------------------ */
/* Event Engine                                                        */
/* ------------------------------------------------------------------ */

/**
 * Journal des faits métier et de leur traitement.
 *
 * Ce n'est ni un cache de KPI ni un stock de recommandations : les chiffres du cockpit et
 * les cartes de l'Action Center restent calculés à la lecture depuis les tables sources.
 * Cette table enregistre qu'un fait s'est produit, quand, à cause de quoi, et où en est son
 * traitement — ce qu'aucune règle évaluée à la lecture ne peut reconstituer.
 *
 * `dedupeKey` porte l'identifiant de l'entité (`ANIMATION_COMPLETED:<animation_id>`), pas la
 * clé naturelle jour|ville|POS|animatrice : renommer un point de vente ne doit pas créer un
 * second événement. Une correction réutilise la même clé, incrémente `revision` et repasse
 * `status` à `pending`.
 *
 * Ne pas confondre avec `audit_logs` (qui a modifié quoi) ni avec `regulatory_events`
 * (journal métier d'un dossier réglementaire, descriptif et non déclencheur).
 */
export const events = pgTable(
  "events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** ANIMATION_COMPLETED — un seul type dans cette phase. */
    type: text("type").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: uuid("entity_id"),
    dedupeKey: text("dedupe_key").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
    /** saisie_terrain | import_animations */
    source: text("source").notNull(),
    /** Temps métier : la date de l'animation, pas celle de la saisie. */
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    /** Temps technique : quand la ligne a été écrite. */
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /** pending | processing | done | failed | obsolete */
    status: text("status").notNull().default("pending"),
    processedAt: timestamp("processed_at", { withTimezone: true }),
    attempts: integer("attempts").notNull().default(0),
    error: text("error"),
    /** Incrémentée à chaque ré-émission (animation corrigée). */
    revision: integer("revision").notNull().default(1),
  },
  (t) => [
    uniqueIndex("events_dedupe_uq").on(t.dedupeKey),
    index("events_pending_idx").on(t.status, t.createdAt),
    index("events_entity_idx").on(t.entityType, t.entityId),
    index("events_type_idx").on(t.type, t.occurredAt),
  ],
);

/**
 * Ce qu'un événement a déclenché : quelle règle, quel verdict, quelle tâche.
 *
 * `detail` conserve la couverture AVANT et APRÈS le fait, les seuils appliqués et les unités
 * qui ont provoqué le mouvement. C'est la trace du franchissement de seuil : une règle
 * évaluée à la lecture sait qu'un produit est sous le seuil, jamais depuis quand ni pourquoi.
 */
export const eventConsequences = pgTable(
  "event_consequences",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    eventId: uuid("event_id").notNull().references(() => events.id, { onDelete: "cascade" }),
    /** Identifiant de la règle évaluée, tel qu'enregistré dans `src/lib/rules`. */
    ruleId: text("rule_id").notNull(),
    /** no_risk | already_at_risk | threshold_crossed | task_created | task_existing | task_flagged */
    outcome: text("outcome").notNull(),
    /** Clé de recommandation de l'Action Center (ex. `stock-coverage:<product_id>`). */
    recommendationKey: text("recommendation_key"),
    taskId: uuid("task_id").references(() => tasks.id, { onDelete: "set null" }),
    entityType: text("entity_type"),
    entityId: uuid("entity_id"),
    detail: jsonb("detail").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("event_consequences_event_idx").on(t.eventId),
    index("event_consequences_task_idx").on(t.taskId),
    index("event_consequences_entity_idx").on(t.entityType, t.entityId, t.createdAt),
    // Retraitement d'un même événement : une conséquence par (événement, règle, entité).
    uniqueIndex("event_consequences_uq").on(t.eventId, t.ruleId, t.entityId),
  ],
);

/* ------------------------------------------------------------------ */
/* Objectifs & paramètres                                              */
/* ------------------------------------------------------------------ */

export const objectives = pgTable(
  "objectives",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    brandId: uuid("brand_id").references(() => brands.id, { onDelete: "cascade" }), // null = COMANET global
    productId: uuid("product_id").references(() => products.id, { onDelete: "cascade" }), // objectif produit (facultatif)
    /** Objectif d'un client (CRM, migration 0045) : CA HT sell-in, marque facultative, jamais de produit. NULL = objectif marque / COMANET. */
    clientId: uuid("client_id").references(() => clients.id, { onDelete: "cascade" }),
    year: integer("year").notNull(),
    month: integer("month"), // 1..12, null = objectif annuel
    amount: numeric("amount", { precision: 14, scale: 2 }).notNull(), // CA HT
    units: numeric("units", { precision: 12, scale: 2 }), // unités (facultatif)
  },
  (t) => [
    uniqueIndex("objectives_scope_uq").on(
      sql`coalesce(${t.brandId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
      sql`coalesce(${t.productId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
      sql`coalesce(${t.clientId}, '00000000-0000-0000-0000-000000000000'::uuid)`,
      t.year,
      sql`coalesce(${t.month}, 0)`,
    ),
    index("objectives_brand_idx").on(t.brandId),
    index("objectives_product_idx").on(t.productId),
    index("objectives_client_idx").on(t.clientId).where(sql`client_id is not null`),
  ],
);

export const settings = pgTable("settings", {
  key: varchar("key", { length: 100 }).primaryKey(),
  value: jsonb("value").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/* ------------------------------------------------------------------ */
/* Analytics marketing transverse (Phase 4)                            */
/* ------------------------------------------------------------------ */

/*
 * Couche de faits alimentée depuis les modules existants par `src/lib/analytics-marketing/refresh.ts`.
 * Aucun second référentiel : les faits pointent vers `brands`, `products`, `campaigns`, `clients`.
 * Seuls les canaux (`dim_channel`), leurs correspondances (`channel_mappings`) et le calendrier
 * (`dim_period`) sont nouveaux. `fact_sales` est une VUE SQL (voir la migration 0017), lue en SQL brut.
 */

/** Référentiel des canaux marketing — modifiable dans /parametres/analytics. */
export const dimChannel = pgTable("dim_channel", {
  key: text("key").primaryKey(),
  label: text("label").notNull(),
  /** DIGITAL_PAID | ORGANIC | INFLUENCE | TERRAIN | EVENT | TRADE | PRESCRIPTION | PRODUCTION | OTHER */
  family: text("family").notNull().default("OTHER"),
  /** Résultat « propre » du canal (clé de `metrics_definitions`) : base du coût par résultat. */
  resultMetric: text("result_metric"),
  /** Résultat de repli quand le principal est à zéro sur la période. */
  fallbackResultMetric: text("fallback_result_metric"),
  color: text("color").notNull().default("#64748b"),
  sort: integer("sort").notNull().default(0),
  active: boolean("active").notNull().default(true),
});

/** Comment chaque source se range dans un canal. `source_key = '*'` : toute la source. */
export const channelMappings = pgTable(
  "channel_mappings",
  {
    /** BUDGET_CATEGORY | AD_PLATFORM | CONTENT_PLATFORM | ACTIVATION_TYPE | COLLABORATION | ANIMATION | SAMPLE */
    sourceKind: text("source_kind").notNull(),
    sourceKey: text("source_key").notNull(),
    channelKey: text("channel_key").notNull().references(() => dimChannel.key, { onDelete: "restrict" }),
  },
  (t) => [primaryKey({ columns: [t.sourceKind, t.sourceKey] })],
);

/** Calendrier jour (2024 → 2028) : jointures de tendance et détection des mois sans import. */
export const dimPeriod = pgTable(
  "dim_period",
  {
    day: date("day").primaryKey(),
    month: text("month").notNull(),
    quarter: text("quarter").notNull(),
    year: integer("year").notNull(),
    isoWeek: text("iso_week").notNull(),
    monthStart: date("month_start").notNull(),
    isMonthEnd: boolean("is_month_end").notNull(),
  },
  (t) => [index("dim_period_month_idx").on(t.month)],
);

/**
 * Une ligne = une dépense × jour × marque × produit, après répartition.
 * Reconstruite par `source_kind` ; `source_id` mène à la ligne d'origine (lien « corriger »).
 * Un montant NULL est « non mesurable » — jamais 0 par défaut.
 */
export const factMarketingSpend = pgTable(
  "fact_marketing_spend",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    day: date("day").notNull(),
    brandId: uuid("brand_id").notNull().references(() => brands.id, { onDelete: "cascade" }),
    productId: uuid("product_id").references(() => products.id, { onDelete: "set null" }),
    city: text("city"),
    campaignId: uuid("campaign_id").references(() => campaigns.id, { onDelete: "set null" }),
    channelKey: text("channel_key").notNull().references(() => dimChannel.key, { onDelete: "restrict" }),
    subChannel: text("sub_channel"),
    budgetCategory: budgetCategoryEnum("budget_category").notNull().default("AUTRES"),
    /** AD_METRIC | EXPENSE | ACTIVATION_LINE | COLLABORATION | CONTENT | ANIMATION | SAMPLE */
    sourceKind: text("source_kind").notNull(),
    sourceId: uuid("source_id").notNull(),
    sourceLabel: text("source_label"),
    /** Pourquoi un montant manque (ex. COUT_NON_MESURE). */
    sourceRef: text("source_ref"),
    planned: numeric("planned", { precision: 14, scale: 2 }),
    committed: numeric("committed", { precision: 14, scale: 2 }),
    spent: numeric("spent", { precision: 14, scale: 2 }),
    /** Quote-part appliquée à la ligne d'origine et sa base : PRORATA_SALES | EQUAL | DECLARED | NONE. */
    share: numeric("share", { precision: 8, scale: 6 }).notNull().default("1"),
    shareBasis: text("share_basis").notNull().default("NONE"),
    isPartial: boolean("is_partial").notNull().default(false),
    /** MEASURED (régie, code promo, saisie) | NONE. */
    attributionMode: text("attribution_mode").notNull().default("NONE"),
    attributedRevenue: numeric("attributed_revenue", { precision: 14, scale: 2 }),
    refreshedAt: timestamp("refreshed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("fms_day_idx").on(t.day),
    index("fms_brand_day_idx").on(t.brandId, t.day),
    index("fms_channel_day_idx").on(t.channelKey, t.day),
    index("fms_product_day_idx").on(t.productId, t.day),
    index("fms_campaign_idx").on(t.campaignId),
    index("fms_source_idx").on(t.sourceKind, t.sourceId),
    index("fms_city_idx").on(t.city),
  ],
);

/** Une ligne = un résultat mesuré × type (clé de `metrics_definitions`), même grain que les dépenses. */
export const factMarketingResult = pgTable(
  "fact_marketing_result",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    day: date("day").notNull(),
    brandId: uuid("brand_id").notNull().references(() => brands.id, { onDelete: "cascade" }),
    productId: uuid("product_id").references(() => products.id, { onDelete: "set null" }),
    city: text("city"),
    campaignId: uuid("campaign_id").references(() => campaigns.id, { onDelete: "set null" }),
    channelKey: text("channel_key").notNull().references(() => dimChannel.key, { onDelete: "restrict" }),
    subChannel: text("sub_channel"),
    sourceKind: text("source_kind").notNull(),
    sourceId: uuid("source_id").notNull(),
    sourceLabel: text("source_label"),
    resultKey: text("result_key").notNull(),
    value: numeric("value", { precision: 16, scale: 2 }).notNull(),
    share: numeric("share", { precision: 8, scale: 6 }).notNull().default("1"),
    /** MEASURED | DECLARED (saisi à la main). */
    measurement: text("measurement").notNull().default("MEASURED"),
    isPartial: boolean("is_partial").notNull().default(false),
    refreshedAt: timestamp("refreshed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("fmr_day_idx").on(t.day),
    index("fmr_brand_day_idx").on(t.brandId, t.day),
    index("fmr_channel_key_idx").on(t.channelKey, t.resultKey, t.day),
    index("fmr_product_day_idx").on(t.productId, t.day),
    index("fmr_source_idx").on(t.sourceKind, t.sourceId),
  ],
);

/**
 * Dictionnaire des métriques : libellé, unité, sens, seuils, mode d'attribution.
 * La formule est documentaire ; le calcul vit dans `src/lib/analytics-marketing/metrics.ts`
 * et un test vérifie que chaque clé a sa fonction.
 */
export const metricsDefinitions = pgTable("metrics_definitions", {
  key: text("key").primaryKey(),
  label: text("label").notNull(),
  description: text("description"),
  formula: text("formula").notNull(),
  /** MAD | PCT | RATIO | COUNT | MULTIPLE | SCORE | POINTS */
  unit: text("unit").notNull(),
  /** HIGHER_BETTER | LOWER_BETTER | NEUTRAL */
  direction: text("direction").notNull().default("NEUTRAL"),
  /** MEASURED | CORRELATION | NONE — affiché à côté du chiffre. */
  attribution: text("attribution").notNull().default("NONE"),
  source: text("source").notNull(),
  /** MONEY | SALES | RESULT | RETURN | COMPOSITE */
  family: text("family").notNull().default("RESULT"),
  warnThreshold: numeric("warn_threshold", { precision: 14, scale: 4 }),
  alertThreshold: numeric("alert_threshold", { precision: 14, scale: 4 }),
  sort: integer("sort").notNull().default(0),
  active: boolean("active").notNull().default(true),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Journal des rafraîchissements de la couche de faits — la fraîcheur affichée à l'écran. */
export const analyticsRefreshLog = pgTable(
  "analytics_refresh_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sourceKind: text("source_kind").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    spendRows: integer("spend_rows").notNull().default(0),
    resultRows: integer("result_rows").notNull().default(0),
    ok: boolean("ok").notNull().default(false),
    error: text("error"),
    /** IMPORT | SYNC | WORKFLOW | CRON | MANUAL */
    triggeredBy: text("triggered_by").notNull().default("MANUAL"),
  },
  (t) => [index("analytics_refresh_log_source_idx").on(t.sourceKind, t.startedAt)],
);

/* ------------------------------------------------------------------ */
/* Copilote IA                                                         */
/* ------------------------------------------------------------------ */

/*
 * Le copilote lit la donnée métier par des outils typés et n'écrit QUE dans ces tables
 * (plus une insertion dans `tasks` au statut PROPOSED et un brouillon dans `ai_reports`).
 * `tests/ai/read-only.test.ts` interdit toute autre écriture depuis `src/lib/ai/`.
 */

export const aiConversations = pgTable(
  "ai_conversations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    title: text("title"),
    /** Module ou page d'où la conversation a été ouverte (ex. « terrain », « /marketing/budgets »). */
    contextModule: text("context_module"),
    contextPath: text("context_path"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("ai_conversations_user_idx").on(t.userId, t.updatedAt)],
);

export const aiMessages = pgTable(
  "ai_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    conversationId: uuid("conversation_id").notNull().references(() => aiConversations.id, { onDelete: "cascade" }),
    /** user | assistant */
    role: text("role").notNull(),
    content: text("content").notNull(),
    /** Appels d'outils de ce tour (nom, paramètres, résumé du résultat). */
    toolCalls: jsonb("tool_calls"),
    tokensIn: integer("tokens_in").notNull().default(0),
    tokensOut: integer("tokens_out").notNull().default(0),
    cacheReadTokens: integer("cache_read_tokens").notNull().default(0),
    model: text("model"),
    latencyMs: integer("latency_ms"),
    /** chat | explain | brief | plan | report */
    surface: text("surface").notNull().default("chat"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("ai_messages_conversation_idx").on(t.conversationId, t.createdAt), index("ai_messages_created_idx").on(t.createdAt)],
);

/** Journal de chaque appel d'outil : qui, quel outil, quels paramètres, durée, nombre de lignes. */
export const aiToolCalls = pgTable(
  "ai_tool_calls",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    messageId: uuid("message_id").references(() => aiMessages.id, { onDelete: "set null" }),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    tool: text("tool").notNull(),
    params: jsonb("params"),
    durationMs: integer("duration_ms").notNull().default(0),
    rowCount: integer("row_count").notNull().default(0),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("ai_tool_calls_user_idx").on(t.userId, t.createdAt), index("ai_tool_calls_tool_idx").on(t.tool)],
);

/** Réponses mises en cache : « Expliquer » (1 h par combinaison de filtres), brief du matin (1 jour par personne). */
export const aiCache = pgTable(
  "ai_cache",
  {
    key: text("key").primaryKey(),
    surface: text("surface").notNull(),
    content: text("content").notNull(),
    model: text("model"),
    tokensIn: integer("tokens_in").notNull().default(0),
    tokensOut: integer("tokens_out").notNull().default(0),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("ai_cache_expires_idx").on(t.expiresAt)],
);

/** Plan d'exécution « Détailler » d'une recommandation de l'Action Center, par clé stable. */
export const aiActionPlans = pgTable("ai_action_plans", {
  recKey: text("rec_key").primaryKey(),
  contentMd: text("content_md").notNull(),
  model: text("model"),
  createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Brouillons de rapports (COMANET WEEKLY, MONTHLY BRAND REVIEW) validables par la direction. */
export const aiReports = pgTable(
  "ai_reports",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** WEEKLY | MONTHLY_BRAND_REVIEW */
    type: text("type").notNull(),
    brandId: uuid("brand_id").references(() => brands.id, { onDelete: "set null" }),
    periodStart: date("period_start").notNull(),
    periodEnd: date("period_end").notNull(),
    title: text("title").notNull(),
    contentMd: text("content_md").notNull(),
    /** Outils appelés et périodes citées : chaque section du rapport indique sa source. */
    sources: jsonb("sources"),
    /** DRAFT | VALIDATED | ARCHIVED */
    status: text("status").notNull().default("DRAFT"),
    model: text("model"),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    validatedById: uuid("validated_by_id").references(() => users.id, { onDelete: "set null" }),
    validatedAt: timestamp("validated_at", { withTimezone: true }),
    /** Rapport annoncé à la direction (`notifyNewReports()`). NULL = pas encore notifié, y compris un rapport d'agent écrit en base. */
    notifiedAt: timestamp("notified_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("ai_reports_type_idx").on(t.type, t.periodStart), index("ai_reports_brand_idx").on(t.brandId)],
);

/* ------------------------------------------------------------------ */
/* Relations (pour les requêtes relationnelles drizzle)                */
/* ------------------------------------------------------------------ */

export const brandsRelations = relations(brands, ({ many }) => ({
  products: many(products),
  budgets: many(budgets),
  budgetLines: many(budgetLines),
  campaigns: many(campaigns),
  expenses: many(marketingExpenses),
}));

export const productsRelations = relations(products, ({ one, many }) => ({
  brand: one(brands, { fields: [products.brandId], references: [brands.id] }),
  sales: many(sales),
  regulatoryFiles: many(regulatoryFiles),
}));

export const clientsRelations = relations(clients, ({ many }) => ({
  sales: many(sales),
  animations: many(animations),
}));

export const salesRelations = relations(sales, ({ one }) => ({
  client: one(clients, { fields: [sales.clientId], references: [clients.id] }),
  product: one(products, { fields: [sales.productId], references: [products.id] }),
}));

export const animationsRelations = relations(animations, ({ one, many }) => ({
  client: one(clients, { fields: [animations.clientId], references: [clients.id] }),
  animatrice: one(users, { fields: [animations.animatriceId], references: [users.id] }),
  brand: one(brands, { fields: [animations.brandId], references: [brands.id] }),
  lines: many(animationLines),
}));

export const animationLinesRelations = relations(animationLines, ({ one }) => ({
  animation: one(animations, { fields: [animationLines.animationId], references: [animations.id] }),
  product: one(products, { fields: [animationLines.productId], references: [products.id] }),
}));

export const regulatoryRelations = relations(regulatoryFiles, ({ one, many }) => ({
  product: one(products, { fields: [regulatoryFiles.productId], references: [products.id] }),
  brand: one(brands, { fields: [regulatoryFiles.brandId], references: [brands.id] }),
  responsible: one(users, { fields: [regulatoryFiles.responsibleId], references: [users.id] }),
  events: many(regulatoryEvents),
}));

export const campaignRelations = relations(campaigns, ({ one, many }) => ({
  brand: one(brands, { fields: [campaigns.brandId], references: [brands.id] }),
  responsible: one(users, { fields: [campaigns.responsibleId], references: [users.id] }),
  products: many(campaignProducts),
  expenses: many(marketingExpenses),
  collaborations: many(collaborations),
  activations: many(activations),
  adLinks: many(campaignAdLinks),
}));

export const campaignAdLinkRelations = relations(campaignAdLinks, ({ one }) => ({
  campaign: one(campaigns, { fields: [campaignAdLinks.campaignId], references: [campaigns.id] }),
  account: one(adAccounts, { fields: [campaignAdLinks.accountId], references: [adAccounts.id] }),
}));

export const campaignProductsRelations = relations(campaignProducts, ({ one }) => ({
  campaign: one(campaigns, { fields: [campaignProducts.campaignId], references: [campaigns.id] }),
  product: one(products, { fields: [campaignProducts.productId], references: [products.id] }),
}));

export const influencerRelations = relations(influencers, ({ many }) => ({
  collaborations: many(collaborations),
}));

export const collaborationRelations = relations(collaborations, ({ one }) => ({
  influencer: one(influencers, { fields: [collaborations.influencerId], references: [influencers.id] }),
  brand: one(brands, { fields: [collaborations.brandId], references: [brands.id] }),
  product: one(products, { fields: [collaborations.productId], references: [products.id] }),
  campaign: one(campaigns, { fields: [collaborations.campaignId], references: [campaigns.id] }),
}));

export const activationRelations = relations(activations, ({ one, many }) => ({
  brand: one(brands, { fields: [activations.brandId], references: [brands.id] }),
  product: one(products, { fields: [activations.productId], references: [products.id] }),
  campaign: one(campaigns, { fields: [activations.campaignId], references: [campaigns.id] }),
  client: one(clients, { fields: [activations.clientId], references: [clients.id] }),
  responsible: one(users, { fields: [activations.responsibleId], references: [users.id] }),
  validator: one(users, { fields: [activations.validatorId], references: [users.id] }),
  typeRef: one(activationTypes, { fields: [activations.type], references: [activationTypes.key] }),
  statusRef: one(activationStatuses, { fields: [activations.status], references: [activationStatuses.key] }),
  template: one(activationTemplates, { fields: [activations.templateId], references: [activationTemplates.id] }),
  linkedAnimation: one(animations, { fields: [activations.linkedAnimationId], references: [animations.id] }),
  brands: many(activationBrands),
  products: many(activationProducts),
  clients: many(activationClients),
  contributors: many(activationContributors),
  budgetLines: many(activationBudgetLines),
  checklist: many(activationChecklistItems),
  comments: many(activationComments),
  history: many(activationStatusHistory),
  materials: many(activationMaterials),
}));

export const activationBrandsRelations = relations(activationBrands, ({ one }) => ({
  activation: one(activations, { fields: [activationBrands.activationId], references: [activations.id] }),
  brand: one(brands, { fields: [activationBrands.brandId], references: [brands.id] }),
}));
export const activationProductsRelations = relations(activationProducts, ({ one }) => ({
  activation: one(activations, { fields: [activationProducts.activationId], references: [activations.id] }),
  product: one(products, { fields: [activationProducts.productId], references: [products.id] }),
}));
export const activationClientsRelations = relations(activationClients, ({ one }) => ({
  activation: one(activations, { fields: [activationClients.activationId], references: [activations.id] }),
  client: one(clients, { fields: [activationClients.clientId], references: [clients.id] }),
}));
export const activationContributorsRelations = relations(activationContributors, ({ one }) => ({
  activation: one(activations, { fields: [activationContributors.activationId], references: [activations.id] }),
  user: one(users, { fields: [activationContributors.userId], references: [users.id] }),
}));
export const activationBudgetLinesRelations = relations(activationBudgetLines, ({ one }) => ({
  activation: one(activations, { fields: [activationBudgetLines.activationId], references: [activations.id] }),
  costItem: one(activationCostItems, { fields: [activationBudgetLines.costItemKey], references: [activationCostItems.key] }),
  brand: one(brands, { fields: [activationBudgetLines.brandId], references: [brands.id] }),
}));
export const activationChecklistItemsRelations = relations(activationChecklistItems, ({ one }) => ({
  activation: one(activations, { fields: [activationChecklistItems.activationId], references: [activations.id] }),
  assignee: one(users, { fields: [activationChecklistItems.assigneeId], references: [users.id] }),
}));
export const activationCommentsRelations = relations(activationComments, ({ one }) => ({
  activation: one(activations, { fields: [activationComments.activationId], references: [activations.id] }),
  user: one(users, { fields: [activationComments.userId], references: [users.id] }),
}));
export const activationStatusHistoryRelations = relations(activationStatusHistory, ({ one }) => ({
  activation: one(activations, { fields: [activationStatusHistory.activationId], references: [activations.id] }),
  user: one(users, { fields: [activationStatusHistory.userId], references: [users.id] }),
}));
export const activationMaterialsRelations = relations(activationMaterials, ({ one }) => ({
  activation: one(activations, { fields: [activationMaterials.activationId], references: [activations.id] }),
  item: one(inventoryItems, { fields: [activationMaterials.itemId], references: [inventoryItems.id] }),
  movement: one(inventoryMovements, { fields: [activationMaterials.movementId], references: [inventoryMovements.id] }),
}));
export const inventoryItemsRelations = relations(inventoryItems, ({ one, many }) => ({
  category: one(inventoryCategories, { fields: [inventoryItems.categoryKey], references: [inventoryCategories.key] }),
  brand: one(brands, { fields: [inventoryItems.brandId], references: [brands.id] }),
  product: one(products, { fields: [inventoryItems.productId], references: [products.id] }),
  movements: many(inventoryMovements),
}));
export const inventoryMovementsRelations = relations(inventoryMovements, ({ one }) => ({
  item: one(inventoryItems, { fields: [inventoryMovements.itemId], references: [inventoryItems.id] }),
  activation: one(activations, { fields: [inventoryMovements.activationId], references: [activations.id] }),
  client: one(clients, { fields: [inventoryMovements.clientId], references: [clients.id] }),
}));

export const adMetricsRelations = relations(adMetrics, ({ one }) => ({
  account: one(adAccounts, { fields: [adMetrics.accountId], references: [adAccounts.id] }),
  brand: one(brands, { fields: [adMetrics.brandId], references: [brands.id] }),
  campaign: one(campaigns, { fields: [adMetrics.campaignId], references: [campaigns.id] }),
}));

export const regulatoryEventsRelations = relations(regulatoryEvents, ({ one }) => ({
  file: one(regulatoryFiles, { fields: [regulatoryEvents.fileId], references: [regulatoryFiles.id] }),
  user: one(users, { fields: [regulatoryEvents.userId], references: [users.id] }),
}));

export const eventsRelations = relations(events, ({ many }) => ({
  consequences: many(eventConsequences),
}));

export const eventConsequencesRelations = relations(eventConsequences, ({ one }) => ({
  event: one(events, { fields: [eventConsequences.eventId], references: [events.id] }),
  task: one(tasks, { fields: [eventConsequences.taskId], references: [tasks.id] }),
}));

export const tasksRelations = relations(tasks, ({ one, many }) => ({
  assignee: one(users, { fields: [tasks.assigneeId], references: [users.id] }),
  createdBy: one(users, { fields: [tasks.createdById], references: [users.id] }),
  brand: one(brands, { fields: [tasks.brandId], references: [brands.id] }),
  comments: many(taskComments),
}));

export const taskCommentsRelations = relations(taskComments, ({ one }) => ({
  task: one(tasks, { fields: [taskComments.taskId], references: [tasks.id] }),
  user: one(users, { fields: [taskComments.userId], references: [users.id] }),
}));

export const expensesRelations = relations(marketingExpenses, ({ one }) => ({
  brand: one(brands, { fields: [marketingExpenses.brandId], references: [brands.id] }),
  campaign: one(campaigns, { fields: [marketingExpenses.campaignId], references: [campaigns.id] }),
  action: one(marketingActions, { fields: [marketingExpenses.actionId], references: [marketingActions.id] }),
}));

export const contentRelations = relations(contentItems, ({ one }) => ({
  brand: one(brands, { fields: [contentItems.brandId], references: [brands.id] }),
  product: one(products, { fields: [contentItems.productId], references: [products.id] }),
  responsible: one(users, { fields: [contentItems.responsibleId], references: [users.id] }),
}));

export const usersRelations = relations(users, ({ one, many }) => ({
  manager: one(users, { fields: [users.managerId], references: [users.id], relationName: "manager" }),
  roles: many(userRoles),
  scopes: many(userScopes),
}));

export const rolesRelations = relations(roles, ({ many }) => ({
  permissions: many(rolePermissions),
  users: many(userRoles),
}));

export const rolePermissionsRelations = relations(rolePermissions, ({ one }) => ({
  role: one(roles, { fields: [rolePermissions.roleId], references: [roles.id] }),
}));

export const userRolesRelations = relations(userRoles, ({ one }) => ({
  user: one(users, { fields: [userRoles.userId], references: [users.id] }),
  role: one(roles, { fields: [userRoles.roleId], references: [roles.id] }),
}));

export const userScopesRelations = relations(userScopes, ({ one }) => ({
  user: one(users, { fields: [userScopes.userId], references: [users.id] }),
}));

export const auditLogsRelations = relations(auditLogs, ({ one }) => ({
  actor: one(users, { fields: [auditLogs.actorId], references: [users.id] }),
}));

export const medicalDelegatesRelations = relations(medicalDelegates, ({ one, many }) => ({
  user: one(users, { fields: [medicalDelegates.userId], references: [users.id] }),
  manager: one(users, { fields: [medicalDelegates.managerId], references: [users.id] }),
  sectors: many(medicalDelegateSectors),
}));

export const medicalDelegateSectorsRelations = relations(medicalDelegateSectors, ({ one }) => ({
  delegate: one(medicalDelegates, { fields: [medicalDelegateSectors.delegateId], references: [medicalDelegates.id] }),
  sector: one(medicalSectors, { fields: [medicalDelegateSectors.sectorId], references: [medicalSectors.id] }),
}));

export const doctorsRelations = relations(doctors, ({ one, many }) => ({
  specialty: one(medicalSpecialties, { fields: [doctors.specialtyId], references: [medicalSpecialties.id] }),
  sector: one(medicalSectors, { fields: [doctors.sectorId], references: [medicalSectors.id] }),
  delegate: one(users, { fields: [doctors.delegateId], references: [users.id] }),
  visits: many(doctorVisits),
}));

export const doctorVisitsRelations = relations(doctorVisits, ({ one, many }) => ({
  doctor: one(doctors, { fields: [doctorVisits.doctorId], references: [doctors.id] }),
  delegate: one(users, { fields: [doctorVisits.delegateId], references: [users.id] }),
  products: many(visitProducts),
  samples: many(visitSamples),
}));

export const visitProductsRelations = relations(visitProducts, ({ one }) => ({
  visit: one(doctorVisits, { fields: [visitProducts.visitId], references: [doctorVisits.id] }),
  product: one(products, { fields: [visitProducts.productId], references: [products.id] }),
}));

export const visitSamplesRelations = relations(visitSamples, ({ one }) => ({
  visit: one(doctorVisits, { fields: [visitSamples.visitId], references: [doctorVisits.id] }),
  product: one(products, { fields: [visitSamples.productId], references: [products.id] }),
}));

export const sampleMovementsRelations = relations(sampleMovements, ({ one }) => ({
  delegate: one(users, { fields: [sampleMovements.delegateId], references: [users.id] }),
  product: one(products, { fields: [sampleMovements.productId], references: [products.id] }),
  visit: one(doctorVisits, { fields: [sampleMovements.visitId], references: [doctorVisits.id] }),
}));

/* ------------------------------------------------------------------ */
/* Types                                                               */
/* ------------------------------------------------------------------ */

export type User = typeof users.$inferSelect;
export type Brand = typeof brands.$inferSelect;
export type Product = typeof products.$inferSelect;
export type Client = typeof clients.$inferSelect;
export type ClientLegalEntity = typeof clientLegalEntities.$inferSelect;
export type Sale = typeof sales.$inferSelect;
export type StockSnapshot = typeof stockSnapshots.$inferSelect;
export type ClientStockReading = typeof clientStockReadings.$inferSelect;
export type ClientStockChannel = (typeof clientStockChannelEnum.enumValues)[number];
export type Animation = typeof animations.$inferSelect;
export type RegulatoryFile = typeof regulatoryFiles.$inferSelect;
export type RegulatoryEvent = typeof regulatoryEvents.$inferSelect;
export type AnimationObjective = typeof animationObjectives.$inferSelect;
export type Campaign = typeof campaigns.$inferSelect;
export type AdAccount = typeof adAccounts.$inferSelect;
export type AdMetric = typeof adMetrics.$inferSelect;
export type CampaignAdLink = typeof campaignAdLinks.$inferSelect;
export type Influencer = typeof influencers.$inferSelect;
export type Collaboration = typeof collaborations.$inferSelect;
export type Activation = typeof activations.$inferSelect;
export type ActivationType = typeof activationTypes.$inferSelect;
export type ActivationStatus = typeof activationStatuses.$inferSelect;
export type ActivationTemplate = typeof activationTemplates.$inferSelect;
export type ActivationBudgetLine = typeof activationBudgetLines.$inferSelect;
export type ActivationChecklistItem = typeof activationChecklistItems.$inferSelect;
export type InventoryItem = typeof inventoryItems.$inferSelect;
export type InventoryMovement = typeof inventoryMovements.$inferSelect;
export type Task = typeof tasks.$inferSelect;
export type MarketingExpense = typeof marketingExpenses.$inferSelect;
export type ContentItem = typeof contentItems.$inferSelect;
export type Import = typeof imports.$inferSelect;
export type BudgetLine = typeof budgetLines.$inferSelect;
export type Objective = typeof objectives.$inferSelect;
export type ClientVisit = typeof clientVisits.$inferSelect;
export type MedicalSpecialty = typeof medicalSpecialties.$inferSelect;
export type MedicalSector = typeof medicalSectors.$inferSelect;
export type MedicalDelegate = typeof medicalDelegates.$inferSelect;
export type Doctor = typeof doctors.$inferSelect;
export type DoctorVisit = typeof doctorVisits.$inferSelect;
export type SampleMovement = typeof sampleMovements.$inferSelect;
export type VisitEvent = typeof visitEvents.$inferSelect;
export type EventRow = typeof events.$inferSelect;
export type EventConsequence = typeof eventConsequences.$inferSelect;

export type Role = typeof roles.$inferSelect;
export type RolePermission = typeof rolePermissions.$inferSelect;
export type UserScope = typeof userScopes.$inferSelect;
export type AuditLog = typeof auditLogs.$inferSelect;
export type UserPermissionRow = typeof userPermissions.$inferSelect;
export type UserFlagsRow = typeof userFlags.$inferSelect;
export type RoleTemplate = typeof roleTemplates.$inferSelect;
export type RoleTemplatePermission = typeof roleTemplatePermissions.$inferSelect;
export type PermissionAuditLog = typeof permissionAuditLogs.$inferSelect;
export type UserDataScope = (typeof userDataScopeEnum.enumValues)[number];

export type UserRole = (typeof userRoleEnum.enumValues)[number];
export type DataScope = (typeof dataScopeEnum.enumValues)[number];
export type TaskStatus = (typeof taskStatusEnum.enumValues)[number];
export type TaskPriority = (typeof taskPriorityEnum.enumValues)[number];
export type BudgetCategory = (typeof budgetCategoryEnum.enumValues)[number];
/** Clé de `content_statuses` (référentiel en base, plus un enum). */
export type ContentStatus = string;
export type ContentPlatform = typeof contentPlatforms.$inferSelect;
export type ContentFormat = typeof contentFormats.$inferSelect;
export type ContentObjective = typeof contentObjectives.$inferSelect;
export type ContentStatusRow = typeof contentStatuses.$inferSelect;
export type ContentStatusTransition = typeof contentStatusTransitions.$inferSelect;
export type BriefTemplate = typeof briefTemplates.$inferSelect;
export type ContentAsset = typeof contentAssets.$inferSelect;
export type Notification = typeof notifications.$inferSelect;
export type RegulatoryStatus = (typeof regulatoryStatusEnum.enumValues)[number];
export type DoctorStatus = (typeof doctorStatusEnum.enumValues)[number];
export type DoctorPotential = (typeof doctorPotentialEnum.enumValues)[number];
export type MedicalVisitStatus = (typeof medicalVisitStatusEnum.enumValues)[number];
export type DoctorInterest = (typeof doctorInterestEnum.enumValues)[number];
export type SampleMovementType = (typeof sampleMovementTypeEnum.enumValues)[number];

/* ------------------------------------------------------------------ */
/* Ads Command Center : catalogue des objets de régie, mémoire, journal */
/* ------------------------------------------------------------------ */

/**
 * Catalogue des objets publicitaires (campagne, ensemble, publicité, créative), y compris
 * archivés. `ad_metrics` ne porte que des noms ; c'est ici que vivent l'objectif, les dates,
 * le texte et le format de la créative, le produit rattaché et les étiquettes de contenu.
 * Une ligne par (plateforme, niveau, identifiant de régie), remplacée à chaque catalogage.
 */
export const adEntities = pgTable(
  "ad_entities",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    platform: text("platform").notNull(),
    level: text("level").notNull(), // CAMPAIGN | ADSET | AD | CREATIVE
    externalId: text("external_id").notNull(),
    accountId: uuid("account_id").references(() => adAccounts.id, { onDelete: "cascade" }),
    /** Parent direct (ensemble → campagne, publicité → ensemble, créative → publicité). */
    parentExternalId: text("parent_external_id"),
    externalCampaignId: text("external_campaign_id"),
    externalAdsetId: text("external_adset_id"),
    externalCreativeId: text("external_creative_id"),
    name: text("name").notNull(),
    status: text("status"),
    effectiveStatus: text("effective_status"),
    objective: text("objective"),
    createdTime: timestamp("created_time", { withTimezone: true }),
    startTime: timestamp("start_time", { withTimezone: true }),
    stopTime: timestamp("stop_time", { withTimezone: true }),
    /** Créative : texte principal, titre, visuel. Vides pour les autres niveaux. */
    title: text("title"),
    body: text("body"),
    thumbnailUrl: text("thumbnail_url"),
    imageUrl: text("image_url"),
    videoId: text("video_id"),
    objectType: text("object_type"), // VIDEO | PHOTO | SHARE | CAROUSEL…
    callToAction: text("call_to_action"),
    linkUrl: text("link_url"),
    /** Marque et produit du référentiel existant. AUTO = déduit du texte ; MANUAL = corrigé à la main (jamais écrasé). */
    brandId: uuid("brand_id").references(() => brands.id, { onDelete: "set null" }),
    productId: uuid("product_id").references(() => products.id, { onDelete: "set null" }),
    productSource: text("product_source"), // AUTO | MANUAL
    /** Étiquettes de contenu : { format, angle, hook, offer, contentType }. `tags_source` MANUAL protège une correction. */
    tags: jsonb("tags").$type<Record<string, string>>().notNull().default({}),
    tagsSource: text("tags_source").notNull().default("AUTO"),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("ad_entities_uq").on(t.platform, t.level, t.externalId),
    index("ad_entities_account_idx").on(t.accountId, t.level),
    index("ad_entities_campaign_idx").on(t.externalCampaignId),
    index("ad_entities_product_idx").on(t.productId),
    index("ad_entities_brand_idx").on(t.brandId),
  ],
);

/**
 * Journal des passages de synchronisation et de rattrapage : ce que l'écran affiche comme
 * « dernière synchronisation réussie », et ce que le diagnostic relit pour expliquer une panne.
 */
export const adSyncLog = pgTable(
  "ad_sync_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    accountId: uuid("account_id").references(() => adAccounts.id, { onDelete: "cascade" }),
    mode: text("mode").notNull(), // full | intraday | backfill | entities
    since: date("since"),
    until: date("until"),
    rows: integer("rows").notNull().default(0),
    ok: boolean("ok").notNull(),
    error: text("error"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    finishedAt: timestamp("finished_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("ad_sync_log_account_idx").on(t.accountId, t.finishedAt)],
);

/**
 * Mémoire marketing : phrases apprises des données publicitaires (« les créatives témoignage
 * fonctionnent pour Auracos »), avec leurs preuves et leur confiance. Recalculée par le moteur ;
 * jamais saisie à la main, jamais inventée sans preuve. Lisible par le copilote.
 */
export const adMemory = pgTable(
  "ad_memory",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    key: text("key").notNull().unique(),
    scope: text("scope").notNull(), // BRAND | PRODUCT | CROSS_BRAND | SEASON | FORMAT | ANGLE
    brandId: uuid("brand_id").references(() => brands.id, { onDelete: "cascade" }),
    productId: uuid("product_id").references(() => products.id, { onDelete: "cascade" }),
    statement: text("statement").notNull(),
    evidence: jsonb("evidence").$type<Record<string, unknown>>().notNull().default({}),
    confidence: integer("confidence").notNull().default(0),
    computedAt: timestamp("computed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("ad_memory_brand_idx").on(t.brandId), index("ad_memory_scope_idx").on(t.scope)],
);

/* ------------------------------------------------------------------------------------------------
 * P&L de gestion (migration 0031). Le CA direct et les commissions de prestation sont lus dans
 * `sales` selon `settings.pnl` ; seuls ce qui n'existe nulle part ailleurs est saisi ici : les charges
 * (ponctuelles ou mensuelles) et les ventes en bloc aux distributeurs (Cospharma à l'arrivage).
 * Calculs : `src/lib/pnl-shared.ts` (pur) + `src/lib/pnl.ts` (lecture).
 * ---------------------------------------------------------------------------------------------- */

/** Postes de charges, rangés par famille du P&L (COMMERCIAL, PERSONNEL, STRUCTURE, FINANCIER, IMPOTS). */
export const pnlChargeCategories = pgTable("pnl_charge_categories", {
  key: text("key").primaryKey(),
  label: text("label").notNull(),
  grp: text("grp").notNull(),
  sort: integer("sort").notNull().default(100),
  active: boolean("active").notNull().default(true),
});

/** Charge : PONCTUELLE (le mois de `start_month`) ou MENSUELLE (de `start_month` à `end_month` inclus, ouverte si vide). */
export const pnlCharges = pgTable(
  "pnl_charges",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    categoryKey: text("category_key").notNull().references(() => pnlChargeCategories.key, { onUpdate: "cascade" }),
    label: text("label").notNull(),
    amount: numeric("amount", { precision: 14, scale: 2 }).notNull(),
    recurrence: text("recurrence").notNull().default("PONCTUELLE"),
    startMonth: date("start_month").notNull(),
    endMonth: date("end_month"),
    /** Charge propre à une marque (animatrice dédiée…) : entre dans la contribution de la marque. */
    brandId: uuid("brand_id").references(() => brands.id, { onDelete: "set null" }),
    notes: text("notes"),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("pnl_charges_start_idx").on(t.startMonth)],
);

/** Vente en bloc à un distributeur (stock vendu à Cospharma dès réception) : CA HT et coût d'achat de l'arrivage. */
export const pnlBulkSales = pgTable(
  "pnl_bulk_sales",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    date: date("date").notNull(),
    brandId: uuid("brand_id").notNull().references(() => brands.id, { onDelete: "cascade" }),
    clientId: uuid("client_id").references(() => clients.id, { onDelete: "set null" }),
    label: text("label").notNull(),
    quantity: numeric("quantity", { precision: 14, scale: 3 }),
    amountHt: numeric("amount_ht", { precision: 14, scale: 2 }).notNull(),
    /** Coût d'achat (de revient) de la marchandise vendue ; vide = non renseigné, jamais estimé. */
    costAmount: numeric("cost_amount", { precision: 14, scale: 2 }),
    discountPct: numeric("discount_pct", { precision: 5, scale: 2 }),
    notes: text("notes"),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("pnl_bulk_sales_date_idx").on(t.date)],
);

/* ------------------------------------------------------------------------------------------------
 * Marketing Operating System (migration 0044). Un plan marketing ne duplique rien : son budget est la ligne
 * `budgets` (marque × année), son CA objectif la ligne `objectives` annuelle, son allocation par canal les
 * `budget_lines`. Il n'ajoute que ce qui n'existe nulle part : les objectifs qualitatifs, les axes
 * stratégiques, le plan mensuel, les actions budgétées (1:1 avec une tâche) et le statut humain d'une décision.
 * Logique : `src/lib/marketing-plan/` (plan, allocation, actions) et `src/lib/decisions/` (couche unifiée).
 * ---------------------------------------------------------------------------------------------- */

export const marketingPlanStatusEnum = pgEnum("marketing_plan_status", ["DRAFT", "ACTIVE", "CLOSED"]);
export const marketingActionSourceEnum = pgEnum("marketing_action_source", ["PLAN", "DECISION", "MANUAL", "GENERATOR"]);
export const marketingDecisionStatusEnum = pgEnum("marketing_decision_status", ["PROPOSED", "APPROVED", "REJECTED", "EXECUTED", "MEASURED", "EXPIRED"]);

export const marketingPlans = pgTable(
  "marketing_plans",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    brandId: uuid("brand_id").notNull().references(() => brands.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    periodStart: date("period_start").notNull(),
    periodEnd: date("period_end").notNull(),
    /** Année de rattachement : `budgets`, `budget_lines` et `objectives` (mois NULL) de cette année portent le budget et le CA objectif. */
    year: integer("year").notNull(),
    status: marketingPlanStatusEnum("status").notNull().default("DRAFT"),
    notes: text("notes"),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("marketing_plans_brand_year_idx").on(t.brandId, t.year), index("marketing_plans_created_by_idx").on(t.createdById)],
);

/** Objectifs du plan (CA, sell-out, volume, acquisition, notoriété, lancement, gamme, canal). Clés dans `marketing-plan/shared.ts`. */
export const marketingPlanObjectives = pgTable(
  "marketing_plan_objectives",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    planId: uuid("plan_id").notNull().references(() => marketingPlans.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    label: text("label").notNull(),
    /** Cible chiffrée (facultative) dans l'unité `unit` ; NULL = objectif qualitatif. */
    target: numeric("target", { precision: 14, scale: 2 }),
    /** MAD | UNITS | PCT | COUNT */
    unit: text("unit").notNull().default("MAD"),
    productId: uuid("product_id").references(() => products.id, { onDelete: "set null" }),
    notes: text("notes"),
    sort: integer("sort").notNull().default(0),
  },
  (t) => [index("marketing_plan_objectives_plan_idx").on(t.planId), index("marketing_plan_objectives_product_idx").on(t.productId)],
);

/** Axe stratégique budgété (« Développer Sebo Control 200k », « Digital acquisition 200k »). */
export const marketingAxes = pgTable(
  "marketing_axes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    planId: uuid("plan_id").notNull().references(() => marketingPlans.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    productId: uuid("product_id").references(() => products.id, { onDelete: "set null" }),
    /** Gamme (texte libre : `products.category`) quand l'axe vise plusieurs références. */
    productRange: text("product_range"),
    objectiveId: uuid("objective_id").references(() => marketingPlanObjectives.id, { onDelete: "set null" }),
    budget: numeric("budget", { precision: 14, scale: 2 }).notNull().default("0"),
    periodStart: date("period_start"),
    periodEnd: date("period_end"),
    notes: text("notes"),
    sort: integer("sort").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("marketing_axes_plan_idx").on(t.planId), index("marketing_axes_product_idx").on(t.productId), index("marketing_axes_objective_idx").on(t.objectiveId)],
);

/** Déclinaison mensuelle du plan : produit prioritaire, objectif et budget du mois. */
export const marketingPlanMonths = pgTable(
  "marketing_plan_months",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    planId: uuid("plan_id").notNull().references(() => marketingPlans.id, { onDelete: "cascade" }),
    /** Premier jour du mois. */
    month: date("month").notNull(),
    focusProductId: uuid("focus_product_id").references(() => products.id, { onDelete: "set null" }),
    objective: text("objective"),
    budget: numeric("budget", { precision: 14, scale: 2 }).notNull().default("0"),
    notes: text("notes"),
  },
  (t) => [uniqueIndex("marketing_plan_months_uq").on(t.planId, t.month), index("marketing_plan_months_product_idx").on(t.focusProductId)],
);

/**
 * Action marketing budgétée. Le « qui / quand / statut » est porté par sa tâche (`task_id`, 1:1,
 * `tasks.entity_type = 'marketing_action'`) : aucun second statut. Le budget prévu vit ici ; la dépense
 * réelle est la (les) ligne(s) `marketing_expenses.action_id`.
 */
export const marketingActions = pgTable(
  "marketing_actions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    planId: uuid("plan_id").references(() => marketingPlans.id, { onDelete: "set null" }),
    axisId: uuid("axis_id").references(() => marketingAxes.id, { onDelete: "set null" }),
    /** Mois du plan (premier jour) ; NULL hors plan mensuel. */
    month: date("month"),
    brandId: uuid("brand_id").notNull().references(() => brands.id, { onDelete: "cascade" }),
    productId: uuid("product_id").references(() => products.id, { onDelete: "set null" }),
    campaignId: uuid("campaign_id").references(() => campaigns.id, { onDelete: "set null" }),
    /** Canal / poste budgétaire (même enum que `budget_lines` et `marketing_expenses`). */
    category: budgetCategoryEnum("category"),
    title: text("title").notNull(),
    objective: text("objective"),
    /** Justification (pourquoi) : raisons et données à l'origine de l'action. */
    why: text("why"),
    expectedResult: text("expected_result"),
    budgetPlanned: numeric("budget_planned", { precision: 14, scale: 2 }).notNull().default("0"),
    source: marketingActionSourceEnum("source").notNull().default("MANUAL"),
    /** Clé de la décision unifiée à l'origine (source DECISION). */
    decisionKey: text("decision_key"),
    /** Modèle de la bibliothèque d'actions (source GENERATOR, `src/lib/action-generator/catalog.ts`) : non-répétition. */
    templateKey: text("template_key"),
    /** Fiche complète figée à l'ajout au plan (concept, budget détaillé, rétroplanning, KPI, hypothèses, score). */
    spec: jsonb("spec").$type<Record<string, unknown>>(),
    /** Activation qui exécute l'action (événementiel, trade) : ses dépenses comptent dans l'engagé de l'action. */
    activationId: uuid("activation_id").references((): AnyPgColumn => activations.id, { onDelete: "set null" }),
    /** Jour J (événement, lancement, début d'opération). */
    eventDate: date("event_date"),
    taskId: uuid("task_id").notNull().references(() => tasks.id, { onDelete: "cascade" }),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("marketing_actions_task_uq").on(t.taskId),
    index("marketing_actions_plan_idx").on(t.planId),
    index("marketing_actions_axis_idx").on(t.axisId),
    index("marketing_actions_brand_month_idx").on(t.brandId, t.month),
    index("marketing_actions_product_idx").on(t.productId),
    index("marketing_actions_campaign_idx").on(t.campaignId),
    index("marketing_actions_decision_idx").on(t.decisionKey),
    index("marketing_actions_template_idx").on(t.brandId, t.templateKey),
    index("marketing_actions_activation_idx").on(t.activationId),
    index("marketing_actions_created_by_idx").on(t.createdById),
  ],
);

/**
 * Statut humain d'une décision de la couche unifiée (`src/lib/decisions/`). Les moteurs recalculent leurs
 * recommandations à chaque lecture ; seule la décision prise (approuvée, refusée, exécutée, mesurée) est
 * persistée, avec l'instantané de la recommandation au moment du choix. Clé = clé stable du moteur.
 */
export const marketingDecisions = pgTable(
  "marketing_decisions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    key: text("key").notNull().unique(),
    /** RULES | ADS_INTEL | MARKETING_INTEL | ANALYTICS */
    domain: text("domain").notNull(),
    brandId: uuid("brand_id").references(() => brands.id, { onDelete: "set null" }),
    productId: uuid("product_id").references(() => products.id, { onDelete: "set null" }),
    title: text("title").notNull(),
    /** Instantané `UnifiedDecision` au moment de la décision. */
    snapshot: jsonb("snapshot").$type<Record<string, unknown>>().notNull().default({}),
    status: marketingDecisionStatusEnum("status").notNull().default("PROPOSED"),
    reason: text("reason"),
    decidedById: uuid("decided_by_id").references(() => users.id, { onDelete: "set null" }),
    decidedByName: text("decided_by_name"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    actionId: uuid("action_id").references(() => marketingActions.id, { onDelete: "set null" }),
    expectedReviewDate: date("expected_review_date"),
    measuredNote: text("measured_note"),
    measuredAt: timestamp("measured_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("marketing_decisions_status_idx").on(t.status), index("marketing_decisions_brand_idx").on(t.brandId), index("marketing_decisions_product_idx").on(t.productId), index("marketing_decisions_action_idx").on(t.actionId), index("marketing_decisions_decided_by_idx").on(t.decidedById)],
);

export type MarketingPlanStatus = (typeof marketingPlanStatusEnum.enumValues)[number];
export type MarketingActionSource = (typeof marketingActionSourceEnum.enumValues)[number];
export type MarketingDecisionStatus = (typeof marketingDecisionStatusEnum.enumValues)[number];

export const marketingPlansRelations = relations(marketingPlans, ({ one, many }) => ({
  brand: one(brands, { fields: [marketingPlans.brandId], references: [brands.id] }),
  createdBy: one(users, { fields: [marketingPlans.createdById], references: [users.id] }),
  objectives: many(marketingPlanObjectives),
  axes: many(marketingAxes),
  months: many(marketingPlanMonths),
  actions: many(marketingActions),
}));

export const marketingPlanObjectivesRelations = relations(marketingPlanObjectives, ({ one }) => ({
  plan: one(marketingPlans, { fields: [marketingPlanObjectives.planId], references: [marketingPlans.id] }),
  product: one(products, { fields: [marketingPlanObjectives.productId], references: [products.id] }),
}));

export const marketingAxesRelations = relations(marketingAxes, ({ one, many }) => ({
  plan: one(marketingPlans, { fields: [marketingAxes.planId], references: [marketingPlans.id] }),
  product: one(products, { fields: [marketingAxes.productId], references: [products.id] }),
  objective: one(marketingPlanObjectives, { fields: [marketingAxes.objectiveId], references: [marketingPlanObjectives.id] }),
  actions: many(marketingActions),
}));

export const marketingPlanMonthsRelations = relations(marketingPlanMonths, ({ one }) => ({
  plan: one(marketingPlans, { fields: [marketingPlanMonths.planId], references: [marketingPlans.id] }),
  focusProduct: one(products, { fields: [marketingPlanMonths.focusProductId], references: [products.id] }),
}));

export const marketingActionsRelations = relations(marketingActions, ({ one, many }) => ({
  plan: one(marketingPlans, { fields: [marketingActions.planId], references: [marketingPlans.id] }),
  axis: one(marketingAxes, { fields: [marketingActions.axisId], references: [marketingAxes.id] }),
  brand: one(brands, { fields: [marketingActions.brandId], references: [brands.id] }),
  product: one(products, { fields: [marketingActions.productId], references: [products.id] }),
  campaign: one(campaigns, { fields: [marketingActions.campaignId], references: [campaigns.id] }),
  activation: one(activations, { fields: [marketingActions.activationId], references: [activations.id] }),
  task: one(tasks, { fields: [marketingActions.taskId], references: [tasks.id] }),
  createdBy: one(users, { fields: [marketingActions.createdById], references: [users.id] }),
  expenses: many(marketingExpenses),
}));

export const marketingDecisionsRelations = relations(marketingDecisions, ({ one }) => ({
  brand: one(brands, { fields: [marketingDecisions.brandId], references: [brands.id] }),
  product: one(products, { fields: [marketingDecisions.productId], references: [products.id] }),
  decidedBy: one(users, { fields: [marketingDecisions.decidedById], references: [users.id] }),
  action: one(marketingActions, { fields: [marketingDecisions.actionId], references: [marketingActions.id] }),
}));

/* ------------------------------------------------------------------------------------------------
 * Bibliothèque d'actions éditable (migration 0047). Les modèles livrés avec l'application vivent dans
 * `src/lib/action-generator/catalog.ts` (valeurs par défaut, comme `DEFAULT_SETTINGS`) ; cette table ne contient
 * que ce que l'équipe change : un modèle système modifié ou désactivé (même clé), un modèle créé, importé
 * ou enregistré depuis une action réussie. Seul `src/lib/action-generator/library.ts` l'écrit.
 * ---------------------------------------------------------------------------------------------- */
export const actionTemplates = pgTable(
  "action_templates",
  {
    key: text("key").primaryKey(),
    /** Modèle complet (`ActionTemplate`, validé par `templateSchema`). */
    data: jsonb("data").$type<Record<string, unknown>>().notNull(),
    /** SYSTEME (modèle livré, modifié ou désactivé) | EQUIPE | IMPORT | ACTION | ACTIVATION */
    source: text("source").notNull().default("EQUIPE"),
    active: boolean("active").notNull().default(true),
    originActionId: uuid("origin_action_id").references(() => marketingActions.id, { onDelete: "set null" }),
    originActivationId: uuid("origin_activation_id").references(() => activations.id, { onDelete: "set null" }),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    updatedById: uuid("updated_by_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("action_templates_origin_action_idx").on(t.originActionId), index("action_templates_origin_activation_idx").on(t.originActivationId), index("action_templates_created_by_idx").on(t.createdById), index("action_templates_updated_by_idx").on(t.updatedById)],
);

/**
 * Ce qui marche pour une marque, selon la direction : poids par levier (0 à 1), modèles favoris et écartés, note.
 * Une conviction, pas une mesure : le générateur l'affiche comme telle (INFERRED) dans le score de pertinence.
 */
export const brandMarketingPlaybooks = pgTable(
  "brand_marketing_playbooks",
  {
    brandId: uuid("brand_id").primaryKey().references(() => brands.id, { onDelete: "cascade" }),
    levers: jsonb("levers").$type<Record<string, number>>().notNull().default({}),
    favorites: jsonb("favorites").$type<string[]>().notNull().default([]),
    avoid: jsonb("avoid").$type<string[]>().notNull().default([]),
    note: text("note"),
    updatedById: uuid("updated_by_id").references(() => users.id, { onDelete: "set null" }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("brand_marketing_playbooks_updated_by_idx").on(t.updatedById)],
);

/* ------------------------------------------------------------------------------------------------
 * Intelligence contenu — Studio créatif (migration 0048). Une opportunité créative est recalculée à chaque lecture
 * (jamais stockée) ; ce qui est persisté : les concepts générés (empreinte créative, score explicable, statut humain,
 * lien vers le contenu du planning quand il part en production, instantané de performance) et leurs packages de
 * contenu (script, découpage, plans, variations, brief, revue). Seul `src/lib/creative/store.ts` les écrit. La mémoire
 * créative se lit dans les sources existantes (créatives Meta étiquetées, contenus publiés, collaborations) : aucune
 * seconde table de performance.
 * ---------------------------------------------------------------------------------------------- */

export const creativeConcepts = pgTable(
  "creative_concepts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    brandId: uuid("brand_id").notNull().references(() => brands.id, { onDelete: "cascade" }),
    productId: uuid("product_id").references(() => products.id, { onDelete: "set null" }),
    /** Clé rejouable de l'opportunité (marque:produit:objectif:tension:mécanique). */
    opportunityKey: text("opportunity_key").notNull(),
    /** Empreinte créative : territoire|mécanique|tension|accroche|produit (non-répétition). */
    fingerprint: text("fingerprint").notNull(),
    territory: text("territory").notNull(),
    mechanic: text("mechanic").notNull(),
    tensionKey: text("tension_key").notNull(),
    hookType: text("hook_type").notNull(),
    format: text("format").notNull(),
    funnelStage: text("funnel_stage").notNull(),
    objective: text("objective").notNull(),
    title: text("title").notNull(),
    /** `CreativeConcept` complet (scores détaillés, conformité, revue). */
    concept: jsonb("concept").$type<Record<string, unknown>>().notNull(),
    score: integer("score").notNull().default(0),
    /** PROPOSED | APPROVED | REJECTED | BUILT | SENT | ARCHIVED */
    status: text("status").notNull().default("PROPOSED"),
    rejectReason: text("reject_reason"),
    /** Contenu du planning éditorial créé à l'envoi en production. */
    contentItemId: uuid("content_item_id").references((): AnyPgColumn => contentItems.id, { onDelete: "set null" }),
    /** AI | RULES (squelette déterministe sans copilote). */
    generatedBy: text("generated_by").notNull().default("RULES"),
    model: text("model"),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    decidedById: uuid("decided_by_id").references(() => users.id, { onDelete: "set null" }),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    /** Instantané de performance mesurée du contenu produit (mémoire créative), rafraîchi à la lecture. */
    performance: jsonb("performance").$type<Record<string, unknown>>(),
    performanceAt: timestamp("performance_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("creative_concepts_brand_status_idx").on(t.brandId, t.status),
    index("creative_concepts_opportunity_idx").on(t.opportunityKey),
    index("creative_concepts_fingerprint_idx").on(t.fingerprint),
    index("creative_concepts_product_idx").on(t.productId),
    index("creative_concepts_content_idx").on(t.contentItemId),
    index("creative_concepts_created_by_idx").on(t.createdById),
    index("creative_concepts_decided_by_idx").on(t.decidedById),
  ],
);

export const creativePackages = pgTable(
  "creative_packages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    conceptId: uuid("concept_id").notNull().references(() => creativeConcepts.id, { onDelete: "cascade" }),
    version: integer("version").notNull().default(1),
    /** `ContentPackage` complet. */
    package: jsonb("package").$type<Record<string, unknown>>().notNull(),
    /** `VariationSet`, généré à la demande. */
    variations: jsonb("variations").$type<Record<string, unknown>>(),
    briefMd: text("brief_md").notNull().default(""),
    /** Revue créative et conformité (IA + contrôle déterministe). */
    review: jsonb("review").$type<Record<string, unknown>>(),
    model: text("model"),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("creative_packages_concept_idx").on(t.conceptId), index("creative_packages_created_by_idx").on(t.createdById)],
);

/* ------------------------------------------------------------------ */
/* Animation grossiste : offres par palier (migration 0064)            */
/* ------------------------------------------------------------------ */

/**
 * Offre d'animation grossiste : « n produits achetés = gifts offerts », payée par COMANET, présentée par les téléphonistes
 * du grossiste. La mécanique (palier, valeurs figées, versions, ventes relevées, contrôle de dotation) vit ici ; le budget,
 * le Command Center et les sorties de matériel passent par l'activation liée (type « Action grossiste », créée à la
 * validation). Seul `src/lib/wholesale/offers.ts` écrit ces tables ; calculs : `src/lib/wholesale/offer-shared.ts`.
 * Une offre validée ne se modifie plus : une nouvelle version la remplace (`previous_id`).
 */
export const wholesaleOffers = pgTable(
  "wholesale_offers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    version: integer("version").notNull().default(1),
    previousId: uuid("previous_id").references((): AnyPgColumn => wholesaleOffers.id, { onDelete: "set null" }),
    /** Grossiste (client de type GROSSISTE). */
    clientId: uuid("client_id").notNull().references(() => clients.id, { onDelete: "restrict" }),
    brandId: uuid("brand_id").notNull().references(() => brands.id, { onDelete: "restrict" }),
    responsibleId: uuid("responsible_id").notNull().references(() => users.id, { onDelete: "restrict" }),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    /** BROUILLON → SOUMISE → VALIDEE | REFUSEE (modification demandée = retour BROUILLON) → EN_COURS → CLOTUREE ; REMPLACEE par une nouvelle version. */
    status: text("status").$type<"BROUILLON" | "SOUMISE" | "VALIDEE" | "REFUSEE" | "EN_COURS" | "CLOTUREE" | "REMPLACEE">().notNull().default("BROUILLON"),
    startDate: date("start_date").notNull(),
    endDate: date("end_date").notNull(),
    /** Palier : nombre d'unités achetées (multiple du pas réglé, 3 par défaut) qui déclenche les gifts. */
    palierBuy: integer("palier_buy").notNull(),
    targetUnits: integer("target_units").notNull(),
    /** Prime téléphoniste facultative, en MAD par palier atteint. */
    primePerPalier: numeric("prime_per_palier", { precision: 12, scale: 2 }),
    /* Chiffrage recalculé par le serveur à chaque enregistrement (`priceOffer()`), figé à la validation. */
    plannedGiftCost: numeric("planned_gift_cost", { precision: 14, scale: 2 }),
    plannedPrimeCost: numeric("planned_prime_cost", { precision: 14, scale: 2 }),
    plannedTotal: numeric("planned_total", { precision: 14, scale: 2 }),
    giftPctPph: numeric("gift_pct_pph", { precision: 7, scale: 2 }),
    light: text("light").$type<"VERT" | "ORANGE" | "ROUGE">(),
    lightReasons: jsonb("light_reasons").$type<string[]>().notNull().default([]),
    /** Motif obligatoire d'une offre soumise au feu rouge. */
    redReason: text("red_reason"),
    note: text("note"),
    submittedAt: timestamp("submitted_at", { withTimezone: true }),
    /** Dernière décision de la direction : VALIDEE, REFUSEE ou MODIFICATION (retour en brouillon). */
    decision: text("decision").$type<"VALIDEE" | "REFUSEE" | "MODIFICATION">(),
    decisionComment: text("decision_comment"),
    decidedById: uuid("decided_by_id").references(() => users.id, { onDelete: "set null" }),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    activationId: uuid("activation_id").references(() => activations.id, { onDelete: "set null" }),
    launchedAt: timestamp("launched_at", { withTimezone: true }),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    closedById: uuid("closed_by_id").references(() => users.id, { onDelete: "set null" }),
    /** Primes téléphonistes réellement payées (saisies à la clôture). */
    realPrimeCost: numeric("real_prime_cost", { precision: 14, scale: 2 }),
    verdict: text("verdict").$type<"RECONDUIRE" | "AJUSTER" | "ARRETER">(),
    verdictNote: text("verdict_note"),
    verdictById: uuid("verdict_by_id").references(() => users.id, { onDelete: "set null" }),
    verdictAt: timestamp("verdict_at", { withTimezone: true }),
    /** Création rejouée depuis le téléphone : même identifiant, aucune seconde offre. */
    clientEventId: text("client_event_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("wholesale_offers_client_idx").on(t.clientId),
    index("wholesale_offers_brand_idx").on(t.brandId),
    index("wholesale_offers_responsible_idx").on(t.responsibleId, t.startDate),
    index("wholesale_offers_status_idx").on(t.status),
    index("wholesale_offers_previous_idx").on(t.previousId),
    index("wholesale_offers_activation_idx").on(t.activationId),
    index("wholesale_offers_created_by_idx").on(t.createdById),
    index("wholesale_offers_decided_by_idx").on(t.decidedById),
    index("wholesale_offers_closed_by_idx").on(t.closedById),
    index("wholesale_offers_verdict_by_idx").on(t.verdictById),
    uniqueIndex("wholesale_offers_client_event_uq").on(t.clientEventId).where(sql`client_event_id is not null`),
    check("wholesale_offers_palier_ck", sql`${t.palierBuy} > 0`),
    check("wholesale_offers_target_ck", sql`${t.targetUnits} > 0`),
    check("wholesale_offers_dates_ck", sql`${t.endDate} >= ${t.startDate}`),
  ],
);

/** Produits de l'offre (palier sur produits mélangés de la marque). PPH, coût de revient et prix encaissé figés à la validation. */
export const wholesaleOfferProducts = pgTable(
  "wholesale_offer_products",
  {
    offerId: uuid("offer_id").notNull().references(() => wholesaleOffers.id, { onDelete: "cascade" }),
    productId: uuid("product_id").notNull().references(() => products.id, { onDelete: "restrict" }),
    pph: numeric("pph", { precision: 12, scale: 2 }),
    costPrice: numeric("cost_price", { precision: 12, scale: 2 }),
    /** Prix encaissé HT (`netSellingPrice()` avec la remise du grossiste), figé. */
    netPrice: numeric("net_price", { precision: 12, scale: 4 }),
  },
  (t) => [primaryKey({ columns: [t.offerId, t.productId] }), index("wholesale_offer_products_product_idx").on(t.productId)],
);

/**
 * Gifts de l'offre : un article du stock Matériel, ou un nouveau gift (créé comme article à la validation, à acheter).
 * `qty_per_palier` gifts de cet article par palier atteint ; coût unitaire figé à la validation ; restants comptés en fin.
 */
export const wholesaleOfferGifts = pgTable(
  "wholesale_offer_gifts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    offerId: uuid("offer_id").notNull().references(() => wholesaleOffers.id, { onDelete: "cascade" }),
    inventoryItemId: uuid("inventory_item_id").references(() => inventoryItems.id, { onDelete: "restrict" }),
    isNew: boolean("is_new").notNull().default(false),
    newName: text("new_name"),
    newUnitCost: numeric("new_unit_cost", { precision: 12, scale: 2 }),
    newSupplier: text("new_supplier"),
    qtyPerPalier: integer("qty_per_palier").notNull().default(1),
    unitCost: numeric("unit_cost", { precision: 12, scale: 2 }),
    countedRemaining: integer("counted_remaining"),
    remainingDestination: text("remaining_destination").$type<"RECUPERES" | "LAISSES">(),
    sort: integer("sort").notNull().default(0),
  },
  (t) => [
    index("wholesale_offer_gifts_offer_idx").on(t.offerId),
    index("wholesale_offer_gifts_item_idx").on(t.inventoryItemId),
    check("wholesale_offer_gifts_article_ck", sql`${t.inventoryItemId} is not null or (${t.isNew} and ${t.newName} is not null)`),
    check("wholesale_offer_gifts_qty_ck", sql`${t.qtyPerPalier} > 0`),
  ],
);

/**
 * Dotations de gifts chez le grossiste : la dotation initiale (décidée avec l'offre) et chaque réassort (même circuit de
 * validation). Une dotation livrée porte son BL de matériel (`document_id`), qui fait sortir le stock Matériel.
 */
export const wholesaleOfferDotations = pgTable(
  "wholesale_offer_dotations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    offerId: uuid("offer_id").notNull().references(() => wholesaleOffers.id, { onDelete: "cascade" }),
    kind: text("kind").$type<"INITIALE" | "REASSORT">().notNull(),
    status: text("status").$type<"DEMANDEE" | "VALIDEE" | "REFUSEE" | "LIVREE" | "ANNULEE">().notNull().default("DEMANDEE"),
    lines: jsonb("lines").$type<{ giftId: string; quantity: number }[]>().notNull().default([]),
    reason: text("reason"),
    requestedById: uuid("requested_by_id").references(() => users.id, { onDelete: "set null" }),
    requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
    decidedById: uuid("decided_by_id").references(() => users.id, { onDelete: "set null" }),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    decisionComment: text("decision_comment"),
    documentId: uuid("document_id").references((): AnyPgColumn => salesDocuments.id, { onDelete: "set null" }),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
  },
  (t) => [
    index("wholesale_offer_dotations_offer_idx").on(t.offerId),
    index("wholesale_offer_dotations_status_idx").on(t.status),
    index("wholesale_offer_dotations_document_idx").on(t.documentId),
    index("wholesale_offer_dotations_requested_by_idx").on(t.requestedById),
    index("wholesale_offer_dotations_decided_by_idx").on(t.decidedById),
  ],
);

/** Ventes relevées par l'animatrice chez le grossiste : une ligne par pharmacie × produit. */
export const wholesaleOfferSales = pgTable(
  "wholesale_offer_sales",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    offerId: uuid("offer_id").notNull().references(() => wholesaleOffers.id, { onDelete: "cascade" }),
    date: date("date").notNull(),
    pharmacyId: uuid("pharmacy_id").notNull().references(() => clients.id, { onDelete: "restrict" }),
    productId: uuid("product_id").notNull().references(() => products.id, { onDelete: "restrict" }),
    quantity: integer("quantity").notNull(),
    giftsGiven: integer("gifts_given").notNull().default(0),
    photoAssetId: uuid("photo_asset_id").references(() => contentAssets.id, { onDelete: "set null" }),
    createdById: uuid("created_by_id").references(() => users.id, { onDelete: "set null" }),
    clientEventId: text("client_event_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("wholesale_offer_sales_offer_idx").on(t.offerId, t.date),
    index("wholesale_offer_sales_pharmacy_idx").on(t.pharmacyId),
    index("wholesale_offer_sales_product_idx").on(t.productId),
    index("wholesale_offer_sales_photo_idx").on(t.photoAssetId),
    index("wholesale_offer_sales_created_by_idx").on(t.createdById),
    uniqueIndex("wholesale_offer_sales_client_event_uq").on(t.clientEventId).where(sql`client_event_id is not null`),
    check("wholesale_offer_sales_qty_ck", sql`${t.quantity} > 0 and ${t.giftsGiven} >= 0`),
  ],
);
