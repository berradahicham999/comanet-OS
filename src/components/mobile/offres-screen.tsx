"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { CheckCircle2, Plus, Trash2, X } from "lucide-react";
import clsx from "clsx";
import { normKey } from "@/lib/import/normalize";
import {
  LIGHT_LABELS, OFFER_STATUS_LABELS, OFFER_STATUS_TONES, VERDICT_LABELS, giftsDue, paliersIn, palierError, priceOffer, trafficLight,
  type GiftInput, type Light, type OfferStatus, type Verdict,
} from "@/lib/wholesale/offer-shared";
import type { OfferDetail, OfferListRow, OfferContext } from "@/lib/wholesale/offers";
import { useMobile } from "./mobile-app";
import { Skeleton } from "./mobile-shell";
import { Qty, shrink } from "./operations-screen";
import { localDay } from "./stock-editor";

/**
 * ANIMATION GROSSISTE — écrans du téléphone (Sara chez le grossiste, la direction pour valider). En ligne : le chiffrage
 * s'affiche à chaque frappe (`priceOffer()` et `trafficLight()`, les mêmes fonctions que le serveur), le serveur recalcule
 * et enregistre. Tout passe par `/api/m/offres`.
 */

type Moulinette = {
  today: string;
  thresholds: { maxGiftPctPph: number; redGiftPctPph: number; dotationGapAlertPct: number };
  wholesalers: { id: string; name: string; city: string | null }[];
  brands: { id: string; name: string }[];
  products: { productId: string; brandId: string | null; name: string; pph: number | null; costPrice: number | null; netPrice: number | null }[];
  items: { id: string; name: string; brandId: string | null; category: string; stock: number; unitCost: number }[];
  context: OfferContext | null;
  seeMargins: boolean;
};

const TONE: Record<string, string> = { yellow: "bg-orange-soft text-orange", blue: "bg-blue-soft text-blue", green: "bg-green-soft text-green", red: "bg-red-soft text-red", accent: "bg-accent-soft text-accent", gray: "bg-surface-2 text-ink-2", orange: "bg-orange-soft text-orange" };
const LIGHT_TONE: Record<Light, string> = { VERT: "bg-green-soft text-green border-green/30", ORANGE: "bg-orange-soft text-orange border-orange/30", ROUGE: "bg-red-soft text-red border-red/30" };
const fmtDay = (d: string) => new Date(`${d.slice(0, 10)}T12:00:00Z`).toLocaleDateString("fr-FR", { day: "numeric", month: "short", timeZone: "UTC" });
const mad = (v: number | null | undefined, dec = 0) => (v === null || v === undefined ? "—" : `${v.toLocaleString("fr-FR", { minimumFractionDigits: dec, maximumFractionDigits: dec })} MAD`);
const pct = (v: number | null | undefined) => (v === null || v === undefined ? "—" : `${v.toLocaleString("fr-FR", { maximumFractionDigits: 2 })} %`);
const amount = (v: string) => { const n = Number(v.replace(/\s/g, "").replace(",", ".")); return v.trim() === "" || !Number.isFinite(n) ? null : n; };
const uid = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
const plusDays = (d: string, n: number) => { const t = new Date(`${d}T12:00:00Z`); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };

async function post<T = Record<string, unknown>>(body: Record<string, unknown>): Promise<T> {
  const r = await fetch("/api/m/offres", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? "Enregistrement impossible.");
  return j as T;
}

function useQueryId(): string | null | undefined {
  const [id, setId] = useState<string | null | undefined>(undefined);
  useEffect(() => { const h = setTimeout(() => setId(new URLSearchParams(window.location.search).get("id")), 0); return () => clearTimeout(h); }, []);
  return id;
}

function Offline() {
  return <div className="card p-4 text-[14px] text-muted">Pas de réseau : les offres grossiste se chiffrent, se valident et se saisissent en ligne.</div>;
}

function Pill({ tone, children }: { tone: string; children: React.ReactNode }) {
  return <span className={clsx("shrink-0 rounded-full px-2 py-0.5 text-[11.5px] font-medium", TONE[tone] ?? TONE.gray)}>{children}</span>;
}

function Row({ k, v, strong }: { k: string; v: React.ReactNode; strong?: boolean }) {
  return <div className="flex items-baseline justify-between gap-3 py-1.5 border-b border-line last:border-0"><span className="text-[13px] text-muted">{k}</span><span className={clsx("text-[14px] text-right num", strong ? "font-semibold text-ink" : "text-ink-2")}>{v}</span></div>;
}

function LightBox({ light, reasons, max }: { light: Light; reasons: string[]; max?: number }) {
  return (
    <div className={clsx("rounded-2xl border px-3 py-2.5", LIGHT_TONE[light])}>
      <div className="flex items-center gap-2 text-[14.5px] font-semibold"><span className="h-3 w-3 rounded-full bg-current" /> Feu {LIGHT_LABELS[light].toLowerCase()}</div>
      {reasons.length > 0 && <ul className="mt-1 space-y-0.5 text-[12.5px]">{reasons.slice(0, max ?? 6).map((r) => <li key={r}>· {r}</li>)}</ul>}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Liste                                                               */
/* ------------------------------------------------------------------ */

export function OffersListScreen() {
  const { online } = useMobile();
  const [rows, setRows] = useState<OfferListRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<"ACTIVES" | "TOUTES">("ACTIVES");
  useEffect(() => {
    if (!online) return;
    let stale = false;
    fetch(`/api/m/offres${tab === "ACTIVES" ? "?status=ACTIVES" : ""}`, { cache: "no-store" })
      .then(async (r) => { const j = await r.json(); if (!r.ok) throw new Error(j.error ?? "Chargement impossible."); if (!stale) { setRows(j.offers); setError(null); } })
      .catch((e) => { if (!stale) setError(e instanceof Error ? e.message : "Chargement impossible."); });
    return () => { stale = true; };
  }, [online, tab]);
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-[20px] font-semibold text-ink">Offres grossiste</h1>
        <Link href="/m/offre-edit" prefetch={false} className="btn-primary h-11 px-4 text-[14.5px]">+ Offre</Link>
      </div>
      <div className="flex gap-2">
        {(["ACTIVES", "TOUTES"] as const).map((t) => <button key={t} type="button" onClick={() => setTab(t)} className={clsx("min-h-10 px-3.5 rounded-full border text-[13.5px] font-medium", tab === t ? "bg-ink text-white border-ink" : "bg-surface border-line text-ink-2")}>{t === "ACTIVES" ? "En cours et à venir" : "Historique"}</button>)}
      </div>
      {!online && <Offline />}
      {error && <div className="card p-3 text-[13.5px] text-red">{error}</div>}
      {online && !rows && !error && <Skeleton />}
      {rows && rows.length === 0 && <p className="card p-4 text-[14px] text-muted">Aucune offre. Touchez « + Offre » chez le grossiste : la moulinette chiffre la dotation, le coût et la part gift / PPH pendant que vous saisissez.</p>}
      {rows && rows.length > 0 && (
        <ul className="space-y-2">
          {rows.map((o) => (
            <li key={o.id}>
              <Link href={`/m/offre?id=${o.id}`} prefetch={false} className="card p-3 block space-y-1">
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1"><div className="text-[15px] font-semibold text-ink leading-snug">{o.client}</div><div className="text-[12.5px] text-muted">{o.brand} · {fmtDay(o.startDate)} → {fmtDay(o.endDate)}{o.version > 1 ? ` · v${o.version}` : ""}</div></div>
                  <Pill tone={OFFER_STATUS_TONES[o.status]}>{OFFER_STATUS_LABELS[o.status]}</Pill>
                </div>
                <div className="text-[13px] text-ink-2">{o.palierBuy} achetés = {o.gifts || "—"}</div>
                <div className="text-[12.5px] text-muted">{o.units} / {o.targetUnits} unités · {o.pharmacies} pharmacie{o.pharmacies > 1 ? "s" : ""} · {mad(o.plannedTotal)}{o.light ? ` · feu ${LIGHT_LABELS[o.light].toLowerCase()}` : ""}{o.pendingReassort ? " · réassort demandé" : ""}</div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Raccourci de l'accueil de l'animatrice. */
export function HomeOffers() {
  return (
    <Link href="/m/offres" prefetch={false} className="card p-4 flex items-center justify-between">
      <span><span className="label block">Animation grossiste</span><span className="text-[14px] text-ink">Mes offres, la moulinette et la saisie des ventes</span></span>
      <span className="text-accent text-[13.5px]">Ouvrir</span>
    </Link>
  );
}

/* ------------------------------------------------------------------ */
/* Moulinette                                                          */
/* ------------------------------------------------------------------ */

type GiftDraft = { key: string; itemId: string | null; newName: string; newCost: string; newSupplier: string; qty: number };

export function OfferEditScreen() {
  const { online } = useMobile();
  const id = useQueryId();
  const [data, setData] = useState<Moulinette | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [clientId, setClientId] = useState<string | null>(null);
  const [clientQ, setClientQ] = useState("");
  // Multimarque : produits cochés dans une ou plusieurs marques ; la marque principale (budget, primes, validation) est
  // celle choisie parmi les marques des produits, sinon la plus représentée.
  const [mainChoice, setMainChoice] = useState<string | null>(null);
  const [pickedIds, setPickedIds] = useState<string[]>([]);
  const [productQ, setProductQ] = useState("");
  const [brandFilter, setBrandFilter] = useState<string | null>(null);
  const [palierText, setPalierText] = useState("3");
  const [target, setTarget] = useState("");
  const [prime, setPrime] = useState("");
  const [start, setStart] = useState(localDay);
  const [end, setEnd] = useState(() => plusDays(localDay(), 30));
  const [gifts, setGifts] = useState<GiftDraft[]>([]);
  const [note, setNote] = useState("");
  const [redReason, setRedReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [done, setDone] = useState<{ id: string; submitted: boolean } | null>(null);
  const [eventId] = useState(uid);
  const [loaded, setLoaded] = useState(false);

  // Brouillon existant : on reprend ses valeurs.
  useEffect(() => {
    if (!online || !id || loaded) return;
    fetch(`/api/m/offres?view=offer&id=${id}`, { cache: "no-store" }).then(async (r) => {
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? "Offre introuvable.");
      const o = j.offer as OfferDetail;
      setClientId(o.client.id); setMainChoice(o.offer.brandId); setPickedIds(o.products.map((p) => p.productId)); setPalierText(String(o.offer.palierBuy));
      setTarget(String(o.offer.targetUnits)); setPrime(o.offer.primePerPalier ?? ""); setStart(o.offer.startDate); setEnd(o.offer.endDate); setNote(o.offer.note ?? "");
      setGifts(o.gifts.map((g) => ({ key: g.id, itemId: g.isNew ? null : g.inventoryItemId, newName: g.isNew ? g.name : "", newCost: g.isNew && g.unitCost !== null ? String(g.unitCost) : "", newSupplier: g.newSupplier ?? "", qty: g.qtyPerPalier })));
      setLoaded(true);
    }).catch((e) => setError(e instanceof Error ? e.message : "Chargement impossible."));
  }, [online, id, loaded]);

  // Marques des produits cochés, la plus représentée d'abord.
  const selectedBrands = useMemo(() => {
    const n = new Map<string, number>();
    for (const p of data?.products ?? []) if (p.brandId && pickedIds.includes(p.productId)) n.set(p.brandId, (n.get(p.brandId) ?? 0) + 1);
    return [...n.entries()].sort((a, b) => b[1] - a[1]).map(([b, c]) => ({ id: b, count: c }));
  }, [data, pickedIds]);
  const brandId = mainChoice && selectedBrands.some((b) => b.id === mainChoice) ? mainChoice : (selectedBrands[0]?.id ?? (data ? null : mainChoice));

  const load = useCallback(async () => {
    try {
      const qs = new URLSearchParams({ view: "moulinette", ...(clientId ? { clientId } : {}), ...(brandId ? { brandId } : {}) });
      const r = await fetch(`/api/m/offres?${qs}`, { cache: "no-store" });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? "Chargement impossible.");
      setData(j); setError(null);
    } catch (e) { setError(e instanceof Error ? e.message : "Chargement impossible."); }
  }, [clientId, brandId]);
  useEffect(() => { if (!online) return; const h = setTimeout(() => void load(), 0); return () => clearTimeout(h); }, [online, load]);

  const targetN = Number(target) || 0;
  const palier = Number(palierText) || 0;
  const productIds = pickedIds;
  const pricing = useMemo(() => {
    if (!data) return null;
    const ginputs: GiftInput[] = gifts.map((g) => {
      const it = g.itemId ? data.items.find((i) => i.id === g.itemId) : null;
      return { key: g.key, name: it?.name ?? (g.newName || "Nouveau gift"), qtyPerPalier: g.qty, unitCost: it ? it.unitCost : amount(g.newCost), stock: it ? it.stock : null };
    });
    const products = data.products.filter((p) => productIds.includes(p.productId));
    const p = priceOffer({ palierBuy: palier, targetUnits: targetN, primePerPalier: amount(prime), gifts: ginputs, products });
    const ctx = data.context;
    const light = trafficLight(p, {
      budgetRemaining: ctx?.budgetRemaining ?? null, capRemaining: ctx?.capRemaining ?? null,
      stockShort: ginputs.filter((g) => g.stock !== null && g.stock < (p.dotation[g.key] ?? 0)).map((g) => g.name),
      newGifts: ginputs.filter((g) => g.stock === null).map((g) => g.name),
    }, data.thresholds);
    return { p, light, ginputs };
  }, [data, gifts, productIds, palier, targetN, prime]);

  if (!online) return <div className="space-y-4"><h1 className="text-[20px] font-semibold text-ink">Moulinette</h1><Offline /></div>;
  if (error && !data) return <div className="card p-3 text-[13.5px] text-red">{error}</div>;
  if (!data || id === undefined || (id && !loaded)) return <Skeleton />;

  if (done) {
    return (
      <div className="space-y-4">
        <div className="rounded-2xl bg-green-soft border border-green/30 px-4 py-3 text-[14.5px] text-green font-medium flex items-start gap-2">
          <CheckCircle2 size={19} className="shrink-0 mt-0.5" />
          <span>{done.submitted ? "Offre envoyée : Hicham et Samy sont notifiés. Vous recevrez leur décision ici." : "Brouillon enregistré."}</span>
        </div>
        <Link href={`/m/offre?id=${done.id}`} prefetch={false} className="btn-primary w-full h-14 text-[16px]">Voir l&apos;offre</Link>
        <Link href="/m/offres" prefetch={false} className="btn-secondary w-full h-12 text-[15px]">Mes offres</Link>
      </div>
    );
  }

  const pErr = palierText === "" ? null : palierError(palier);
  const brandNameOf = (b: string | null) => data.brands.find((x) => x.id === b)?.name ?? "autre marque";
  const pickedSet = new Set(pickedIds);
  const brandsWithProducts = data.brands.filter((b) => data.products.some((p) => p.brandId === b.id));
  const inFilter = brandFilter ? data.products.filter((p) => p.brandId === brandFilter) : data.products;
  const shownProducts = (productQ.trim() ? inFilter.filter((p) => normKey(p.name).includes(normKey(productQ))) : inFilter)
    .slice().sort((a, b) => Number(pickedSet.has(b.productId)) - Number(pickedSet.has(a.productId)));
  const allFilterPicked = inFilter.length > 0 && inFilter.every((p) => pickedSet.has(p.productId));
  const toggleFilterAll = () => {
    const ids = inFilter.map((p) => p.productId);
    setPickedIds((l) => (allFilterPicked ? l.filter((x) => !ids.includes(x)) : [...new Set([...l, ...ids])]));
  };
  const giftWords = gifts.map((g) => `${g.qty} ${(g.itemId ? data.items.find((i) => i.id === g.itemId)?.name : g.newName) || "gift"}`).join(" + ");
  const client = data.wholesalers.find((w) => w.id === clientId) ?? null;
  const foundClients = clientQ.length >= 2 ? data.wholesalers.filter((w) => normKey(w.name).includes(normKey(clientQ)) || normKey(w.city ?? "").includes(normKey(clientQ))).slice(0, 8) : data.wholesalers.slice(0, 8);
  const usedItems = new Set(gifts.map((g) => g.itemId).filter(Boolean));
  const canSave = !!clientId && !!brandId && productIds.length > 0 && gifts.length > 0 && palier > 0 && targetN >= palier && !pErr && !busy;
  const red = pricing?.light.light === "ROUGE";

  async function save(submit: boolean) {
    setBusy(true); setMsg(null);
    try {
      const r = await post<{ id: string }>({
        action: "save", id: id ?? null, clientEventId: id ? null : eventId, clientId, brandId, productIds, palierBuy: palier, targetUnits: targetN,
        primePerPalier: amount(prime), startDate: start, endDate: end, note,
        gifts: gifts.map((g) => ({ inventoryItemId: g.itemId, newName: g.itemId ? null : g.newName, newUnitCost: g.itemId ? null : amount(g.newCost), newSupplier: g.itemId ? null : g.newSupplier, qtyPerPalier: g.qty })),
      });
      if (submit) await post({ action: "submit", id: r.id, redReason: red ? redReason : null });
      setDone({ id: r.id, submitted: submit });
      window.scrollTo({ top: 0 });
    } catch (e) { setMsg(e instanceof Error ? e.message : "Enregistrement impossible."); }
    finally { setBusy(false); }
  }

  const ctx = data.context;
  return (
    <div className="space-y-4 pb-6">
      <h1 className="text-[20px] font-semibold text-ink">{id ? "Modifier l'offre" : "Nouvelle offre grossiste"}</h1>

      <section>
        <span className="label block mb-1">Grossiste</span>
        {client ? (
          <button type="button" onClick={() => { setClientId(null); setClientQ(""); }} className="card w-full px-3 min-h-12 flex items-center justify-between text-left"><span className="text-[15px] font-medium">{client.name}{client.city ? <span className="text-muted font-normal"> · {client.city}</span> : null}</span><X size={16} /></button>
        ) : (
          <>
            <input value={clientQ} onChange={(e) => setClientQ(e.target.value)} placeholder="Chercher un grossiste…" aria-label="Chercher un grossiste" className="input h-12 text-[15px]" />
            <div className="mt-1.5 rounded-xl border border-line divide-y divide-line bg-surface">
              {foundClients.map((w) => <button key={w.id} type="button" onClick={() => setClientId(w.id)} className="w-full text-left px-3 min-h-12 py-2 text-[14px]">{w.name}{w.city ? <span className="text-muted"> · {w.city}</span> : null}</button>)}
              {foundClients.length === 0 && <div className="px-3 py-2 text-[13px] text-muted">Aucun grossiste : la fiche client doit être de type « Grossiste ».</div>}
            </div>
          </>
        )}
      </section>

      <section>
        <span className="label block mb-1">Produits de l&apos;offre — une ou plusieurs marques</span>
        <div className="flex gap-1.5 overflow-x-auto pb-1 -mx-1 px-1">
          {[{ id: null as string | null, name: "Toutes" }, ...brandsWithProducts].map((b) => {
            const n = b.id ? data.products.filter((p) => p.brandId === b.id && pickedSet.has(p.productId)).length : pickedIds.length;
            return (
              <button key={b.id ?? "all"} type="button" onClick={() => setBrandFilter(b.id)} className={clsx("shrink-0 min-h-10 px-3 rounded-full border text-[13.5px] font-medium", brandFilter === b.id ? "bg-ink text-white border-ink" : "bg-surface border-line text-ink-2")}>
                {b.name}{n > 0 ? <span className="ml-1 opacity-75">· {n}</span> : null}
              </button>
            );
          })}
        </div>
        <div className="mt-1.5 flex gap-2">
          <input value={productQ} onChange={(e) => setProductQ(e.target.value)} placeholder="Chercher un produit…" aria-label="Chercher un produit" className="input h-11 flex-1 text-[15px]" />
          {brandFilter && inFilter.length > 0 && <button type="button" onClick={toggleFilterAll} className="btn-secondary h-11 px-3 text-[13px] shrink-0">{allFilterPicked ? "Tout décocher" : "Toute la gamme"}</button>}
        </div>
        <ul className="mt-1.5 rounded-xl border border-line divide-y divide-line bg-surface max-h-80 overflow-y-auto">
          {shownProducts.map((p) => {
            const on = pickedSet.has(p.productId);
            return (
              <li key={p.productId}>
                <label className="flex items-center gap-3 px-3 min-h-12 py-2 cursor-pointer">
                  <input type="checkbox" checked={on} onChange={() => setPickedIds((l) => (on ? l.filter((x) => x !== p.productId) : [...l, p.productId]))} className="h-5 w-5 shrink-0" />
                  <span className="min-w-0 flex-1 text-[14px] leading-snug">{p.name}{!brandFilter && <span className="block text-[11.5px] text-muted">{brandNameOf(p.brandId)}</span>}</span>
                  <span className="text-[12px] text-muted num shrink-0">{p.pph === null ? "PPH —" : mad(p.pph)}</span>
                </label>
              </li>
            );
          })}
          {shownProducts.length === 0 && <li className="px-3 py-2 text-[13px] text-muted">{data.products.length ? "Aucun produit ne correspond." : "Aucun produit actif."}</li>}
        </ul>
        {pickedIds.length > 0 && (
          <p className="mt-1.5 text-[13px] text-ink-2">
            {pickedIds.length} produit{pickedIds.length > 1 ? "s" : ""} : {selectedBrands.map((b) => `${brandNameOf(b.id)} (${b.count})`).join(", ")}
            <button type="button" onClick={() => setPickedIds([])} className="ml-2 text-accent">Vider</button>
          </p>
        )}
        {selectedBrands.length > 1 && (
          <label className="block mt-2">
            <span className="label block mb-1">Marque principale (budget, primes, validation)</span>
            <select value={brandId ?? ""} onChange={(e) => setMainChoice(e.target.value)} className="select h-11 w-full text-[14px]" aria-label="Marque principale">
              {selectedBrands.map((b) => <option key={b.id} value={b.id}>{brandNameOf(b.id)}</option>)}
            </select>
          </label>
        )}
      </section>

      <section>
        <span className="label block mb-1">Palier : combien d&apos;unités achetées pour un gift ?</span>
        <div className="flex flex-wrap gap-1.5">
          {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => (
            <button key={n} type="button" onClick={() => setPalierText(String(n))} className={clsx("h-11 w-11 rounded-xl border text-[15px] font-semibold", palier === n ? "bg-accent text-white border-accent" : "bg-surface border-line text-ink-2")}>{n}</button>
          ))}
          <input value={[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].includes(palier) ? "" : palierText} onChange={(e) => setPalierText(e.target.value.replace(/\D/g, "").slice(0, 3))} inputMode="numeric" placeholder="autre" aria-label="Autre palier" className="input h-11 w-20 text-center text-[15px]" />
        </div>
        {palier > 0 && !pErr && <p className="mt-1.5 text-[13.5px] text-ink-2">{palier} acheté{palier > 1 ? "s" : ""} = {giftWords || "le gift choisi plus bas"} offert{gifts.length > 1 || gifts.some((g) => g.qty > 1) ? "s" : ""}</p>}
        {pErr && <p className="mt-1.5 text-[12.5px] text-red">{pErr}</p>}
      </section>

      <label className="block">
        <span className="label block mb-1">Objectif de ventes pendant l&apos;offre (unités)</span>
        <input value={target} onChange={(e) => setTarget(e.target.value.replace(/\D/g, ""))} inputMode="numeric" placeholder="ex. 30" className="input h-12 text-[17px] font-semibold" aria-label="Objectif de ventes en unités" />
        <span className="block mt-1 text-[12px] text-muted">Combien d&apos;unités le grossiste doit vendre. Ce chiffre sert à calculer combien de gifts déposer et ce que coûte l&apos;offre.</span>
      </label>

      {pickedIds.length > 0 && (
        <section>
          <span className="label block mb-1.5">Gift offert par palier (tout le stock Matériel, toutes marques)</span>
          <ul className="space-y-2">
            {gifts.map((g) => {
              const it = g.itemId ? data.items.find((i) => i.id === g.itemId) : null;
              return (
                <li key={g.key} className="card px-3 py-2 space-y-2">
                  <div className="flex items-center gap-2">
                    <div className="min-w-0 flex-1 text-[14px] leading-snug">
                      {it ? <>{it.name}<div className="text-[12px] text-muted">{it.stock} en stock · {mad(it.unitCost, 2)} pièce · dotation {pricing?.p.dotation[g.key] ?? 0}</div></> : <span className="font-medium">Nouveau gift</span>}
                    </div>
                    <Qty value={g.qty} onChange={(n) => setGifts((l) => l.map((x) => (x.key === g.key ? { ...x, qty: Math.max(1, n) } : x)))} label={`Gifts par palier — ${it?.name ?? "nouveau gift"}`} />
                    <button type="button" onClick={() => setGifts((l) => l.filter((x) => x.key !== g.key))} className="h-11 w-9 flex items-center justify-center text-muted" aria-label="Retirer le gift"><Trash2 size={16} /></button>
                  </div>
                  {!it && (
                    <div className="grid grid-cols-2 gap-2">
                      <input value={g.newName} onChange={(e) => setGifts((l) => l.map((x) => (x.key === g.key ? { ...x, newName: e.target.value } : x)))} placeholder="Nom (trousse, pochette…)" aria-label="Nom du nouveau gift" className="input h-11 col-span-2" />
                      <input value={g.newCost} onChange={(e) => setGifts((l) => l.map((x) => (x.key === g.key ? { ...x, newCost: e.target.value } : x)))} inputMode="decimal" placeholder="Prix d'achat HT" aria-label="Prix d'achat HT du nouveau gift" className="input h-11" />
                      <input value={g.newSupplier} onChange={(e) => setGifts((l) => l.map((x) => (x.key === g.key ? { ...x, newSupplier: e.target.value } : x)))} placeholder="Fournisseur" aria-label="Fournisseur du nouveau gift" className="input h-11" />
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          <div className="mt-2 flex gap-2">
            <select value="" onChange={(e) => { const v = e.target.value; if (v) setGifts((l) => [...l, { key: uid(), itemId: v, newName: "", newCost: "", newSupplier: "", qty: 1 }]); }} className="select h-12 flex-1 text-[14px]" aria-label="Ajouter un gift du stock Matériel">
              <option value="">+ Gift du stock Matériel…</option>
              {data.items.filter((i) => !usedItems.has(i.id)).map((i) => <option key={i.id} value={i.id}>{i.name}{i.brandId ? ` (${brandNameOf(i.brandId)})` : ""} — {i.stock} en stock — {mad(i.unitCost, 2)}</option>)}
            </select>
            <button type="button" onClick={() => setGifts((l) => [...l, { key: uid(), itemId: null, newName: "", newCost: "", newSupplier: "", qty: 1 }])} className="btn-secondary h-12 px-3 text-[13.5px]"><Plus size={15} /> Nouveau</button>
          </div>
        </section>
      )}

      <section className="grid grid-cols-2 gap-2">
        <label className="block"><span className="label block mb-1">Début</span><input type="date" value={start} onChange={(e) => setStart(e.target.value)} className="input h-12" aria-label="Date de début" /></label>
        <label className="block"><span className="label block mb-1">Fin</span><input type="date" value={end} onChange={(e) => setEnd(e.target.value)} className="input h-12" aria-label="Date de fin" /></label>
        <label className="block col-span-2"><span className="label block mb-1">Prime téléphoniste par palier (MAD, facultatif)</span><input value={prime} onChange={(e) => setPrime(e.target.value)} inputMode="decimal" placeholder="0" className="input h-12" aria-label="Prime téléphoniste par palier" /></label>
      </section>

      {pricing && (
        <section className="card p-3 space-y-2">
          <div className="label">Chiffrage, si l&apos;objectif est atteint</div>
          {targetN <= 0 || palier <= 0 ? (
            <p className="text-[13px] text-muted">Indiquez le palier et l&apos;objectif de ventes : le calcul s&apos;affiche ici.</p>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-2">
                <div className="rounded-xl bg-surface-2 p-2.5"><div className="text-[11.5px] text-muted">Gifts à déposer</div><div className="text-[18px] font-semibold num">{pricing.p.dotationTotal}</div><div className="text-[11.5px] text-muted">{targetN} ÷ {palier} = {pricing.p.paliers} palier{pricing.p.paliers > 1 ? "s" : ""}</div></div>
                <div className="rounded-xl bg-surface-2 p-2.5"><div className="text-[11.5px] text-muted">Coût total de l&apos;offre</div><div className="text-[18px] font-semibold num">{mad(pricing.p.total)}</div><div className="text-[11.5px] text-muted">{pricing.p.costPerUnit === null ? "—" : `${mad(pricing.p.costPerUnit, 2)} par unité vendue`}</div></div>
              </div>
              {/* Le calcul, ligne par ligne : ce qui fait le coût total. */}
              <div className="rounded-xl border border-line px-3 py-2 text-[13px] text-ink-2 space-y-1">
                <div>Objectif {targetN} unités ÷ palier de {palier} = <b className="text-ink">{pricing.p.paliers} fois</b> le palier atteint.</div>
                {pricing.ginputs.map((g) => (
                  <div key={g.key}>
                    {pricing.p.paliers} × {g.qtyPerPalier} {g.name} = <b className="text-ink">{pricing.p.dotation[g.key] ?? 0} à déposer</b>
                    {g.unitCost !== null ? <> × {mad(g.unitCost, 2)} = <b className="text-ink">{mad((pricing.p.dotation[g.key] ?? 0) * g.unitCost)}</b></> : <span className="text-orange"> · prix d&apos;achat inconnu</span>}
                  </div>
                ))}
                {pricing.p.primeCost > 0 && <div>Primes téléphonistes : {pricing.p.paliers} × {mad(amount(prime) ?? 0)} = <b className="text-ink">{mad(pricing.p.primeCost)}</b></div>}
                <div className="pt-1 border-t border-line">Coût total = gifts {mad(pricing.p.giftCost)}{pricing.p.primeCost > 0 ? ` + primes ${mad(pricing.p.primeCost)}` : ""} = <b className="text-ink">{mad(pricing.p.total)}</b>{pricing.p.costPerUnit !== null ? <>, soit {mad(pricing.p.costPerUnit, 2)} par unité vendue ({mad(pricing.p.total)} ÷ {targetN}).</> : "."}</div>
              </div>
              <Row k="Part du gift dans le PPH" v={<span className={clsx(pricing.p.giftPctPph !== null && pricing.p.giftPctPph > data.thresholds.maxGiftPctPph ? "text-red font-semibold" : "")}>{pct(pricing.p.giftPctPph)} <span className="text-[11.5px] text-muted">(règle ≤ {data.thresholds.maxGiftPctPph} %)</span></span>} />
            </>
          )}
          <Row k="Marge COMANET restante / unité" v={data.seeMargins ? <>{mad(pricing.p.worstMargin, 2)}{pricing.p.margins.length > 1 ? <span className="text-[11.5px] text-muted"> (produit le moins favorable)</span> : null}</> : <span className="text-muted">réservé</span>} />
          {pricing.p.pphRef && productIds.length > 1 && <p className="text-[11.5px] text-muted">Part calculée sur le PPH le plus bas : {pricing.p.pphRef.name} ({mad(pricing.p.pphRef.pph, 2)}).</p>}
          <LightBox light={pricing.light.light} reasons={pricing.light.reasons} />
        </section>
      )}

      {ctx && (
        <section className="card p-3">
          <div className="label mb-1">Contexte</div>
          <Row k="Dernière commande du grossiste" v={ctx.lastOrder ? `${fmtDay(ctx.lastOrder.date)} · ${mad(ctx.lastOrder.amountHt)} HT` : "aucune"} />
          {ctx.lastOrder && <Row k="Dernier achat de la marque" v={ctx.lastOrder.brandDate ? fmtDay(ctx.lastOrder.brandDate) : "aucun"} />}
          <Row k="Budget restant de la marque" v={ctx.budgetRemaining === null ? "non défini" : mad(ctx.budgetRemaining)} />
          <Row k="Votre plafond du mois restant" v={ctx.capRemaining === null ? "aucun plafond" : mad(ctx.capRemaining)} />
          {ctx.leftovers.length > 0 && <Row k="Gifts laissés chez ce grossiste" v={ctx.leftovers.map((l) => `${l.quantity} ${l.name}`).join(", ")} />}
        </section>
      )}

      <label className="block"><span className="label block mb-1">Note (facultatif)</span><textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} className="textarea" aria-label="Note" /></label>
      {red && <label className="block"><span className="label block mb-1 text-red">Motif obligatoire (feu rouge)</span><textarea value={redReason} onChange={(e) => setRedReason(e.target.value)} rows={2} className="textarea" placeholder="Pourquoi cette offre malgré le feu rouge ?" aria-label="Motif du feu rouge" /></label>}

      {msg && <div className="rounded-xl bg-red-soft border border-red/30 px-3 py-2 text-[13.5px] text-red">{msg}</div>}
      <button type="button" disabled={!canSave || (red && !redReason.trim())} onClick={() => void save(true)} className="btn-primary w-full h-14 text-[16px] disabled:opacity-50">{busy ? "Envoi…" : "Demander la validation"}</button>
      <button type="button" disabled={!canSave} onClick={() => void save(false)} className="btn-secondary w-full h-12 text-[15px] disabled:opacity-50">Enregistrer le brouillon</button>
      {!canSave && !busy && <p className="text-[12.5px] text-muted -mt-2">À remplir : grossiste, marque, produits, palier, au moins un gift et un objectif de ventes au moins égal au palier.</p>}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Fiche de l'offre                                                    */
/* ------------------------------------------------------------------ */

function useOffer(id: string | null | undefined) {
  const { online } = useMobile();
  const [offer, setOffer] = useState<OfferDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    if (!id) return;
    try {
      const r = await fetch(`/api/m/offres?view=offer&id=${id}`, { cache: "no-store" });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? "Chargement impossible.");
      setOffer(j.offer); setError(null);
    } catch (e) { setError(e instanceof Error ? e.message : "Chargement impossible."); }
  }, [id]);
  useEffect(() => { if (!online || !id) return; const h = setTimeout(() => void load(), 0); return () => clearTimeout(h); }, [online, id, load]);
  return { offer, error, reload: load, online };
}

export function OfferScreen() {
  const id = useQueryId();
  const { offer, error, reload, online } = useOffer(id);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [comment, setComment] = useState("");
  const [redReason, setRedReason] = useState("");
  const [reassort, setReassort] = useState<Record<string, number>>({});
  const [reassortReason, setReassortReason] = useState("");
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [dest, setDest] = useState<Record<string, "RECUPERES" | "LAISSES">>({});
  const [primePaid, setPrimePaid] = useState<string | null>(null);
  const [verdictNote, setVerdictNote] = useState("");
  const router = useRouter();

  if (!online) return <div className="space-y-4"><h1 className="text-[20px] font-semibold text-ink">Offre grossiste</h1><Offline /></div>;
  if (id === null) return <div className="card p-4 text-[14px] text-muted">Offre introuvable. <Link href="/m/offres" className="text-accent">Mes offres</Link></div>;
  if (error) return <div className="card p-3 text-[13.5px] text-red">{error} <Link href="/m/offres" className="text-accent">Mes offres</Link></div>;
  if (!offer) return <Skeleton />;

  const o = offer.offer;
  const st = o.status as OfferStatus;
  const p = offer.pricing;
  const pr = offer.progress;

  async function act(key: string, body: Record<string, unknown>, okText: string, after?: (j: Record<string, unknown>) => void) {
    setBusy(key); setMsg(null);
    try {
      const j = await post(body);
      setMsg({ ok: true, text: okText }); setComment("");
      after?.(j);
      await reload();
    } catch (e) { setMsg({ ok: false, text: e instanceof Error ? e.message : "Action impossible." }); await reload(); }
    finally { setBusy(null); window.scrollTo({ top: 0 }); }
  }

  const giftLine = offer.gifts.map((g) => `${g.qtyPerPalier} ${g.name}`).join(" + ");
  const lightNow = offer.lightNow;
  const pendingReassort = offer.dotations.find((d) => d.kind === "REASSORT" && d.status === "DEMANDEE");
  const toDeliver = offer.dotations.filter((d) => d.kind === "REASSORT" && d.status === "VALIDEE");
  const giftName = (gid: string) => offer.gifts.find((g) => g.id === gid)?.name ?? "gift";
  const docOf = (docId: string | null) => offer.documents.find((d) => d.id === docId);
  const closedNoPrime = primePaid ?? (o.plannedPrimeCost ?? "");

  return (
    <div className="space-y-4 pb-6">
      <div>
        <div className="flex items-start gap-2">
          <h1 className="min-w-0 flex-1 text-[20px] font-semibold text-ink leading-snug">{offer.client.name}</h1>
          <Pill tone={OFFER_STATUS_TONES[st]}>{OFFER_STATUS_LABELS[st]}</Pill>
        </div>
        <div className="text-[13px] text-muted">{offer.brand.name} · {fmtDay(o.startDate)} → {fmtDay(o.endDate)} · {offer.responsible}{o.version > 1 ? ` · version ${o.version}` : ""}</div>
      </div>

      {msg && <div className={clsx("rounded-xl border px-3 py-2 text-[13.5px]", msg.ok ? "bg-green-soft border-green/30 text-green" : "bg-red-soft border-red/30 text-red")}>{msg.text}</div>}

      {o.decision && o.decidedAt && (st === "BROUILLON" || st === "REFUSEE" || o.decisionComment) && (
        <div className={clsx("rounded-xl border px-3 py-2 text-[13.5px]", o.decision === "VALIDEE" ? "bg-green-soft border-green/30 text-green" : o.decision === "REFUSEE" ? "bg-red-soft border-red/30 text-red" : "bg-orange-soft border-orange/30 text-orange")}>
          {o.decision === "VALIDEE" ? "Validée" : o.decision === "REFUSEE" ? "Refusée" : "Modification demandée"} par {offer.decidedBy ?? "la direction"} le {fmtDay(String(o.decidedAt))}{o.decisionComment ? ` : ${o.decisionComment}` : ""}
        </div>
      )}

      <section className="card p-3">
        <div className="text-[15px] font-semibold text-ink">{o.palierBuy} achetés = {giftLine}</div>
        <div className="text-[12.5px] text-muted mb-1">{offer.products.map((x) => x.name).join(", ")}</div>
        <Row k="Objectif" v={`${o.targetUnits} unités · ${p.paliers} paliers`} />
        <Row k="Dotation prévue" v={offer.gifts.map((g) => `${p.dotation[g.id] ?? 0} ${g.name}`).join(", ")} />
        <Row k="Coût total prévu" v={mad(o.plannedTotal === null ? null : Number(o.plannedTotal))} strong />
        <Row k="Coût par unité" v={mad(p.costPerUnit, 2)} />
        <Row k="Part gift / PPH" v={pct(o.giftPctPph === null ? null : Number(o.giftPctPph))} />
        <Row k="Marge restante / unité" v={offer.can.seeMargins ? mad(p.worstMargin, 2) : <span className="text-muted">réservé</span>} />
        {o.redReason && <Row k="Motif (feu rouge)" v={o.redReason} />}
      </section>

      {(lightNow || o.light) && <LightBox light={(lightNow?.light ?? o.light) as Light} reasons={lightNow?.reasons ?? o.lightReasons ?? []} />}

      {(st === "BROUILLON" || st === "SOUMISE") && (
        <section className="card p-3">
          <div className="label mb-1">Contexte</div>
          <Row k="Dernière commande du grossiste" v={offer.context.lastOrder ? `${fmtDay(offer.context.lastOrder.date)} · ${mad(offer.context.lastOrder.amountHt)} HT` : "aucune"} />
          <Row k="Stock des gifts" v={offer.gifts.map((g) => `${g.name} : ${g.stock === null ? "à acheter" : g.stock}`).join(" · ")} />
          <Row k="Budget restant de la marque" v={offer.context.budgetRemaining === null ? "non défini" : mad(offer.context.budgetRemaining)} />
          <Row k={`Plafond du mois restant (${offer.responsible})`} v={offer.context.capRemaining === null ? "aucun plafond" : mad(offer.context.capRemaining)} />
        </section>
      )}

      {/* Brouillon : modifier, soumettre */}
      {offer.can.edit && <Link href={`/m/offre-edit?id=${o.id}`} prefetch={false} className="btn-secondary w-full h-12 text-[15px]">Modifier dans la moulinette</Link>}
      {offer.can.submit && (
        <section className="space-y-2">
          {lightNow?.light === "ROUGE" && <textarea value={redReason} onChange={(e) => setRedReason(e.target.value)} rows={2} className="textarea" placeholder="Motif obligatoire (feu rouge)" aria-label="Motif du feu rouge" />}
          <button type="button" disabled={!!busy || (lightNow?.light === "ROUGE" && !redReason.trim())} onClick={() => void act("submit", { action: "submit", id: o.id, redReason }, "Offre envoyée : la direction est notifiée.")} className="btn-primary w-full h-14 text-[16px] disabled:opacity-50">{busy === "submit" ? "Envoi…" : "Demander la validation"}</button>
        </section>
      )}
      {offer.can.deleteDraft && <button type="button" disabled={!!busy} onClick={() => { if (confirm("Supprimer ce brouillon ?")) void act("del", { action: "deleteDraft", id: o.id }, "Brouillon supprimé.", () => router.push("/m/offres")); }} className="w-full text-[13.5px] text-red min-h-11">Supprimer le brouillon</button>}

      {/* Décision de la direction */}
      {offer.can.decide && (
        <section className="card p-3 space-y-2">
          <div className="label">Votre décision</div>
          <textarea value={comment} onChange={(e) => setComment(e.target.value)} rows={2} className="textarea" placeholder="Commentaire (obligatoire pour refuser ou demander une modification)" aria-label="Commentaire de décision" />
          <button type="button" disabled={!!busy} onClick={() => void act("ok", { action: "decide", id: o.id, decision: "VALIDER", comment }, "Offre validée : Sara est notifiée.")} className="btn-primary w-full h-14 text-[16px] disabled:opacity-50">{busy === "ok" ? "…" : "Valider"}</button>
          <div className="grid grid-cols-2 gap-2">
            <button type="button" disabled={!!busy || !comment.trim()} onClick={() => void act("mod", { action: "decide", id: o.id, decision: "MODIFIER", comment }, "Modification demandée : l'offre revient en brouillon.")} className="btn-secondary h-12 text-[14.5px] disabled:opacity-50">Demander une modif</button>
            <button type="button" disabled={!!busy || !comment.trim()} onClick={() => void act("ko", { action: "decide", id: o.id, decision: "REFUSER", comment }, "Offre refusée.")} className="btn-secondary h-12 text-[14.5px] text-red disabled:opacity-50">Refuser</button>
          </div>
        </section>
      )}

      {/* Lancement */}
      {st === "VALIDEE" && (offer.can.launch ? (
        <section className="card p-3 space-y-2">
          <div className="text-[13.5px] text-ink-2">Lancer crée le BL de dotation sur le grossiste : {offer.gifts.map((g) => `${p.dotation[g.id] ?? 0} ${g.name}`).join(", ")} sortent du stock Matériel (charge déjà passée à l&apos;achat).</div>
          <button type="button" disabled={!!busy} onClick={() => void act("launch", { action: "launch", id: o.id }, "Offre lancée : dotation livrée, saisie des ventes ouverte.")} className="btn-primary w-full h-14 text-[16px] disabled:opacity-50">{busy === "launch" ? "Livraison…" : "Lancer : livrer la dotation"}</button>
        </section>
      ) : <p className="card p-3 text-[13.5px] text-muted">Offre validée : la direction ou le magasin la lance en livrant la dotation (BL de gifts).</p>)}

      {/* Suivi */}
      {(st === "EN_COURS" || st === "CLOTUREE") && (
        <section className="card p-3">
          <div className="flex items-baseline justify-between"><div className="label">Suivi</div><div className="text-[12px] text-muted">{st === "EN_COURS" ? (pr.daysLeft > 0 ? `${pr.daysLeft} j restants` : "date de fin passée") : "clôturée"}</div></div>
          <div className="mt-1.5 h-2.5 rounded-full bg-surface-2 overflow-hidden"><div className="h-full bg-accent" style={{ width: `${Math.min(100, pr.pct)}%` }} /></div>
          <Row k="Réalisé / objectif" v={`${pr.units} / ${o.targetUnits} (${pct(pr.pct)})`} strong />
          <Row k="Écoulement des gifts" v={`${pr.giftsGiven} remis / ${pr.giftsDoted} dotés (${pct(pr.sellThroughPct)})`} />
          <Row k="Gifts restants théoriques" v={pr.giftsLeft} />
          {st === "EN_COURS" && <Row k="Rythme nécessaire" v={pr.dailyNeeded === null ? "—" : `${pr.dailyNeeded.toLocaleString("fr-FR")} unités / jour`} />}
          <Row k="Pharmacies touchées" v={`${pr.pharmacies} dont ${pr.newPharmacies} nouvelle${pr.newPharmacies > 1 ? "s" : ""}`} />
        </section>
      )}
      {offer.can.sell && <Link href={`/m/offre-ventes?id=${o.id}`} prefetch={false} className="btn-primary w-full h-14 text-[16px]">Saisir des ventes</Link>}

      {/* Dotations et réassorts */}
      {offer.dotations.some((d) => d.status === "LIVREE" || d.kind === "REASSORT") && (
        <section className="card p-3">
          <div className="label mb-1">Dotations</div>
          {offer.dotations.filter((d) => d.status !== "ANNULEE").map((d) => (
            <div key={d.id} className="py-1.5 border-b border-line last:border-0 text-[13px]">
              <div className="flex justify-between gap-2"><span className="text-ink-2">{d.kind === "INITIALE" ? "Dotation initiale" : "Réassort"} · {d.lines.map((l) => `${l.quantity} ${giftName(l.giftId)}`).join(", ")}</span>
                <span className="text-muted shrink-0">{d.status === "LIVREE" ? `livrée${docOf(d.documentId)?.number ? ` · ${docOf(d.documentId)!.number}` : ""}` : d.status === "DEMANDEE" ? "à valider" : d.status === "VALIDEE" ? "à livrer" : d.status === "REFUSEE" ? "refusée" : d.status.toLowerCase()}</span></div>
              {d.reason && <div className="text-[12px] text-muted">{d.reason}</div>}
            </div>
          ))}
          {pendingReassort && offer.can.decideReassort && (
            <div className="mt-2 space-y-2">
              <textarea value={comment} onChange={(e) => setComment(e.target.value)} rows={2} className="textarea" placeholder="Commentaire (obligatoire pour refuser)" aria-label="Commentaire sur le réassort" />
              <div className="grid grid-cols-2 gap-2">
                <button type="button" disabled={!!busy} onClick={() => void act("rok", { action: "decideReassort", id: pendingReassort.id, approve: true, comment }, "Réassort validé.", (j) => { if (j.error) setMsg({ ok: false, text: `Réassort validé, livraison en attente : ${j.error}` }); })} className="btn-primary h-12 text-[14.5px]">Valider et livrer</button>
                <button type="button" disabled={!!busy || !comment.trim()} onClick={() => void act("rko", { action: "decideReassort", id: pendingReassort.id, approve: false, comment }, "Réassort refusé.")} className="btn-secondary h-12 text-[14.5px] text-red disabled:opacity-50">Refuser</button>
              </div>
            </div>
          )}
          {offer.can.deliver && st === "EN_COURS" && toDeliver.map((d) => <button key={d.id} type="button" disabled={!!busy} onClick={() => void act(`dl${d.id}`, { action: "deliver", id: d.id }, "Réassort livré.")} className="btn-secondary w-full h-12 mt-2 text-[14.5px]">Livrer le réassort validé</button>)}
        </section>
      )}
      {offer.can.reassort && !pendingReassort && (
        <details className="card p-3">
          <summary className="text-[14.5px] font-medium text-ink min-h-10 flex items-center">Gift épuisé ? Demander un réassort</summary>
          <div className="mt-2 space-y-2">
            {offer.gifts.map((g) => <div key={g.id} className="flex items-center gap-2"><span className="flex-1 text-[14px]">{g.name}<span className="text-[12px] text-muted"> · {g.stock ?? 0} au stock central</span></span><Qty value={reassort[g.id] ?? 0} onChange={(n) => setReassort((r) => ({ ...r, [g.id]: n }))} label={`Réassort — ${g.name}`} /></div>)}
            <input value={reassortReason} onChange={(e) => setReassortReason(e.target.value)} placeholder="Pourquoi (facultatif)" className="input h-11" aria-label="Motif du réassort" />
            <button type="button" disabled={!!busy || !Object.values(reassort).some((q) => q > 0)} onClick={() => void act("rea", { action: "reassort", id: o.id, reason: reassortReason, lines: Object.entries(reassort).filter(([, q]) => q > 0).map(([giftId, quantity]) => ({ giftId, quantity })) }, "Réassort demandé : la direction est notifiée.", () => { setReassort({}); setReassortReason(""); })} className="btn-primary w-full h-12 text-[15px] disabled:opacity-50">Envoyer la demande</button>
          </div>
        </details>
      )}

      {/* Clôture */}
      {offer.can.close && (
        <details className="card p-3">
          <summary className="text-[14.5px] font-medium text-ink min-h-10 flex items-center">Clôturer : compter les gifts restants</summary>
          <div className="mt-2 space-y-3">
            <p className="text-[12.5px] text-muted">Comptez chez le grossiste les gifts qui restent. Les ventes saisies jusqu&apos;ici restent dans le bilan ; après la clôture, plus aucune saisie.</p>
            {offer.gifts.map((g) => (
              <div key={g.id} className="space-y-1.5">
                <div className="flex items-center gap-2"><span className="flex-1 text-[14px]">{g.name}<span className="text-[12px] text-muted"> · {g.doted} dotés, {g.given} remis déclarés</span></span>
                  <input value={counts[g.id] ?? ""} onChange={(e) => setCounts((c) => ({ ...c, [g.id]: e.target.value.replace(/\D/g, "") }))} inputMode="numeric" placeholder="restants" className="input h-11 w-24 text-center" aria-label={`Restants comptés — ${g.name}`} /></div>
                {Number(counts[g.id] || 0) > 0 && (
                  <div className="grid grid-cols-2 gap-2">
                    {(["RECUPERES", "LAISSES"] as const).map((d) => <button key={d} type="button" onClick={() => setDest((x) => ({ ...x, [g.id]: d }))} className={clsx("min-h-10 rounded-xl border text-[13px]", dest[g.id] === d ? "bg-ink text-white border-ink" : "bg-surface border-line text-ink-2")}>{d === "RECUPERES" ? "Récupérés" : "Laissés (offre suivante)"}</button>)}
                  </div>
                )}
              </div>
            ))}
            {Number(o.plannedPrimeCost ?? 0) > 0 && <label className="block"><span className="label block mb-1">Primes téléphonistes payées (MAD)</span><input value={closedNoPrime} onChange={(e) => setPrimePaid(e.target.value)} inputMode="decimal" className="input h-11" aria-label="Primes téléphonistes payées" /></label>}
            <button type="button" disabled={!!busy || offer.gifts.some((g) => counts[g.id] === undefined || counts[g.id] === "" || (Number(counts[g.id]) > 0 && !dest[g.id]))}
              onClick={() => void act("close", { action: "close", id: o.id, realPrimeCost: amount(String(closedNoPrime)), counts: offer.gifts.map((g) => ({ giftId: g.id, counted: Number(counts[g.id]), destination: dest[g.id] ?? null })) }, "Offre clôturée.")}
              className="btn-primary w-full h-12 text-[15px] disabled:opacity-50">{busy === "close" ? "Clôture…" : "Clôturer l'offre"}</button>
          </div>
        </details>
      )}

      {/* Contrôle de dotation et bilan */}
      {st === "CLOTUREE" && (
        <>
          <section className="card p-3">
            <div className="label mb-1">Contrôle de dotation</div>
            {offer.control.map((c) => (
              <div key={c.key} className={clsx("rounded-xl px-3 py-2 mb-1.5 text-[13px]", c.alert ? "bg-red-soft text-red" : "bg-surface-2 text-ink-2")}>
                <div className="font-medium">{c.name} : {c.consumed ?? "—"} consommés ({c.doted} dotés − {c.counted ?? "—"} restants)</div>
                <div>{c.justifiedUnits ?? "—"} unités justifiées pour {pr.units} relevées · écart {c.gapUnits === null ? "—" : `${c.gapUnits > 0 ? "+" : ""}${c.gapUnits} unités`}{c.gapPct !== null ? ` (${c.gapPct > 0 ? "+" : ""}${c.gapPct} %)` : ""}{c.alert ? " — au-dessus du seuil" : ""}</div>
              </div>
            ))}
            <div className="text-[12px] text-muted">Gifts dus d&apos;après les ventes relevées : {giftsDue(offer.sales.map((s) => ({ date: s.date, pharmacyId: s.pharmacy_id, productId: s.product_id, quantity: Number(s.quantity), giftsGiven: Number(s.gifts_given) })), o.palierBuy, 1)} par gift et par palier.</div>
          </section>
          <section className="card p-3">
            <div className="label mb-1">Bilan</div>
            <Row k="Coût réel" v={mad(offer.bilan.realCost)} strong />
            <Row k="dont gifts consommés / primes" v={`${mad(offer.bilan.giftCost)} / ${mad(offer.bilan.primeCost)}`} />
            <Row k="Unités relevées" v={offer.bilan.units} />
            <Row k="Pharmacies" v={offer.bilan.pharmacies} />
            <Row k="Coût par unité" v={mad(offer.bilan.costPerUnit, 2)} />
            <Row k="Part gift / PPH réelle" v={pct(offer.bilan.giftPctPph)} />
            <p className="text-[11.5px] text-muted mt-1">Valeurs figées à la validation : une fiche produit modifiée depuis ne change pas ce bilan.</p>
            {o.verdict && <div className="mt-2 text-[14px]"><b>Verdict : {VERDICT_LABELS[o.verdict as Verdict]}</b>{o.verdictNote ? ` — ${o.verdictNote}` : ""}</div>}
          </section>
          {offer.can.verdict && (
            <section className="card p-3 space-y-2">
              <div className="label">Verdict</div>
              <input value={verdictNote} onChange={(e) => setVerdictNote(e.target.value)} placeholder="Note (facultatif)" className="input h-11" aria-label="Note du verdict" />
              <div className="grid grid-cols-3 gap-2">
                {(["RECONDUIRE", "AJUSTER", "ARRETER"] as const).map((v) => <button key={v} type="button" disabled={!!busy} onClick={() => void act(v, { action: "verdict", id: o.id, verdict: v, note: verdictNote }, `Verdict : ${VERDICT_LABELS[v]}.`)} className={clsx("h-12 rounded-xl border text-[13.5px] font-medium", o.verdict === v ? "bg-ink text-white border-ink" : "bg-surface border-line")}>{VERDICT_LABELS[v]}</button>)}
              </div>
            </section>
          )}
        </>
      )}

      {offer.can.newVersion && <button type="button" disabled={!!busy} onClick={() => void act("nv", { action: "newVersion", id: o.id }, "Nouvelle version créée.", (j) => { if (j.id) router.push(`/m/offre-edit?id=${j.id}`); })} className="btn-secondary w-full h-12 text-[15px]">{st === "CLOTUREE" ? "Reconduire / ajuster : nouvelle version" : "Créer une nouvelle version"}</button>}

      {/* Ventes relevées */}
      {offer.sales.length > 0 && (
        <section className="card p-3">
          <div className="label mb-1">Ventes relevées ({offer.sales.length})</div>
          <ul className="divide-y divide-line">
            {offer.sales.slice(0, 80).map((s) => (
              <li key={s.id} className="py-2 flex items-start gap-2 text-[13px]">
                <div className="min-w-0 flex-1"><div className="text-ink">{s.pharmacy}{offer.newPharmacyIds.includes(s.pharmacy_id) ? " · nouvelle" : ""}</div><div className="text-muted">{fmtDay(s.date)} · {s.product} × {s.quantity}{Number(s.gifts_given) ? ` · ${s.gifts_given} gift${Number(s.gifts_given) > 1 ? "s" : ""}` : ""}{s.photo ? " · photo" : ""}{s.author ? ` · ${s.author}` : ""}</div></div>
                {st === "EN_COURS" && s.created_by_id === offer.me && <button type="button" disabled={!!busy} onClick={() => { if (confirm("Supprimer cette ligne ?")) void act(`ds${s.id}`, { action: "deleteSale", id: s.id }, "Ligne supprimée."); }} className="h-9 w-9 flex items-center justify-center text-muted" aria-label="Supprimer la ligne"><Trash2 size={15} /></button>}
              </li>
            ))}
          </ul>
        </section>
      )}
      <Link href="/m/offres" prefetch={false} className="block text-center text-[13.5px] text-accent min-h-11">Toutes les offres</Link>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Saisie des ventes : plusieurs pharmacies sur un écran                */
/* ------------------------------------------------------------------ */

type Pharma = { id: string | null; name: string; city: string | null };
type Block = { key: string; pharmacy: Pharma | null; q: string; newName: string; newCity: string; qty: Record<string, number>; gifts: number | null; photo: File | null; events: Record<string, string> };
const newBlock = (): Block => ({ key: uid(), pharmacy: null, q: "", newName: "", newCity: "", qty: {}, gifts: null, photo: null, events: {} });

function PharmacyPicker({ offerId, block, onChange }: { offerId: string; block: Block; onChange: (b: Block) => void }) {
  const [list, setList] = useState<{ id: string; name: string; city: string | null; recent: boolean }[]>([]);
  const [creating, setCreating] = useState(false);
  useEffect(() => {
    if (block.pharmacy) return;
    let stale = false;
    const t = setTimeout(() => {
      fetch(`/api/m/offres?view=pharmacies&offerId=${offerId}&q=${encodeURIComponent(block.q)}`, { cache: "no-store" }).then((r) => (r.ok ? r.json() : { pharmacies: [] })).then((j) => { if (!stale) setList(j.pharmacies ?? []); }).catch(() => {});
    }, 250);
    return () => { stale = true; clearTimeout(t); };
  }, [offerId, block.q, block.pharmacy]);
  if (block.pharmacy) return <button type="button" onClick={() => onChange({ ...block, pharmacy: null })} className="w-full rounded-xl bg-surface-2 px-3 min-h-11 flex items-center justify-between text-left text-[14.5px] font-medium">{block.pharmacy.name}{block.pharmacy.id ? "" : " (nouvelle)"}<X size={15} /></button>;
  if (creating) {
    return (
      <div className="grid grid-cols-2 gap-2">
        <input value={block.newName} onChange={(e) => onChange({ ...block, newName: e.target.value })} placeholder="Nom de la pharmacie" aria-label="Nom de la nouvelle pharmacie" className="input h-11 col-span-2" autoFocus />
        <input value={block.newCity} onChange={(e) => onChange({ ...block, newCity: e.target.value })} placeholder="Ville" aria-label="Ville de la nouvelle pharmacie" className="input h-11" />
        <button type="button" disabled={block.newName.trim().length < 3} onClick={() => onChange({ ...block, pharmacy: { id: null, name: block.newName.trim(), city: block.newCity.trim() || null } })} className="btn-primary h-11 text-[14px] disabled:opacity-50">Utiliser</button>
      </div>
    );
  }
  return (
    <div>
      <input value={block.q} onChange={(e) => onChange({ ...block, q: e.target.value })} placeholder="Pharmacie…" aria-label="Chercher une pharmacie" className="input h-11 text-[15px]" />
      <div className="mt-1 rounded-xl border border-line divide-y divide-line bg-surface max-h-56 overflow-y-auto">
        {list.map((p) => <button key={p.id} type="button" onClick={() => onChange({ ...block, pharmacy: { id: p.id, name: p.name, city: p.city } })} className="w-full text-left px-3 min-h-11 py-1.5 text-[14px]">{p.name}{p.city ? <span className="text-muted"> · {p.city}</span> : null}</button>)}
        <button type="button" onClick={() => { setCreating(true); onChange({ ...block, newName: block.q }); }} className="w-full text-left px-3 min-h-11 text-[14px] text-accent">+ Pharmacie inconnue : la créer</button>
      </div>
    </div>
  );
}

export function OfferSalesScreen() {
  const id = useQueryId();
  const { offer, error, reload, online } = useOffer(id);
  const [date, setDate] = useState(localDay);
  const [blocks, setBlocks] = useState<Block[]>(() => [newBlock()]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  if (!online) return <div className="space-y-4"><h1 className="text-[20px] font-semibold text-ink">Saisie des ventes</h1><Offline /></div>;
  if (error) return <div className="card p-3 text-[13.5px] text-red">{error}</div>;
  if (!offer || !id) return <Skeleton />;
  if (!offer.can.sell) return <div className="card p-4 text-[14px] text-muted">La saisie est fermée pour cette offre ({OFFER_STATUS_LABELS[offer.offer.status as OfferStatus].toLowerCase()}). <Link href={`/m/offre?id=${id}`} className="text-accent">Voir l&apos;offre</Link></div>;

  const o = offer.offer;
  const perPalier = offer.gifts.reduce((a, g) => a + g.qtyPerPalier, 0);
  const update = (b: Block) => setBlocks((l) => l.map((x) => (x.key === b.key ? b : x)));
  const units = (b: Block) => Object.values(b.qty).reduce((a, q) => a + q, 0);
  const suggested = (b: Block) => paliersIn(units(b), o.palierBuy) * perPalier;
  const ready = blocks.filter((b) => b.pharmacy && units(b) > 0);

  async function save() {
    setBusy(true); setMsg(null);
    try {
      // Identifiant stable par ligne : un double envoi (réseau coupé au retour) ne crée rien de plus.
      const withEvents = ready.map((b) => ({ ...b, events: Object.fromEntries(offer!.products.map((p) => [p.productId, b.events[p.productId] ?? uid()])) }));
      setBlocks((l) => l.map((b) => withEvents.find((w) => w.key === b.key) ?? b));
      const lines = withEvents.flatMap((b) => {
        const prods = offer!.products.filter((p) => (b.qty[p.productId] ?? 0) > 0);
        const gifts = b.gifts ?? suggested(b);
        return prods.map((p, i) => ({
          clientEventId: b.events[p.productId], date, pharmacyId: b.pharmacy!.id, newPharmacy: b.pharmacy!.id ? null : { name: b.pharmacy!.name, city: b.pharmacy!.city },
          productId: p.productId, quantity: b.qty[p.productId], giftsGiven: i === 0 ? gifts : 0,
        }));
      });
      const r = await post<{ inserted: number; created: string[]; ids: Record<string, string> }>({ action: "sales", id, lines });
      for (const b of withEvents) {
        if (!b.photo) continue;
        const first = offer!.products.find((p) => (b.qty[p.productId] ?? 0) > 0);
        const saleId = first ? r.ids[b.events[first.productId]] : null;
        if (!saleId) continue;
        const fd = new FormData();
        fd.set("saleId", saleId);
        fd.set("file", await shrink(b.photo), "bon.jpg");
        await fetch("/api/m/offres/photo", { method: "POST", body: fd }).catch(() => {});
      }
      setMsg({ ok: true, text: `${r.inserted} ligne${r.inserted > 1 ? "s" : ""} enregistrée${r.inserted > 1 ? "s" : ""}${r.created.length ? ` · pharmacie créée : ${r.created.join(", ")}` : ""}.` });
      setBlocks([newBlock()]);
      await reload();
      window.scrollTo({ top: 0 });
    } catch (e) { setMsg({ ok: false, text: e instanceof Error ? e.message : "Enregistrement impossible." }); }
    finally { setBusy(false); }
  }

  return (
    <div className="space-y-4 pb-6">
      <div>
        <h1 className="text-[20px] font-semibold text-ink">Saisie des ventes</h1>
        <div className="text-[13px] text-muted">{offer.client.name} · {offer.brand.name} · {o.palierBuy} achetés = {offer.gifts.map((g) => `${g.qtyPerPalier} ${g.name}`).join(" + ")}</div>
        <div className="text-[13px] text-ink-2 mt-0.5">{offer.progress.units} / {o.targetUnits} unités · {offer.progress.pharmacies} pharmacies</div>
      </div>
      {msg && <div className={clsx("rounded-xl border px-3 py-2 text-[13.5px]", msg.ok ? "bg-green-soft border-green/30 text-green" : "bg-red-soft border-red/30 text-red")}>{msg.text}</div>}
      <label className="block"><span className="label block mb-1">Date des ventes</span><input type="date" value={date} max={localDay()} onChange={(e) => setDate(e.target.value)} className="input h-12" aria-label="Date des ventes" /></label>

      {blocks.map((b, i) => (
        <section key={b.key} className="card p-3 space-y-2">
          <div className="flex items-center justify-between"><span className="label">Pharmacie {i + 1}</span>{blocks.length > 1 && <button type="button" onClick={() => setBlocks((l) => l.filter((x) => x.key !== b.key))} className="h-9 w-9 flex items-center justify-center text-muted" aria-label="Retirer cette pharmacie"><X size={16} /></button>}</div>
          <PharmacyPicker offerId={id} block={b} onChange={update} />
          {offer.products.map((p) => (
            <div key={p.productId} className="flex items-center gap-2">
              <span className="min-w-0 flex-1 text-[14px] leading-snug">{p.name}</span>
              <Qty value={b.qty[p.productId] ?? 0} onChange={(n) => update({ ...b, qty: { ...b.qty, [p.productId]: n } })} label={`${p.name} — pharmacie ${i + 1}`} />
            </div>
          ))}
          {units(b) > 0 && (
            <div className="flex items-center gap-2 rounded-xl bg-surface-2 px-3 py-2">
              <span className="flex-1 text-[13.5px]">Gifts remis<span className="text-muted text-[12px]"> · {units(b)} unités = {paliersIn(units(b), o.palierBuy)} palier{paliersIn(units(b), o.palierBuy) > 1 ? "s" : ""}</span></span>
              <Qty value={b.gifts ?? suggested(b)} onChange={(n) => update({ ...b, gifts: n })} label={`Gifts remis — pharmacie ${i + 1}`} />
            </div>
          )}
          <label className="flex items-center gap-2 text-[13px] text-muted min-h-10">
            <input type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => update({ ...b, photo: e.target.files?.[0] ?? null })} />
            <span className="text-accent">{b.photo ? "Photo du bon jointe ✓" : "+ Photo du bon (facultatif)"}</span>
          </label>
        </section>
      ))}

      <button type="button" onClick={() => setBlocks((l) => [...l, newBlock()])} className="btn-secondary w-full h-12 text-[15px]"><Plus size={16} /> Autre pharmacie</button>
      <button type="button" disabled={busy || ready.length === 0} onClick={() => void save()} className="btn-primary w-full h-14 text-[16px] disabled:opacity-50">{busy ? "Enregistrement…" : `Enregistrer ${ready.length > 0 ? `(${ready.length} pharmacie${ready.length > 1 ? "s" : ""})` : ""}`}</button>
      <Link href={`/m/offre?id=${id}`} prefetch={false} className="block text-center text-[13.5px] text-accent min-h-11">Voir le suivi de l&apos;offre</Link>
    </div>
  );
}
