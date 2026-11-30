import Link from "next/link";
import { redirect } from "next/navigation";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { PageHeader, Card, Badge, Empty } from "@/components/ui";
import { fmtMAD, fmtDateShort } from "@/lib/format";
import { listOffers, offerViewer } from "@/lib/wholesale/offers";
import { LIGHT_LABELS, OFFER_STATUS_LABELS, OFFER_STATUS_TONES, VERDICT_LABELS, type OfferStatus } from "@/lib/wholesale/offer-shared";

export const dynamic = "force-dynamic";
export const metadata = { title: "Offres grossiste" };

type SP = { client?: string; brand?: string; item?: string; status?: string };
const UUID = /^[0-9a-f-]{36}$/i;
const LIGHT_TONE = { VERT: "green", ORANGE: "orange", ROUGE: "red" } as const;

/**
 * Historique comparatif des offres d'animation grossiste (filtres grossiste / marque / gift / statut). La saisie, la
 * validation et le suivi se font sur les écrans du téléphone (`/m/offre…`), qui s'ouvrent aussi au bureau.
 */
export default async function OffresGrossistePage(props: { searchParams: Promise<SP> }) {
  const viewer = await offerViewer();
  if (!viewer) redirect("/");
  const sp = await props.searchParams;
  const status = sp.status && (sp.status === "ACTIVES" || sp.status in OFFER_STATUS_LABELS) ? (sp.status as OfferStatus | "ACTIVES") : null;
  const [rows, wholesalers, brands, items] = await Promise.all([
    listOffers({ clientId: UUID.test(sp.client ?? "") ? sp.client : null, brandId: UUID.test(sp.brand ?? "") ? sp.brand : null, itemId: UUID.test(sp.item ?? "") ? sp.item : null, status }),
    db.execute<{ id: string; name: string }>(sql`select distinct c.id::text, c.name from wholesale_offers o join clients c on c.id = o.client_id order by c.name`),
    db.execute<{ id: string; name: string }>(sql`select distinct b.id::text, b.name from wholesale_offers o join brands b on b.id = o.brand_id order by b.name`),
    db.execute<{ id: string; name: string }>(sql`select distinct i.id::text, i.name from wholesale_offer_gifts g join inventory_items i on i.id = g.inventory_item_id order by i.name`),
  ]);
  const filtered = Boolean(sp.client || sp.brand || sp.item || sp.status);
  const closed = rows.filter((r) => r.status === "CLOTUREE");
  const totalCost = closed.reduce((a, r) => a + (r.realCost ?? 0), 0);
  const totalUnits = closed.reduce((a, r) => a + r.units, 0);

  return (
    <div className="space-y-5">
      <PageHeader
        title="Offres grossiste"
        subtitle="Offres par palier chez les grossistes : moulinette, validation, dotation de gifts, ventes relevées, contrôle et bilan."
        actions={<Link href="/m/offre-edit" className="btn-primary btn-sm">Nouvelle offre</Link>}
      />

      <form className="card card-pad grid gap-2 sm:grid-cols-5 items-end" method="get">
        <label className="block"><span className="label block mb-1">Grossiste</span><select name="client" defaultValue={sp.client ?? ""} className="select h-9"><option value="">Tous</option>{wholesalers.rows.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
        <label className="block"><span className="label block mb-1">Marque</span><select name="brand" defaultValue={sp.brand ?? ""} className="select h-9"><option value="">Toutes</option>{brands.rows.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
        <label className="block"><span className="label block mb-1">Gift</span><select name="item" defaultValue={sp.item ?? ""} className="select h-9"><option value="">Tous</option>{items.rows.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}</select></label>
        <label className="block"><span className="label block mb-1">Statut</span><select name="status" defaultValue={sp.status ?? ""} className="select h-9"><option value="">Tous</option><option value="ACTIVES">En cours et à venir</option>{Object.entries(OFFER_STATUS_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
        <div className="flex gap-2"><button className="btn-primary btn-sm" type="submit">Filtrer</button>{filtered && <Link href="/terrain/offres-grossiste" className="btn-ghost btn-sm">Effacer</Link>}</div>
      </form>

      {closed.length > 0 && (
        <div className="grid gap-3 sm:grid-cols-3">
          <Card><div className="label">Offres clôturées</div><div className="kpi mt-1">{closed.length}</div></Card>
          <Card><div className="label">Coût réel cumulé</div><div className="kpi mt-1">{fmtMAD(totalCost)}</div></Card>
          <Card><div className="label">Coût moyen par unité</div><div className="kpi mt-1">{totalUnits ? `${(totalCost / totalUnits).toLocaleString("fr-FR", { maximumFractionDigits: 2 })} MAD` : "—"}</div><div className="text-[12px] text-muted">{totalUnits} unités relevées</div></Card>
        </div>
      )}

      {rows.length === 0 ? (
        <Empty title={filtered ? "Aucune offre pour ces filtres" : "Aucune offre grossiste"} hint={<>Une offre se monte chez le grossiste depuis le téléphone (Accueil → Animation grossiste) ou avec « Nouvelle offre ». Le grossiste doit avoir une fiche client de type « Grossiste », les gifts un article dans <Link href="/marketing/materiel" className="text-accent">Matériel</Link>.</>} />
      ) : (
        <div className="table-wrap">
          <table className="tbl">
            <thead><tr><th>Grossiste</th><th>Marque</th><th>Mécanique</th><th>Période</th><th>Statut</th><th className="text-right">Réalisé / objectif</th><th className="text-right">Pharmacies</th><th className="text-right">Coût prévu</th><th className="text-right">Coût réel</th><th className="text-right">Coût / unité</th><th className="text-right">Gift / PPH</th><th>Verdict</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td><Link href={`/m/offre?id=${r.id}`} className="font-medium text-ink hover:text-accent">{r.client}</Link><div className="text-[11.5px] text-muted">{r.responsible}{r.version > 1 ? ` · v${r.version}` : ""}</div></td>
                  <td>{r.brand}</td>
                  <td className="text-[12.5px]">{r.palierBuy} achetés = {r.gifts || "—"}</td>
                  <td className="text-[12.5px] whitespace-nowrap">{fmtDateShort(r.startDate)} → {fmtDateShort(r.endDate)}</td>
                  <td><Badge tone={OFFER_STATUS_TONES[r.status] as never}>{OFFER_STATUS_LABELS[r.status]}</Badge>{r.light && r.status !== "CLOTUREE" ? <div className="mt-0.5"><Badge tone={LIGHT_TONE[r.light]} dot>{LIGHT_LABELS[r.light]}</Badge></div> : null}{r.pendingReassort ? <div className="text-[11px] text-orange mt-0.5">Réassort à valider</div> : null}</td>
                  <td className="num text-right">{r.units} / {r.targetUnits}<div className="text-[11px] text-muted">{r.targetUnits ? Math.round((r.units / r.targetUnits) * 100) : 0} %</div></td>
                  <td className="num text-right">{r.pharmacies}</td>
                  <td className="num text-right">{r.plannedTotal === null ? "—" : fmtMAD(r.plannedTotal)}</td>
                  <td className="num text-right">{r.realCost === null ? "—" : fmtMAD(r.realCost)}</td>
                  <td className="num text-right">{r.realCost !== null && r.units ? `${(r.realCost / r.units).toLocaleString("fr-FR", { maximumFractionDigits: 2 })}` : "—"}</td>
                  <td className="num text-right">{r.giftPctPph === null ? "—" : `${r.giftPctPph.toLocaleString("fr-FR")} %`}</td>
                  <td>{r.verdict ? VERDICT_LABELS[r.verdict] : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
