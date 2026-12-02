import Link from "next/link";
import { Card, Kpi } from "@/components/ui";
import { fmtMAD, fmtMonth, fmtNum } from "@/lib/format";
import type { OutputSummary } from "@/lib/gestion/marketing-outputs-shared";

/**
 * Indicateur « Sorties marketing » (échantillons) : unités × coût de revient par marque, nature et mois. Lecture de
 * `marketingOutputsSummary()` ; aucun calcul ici. Un échantillon n'est jamais une vente : il est lu comme une dépense.
 */
export function MarketingOutputsCard({ summary, title = "Sorties marketing (échantillons)", periodLabel, showMonths = true }: {
  summary: OutputSummary;
  title?: string;
  periodLabel: string;
  showMonths?: boolean;
}) {
  const historic = summary.rows.filter((r) => r.source === "HISTORIQUE").reduce((a, r) => a + r.value, 0);
  if (summary.units === 0) {
    return (
      <Card title={title}>
        <p className="text-[13px] text-muted">
          Aucune sortie d&apos;échantillons sur {periodLabel}. Un BL saisi sur une fiche « client interne » (fiche client → Infos →
          Sorties marketing, avec sa nature : animation, médical, digital, commercial, animation grossiste, casse) apparaît ici,
          valorisé au coût de revient, et jamais dans les ventes.
        </p>
      </Card>
    );
  }
  return (
    <Card title={title}>
      <p className="text-[12.5px] text-muted mb-3">Unités sorties vers un client interne × coût de revient, {periodLabel}. Le stock baisse (la marchandise a quitté l&apos;entrepôt) mais ce n&apos;est jamais une vente : ni CA, ni unités vendues, ni client actif.</p>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-4">
        <Kpi label="Unités sorties" value={fmtNum(summary.units)} sub={periodLabel} />
        <Kpi label="Valeur au coût de revient" value={fmtMAD(summary.value, { compact: true })} sub="HT" />
        <Kpi label="Passé en charge au budget" value={fmtMAD(summary.charged, { compact: true })}
          sub={historic > 0 ? `historique Sage ${fmtMAD(historic, { compact: true })} hors budget` : "charges d'échantillons des BL"} />
        <Kpi label="Non valorisé" value={summary.unvaluedUnits ? `${fmtNum(summary.unvaluedUnits)} u` : "—"}
          sub={summary.unvaluedUnits ? "sans coût de revient : à compléter sur la fiche produit" : "tout est valorisé"} tone={summary.unvaluedUnits ? "orange" : undefined} />
      </div>
      <div className="grid lg:grid-cols-2 gap-4">
        <div className="overflow-x-auto">
          <div className="label mb-2">Par marque</div>
          <table className="tbl text-[12.5px]"><thead><tr><th>Marque</th><th className="num">Unités</th><th className="num">Valeur</th></tr></thead><tbody>
            {summary.byBrand.map((b) => <tr key={b.brandId ?? "—"}><td>{b.brandId ? <Link href={`/marketing/budgets?brand=${b.brandId}`} className="hover:underline">{b.brand}</Link> : b.brand}</td><td className="num">{fmtNum(b.units)}</td><td className="num">{fmtMAD(b.value, { suffix: false })}</td></tr>)}
          </tbody></table>
        </div>
        <div className="overflow-x-auto">
          <div className="label mb-2">Par nature</div>
          <table className="tbl text-[12.5px]"><thead><tr><th>Nature</th><th className="num">Unités</th><th className="num">Valeur</th></tr></thead><tbody>
            {summary.byNature.map((n) => <tr key={n.nature ?? "—"}><td>{n.natureLabel}</td><td className="num">{fmtNum(n.units)}</td><td className="num">{fmtMAD(n.value, { suffix: false })}</td></tr>)}
          </tbody></table>
        </div>
      </div>
      {showMonths && summary.byMonth.length > 1 && (
        <div className="overflow-x-auto mt-4">
          <div className="label mb-2">Par mois</div>
          <table className="tbl text-[12.5px]"><thead><tr><th>Mois</th><th className="num">Unités</th><th className="num">Valeur</th><th className="num">Passé en charge</th></tr></thead><tbody>
            {summary.byMonth.map((m) => <tr key={m.month}><td>{fmtMonth(m.month + "-01")}</td><td className="num">{fmtNum(m.units)}</td><td className="num">{fmtMAD(m.value, { suffix: false })}</td><td className="num">{m.charged ? fmtMAD(m.charged, { suffix: false }) : "—"}</td></tr>)}
          </tbody></table>
        </div>
      )}
    </Card>
  );
}
