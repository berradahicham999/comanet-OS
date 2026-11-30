import { requireAnyModule } from "@/lib/access";
import { PageHeader, Card, Empty, Badge } from "@/components/ui";
import { listNotifications } from "@/lib/content/notify";
import { fmtAgo } from "@/lib/format";
import { markAllRead, openNotification } from "./actions";
import { PushToggle } from "@/components/mobile/push-toggle";

export const dynamic = "force-dynamic";
export const metadata = { title: "Notifications" };

const TYPE_LABEL: Record<string, { label: string; tone: "gray" | "blue" | "yellow" | "orange" | "green" | "red" | "purple" }> = {
  BRIEF_ASSIGNED: { label: "Brief assigné", tone: "blue" }, BRIEF_UPDATED: { label: "Brief disponible", tone: "blue" }, DELIVERABLE_UPLOADED: { label: "Livrable déposé", tone: "purple" },
  VALIDATION_REQUESTED: { label: "À valider", tone: "yellow" }, CORRECTIONS_REQUESTED: { label: "Corrections", tone: "orange" },
  TASK_ASSIGNED: { label: "Tâche", tone: "blue" }, STOCK_ALERT: { label: "Stock", tone: "orange" }, SAISIE_REMINDER: { label: "Saisie", tone: "yellow" }, ORDER_DRAFT: { label: "Commande", tone: "yellow" }, COUNT_ASSIGNED: { label: "Inventaire", tone: "blue" },
  VISIT_OUT_OF_ZONE: { label: "Visite hors zone", tone: "red" }, PLACE_WEB_GAP: { label: "Position à revoir", tone: "orange" },
  CONTENT_VALIDATED: { label: "Validé", tone: "green" }, DEADLINE_PASSED: { label: "Retard", tone: "red" }, COMMENT: { label: "Commentaire", tone: "gray" },
  REPORT_DRAFT: { label: "Rapport", tone: "purple" }, APPROVAL_REQUESTED: { label: "Déblocage", tone: "yellow" },
  ACTIVATION_ASSIGNED: { label: "Opération", tone: "blue" }, ACTIVATION_VALIDATED: { label: "Opération validée", tone: "green" },
  ACTIVATION_REFUSED: { label: "Opération refusée", tone: "red" }, ACTIVATION_CANCELLED: { label: "Opération annulée", tone: "gray" },
  ACTIVATION_RESULTS_DUE: { label: "Résultats à saisir", tone: "yellow" }, ACTIVATION_CHECKLIST_LATE: { label: "Checklist en retard", tone: "orange" },
  ACTIVATION_BUDGET_OVERRUN: { label: "Budget dépassé", tone: "red" }, INVENTORY_LOW: { label: "Stock matériel", tone: "orange" },
  OFFER_SUBMITTED: { label: "Offre grossiste à valider", tone: "yellow" }, OFFER_DECIDED: { label: "Offre grossiste", tone: "blue" }, OFFER_GAP: { label: "Écart de dotation", tone: "red" },
};

export default async function NotificationsPage() {
  const user = await requireAnyModule();
  const items = await listNotifications(user.id, 60);
  const unread = items.filter((n) => !n.readAt).length;
  return (
    <>
      <PageHeader eyebrow="Vous" title="Notifications" subtitle={unread ? `${unread} non lue${unread > 1 ? "s" : ""}` : "Tout est lu."}
        actions={unread > 0 ? <form action={markAllRead}><button className="btn-secondary btn-sm" type="submit">Tout marquer lu</button></form> : undefined} />
      <div className="mb-4 lg:hidden"><PushToggle /></div>
      {items.length === 0 ? <Empty title="Aucune notification" hint="Vous serez prévenu ici quand un brief vous est assigné, qu'un livrable est déposé, qu'une validation est demandée ou qu'un contenu prend du retard." /> : (
        <Card pad={false}>
          <ul className="divide-y divide-line">
            {items.map((n) => {
              const t = TYPE_LABEL[n.type] ?? { label: n.type, tone: "gray" as const };
              return (
                <li key={n.id} className={n.readAt ? "" : "bg-accent-soft/40"}>
                  <form action={openNotification}>
                    <input type="hidden" name="id" value={n.id} /><input type="hidden" name="href" value={n.href ?? ""} />
                    <button type="submit" className="w-full text-left px-4 py-3 flex gap-3 items-start hover:bg-surface-2">
                      <Badge tone={t.tone} className="shrink-0 mt-0.5">{t.label}</Badge>
                      <span className="min-w-0 flex-1">
                        <span className={`block text-[13.5px] ${n.readAt ? "" : "font-semibold"}`}>{n.title}</span>
                        {n.body && <span className="block text-[12.5px] text-ink-2 mt-0.5">{n.body}</span>}
                      </span>
                      <span className="text-[11px] text-muted whitespace-nowrap">{fmtAgo(n.createdAt)}</span>
                    </button>
                  </form>
                </li>
              );
            })}
          </ul>
        </Card>
      )}
    </>
  );
}
