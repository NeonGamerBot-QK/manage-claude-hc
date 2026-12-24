import { ExternalLink } from "lucide-react";
import type { PersonView } from "../../types";
import { formatDate } from "../lib/format";
import { Badge, type BadgeVariant } from "./ui/Badge";
import { Card } from "./ui/Card";

const HCB_TXN_LINK_BASE = "https://hcbscan.3kh0.net/txn/";

type Entry = PersonView["entries"][number];

/** Same wording the Slack Home tab uses for each month's state. */
export function describeEntry(entry: Entry): {
  label: string;
  variant: BadgeVariant;
} {
  if (entry.paid)
    return {
      label: entry.paymentDate
        ? `Paid on ${formatDate(entry.paymentDate)}`
        : "Paid",
      variant: "success",
    };
  if (entry.demoted)
    return { label: "Missing — access deactivated", variant: "destructive" };
  if (entry.lateTwo)
    return {
      label: "Missing (second late notice sent)",
      variant: "destructive",
    };
  if (entry.lateOne)
    return { label: "Missing (late notice sent)", variant: "warning" };
  return { label: "Missing, not yet flagged", variant: "secondary" };
}

/** One person's recent months, most recent first. Shared by the member page and the admin preview. */
export function PaymentHistoryCard({
  entries,
}: {
  entries: Entry[] | undefined;
}) {
  return (
    <Card title="Payment history" description="Most recent month first" flush>
      <table className="table">
        <tbody>
          {entries?.map((entry) => {
            const { label, variant } = describeEntry(entry);
            return (
              <tr key={entry.id}>
                <td>
                  <strong>{entry.month}</strong>
                </td>
                <td>
                  <Badge variant={variant}>{label}</Badge>
                </td>
                <td className="right">
                  {entry.txnId && (
                    <a
                      href={`${HCB_TXN_LINK_BASE}${entry.txnId}`}
                      target="_blank"
                      rel="noreferrer"
                      className="row"
                      style={{ justifyContent: "flex-end" }}
                    >
                      view on HCB <ExternalLink size={12} />
                    </a>
                  )}
                </td>
              </tr>
            );
          })}
          {entries && entries.length === 0 && (
            <tr>
              <td className="empty">No payment records yet.</td>
            </tr>
          )}
        </tbody>
      </table>
    </Card>
  );
}
