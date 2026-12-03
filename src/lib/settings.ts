/**
 * Paramètres métier configurables (jamais hardcodés dans les règles).
 * Stockés dans la table `settings` (clé → JSON). Les valeurs ci-dessous sont
 * les défauts utilisés tant que l'admin ne les a pas modifiés.
 */
import { db } from "@/db";
import { settings } from "@/db/schema";
import { eq } from "drizzle-orm";
import type { ForecastSettings } from "./forecast-shared";

import type { CreativeThresholds } from "@/lib/creative/types";

export type ComanetSettings = {
  /** Couverture de stock (mois) : seuils vert / jaune / orange. En dessous d'orange = rouge. */
  coverage: { green: number; yellow: number; orange: number };
  /** Nombre de mois d'historique pour calculer la vente moyenne mensuelle. */
  avgSalesMonths: number;
  /** Client considéré inactif après N jours sans commande. */
  clientInactiveDays: number;
  /** Client "à risque" si baisse > X % (3 derniers mois vs 3 précédents). */
  clientRiskDropPct: number;
  /** Client "en croissance" si hausse > X %. */
  clientGrowthPct: number;
  /** Client "fort potentiel" : CA 12 mois au-dessus du percentile X. */
  clientHighPotentialPercentile: number;
  /** Jours avant expiration pour déclencher les alertes réglementaires. */
  regulatoryAlertDays: number[];
  /** Jours avant expiration à partir desquels le redépôt doit être lancé (tâche auto). */
  regulatoryRenewalDays: number;
  /** Seuil de baisse du sell-out terrain (%) déclenchant une recommandation. */
  sellOutDropPct: number;
  /** % de budget engagé au-delà duquel on alerte. */
  budgetAlertPct: number;
  /** Baisse de CA marque (%) vs M-1 déclenchant une alerte. */
  brandDropPct: number;
  /** Tolérance (jours) avant de relancer un client dont la commande théorique est passée. */
  reorderGraceDays: number;
  /** Marge brute par défaut (%) si prix d'achat inconnu. */
  defaultMarginPct: number;
  /** CA mensuel à risque (MAD) à partir duquel une alerte stock est critique / haute. */
  stockCriticalRevenue: number;
  /**
   * Produit « en tension » : couverture strictement inférieure à ce nombre de mois.
   * Seuil unique de la règle « campagne active + produit en tension » et du garde-fou
   * de scaling publicitaire (il était écrit en dur à deux endroits avant le 7/09/2026).
   */
  stockTightCoverageMonths: number;
  /**
   * Rotation minimale (unités/mois) pour qu'une couverture courte constitue un enjeu.
   * Sous ce volume, une couverture d'un mois ne représente que quelques unités.
   */
  stockTightMinMonthlyUnits: number;
  /** Fréquence de visite médicale par défaut (jours) si non précisée sur la fiche médecin. */
  medicalDefaultVisitFrequencyDays: number;
  /** Médecin considéré en retard de visite au-delà de ce nombre de jours sans visite. */
  medicalOverdueVisitDays: number;
  /** Nombre moyen d'échantillons distribués par visite (pour la prévision de stock). */
  medicalSamplesPerVisitDefault: number;
  /** Alertes médicales dans l'Action Center (relances, objectifs, échantillons, contrôle terrain). Désactivées par défaut tant que les visites n'ont pas assez d'historique. */
  medicalActionCenter: boolean;
  /**
   * Taux de conversion vers le MAD, par devise (ex. { EUR: 10.85, USD: 9.9 }).
   * Les comptes publicitaires COMANET facturent en EUR et en USD. Aucun taux n'est deviné :
   * tant qu'une devise n'est pas renseignée ici, la synchronisation de ce compte est refusée
   * plutôt que d'inventer un montant en dirhams.
   */
  fxRates: Record<string, number>;
  /** Fenêtre d'attribution demandée à Meta. Un CA mesuré n'est comparable qu'à fenêtre égale. */
  metaAttributionWindow: string;
  /** Nombre de jours re-synchronisés à chaque passage : Meta révise ses conversions a posteriori. */
  metaSyncWindowDays: number;
  /** Premier jour du rattrapage historique Meta (AAAA-MM-JJ). Meta ne sert que 37 mois glissants : au-delà, « indisponible ». */
  metaHistoryStart: string;
  /** Seuils de la couche d'intelligence publicitaire (fatigue, anomalies, winners, contenu, budget). */
  adsIntel: AdsIntelSettings;
  /**
   * Seuils du moteur de décision publicitaire (SCALE / MAINTAIN / OPTIMIZE / STOP / WATCH).
   * Aucun de ces nombres n'est écrit dans `diagnose()` : sous `minSpend` ou `minDays`,
   * aucun verdict n'est rendu — la campagne est classée WATCH.
   */
  ads: AdThresholds;
  /** Fenêtres et délais du module Activations (mesure du retour, rappels). */
  activations: ActivationSettings;
  /** Couche d'analyse marketing transverse : fenêtres, répartition, coûts, seuils de verdict. */
  analytics: AnalyticsSettings;
  /** Copilote IA : limites d'usage et plafond de coût (les modèles et la clé restent en variables d'environnement). */
  ai: AiSettings;
  /** Agent marketing : seuils de lecture d'un produit (contribution, marge faible, volume minimal) et nombre de décisions. */
  marketingIntel: MarketingIntelSettings;
  /** Stock chez le client : ancienneté d'un relevé, fenêtres de croisement sell-in / sell-out. */
  clientStock: ClientStockSettings;
  /** Médical v2 : chrono de visite, contrôle GPS, ordonnances (Paramétrage médical). */
  medicalField: MedicalFieldSettings;
  /** CRM commercial : fréquences par défaut, alertes de visite et d'objectif client, contrôle de présence des visites. */
  crm: CrmSettings;
  /** App mobile : déconnexion après inactivité, contrôle de la position à la saisie terrain. */
  mobile: MobileSettings;
  /** Gestion commerciale : identité de la société imprimée sur les pièces, politiques, bascule depuis Sage. */
  gestion: GestionSettings;
  /** P&L de gestion : quels sites de vente sont du CA COMANET, lesquels sont des prestations commissionnées. */
  pnl: PnlSettings;
  /** Prévision saisonnière (`src/lib/forecast-shared.ts`) : base désaisonnalisée, horizon, événements (Ramadan, solaire, rentrée). */
  forecast: ForecastSettings;
  /** Marketing OS : allocation proposée du budget par canal, revue des décisions, retard des actions. */
  marketingPlan: MarketingPlanSettings;
  /** Studio créatif (Intelligence contenu) : fatigue des territoires, doublons, nombre d'opportunités et de concepts, budget de test, modèles. */
  creative: CreativeSettings;
  /** Cockpit de direction : ce qui en est tenu à l'écart (voir `src/lib/rules/visibility.ts`). */
  cockpit: CockpitSettings;
  /** Contrôle Internet des positions (Google Maps) et alerte de visite hors zone (`src/lib/places/`). */
  webPlaces: WebPlacesSettings;
  /** Flux de ventes automatique (fichier d'un distributeur relu chaque heure, `src/lib/import/sales-feed.ts`). */
  salesFeed: SalesFeedSettings;
  /** Animation grossiste : part gift / PPH, feu tricolore, plafonds mensuels, contrôle de dotation (`src/lib/wholesale/`). */
  wholesaleOffers: WholesaleOfferSettings;
};

/**
 * Offres d'animation grossiste (demande d'Hicham, 30/11/2026). Aucune de ces valeurs n'est écrite dans les calculs
 * (`src/lib/wholesale/offer-shared.ts`) : tout se règle dans Paramètres → Animation grossiste.
 */
export type WholesaleOfferSettings = {
  /** Valeur des gifts d'un palier ≤ N % du PPH des unités achetées (règle COMANET, toutes marques) : au-delà, feu orange. */
  maxGiftPctPph: number;
  /** Au-delà de N % du PPH : feu rouge, motif obligatoire pour soumettre. */
  redGiftPctPph: number;
  /** Plafond mensuel par responsable (MAD, coût prévu des offres validées dont le début tombe dans le mois). Clé : identifiant du compte. */
  monthlyCaps: Record<string, number>;
  /** Plafond appliqué à un responsable absent de `monthlyCaps` ; `null` = aucun plafond. */
  defaultMonthlyCap: number | null;
  /** Écart de dotation (en % des unités relevées) au-delà duquel le contrôle de clôture alerte. */
  dotationGapAlertPct: number;
  /** Poste budgétaire de l'activation qui porte les primes téléphonistes (reflété en dépense). */
  primeCostItemKey: string;
  /** Type d'activation créé à la validation d'une offre. */
  activationTypeKey: string;
};

export const DEFAULT_WHOLESALE_OFFERS: WholesaleOfferSettings = {
  maxGiftPctPph: 6,
  redGiftPctPph: 8,
  monthlyCaps: {},
  defaultMonthlyCap: null,
  dotationGapAlertPct: 10,
  primeCostItemKey: "PRIME_GROSSISTE",
  activationTypeKey: "GROSSISTE",
};

/**
 * Flux de ventes automatique : un fichier partagé par un prestataire (Pharmafirst pour Auracos), réécrit chaque heure,
 * relu par le cron `/api/cron/sales-feed`. Le lien vit dans la variable d'environnement `SALES_FEED_URL`, jamais en base
 * ni dans le code (le dépôt est public). À partir de `from`, les ventes du `site` pour la marque `brandId` sont
 * exactement celles du fichier, et l'import manuel ignore ces lignes. `enabled` faux = rien n'est lu ni écrit.
 */
export type SalesFeedSettings = {
  enabled: boolean;
  /** Site des ventes remplacées (PHARMAFIRST). */
  site: string;
  /** Marque des ventes remplacées ; NULL = flux inactif. */
  brandId: string | null;
  /** Première date couverte par le flux (AAAA-MM-JJ) ; NULL = flux inactif. */
  from: string | null;
  /** Échantillons gratuits (0 DH, remarque « Echantillon ») : exclus des ventes. */
  excludeSamples: boolean;
  /**
   * Garde-fou : un fichier qui ferait baisser le CA déjà enregistré sur la fenêtre de plus de N % est refusé
   * (fichier tronqué, mauvais export). Les lignes restent celles d'avant ; une synchro manuelle peut forcer.
   */
  maxDropPct: number;
};

export const DEFAULT_SALES_FEED: SalesFeedSettings = { enabled: false, site: "PHARMAFIRST", brandId: null, from: null, excludeSamples: true, maxDropPct: 20 };

export type CockpitSettings = {
  /**
   * Réglementaire hors du pilotage de direction : pas de carte au Cockpit, et les dossiers à traiter ne remontent ni
   * dans les actions du Cockpit, ni dans le brief du matin, ni dans les rapports du copilote. Le module Réglementaire,
   * l'Action Center et les tâches de la responsable ne changent pas. Activé par défaut.
   */
  hideRegulatory: boolean;
};

export const DEFAULT_COCKPIT: CockpitSettings = { hideRegulatory: true };

export type WebPlacesSettings = {
  /** Distance sous laquelle la position Internet et la position relevée sur le terrain « concordent » (m). */
  concordanceM: number;
  /** Concordance = validation automatique d'une position « à valider » (sinon : affichage seulement). */
  autoValidate: boolean;
  /** Ressemblance minimale (0-1) entre le nom trouvé sur Google et celui de la fiche pour retenir un lieu. */
  minNameScore: number;
  /** Fiches vérifiées à chaque passage du cron horaire (coût Google maîtrisé). */
  batchPerRun: number;
  /** Une fiche déjà vérifiée est revérifiée au bout de N jours. */
  recheckDays: number;
  /** Notification immédiate (direction + manager) quand une visite démarre ou se termine hors du rayon d'une position validée. */
  notifyOutOfZone: boolean;
};

export const DEFAULT_WEB_PLACES: WebPlacesSettings = {
  concordanceM: 150,
  autoValidate: true,
  minNameScore: 0.8,
  batchPerRun: 40,
  recheckDays: 365,
  notifyOutOfZone: true,
};

/**
 * Seuils du studio créatif (`src/lib/creative/`). Les scores sont des aides à la décision ; les apprentissages exigent
 * un volume minimal ; le budget de test payant est toujours borné par le disponible du levier (générateur d'actions).
 */
export type CreativeSettings = CreativeThresholds & {
  /** Modèle des étapes de raisonnement (tension, concepts, revue) : rapide ou avancé. */
  conceptTier: "fast" | "advanced";
  /** Modèle de la construction du contenu (script, découpage, variations) : sortie longue, rapide par défaut. */
  builderTier: "fast" | "advanced";
};

export const DEFAULT_CREATIVE: CreativeSettings = {
  fatigueWindowDays: 90, duplicateThreshold: 0.75, saturationMinCount: 3, maxOpportunities: 6, maxConcepts: 4, paidTestBudgetMad: 3000, minLearningCreatives: 2,
  conceptTier: "advanced", builderTier: "fast",
};

/**
 * Seuils du plan marketing (`src/lib/marketing-plan/allocation.ts`, `src/lib/decisions/`).
 * L'allocation proposée part de la répartition réelle de l'année précédente (dépenses engagées + régie,
 * CONFIRMED) et l'ajuste selon le verdict de chaque canal ; sans historique suffisant, elle est
 * « non mesurable » et aucune part n'est inventée.
 */
export type MarketingPlanSettings = {
  /** Historique minimal (MAD, dépense réelle N-1 toutes catégories) pour proposer une allocation. */
  minHistoryMad: number;
  /** Ajustement (+ %) d'un canal au verdict SCALE. */
  scaleAdjustPct: number;
  /** Ajustement (− %) d'un canal au verdict OPTIMIZE. */
  optimizeAdjustPct: number;
  /** Ajustement (− %) d'un canal au verdict STOP. */
  stopAdjustPct: number;
  /** Part réservée aux tests (% du budget) quand l'historique le permet ; 0 = aucune. */
  testingSharePct: number;
  /** Délai (jours) après lequel une décision approuvée sans action terminée est à revoir. */
  reviewDays: number;
  /** Nombre maximal de décisions rendues par le Command Center. */
  maxDecisions: number;
};

export const DEFAULT_MARKETING_PLAN: MarketingPlanSettings = {
  minHistoryMad: 20000,
  scaleAdjustPct: 20,
  optimizeAdjustPct: 10,
  stopAdjustPct: 30,
  testingSharePct: 2,
  reviewDays: 30,
  maxDecisions: 8,
};

/**
 * Prévision saisonnière. Les coefficients ci-dessous sont des valeurs de départ, alignées le 03/10/2026 sur le
 * ratio observé dans l'historique sell-in 2024-2026 (Ramadan ×1,15 : les pharmacies se réassortissent avant et
 * pendant ; solaire ×1,2 en saison, ×0,75 hors saison ; rentrée ≈ neutre). La page Paramètres affiche, à côté
 * de chacun, le ratio observé à jour pour les recalibrer. Le Ramadan recule d'environ 11 jours par an : ses
 * fenêtres sont explicites, une par année (à compléter chaque année).
 */
export const DEFAULT_FORECAST: ForecastSettings = {
  baseMonths: 6,
  horizonMonths: 6,
  events: [
    {
      key: "ramadan", label: "Ramadan", multiplier: 1.15, keywords: [], recurring: null,
      windows: [
        { start: "2024-03-11", end: "2024-04-09" },
        { start: "2025-03-01", end: "2025-03-30" },
        { start: "2026-02-18", end: "2026-03-19" },
        { start: "2027-02-08", end: "2027-03-09" },
        { start: "2028-01-28", end: "2028-02-26" },
        { start: "2029-01-16", end: "2029-02-14" },
      ],
    },
    { key: "solaire-haute", label: "Saison solaire", multiplier: 1.2, keywords: ["solaire", "spf", "sun", "ecran", "apres-soleil", "après-soleil", "uv"], windows: [], recurring: { startMonth: 5, startDay: 1, endMonth: 8, endDay: 31 } },
    { key: "solaire-basse", label: "Hors saison solaire", multiplier: 0.75, keywords: ["solaire", "spf", "sun", "ecran", "apres-soleil", "après-soleil", "uv"], windows: [], recurring: { startMonth: 11, startDay: 1, endMonth: 2, endDay: 28 } },
    { key: "rentree", label: "Rentrée", multiplier: 1.05, keywords: [], windows: [], recurring: { startMonth: 9, startDay: 1, endMonth: 9, endDay: 30 } },
  ],
};

/** Fusion des réglages de prévision : un événement enregistré sans tous ses champs reste lisible. */
export function mergeForecast(stored: Partial<ForecastSettings> | null | undefined): ForecastSettings {
  const d = DEFAULT_FORECAST;
  if (!stored) return d;
  const events = Array.isArray(stored.events)
    ? stored.events.filter((e) => e && typeof e.key === "string" && e.key).map((e) => ({
        key: e.key, label: e.label ?? e.key, multiplier: Number.isFinite(e.multiplier) && e.multiplier > 0 ? e.multiplier : 1,
        windows: Array.isArray(e.windows) ? e.windows : [], recurring: e.recurring ?? null, keywords: Array.isArray(e.keywords) ? e.keywords : [],
      }))
    : d.events;
  return { baseMonths: stored.baseMonths ?? d.baseMonths, horizonMonths: stored.horizonMonths ?? d.horizonMonths, events };
}

/**
 * Règles du P&L (`src/lib/pnl.ts`). Le fichier de ventes mélange trois natures de lignes selon le site :
 *  · ventes DIRECTES de COMANET (CA HT, coût d'achat = quantité × prix d'achat) ;
 *  · ventes d'un PRESTATAIRE (Pharmafirst pour Auracos) : COMANET touche un % de ce CA HT remisé ;
 *  · revente d'un DISTRIBUTEUR (Cospharma pour Gamarde / Ainhoa) : hors CA COMANET — COMANET a déjà
 *    facturé le stock en bloc à l'arrivage (factures du client `gestion.bulkSales`). Affichée pour information seulement.
 * Un site absent des trois listes est signalé, jamais classé d'office.
 */
export type PnlPrestation = { site: string; label: string; ratePct: number };
export type PnlSettings = {
  directSites: string[];
  distributorSites: string[];
  prestations: PnlPrestation[];
};
export const DEFAULT_PNL: PnlSettings = {
  directSites: ["COMANET", "DESK DIGITAL"],
  distributorSites: ["COS", "CAS", "CAG", "DAG", "CMR"],
  prestations: [{ site: "PHARMAFIRST", label: "Commission Pharmafirst", ratePct: 35 }],
};

/**
 * Gestion commerciale (`src/lib/gestion/`). L'identité de la société n'a pas de valeur par défaut
 * dans le code (le dépôt est public) : elle se saisit dans /parametres/gestion.
 */
export type CompanyIdentity = {
  legalName: string;
  address: string;
  city: string;
  postalCode: string;
  phone: string;
  email: string;
  /** Capital social, tel qu'imprimé (« 100.000,00 Dirhams »). */
  capital: string;
  rc: string;
  ice: string;
  ifNumber: string;
  cnss: string;
  /** Taxe professionnelle (patente). */
  tp: string;
  bankName: string;
  rib: string;
};

export type GestionSettings = {
  company: CompanyIdentity;
  /** Taux de TVA des articles qui n'en précisent pas (clé de `tax_rates`). */
  defaultTaxRateKey: string;
  /** Délai de paiement (jours) des clients qui n'en précisent pas. */
  defaultPaymentDays: number;
  /** Plafond du délai de paiement (jours) : aucune échéance ne va au-delà. À faire confirmer par le comptable. */
  maxPaymentDays: number;
  /** Stock insuffisant à la validation d'une sortie : bloquer, ou seulement alerter. */
  insufficientStock: "BLOCK" | "WARN";
  /** Alerte péremption : un lot est « proche » à moins de N jours. */
  expiryAlertDays: number;
  /** Fenêtre (jours) des ventes COMANET qui désigne les clients et articles à préparer pour la facturation. */
  readinessWindowDays: number;
  /**
   * Bascule depuis Sage. OFF : Sage fait foi. PARALLELE : pièces en simulation. ACTIF : COMANET OS
   * émet les pièces des `sites` listés, à partir de `date` ; les autres sites restent importés.
   */
  cutover: { mode: "OFF" | "PARALLELE" | "ACTIF"; date: string | null; sites: string[] };
  /**
   * Ventes depuis les pièces, avant la bascule : à partir de `from`, les BL et avoirs validés (simulation
   * comprise) des sites qui basculent alimentent `sales` pour les marques `brandIds`, et l'import ignore
   * les lignes de ces marques sur ces sites. Les autres marques restent importées. `from` nul = désactivé.
   */
  salesFromDocuments: { from: string | null; brandIds: string[] };
  /**
   * Ventes en bloc (P&L) : le client facturé en bloc à l'arrivage (COSPHARMA STE). Son CA = factures − avoirs
   * réels ; il est exclu des analyses clients. NULL = aucune vente en bloc. Jamais un id en dur dans le code.
   * `simulationFrom` : avant la bascule, ses factures et avoirs en simulation datés de ce jour ou après comptent
   * aussi (nul = jamais) ; les factures reprises de Sage couvrent la période d'avant.
   */
  bulkSales: { clientId: string | null; simulationFrom: string | null };
  /**
   * Sorties marketing par BL (clients internes). `from` : date de démarrage — à partir de cette date, les
   * échantillons remis en visite (`sample_movements`) ne sont plus valorisés dans le budget, la charge naît au BL
   * de dotation. `insufficientStock` : stock de matériel insuffisant à la validation d'un BL.
   */
  marketingOutputs: { from: string | null; insufficientStock: "BLOCK" | "WARN" };
  /** Modèle d'impression de la facture : PPH TTC + remise (modèle 1 de Sage) ou prix net (modèle 2). */
  invoiceModel: "PPH_REMISE" | "NET";
  /** Points de remise tolérés au-delà de la remise autorisée du client avant levée de blocage. */
  discountTolerancePct: number;
  /** Exiger l'étape « Livré » avant de pouvoir facturer un BL. */
  requireDelivered: boolean;
  /** Contrôler le plafond d'encours à la validation (utile une fois les règlements saisis, lot 5). */
  checkCreditLimit: boolean;
  /** Libellés du montant en lettres (Sage : « MAD » et « cents »). */
  amountWords: { major: string; minor: string };
  /** Durée de validité (jours) d'un lien de partage de PDF (WhatsApp, e-mail). */
  shareLinkDays: number;
  /** Alerte : BL validés et non facturés depuis plus de N jours. */
  uninvoicedAlertDays: number;
  /** Alerte : commandes clients confirmées dont une partie reste à livrer depuis plus de N jours. */
  orderPrepAlertDays: number;
  /** Achats (lot 3) : alertes et tolérance de rapprochement facture / réception. */
  purchases: {
    /** Commande en retard : livraison attendue dépassée de plus de N jours et pas entièrement reçue. */
    lateOrderGraceDays: number;
    /** Réception non facturée par le fournisseur depuis plus de N jours. */
    uninvoicedReceptionDays: number;
    /** Écart de prix toléré (%) entre facture fournisseur et réception avant de le signaler. */
    priceGapTolerancePct: number;
  };
  /** Inventaires (lot 4) : alertes et analyse des écarts. */
  inventory: {
    /** Comptage commencé depuis plus de N jours sans être validé ni annulé. */
    staleCountDays: number;
    /** Aucun inventaire validé depuis plus de N jours (dès qu'il y a du stock au journal). */
    maxDaysWithoutCount: number;
    /** Un écart apparaît dans au moins N inventaires validés : écart récurrent. */
    recurringCount: number;
    /** Piste « BL tardif » : BL validé plus de N heures après sa date. */
    lateEntryHours: number;
    /** Fenêtre (jours) de l'analyse des écarts quand il n'y a pas d'inventaire précédent. */
    analysisWindowDays: number;
  };
  /** Recouvrement (lot 5) : relances et effets. */
  receivables: {
    /** Niveaux de relance : jours de retard à partir desquels on passe au niveau 1, 2, 3. */
    reminderDays: number[];
    /** Une relance du même niveau ne se refait pas avant N jours. */
    reminderCooldownDays: number;
    /** Effet en portefeuille à remettre à la banque N jours avant son échéance. */
    depositLeadDays: number;
  };
};

export const EMPTY_COMPANY: CompanyIdentity = {
  legalName: "", address: "", city: "", postalCode: "", phone: "", email: "", capital: "", rc: "", ice: "", ifNumber: "", cnss: "", tp: "", bankName: "", rib: "",
};

export const DEFAULT_GESTION: GestionSettings = {
  company: EMPTY_COMPANY,
  defaultTaxRateKey: "TVA20",
  defaultPaymentDays: 60,
  maxPaymentDays: 120,
  insufficientStock: "BLOCK",
  expiryAlertDays: 90,
  readinessWindowDays: 365,
  cutover: { mode: "OFF", date: null, sites: ["COMANET", "DESK DIGITAL"] },
  salesFromDocuments: { from: null, brandIds: [] },
  bulkSales: { clientId: null, simulationFrom: null },
  marketingOutputs: { from: null, insufficientStock: "BLOCK" },
  invoiceModel: "PPH_REMISE",
  discountTolerancePct: 0,
  requireDelivered: false,
  checkCreditLimit: false,
  amountWords: { major: "MAD", minor: "cents" },
  shareLinkDays: 30,
  uninvoicedAlertDays: 15,
  orderPrepAlertDays: 2,
  purchases: { lateOrderGraceDays: 7, uninvoicedReceptionDays: 30, priceGapTolerancePct: 0 },
  inventory: { staleCountDays: 7, maxDaysWithoutCount: 365, recurringCount: 2, lateEntryHours: 48, analysisWindowDays: 180 },
  receivables: { reminderDays: [7, 30, 60], reminderCooldownDays: 10, depositLeadDays: 5 },
};

/**
 * Seuils du stock chez le client (`src/lib/client-stock-shared.ts`). Aucun de ces nombres
 * n'est écrit dans le code : l'ancienneté d'un relevé et la fenêtre de couverture estimée
 * viennent d'ici.
 */
/**
 * Médical v2 — aucune règle de contrôle de présence ni d'analyse des ordonnances n'est écrite en dur :
 * tout se règle dans Médical → Paramétrage médical.
 */
export type MedicalFieldSettings = {
  /** Rayon autour du cabinet validé dans lequel Démarrer / Terminer sont « chez le médecin » (m). */
  radiusM: number;
  /** Précision GPS au-delà de laquelle une position ne prouve rien (m). */
  maxAccuracyM: number;
  /** Distance maximale entre la position de Démarrer et celle de Terminer (m). */
  maxStartStopM: number;
  /** Durée de visite plausible (min). */
  minDurationMin: number;
  maxDurationMin: number;
  /** Une action envoyée plus de N heures après avoir été faite (hors connexion) est à vérifier. */
  lateSyncHours: number;
  /** Écart toléré entre l'horloge du téléphone et celle du serveur (min). */
  clockSkewMin: number;
  /** Vitesse implicite maximale entre deux visites (km/h) ; au-delà, déplacement impossible. */
  maxSpeedKmh: number;
  /** Visite oubliée : clôture automatique après N heures. */
  autoCloseHours: number;
  /** Délai d'attente de la position GPS sur le téléphone (s). */
  gpsTimeoutS: number;
  /** Rapprochement des noms : score à partir duquel l'association est automatique, et score minimal d'une suggestion (0-1). */
  matchAutoScore: number;
  matchSuggestScore: number;
  /** Potentiel automatique : fenêtre d'observation (mois), part des meilleurs prescripteurs de la spécialité en A puis en A+B (%). */
  potentialMonths: number;
  potentialTopAPct: number;
  potentialTopBPct: number;
  /** Ordonnances minimales sur la fenêtre pour calculer un potentiel (en dessous : non calculé). */
  potentialMinPrescriptions: number;
  /** Tendance : 3 derniers mois vs 3 précédents ; hausse au-delà de X % = un cran de plus, baisse au-delà = un cran de moins. */
  trendMonths: number;
  trendPct: number;
  /** Recommandation produit : médecins pairs minimum (même spécialité, même ville) avant de se replier sur la spécialité nationale. */
  recoMinPeers: number;
  /** Nombre minimal de médecins pairs derrière une association « X → Y » pour qu'elle soit proposée. */
  recoMinSupport: number;
  recoTopN: number;
  /** Impact des visites : fenêtre avant / après (jours). */
  impactWindowDays: number;
  /** Tournée suggérée : poids du potentiel (A, B, C, non classé) dans la priorité d'un médecin. */
  tourWeights: { A: number; B: number; C: number; none: number };
  /** Tournée suggérée : nombre de médecins proposés pour la semaine. */
  tourSize: number;
  /** Cabinet déduit de l'historique des visites : visites minimum, et part minimale des visites dans le rayon. */
  historyMinPoints: number;
  historyMinShare: number;
  /** Jours travaillés des déléguées (1 = lundi … 7 = dimanche), pour l'alerte « journée sans visite ». */
  workDays: number[];
};

export const DEFAULT_MEDICAL_FIELD: MedicalFieldSettings = {
  radiusM: 150,
  maxAccuracyM: 100,
  maxStartStopM: 300,
  minDurationMin: 3,
  maxDurationMin: 90,
  lateSyncHours: 2,
  clockSkewMin: 10,
  maxSpeedKmh: 80,
  autoCloseHours: 3,
  gpsTimeoutS: 20,
  matchAutoScore: 0.92,
  matchSuggestScore: 0.75,
  potentialMonths: 12,
  potentialTopAPct: 20,
  potentialTopBPct: 50,
  potentialMinPrescriptions: 3,
  trendMonths: 3,
  trendPct: 20,
  recoMinPeers: 5,
  recoMinSupport: 3,
  recoTopN: 3,
  impactWindowDays: 60,
  tourWeights: { A: 3, B: 2, C: 1, none: 1 },
  tourSize: 40,
  historyMinPoints: 3,
  historyMinShare: 0.6,
  workDays: [1, 2, 3, 4, 5, 6],
};

/**
 * CRM commercial (`src/lib/crm/`). Les fréquences par type ne s'appliquent jamais seules : elles sont
 * proposées sur une sélection de clients (Clients → Portefeuilles). Les seuils de contrôle de présence
 * reprennent la forme de ceux du médical (même moteur `verifyVisit()`), réglés à part pour les points de vente.
 */
export type CrmSettings = {
  /** Visites par mois proposées par type de client (appliquées à la demande seulement). */
  defaultFrequencyByType: { PHARMACIE: number; PARAPHARMACIE: number; GROSSISTE: number; AUTRE: number };
  /** Types de contact qui comptent dans la progression (par défaut : la visite physique seule). */
  countedKinds: ("VISITE" | "APPEL" | "MESSAGE")[];
  /** À partir de ce jour du mois, un client prévu et jamais visité ce mois devient une alerte. */
  lateVisitDayOfMonth: number;
  /** Portefeuille en retard : progression inférieure de N points à l'avancement du mois. */
  paceGapPts: number;
  /** Objectif client en retard : réalisé < objectif × avancement du mois × ce ratio, à partir de `objectiveCheckFromDay`. */
  objectiveLateRatio: number;
  objectiveCheckFromDay: number;
  /** Commande « prise pendant la visite » : saisie par la commerciale chez ce client jusqu'à N minutes après la fin. */
  orderWindowMinutes: number;
  /** Ma tournée : nombre de clients suggérés « à voir aujourd'hui ». */
  tourSuggestions: number;
  /** Assortiment manquant : clients comparables minimum, part minimale d'entre eux qui achètent le produit, nombre de produits proposés. */
  assortmentMinPeers: number;
  assortmentMinShare: number;
  assortmentTopN: number;
  /** Contrôle de présence (mêmes notions que `medicalField`). */
  radiusM: number;
  maxAccuracyM: number;
  maxStartStopM: number;
  minDurationMin: number;
  maxDurationMin: number;
  lateSyncHours: number;
  clockSkewMin: number;
  maxSpeedKmh: number;
  autoCloseHours: number;
  gpsTimeoutS: number;
};

export type MobileSettings = {
  /** Déconnexion du téléphone d'un administrateur après N minutes sans activité. 0 = jamais. Vaut pour les connexions suivantes. */
  adminIdleMinutes: number;
  /** Délai accordé au téléphone pour donner sa position à l'enregistrement d'une saisie terrain (secondes). */
  gpsTimeoutS: number;
  /** Heure de la relance des animatrices sans saisie, dans le fuseau de l'entreprise. */
  reminderHour: number;
  /** Heure de l'alerte quotidienne de stock en tension. */
  stockAlertHour: number;
};

export const DEFAULT_MOBILE: MobileSettings = { adminIdleMinutes: 30, gpsTimeoutS: 8, reminderHour: 18, stockAlertHour: 8 };

export const DEFAULT_CRM: CrmSettings = {
  defaultFrequencyByType: { PHARMACIE: 1, PARAPHARMACIE: 1, GROSSISTE: 2, AUTRE: 0 },
  countedKinds: ["VISITE"],
  lateVisitDayOfMonth: 20,
  paceGapPts: 25,
  objectiveLateRatio: 0.7,
  objectiveCheckFromDay: 15,
  orderWindowMinutes: 120,
  tourSuggestions: 3,
  assortmentMinPeers: 5,
  assortmentMinShare: 0.4,
  assortmentTopN: 5,
  radiusM: 150,
  maxAccuracyM: 100,
  maxStartStopM: 300,
  minDurationMin: 3,
  maxDurationMin: 120,
  lateSyncHours: 2,
  clockSkewMin: 10,
  maxSpeedKmh: 80,
  autoCloseHours: 4,
  gpsTimeoutS: 20,
};

export function mergeCrm(stored: Partial<CrmSettings> | null | undefined): CrmSettings {
  const d = DEFAULT_CRM;
  if (!stored) return d;
  return {
    ...d,
    ...stored,
    defaultFrequencyByType: { ...d.defaultFrequencyByType, ...(stored.defaultFrequencyByType ?? {}) },
    countedKinds: Array.isArray(stored.countedKinds) && stored.countedKinds.length ? stored.countedKinds : d.countedKinds,
  };
}

export type ClientStockSettings = {
  /** Relevé « frais » (vert) s'il a strictement moins de N jours. */
  freshDays: number;
  /** Relevé « à refaire » (rouge) à partir de N jours ; entre les deux, orange. */
  staleDays: number;
  /** Jours de sell-in Sage et de sell-out animation croisés avec le dernier relevé. */
  coverageWindowDays: number;
  /** Fenêtre (jours) de sell-out animation qui qualifie un client « actif » sur un produit en rupture. */
  stockoutSelloutDays: number;
};

export const DEFAULT_CLIENT_STOCK: ClientStockSettings = {
  freshDays: 15,
  staleDays: 45,
  coverageWindowDays: 90,
  stockoutSelloutDays: 30,
};

/**
 * Seuils de l'Agent marketing (couche `src/lib/marketing-intel/`). Les seuils de stock (couverture,
 * tension, surstock) et de croissance (`analytics.productCases.sellingGrowthPct`) sont réutilisés tels
 * quels : seuls les seuils propres à la lecture marketing d'un produit vivent ici.
 */
export type MarketingIntelSettings = {
  /** Contribution au CA de la marque (%) à partir de laquelle un produit est STAR (en croissance) ou CASH_COW (stable). */
  starContributionPct: number;
  /** CA sell-in minimal (MAD) sur la période pour classer un produit ; en dessous, « données insuffisantes ». */
  minPeriodRevenueMad: number;
  /** Marge brute (%) en dessous de laquelle un produit est à « marge faible » : la publicité n'est jamais scalée automatiquement. */
  lowMarginPct: number;
  /** Nombre maximal de recommandations rendues par le moteur de décision marketing. */
  maxDecisions: number;
};

export const DEFAULT_MARKETING_INTEL: MarketingIntelSettings = {
  starContributionPct: 10,
  minPeriodRevenueMad: 2000,
  lowMarginPct: 25,
  maxDecisions: 5,
};

export type AiSettings = {
  /** Requêtes au copilote par personne et par heure glissante. */
  requestsPerHour: number;
  /** Tokens (entrée + sortie) autorisés par jour, toutes personnes et surfaces confondues. */
  dailyTokenBudget: number;
  /** Coût mensuel estimé (USD) au-delà duquel les surfaces automatiques (brief, explications) sont suspendues. Les questions manuelles d'un administrateur restent possibles. */
  monthlyCostAlertUsd: number;
  /** Nombre maximal d'appels d'outils par question. */
  maxToolCalls: number;
  /** Délai maximal d'une réponse, en secondes. */
  timeoutSeconds: number;
  /** Durée de cache d'une explication de carte, en minutes. */
  explainCacheMinutes: number;
  /**
   * Brief du matin en haut du Cockpit (administrateurs). Désactivé par défaut : sa génération (appel IA de
   * plusieurs dizaines de secondes) bloquait les autres actions du Cockpit à l'ouverture.
   */
  morningBrief: boolean;
};

export const DEFAULT_AI_SETTINGS: AiSettings = {
  requestsPerHour: 60,
  dailyTokenBudget: 2_000_000,
  monthlyCostAlertUsd: 100,
  maxToolCalls: 8,
  timeoutSeconds: 60,
  explainCacheMinutes: 60,
  morningBrief: false,
};

/**
 * Réglages de l'analytics marketing transverse. Rien de ces nombres n'est écrit dans
 * `src/lib/analytics-marketing/` ; chaque page affiche le réglage appliqué à côté du chiffre.
 */
export type AnalyticsSettings = {
  /** Fenêtre d'attribution simple : jours de ventes comparés AVANT une action. */
  windowBeforeDays: number;
  /** Jours de ventes observés APRÈS une action. */
  windowAfterDays: number;
  /** Répartition d'une dépense multi-produits : au prorata du sell-in récent ou à parts égales. */
  productSplit: "PRORATA_SALES" | "EQUAL";
  /** Jours de sell-in utilisés pour le prorata. */
  productSplitLookbackDays: number;
  /**
   * Coût d'une journée d'animation (MAD), appliqué à tout l'historique terrain dont le coût
   * n'est pas saisi. `null` = coût non mesurable : le canal Animation affiche des résultats
   * sans dépense, jamais une dépense à 0.
   */
  animationDayCost: number | null;
  /** Coût mensuel CHARGÉ d'une animatrice (MAD, salaire + charges) et jours d'animation attendus par mois : déduisent le tarif journalier quand il n'est pas saisi. */
  animationMonthlyCost: number | null;
  animationDaysPerMonth: number;
  /** Sell-out TTC attendu par jour d'animation (MAD). S'il est renseigné, il prime sur le multiple ci-dessous. */
  animationTargetSelloutPerDay: number | null;
  /** Sell-out TTC attendu par jour d'animation, en multiple du coût journalier : ≥ ce multiple = rentable (SCALE). */
  animationMinSelloutMultiple: number;
  /** En dessous de ce multiple, l'animation ne couvre pas son coût : STOP. */
  animationStopSelloutMultiple: number;
  /** Poids du score de santé marketing (0-100 chacun ; une composante non mesurable sort du dénominateur). */
  healthWeights: { objective: number; roi: number; intensity: number; stockCoverage: number; dataQuality: number };
  /** Écart de points (part budget − part CA) au-delà duquel une marque est sur- ou sous-investie. */
  investmentBalancePts: number;
  /** Classification des produits en 4 cas. */
  productCases: {
    /** Dépense allouée minimale (MAD) sur la période pour considérer un produit « poussé ». */
    pushedMinSpend: number;
    /** Ou nombre d'expositions (contenus + activations + animations) minimal. */
    pushedMinExposures: number;
    /** Croissance de sell-in (%) vs période précédente à partir de laquelle un produit « se vend ». */
    sellingGrowthPct: number;
    /** Surstock : couverture supérieure à N mois sur au moins N unités (définition partagée avec la règle stock). */
    overstockMonths: number;
    overstockMinUnits: number;
  };
  /** Verdict par canal × marque hors Ads (les Ads gardent `settings.ads`). */
  channelDiagnosis: {
    /** Dépense minimale (MAD) sur la période pour rendre un verdict. */
    minSpend: number;
    /** Hausse du coût par résultat (%) vs période précédente déclenchant OPTIMIZE. */
    costRisePct: number;
    /** Baisse du coût par résultat (%) ouvrant SCALE. */
    costDropPct: number;
    /** Coût par résultat supérieur à N fois la moyenne du canal sur le portefeuille : STOP. */
    costVsPortfolioFactor: number;
    /** Semaines consécutives de dégradation déclenchant une alerte Action Center. */
    degradingWeeks: number;
  };
  /** Recommandations de réallocation mensuelles. */
  reallocation: {
    /** Montant minimal (MAD) d'un déplacement proposé. */
    minShiftMad: number;
    /** Part maximale (%) de la dépense du canal source déplaçable en un mois. */
    maxShiftPct: number;
  };
  /** Alertes automatiques. */
  alerts: {
    /** Engagé supérieur au prévu de plus de N % : dérive budget. */
    budgetDriftPct: number;
    /** Objectif de vente décroché de plus de N % alors que la marque n'a aucune dépense : alerte. */
    brandNoSpendObjectiveDropPct: number;
  };
};

export const DEFAULT_ANALYTICS_SETTINGS: AnalyticsSettings = {
  windowBeforeDays: 30,
  windowAfterDays: 30,
  productSplit: "PRORATA_SALES",
  productSplitLookbackDays: 90,
  animationDayCost: null,
  animationMonthlyCost: null,
  animationDaysPerMonth: 22,
  animationTargetSelloutPerDay: null,
  animationMinSelloutMultiple: 4,
  animationStopSelloutMultiple: 2,
  healthWeights: { objective: 30, roi: 25, intensity: 15, stockCoverage: 15, dataQuality: 15 },
  investmentBalancePts: 5,
  productCases: { pushedMinSpend: 500, pushedMinExposures: 2, sellingGrowthPct: 10, overstockMonths: 6, overstockMinUnits: 50 },
  channelDiagnosis: { minSpend: 300, costRisePct: 20, costDropPct: 15, costVsPortfolioFactor: 1.8, degradingWeeks: 3 },
  reallocation: { minShiftMad: 1000, maxShiftPct: 30 },
  alerts: { budgetDriftPct: 10, brandNoSpendObjectiveDropPct: 15 },
};

/** Réglages du module Activations : aucun de ces nombres n'est écrit dans le code de mesure. */
export type ActivationSettings = {
  /** Jours de ventes comparés AVANT le début de l'activation. */
  windowBeforeDays: number;
  /** Jours de ventes observés APRÈS la fin de l'activation. */
  windowAfterDays: number;
  /** Jours après la fin au-delà desquels des résultats non saisis déclenchent un rappel. */
  resultsDelayDays: number;
  /** Jours avant le début à partir desquels une checklist incomplète devient une action prioritaire. */
  checklistAlertDays: number;
  /** Dépassement de l'engagé sur le prévu (%) déclenchant une alerte budget. */
  overrunAlertPct: number;
  /** Variation de CA (%) en dessous de laquelle le verdict est « ajuster » plutôt que « refaire ». */
  roiRepeatMinUpliftPct: number;
  /** ROI (incrément CA / coût complet) minimal pour « refaire ». */
  roiRepeatMin: number;
  /** Article d'inventaire considéré dormant après ce nombre de jours sans sortie. */
  inventoryDormantDays: number;
  /**
   * Budget prévu (MAD, postes « Offre / UG » compris) jusqu'auquel une opération part sans validation de la direction :
   * au-delà, elle attend la direction (décision d'Hicham, 18/11/2026). `operationLaunchTarget()` l'applique.
   */
  autoApproveMax: number;
  /**
   * Responsable des goodies (décision d'Hicham, 18/11/2026 : Sara) : elle distribue depuis le stock central, comme la direction.
   * `null` = seule la direction (Marketing « Modifier » hors portée personnelle, ou administrateur) distribue.
   */
  goodiesManagerId: string | null;
  /**
   * Date (AAAA-MM-JJ) à partir de laquelle une facture fournisseur validée passe le matériel marketing en dépense, ligne par
   * ligne (`recordMaterialPurchaseCharges()`). `null` = désactivé : la charge reste saisie à la main (pas de double compte).
   */
  materialChargeFrom: string | null;
};

export const DEFAULT_ACTIVATION_SETTINGS: ActivationSettings = {
  windowBeforeDays: 30,
  windowAfterDays: 30,
  resultsDelayDays: 15,
  checklistAlertDays: 7,
  overrunAlertPct: 0,
  roiRepeatMinUpliftPct: 10,
  roiRepeatMin: 1,
  inventoryDormantDays: 180,
  autoApproveMax: 500,
  goodiesManagerId: null,
  materialChargeFrom: null,
};

/** Seuils du moteur publicitaire, tels que passés à `diagnose()`. */
export type AdsIntelSettings = {
  /** Fréquence au-delà de laquelle une créative est suspectée de fatigue (avec CTR en baisse ou coût en hausse). */
  fatigueFrequency: number;
  /** Baisse du CTR (%) sur les 7 derniers jours vs les 7 précédents qui signe la fatigue. */
  fatigueCtrDropPct: number;
  /** Hausse du coût par résultat (%) qui signe la fatigue. */
  fatigueCostRisePct: number;
  /** Écart-type au-delà duquel une journée est une anomalie (z-score sur 28 jours). */
  anomalyZ: number;
  /** Dépense minimale (MAD) et jours minimaux pour qu'un élément puisse être WINNER. */
  winnerMinSpend: number;
  winnerMinDays: number;
  /** Coût par résultat sous N × la référence de la marque : WINNER (0,75 = 25 % moins cher). */
  winnerCostFactor: number;
  /** Coût par résultat au-dessus de N × la référence : UNDERPERFORMING. */
  underperformCostFactor: number;
  /** Budget mensuel Digital Ads (MAD) pour le bloc Budget ; 0 = non défini → « non défini ». */
  monthlyBudgetMad: number;
  /** Valeur (MAD) attribuée à un résultat par type (message, lead, vue de page…) pour la contribution après publicité ; vide = non mesurable. */
  valuePerResult: Record<string, number>;
};

export const DEFAULT_ADS_INTEL: AdsIntelSettings = {
  fatigueFrequency: 3,
  fatigueCtrDropPct: 20,
  fatigueCostRisePct: 25,
  anomalyZ: 2.5,
  winnerMinSpend: 300,
  winnerMinDays: 5,
  winnerCostFactor: 0.75,
  underperformCostFactor: 1.5,
  monthlyBudgetMad: 0,
  valuePerResult: {},
};

export type AdThresholds = {
  /** Dépense minimale (MAD) sur la fenêtre d'analyse pour qu'un verdict ait un sens. */
  minSpend: number;
  /** Nombre minimal de jours de diffusion sur la fenêtre. */
  minDays: number;
  /** Hausse du CPA (%) vs période précédente déclenchant OPTIMIZE. */
  cpaRisePct: number;
  /** Baisse du ROAS (%) vs période précédente déclenchant OPTIMIZE. */
  roasDropPct: number;
  /** Baisse du CTR (%) au-delà de laquelle l'accroche est mise en cause. */
  ctrDropPct: number;
  /** Hausse du CPM (%) au-delà de laquelle la diffusion est mise en cause. */
  cpmRisePct: number;
  /** Baisse du taux de conversion (%) au-delà de laquelle le post-clic est mis en cause. */
  convDropPct: number;
  /** Fréquence au-delà de laquelle les créatives sont considérées usées. */
  frequencyMax: number;
  /** CPA supérieur à N fois la moyenne de la marque : STOP. */
  cpaVsBrandFactor: number;
  /** Hausse du ROAS (%) vs période précédente ouvrant SCALE. */
  roasRisePct: number;
  /** ROAS supérieur à N fois la moyenne de la marque : SCALE. */
  roasVsBrandFactor: number;
  /** ROAS plancher en dessous duquel on ne scale jamais. */
  roasMin: number;
  /** Alerte Action Center quand un jeton Meta expire dans moins de N jours. */
  tokenWarnDays: number;
  /** Palier d'augmentation de budget recommandé (%) et sa fréquence (jours). */
  scaleStepPct: number;
  scaleStepDays: number;
};

/** Valeurs par défaut du moteur publicitaire — identiques aux constantes qu'elles remplacent. */
export const DEFAULT_AD_THRESHOLDS: AdThresholds = {
  minSpend: 200,
  minDays: 3,
  cpaRisePct: 25,
  roasDropPct: 25,
  ctrDropPct: 15,
  cpmRisePct: 15,
  convDropPct: 15,
  frequencyMax: 3.5,
  cpaVsBrandFactor: 1.8,
  roasRisePct: 20,
  roasVsBrandFactor: 1.3,
  roasMin: 1,
  scaleStepPct: 20,
  scaleStepDays: 3,
  tokenWarnDays: 14,
};

export const DEFAULT_SETTINGS: ComanetSettings = {
  coverage: { green: 4, yellow: 2, orange: 1 },
  avgSalesMonths: 3,
  clientInactiveDays: 90,
  clientRiskDropPct: 25,
  clientGrowthPct: 15,
  clientHighPotentialPercentile: 80,
  regulatoryAlertDays: [180, 120, 90, 60, 30, 15],
  regulatoryRenewalDays: 90,
  sellOutDropPct: 20,
  budgetAlertPct: 90,
  brandDropPct: 15,
  reorderGraceDays: 5,
  defaultMarginPct: 35,
  stockCriticalRevenue: 5000,
  stockTightCoverageMonths: 1.5,
  stockTightMinMonthlyUnits: 30,
  medicalDefaultVisitFrequencyDays: 30,
  medicalOverdueVisitDays: 60,
  medicalSamplesPerVisitDefault: 1,
  medicalActionCenter: false,
  fxRates: {},
  metaAttributionWindow: "7d_click,1d_view",
  metaSyncWindowDays: 28,
  metaHistoryStart: "2023-01-01",
  adsIntel: DEFAULT_ADS_INTEL,
  ads: DEFAULT_AD_THRESHOLDS,
  activations: DEFAULT_ACTIVATION_SETTINGS,
  analytics: DEFAULT_ANALYTICS_SETTINGS,
  ai: DEFAULT_AI_SETTINGS,
  marketingIntel: DEFAULT_MARKETING_INTEL,
  clientStock: DEFAULT_CLIENT_STOCK,
  medicalField: DEFAULT_MEDICAL_FIELD,
  crm: DEFAULT_CRM,
  mobile: DEFAULT_MOBILE,
  gestion: DEFAULT_GESTION,
  pnl: DEFAULT_PNL,
  forecast: DEFAULT_FORECAST,
  marketingPlan: DEFAULT_MARKETING_PLAN,
  creative: DEFAULT_CREATIVE,
  cockpit: DEFAULT_COCKPIT,
  webPlaces: DEFAULT_WEB_PLACES,
  salesFeed: DEFAULT_SALES_FEED,
  wholesaleOffers: DEFAULT_WHOLESALE_OFFERS,
};

export const SETTINGS_KEY = "comanet.rules";

/**
 * Fusionne les réglages enregistrés avec les défauts.
 *
 * La fusion est profonde sur les deux objets imbriqués (`coverage`, `ads`) : un réglage
 * enregistré partiellement — ce qui arrive dès qu'un nouveau seuil est ajouté au code —
 * ne doit pas effacer les seuils qu'il ne mentionne pas.
 */
export function mergeSettings(stored: Partial<ComanetSettings> | null | undefined): ComanetSettings {
  if (!stored) return DEFAULT_SETTINGS;
  return {
    ...DEFAULT_SETTINGS,
    ...stored,
    coverage: { ...DEFAULT_SETTINGS.coverage, ...(stored.coverage ?? {}) },
    ads: { ...DEFAULT_AD_THRESHOLDS, ...(stored.ads ?? {}) },
    adsIntel: { ...DEFAULT_ADS_INTEL, ...(stored.adsIntel ?? {}), valuePerResult: { ...(stored.adsIntel?.valuePerResult ?? {}) } },
    activations: { ...DEFAULT_ACTIVATION_SETTINGS, ...(stored.activations ?? {}) },
    analytics: mergeAnalytics(stored.analytics),
    ai: { ...DEFAULT_AI_SETTINGS, ...(stored.ai ?? {}) },
    marketingIntel: { ...DEFAULT_MARKETING_INTEL, ...(stored.marketingIntel ?? {}) },
    clientStock: { ...DEFAULT_CLIENT_STOCK, ...(stored.clientStock ?? {}) },
    medicalField: { ...DEFAULT_MEDICAL_FIELD, ...(stored.medicalField ?? {}), tourWeights: { ...DEFAULT_MEDICAL_FIELD.tourWeights, ...(stored.medicalField?.tourWeights ?? {}) } },
    crm: mergeCrm(stored.crm),
    mobile: { ...DEFAULT_MOBILE, ...(stored.mobile ?? {}) },
    gestion: mergeGestion(stored.gestion),
    pnl: { ...DEFAULT_PNL, ...(stored.pnl ?? {}) },
    forecast: mergeForecast(stored.forecast),
    marketingPlan: { ...DEFAULT_MARKETING_PLAN, ...(stored.marketingPlan ?? {}) },
    creative: { ...DEFAULT_CREATIVE, ...(stored.creative ?? {}) },
    cockpit: { ...DEFAULT_COCKPIT, ...(stored.cockpit ?? {}) },
    webPlaces: { ...DEFAULT_WEB_PLACES, ...(stored.webPlaces ?? {}) },
    salesFeed: { ...DEFAULT_SALES_FEED, ...(stored.salesFeed ?? {}) },
    wholesaleOffers: { ...DEFAULT_WHOLESALE_OFFERS, ...(stored.wholesaleOffers ?? {}), monthlyCaps: { ...(stored.wholesaleOffers?.monthlyCaps ?? {}) } },
  };
}

/** Fusion profonde des réglages de gestion commerciale (identité et bascule imbriquées). */
export function mergeGestion(stored: Partial<GestionSettings> | null | undefined): GestionSettings {
  const d = DEFAULT_GESTION;
  if (!stored) return d;
  return {
    ...d,
    ...stored,
    company: { ...d.company, ...(stored.company ?? {}) },
    cutover: { ...d.cutover, ...(stored.cutover ?? {}) },
    salesFromDocuments: { ...d.salesFromDocuments, ...(stored.salesFromDocuments ?? {}) },
    bulkSales: { ...d.bulkSales, ...(stored.bulkSales ?? {}) },
    marketingOutputs: { ...d.marketingOutputs, ...(stored.marketingOutputs ?? {}) },
    amountWords: { ...d.amountWords, ...(stored.amountWords ?? {}) },
    purchases: { ...d.purchases, ...(stored.purchases ?? {}) },
    inventory: { ...d.inventory, ...(stored.inventory ?? {}) },
    receivables: { ...d.receivables, ...(stored.receivables ?? {}) },
  };
}

/** Fusion profonde des réglages analytics : un objet imbriqué partiel ne doit pas effacer les autres seuils. */
export function mergeAnalytics(stored: Partial<AnalyticsSettings> | null | undefined): AnalyticsSettings {
  const d = DEFAULT_ANALYTICS_SETTINGS;
  if (!stored) return d;
  return {
    ...d,
    ...stored,
    healthWeights: { ...d.healthWeights, ...(stored.healthWeights ?? {}) },
    productCases: { ...d.productCases, ...(stored.productCases ?? {}) },
    channelDiagnosis: { ...d.channelDiagnosis, ...(stored.channelDiagnosis ?? {}) },
    reallocation: { ...d.reallocation, ...(stored.reallocation ?? {}) },
    alerts: { ...d.alerts, ...(stored.alerts ?? {}) },
  };
}

/** Coût d'une journée d'animation : tarif saisi, sinon salaire net mensuel ÷ jours attendus, sinon non mesurable. */
export function animationDayCostOf(a: AnalyticsSettings): number | null {
  if (a.animationDayCost !== null && a.animationDayCost > 0) return a.animationDayCost;
  if (a.animationMonthlyCost !== null && a.animationMonthlyCost > 0 && a.animationDaysPerMonth > 0) return Math.round(a.animationMonthlyCost / a.animationDaysPerMonth);
  return null;
}

/** Multiple de rentabilité attendu d'une animation : objectif journalier ÷ coût journalier s'ils sont connus, sinon le multiple saisi. */
export function animationMinMultipleOf(a: AnalyticsSettings): number {
  const day = animationDayCostOf(a);
  if (a.animationTargetSelloutPerDay !== null && a.animationTargetSelloutPerDay > 0 && day) return a.animationTargetSelloutPerDay / day;
  return a.animationMinSelloutMultiple;
}

export async function getSettings(): Promise<ComanetSettings> {
  const row = await db.query.settings.findFirst({ where: eq(settings.key, SETTINGS_KEY) });
  return mergeSettings(row?.value as Partial<ComanetSettings> | undefined);
}

export async function saveSettings(value: ComanetSettings) {
  await db
    .insert(settings)
    .values({ key: SETTINGS_KEY, value })
    .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: new Date() } });
}
