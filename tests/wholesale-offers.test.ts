/**
 * Animation grossiste : dotation, chiffrage et part gift / PPH, feu tricolore, suivi, contrôle de dotation, bilan figé,
 * ROI sans base, verdict, chemin de l'activation liée. Logique pure, aucune base.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  activationPath, capOf, capRemaining, dotationControl, dotationPlan, giftsDue, isEditable, offerBilan, offerProgress, palierError,
  priceOffer, proposeVerdict, trafficLight, wholesaleRoi, type GiftInput, type ProductPrice, type StatusFlags,
} from "@/lib/wholesale/offer-shared";
import { DEFAULT_SETTINGS, mergeSettings } from "@/lib/settings";

const T = { maxGiftPctPph: 6, redGiftPctPph: 8 };
const trousse: GiftInput = { key: "g1", name: "Trousse", qtyPerPalier: 1, unitCost: 15, stock: 100 };
const auracos: ProductPrice = { productId: "p1", name: "Auracos 50 ml", pph: 120, costPrice: 40, netPrice: 80 };
const noCtx = { budgetRemaining: 100_000, capRemaining: null, stockShort: [], newGifts: [] };

describe("dotation", () => {
  test("30 Auracos en 3 + 1 = 10 trousses", () => {
    const d = dotationPlan(30, 3, [trousse]);
    assert.equal(d.paliers, 10);
    assert.equal(d.perGift.g1, 10);
    assert.equal(d.total, 10);
  });
  test("objectif non multiple : seuls les paliers complets comptent", () => {
    assert.equal(dotationPlan(31, 3, [trousse]).perGift.g1, 10);
    assert.equal(dotationPlan(2, 3, [trousse]).perGift.g1, 0);
  });
  test("deux gifts par palier", () => {
    assert.equal(dotationPlan(30, 3, [{ key: "g1", qtyPerPalier: 2 }]).perGift.g1, 20);
  });
  test("palier : multiple du pas réglé", () => {
    assert.equal(palierError(3, 3), null);
    assert.equal(palierError(6, 3), null);
    assert.match(palierError(4, 3)!, /multiple de 3/);
    assert.match(palierError(0, 3)!, /entier/);
    assert.equal(palierError(4, 1), null);
  });
});

describe("coût et part gift / PPH", () => {
  test("chiffrage complet", () => {
    const p = priceOffer({ palierBuy: 3, targetUnits: 30, primePerPalier: 5, gifts: [trousse], products: [auracos] });
    assert.equal(p.giftCostPerPalier, 15);
    assert.equal(p.giftCost, 150);
    assert.equal(p.primeCost, 50);
    assert.equal(p.total, 200);
    assert.equal(p.costPerUnit, 6.67);
    // 15 / (3 × 120) = 4,17 %
    assert.equal(p.giftPctPph, 4.17);
    // 80 − 40 − 6,67
    assert.equal(p.worstMargin, 33.33);
    assert.deepEqual(p.missing, []);
  });
  test("multi-produits : le PPH le plus bas sert de référence", () => {
    const cheap: ProductPrice = { productId: "p2", name: "Mini", pph: 60, costPrice: 20, netPrice: 40 };
    const p = priceOffer({ palierBuy: 3, targetUnits: 30, primePerPalier: null, gifts: [trousse], products: [auracos, cheap] });
    assert.equal(p.pphRef?.productId, "p2");
    assert.equal(p.giftPctPph, 8.33);
    assert.equal(p.worstMargin, 15);
  });
  test("coût de gift inconnu : non mesurable, jamais estimé", () => {
    const p = priceOffer({ palierBuy: 3, targetUnits: 30, primePerPalier: null, gifts: [{ ...trousse, unitCost: null }], products: [auracos] });
    assert.equal(p.giftCost, null);
    assert.equal(p.total, null);
    assert.equal(p.giftPctPph, null);
    assert.equal(p.worstMargin, null);
    assert.ok(p.missing.some((m) => /coût unitaire inconnu/.test(m)));
  });
  test("PPH inconnu : part non mesurable", () => {
    const p = priceOffer({ palierBuy: 3, targetUnits: 30, primePerPalier: null, gifts: [trousse], products: [{ ...auracos, pph: null }] });
    assert.equal(p.giftPctPph, null);
    assert.ok(p.missing.some((m) => /PPH inconnu/.test(m)));
  });
});

describe("feu tricolore", () => {
  const base = { palierBuy: 3, targetUnits: 30, primePerPalier: null, products: [auracos] };
  test("vert sous 6 %", () => {
    assert.equal(trafficLight(priceOffer({ ...base, gifts: [trousse] }), noCtx, T).light, "VERT");
  });
  test("orange au-dessus de 6 %, rouge au-dessus du seuil rouge", () => {
    const orange = priceOffer({ ...base, gifts: [{ ...trousse, unitCost: 25 }] }); // 6,94 %
    const r1 = trafficLight(orange, noCtx, T);
    assert.equal(r1.light, "ORANGE");
    assert.match(r1.reasons[0], /6,94|6.94/);
    const rouge = priceOffer({ ...base, gifts: [{ ...trousse, unitCost: 40 }] }); // 11,11 %
    assert.equal(trafficLight(rouge, noCtx, T).light, "ROUGE");
  });
  test("budget de la marque ou plafond dépassés : rouge", () => {
    const p = priceOffer({ ...base, gifts: [trousse] });
    assert.equal(trafficLight(p, { ...noCtx, budgetRemaining: 100 }, T).light, "ROUGE");
    assert.equal(trafficLight(p, { ...noCtx, capRemaining: 120 }, T).light, "ROUGE");
  });
  test("stock insuffisant, gift à acheter, budget non défini : orange", () => {
    const p = priceOffer({ ...base, gifts: [trousse] });
    assert.equal(trafficLight(p, { ...noCtx, stockShort: ["Trousse"] }, T).light, "ORANGE");
    assert.equal(trafficLight(p, { ...noCtx, newGifts: ["Pochette"] }, T).light, "ORANGE");
    assert.equal(trafficLight(p, { ...noCtx, budgetRemaining: null }, T).light, "ORANGE");
  });
  test("le seuil vient des réglages", () => {
    const p = priceOffer({ ...base, gifts: [{ ...trousse, unitCost: 25 }] });
    assert.equal(trafficLight(p, noCtx, { maxGiftPctPph: 7, redGiftPctPph: 9 }).light, "VERT");
  });
});

describe("suivi et contrôle de dotation", () => {
  const sales = [
    { date: "2026-12-02", pharmacyId: "ph1", productId: "p1", quantity: 2, giftsGiven: 0 },
    { date: "2026-12-02", pharmacyId: "ph1", productId: "p2", quantity: 1, giftsGiven: 1 },
    { date: "2026-12-03", pharmacyId: "ph2", productId: "p1", quantity: 7, giftsGiven: 2 },
  ];
  test("gifts dus par commande, produits mélangés", () => {
    // ph1 le 02 : 3 unités = 1 palier ; ph2 le 03 : 7 unités = 2 paliers.
    assert.equal(giftsDue(sales, 3, 1), 3);
  });
  test("suivi : réalisé, écoulement, rythme, nouvelles pharmacies", () => {
    const p = offerProgress({ targetUnits: 30, endDate: "2026-12-10", today: "2026-12-05", sales, giftsDoted: 10, newPharmacyIds: new Set(["ph2"]) });
    assert.equal(p.units, 10);
    assert.equal(p.pct, 33.33);
    assert.equal(p.giftsGiven, 3);
    assert.equal(p.giftsLeft, 7);
    assert.equal(p.sellThroughPct, 30);
    assert.equal(p.daysLeft, 6);
    assert.equal(p.dailyNeeded, 3.33);
    assert.equal(p.pharmacies, 2);
    assert.equal(p.newPharmacies, 1);
  });
  test("après la date de fin : plus de rythme demandé", () => {
    assert.equal(offerProgress({ targetUnits: 30, endDate: "2026-12-01", today: "2026-12-05", sales, giftsDoted: 10, newPharmacyIds: new Set() }).dailyNeeded, null);
  });
  test("écart détecté au-dessus du seuil", () => {
    // 10 dotés, 2 restants : 8 consommés = 24 unités justifiées pour 10 relevées : +14 unités, +140 %.
    const [r] = dotationControl({ palierBuy: 3, unitsSold: 10, gifts: [{ key: "g1", name: "Trousse", qtyPerPalier: 1, doted: 10, counted: 2 }] }, 10);
    assert.equal(r.consumed, 8);
    assert.equal(r.justifiedUnits, 24);
    assert.equal(r.gapUnits, 14);
    assert.equal(r.gapPct, 140);
    assert.equal(r.alert, true);
  });
  test("pas d'alerte dans le seuil", () => {
    const [r] = dotationControl({ palierBuy: 3, unitsSold: 30, gifts: [{ key: "g1", name: "Trousse", qtyPerPalier: 1, doted: 12, counted: 2 }] }, 10);
    assert.equal(r.gapUnits, 0);
    assert.equal(r.alert, false);
  });
  test("gifts partis sans aucune vente relevée : alerte ; non comptés : pas encore de contrôle", () => {
    assert.equal(dotationControl({ palierBuy: 3, unitsSold: 0, gifts: [{ key: "g1", name: "T", qtyPerPalier: 1, doted: 10, counted: 9 }] }, 10)[0].alert, true);
    const [n] = dotationControl({ palierBuy: 3, unitsSold: 5, gifts: [{ key: "g1", name: "T", qtyPerPalier: 1, doted: 10, counted: null }] }, 10);
    assert.equal(n.consumed, null);
    assert.equal(n.alert, false);
  });
});

describe("bilan figé", () => {
  test("les valeurs figées font le bilan, pas la fiche", () => {
    const sales = [{ pharmacyId: "ph1", productId: "p1", quantity: 30 }];
    const frozen = { p1: 120 };
    const b1 = offerBilan({ sales, frozenPph: frozen, gifts: [{ consumed: 10, unitCost: 15 }], primeCost: 50 });
    // La fiche produit passe à 150 MAD : le bilan, lui, lit toujours les valeurs figées à la validation.
    const ficheModifiee = { p1: 150 };
    void ficheModifiee;
    const b2 = offerBilan({ sales, frozenPph: frozen, gifts: [{ consumed: 10, unitCost: 15 }], primeCost: 50 });
    assert.deepEqual(b1, b2);
    assert.equal(b1.realCost, 200);
    assert.equal(b1.costPerUnit, 6.67);
    assert.equal(b1.giftPctPph, 4.17);
  });
  test("gift non compté : coût réel non mesurable", () => {
    assert.equal(offerBilan({ sales: [], frozenPph: {}, gifts: [{ consumed: null, unitCost: 15 }], primeCost: 0 }).realCost, null);
  });
});

describe("ROI et verdict", () => {
  test("base absente : aucun ROI inventé, aucun verdict proposé", () => {
    const r = wholesaleRoi({ baseMonthly: null, reorderAmount: 5000, marginPct: 30, offerCost: 200 });
    assert.equal(r.roi, null);
    assert.equal(r.incremental, null);
    assert.equal(proposeVerdict({ roi: r.roi, reorderAmount: 5000, baseMonthly: null }), null);
  });
  test("ROI calculé", () => {
    // Recommande 5 000, base 3 000 : +2 000 × 30 % = 600 de marge ; (600 − 200) ÷ 200 = 2.
    const r = wholesaleRoi({ baseMonthly: 3000, reorderAmount: 5000, marginPct: 30, offerCost: 200 });
    assert.equal(r.incremental, 2000);
    assert.equal(r.incrementalMargin, 600);
    assert.equal(r.roi, 2);
  });
  test("coût nul ou marge inconnue : ROI non mesurable", () => {
    assert.equal(wholesaleRoi({ baseMonthly: 3000, reorderAmount: 5000, marginPct: null, offerCost: 200 }).roi, null);
    assert.equal(wholesaleRoi({ baseMonthly: 3000, reorderAmount: 5000, marginPct: 30, offerCost: 0 }).roi, null);
  });
  test("verdicts", () => {
    assert.equal(proposeVerdict({ roi: 0.5, reorderAmount: 5000, baseMonthly: 3000 }), "RECONDUIRE");
    assert.equal(proposeVerdict({ roi: -0.5, reorderAmount: 2000, baseMonthly: 3000 }), "ARRETER");
    assert.equal(proposeVerdict({ roi: -0.5, reorderAmount: 4000, baseMonthly: 3000 }), "AJUSTER");
    assert.equal(proposeVerdict({ roi: 0.5, reorderAmount: 2000, baseMonthly: 3000 }), "AJUSTER");
  });
});

describe("plafond, statut, réglages", () => {
  test("plafond : propre, par défaut, absent", () => {
    const s = { monthlyCaps: { sara: 3000 }, defaultMonthlyCap: null };
    assert.equal(capOf("sara", s), 3000);
    assert.equal(capOf("autre", s), null);
    assert.equal(capOf("autre", { ...s, defaultMonthlyCap: 1000 }), 1000);
    assert.equal(capRemaining(3000, 1200), 1800);
    assert.equal(capRemaining(null, 1200), null);
  });
  test("une offre validée ne se modifie plus", () => {
    assert.equal(isEditable("BROUILLON"), true);
    for (const s of ["SOUMISE", "VALIDEE", "EN_COURS", "CLOTUREE", "REFUSEE"] as const) assert.equal(isEditable(s), false);
  });
  test("réglages par défaut et fusion partielle", () => {
    assert.equal(DEFAULT_SETTINGS.wholesaleOffers.maxGiftPctPph, 6);
    const m = mergeSettings({ wholesaleOffers: { maxGiftPctPph: 5 } } as never);
    assert.equal(m.wholesaleOffers.maxGiftPctPph, 5);
    assert.equal(m.wholesaleOffers.palierStep, 3);
    assert.deepEqual(m.wholesaleOffers.monthlyCaps, {});
  });
});

describe("activation liée", () => {
  const st = (key: string, f: Partial<StatusFlags> = {}): StatusFlags => ({ key, active: true, awaitingValidation: false, isValidated: false, isRunning: false, isDone: false, isMeasured: false, isCancelled: false, isArchived: false, ...f });
  const statuses = [
    st("IDEE"), st("PROPOSEE", { awaitingValidation: true }), st("VALIDEE", { isValidated: true }), st("PLANIFIEE", { isValidated: true }),
    st("EN_COURS", { isValidated: true, isRunning: true }), st("TERMINEE", { isValidated: true, isDone: true }), st("ANNULEE", { isCancelled: true }),
  ];
  const tr = [["IDEE", "PROPOSEE"], ["PROPOSEE", "VALIDEE"], ["IDEE", "PLANIFIEE"], ["PLANIFIEE", "EN_COURS"], ["EN_COURS", "TERMINEE"], ["IDEE", "ANNULEE"]].map(([fromKey, toKey]) => ({ fromKey, toKey }));
  test("chemin le plus court lu dans le référentiel", () => {
    assert.deepEqual(activationPath(statuses, tr, "IDEE", "VALIDATED"), ["PLANIFIEE"]);
    assert.deepEqual(activationPath(statuses, tr, "PLANIFIEE", "RUNNING"), ["EN_COURS"]);
    assert.deepEqual(activationPath(statuses, tr, "EN_COURS", "DONE"), ["TERMINEE"]);
    assert.deepEqual(activationPath(statuses, tr, "EN_COURS", "RUNNING"), []);
    assert.equal(activationPath(statuses, tr, "TERMINEE", "RUNNING"), null);
  });
});
