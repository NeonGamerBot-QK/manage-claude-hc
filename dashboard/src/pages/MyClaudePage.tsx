import { ExternalLink } from "lucide-react";
import { api } from "../lib/api";
import { formatUsd } from "../lib/format";
import { useResource } from "../lib/hooks";
import { ErrorNote } from "../components/ErrorNote";
import { PageHeader } from "../components/PageHeader";
import { PaymentHistoryCard } from "../components/PaymentHistoryCard";
import { Badge } from "../components/ui/Badge";
import { Card } from "../components/ui/Card";

/** A member's own page: the same payment history the Slack Home tab shows, plus how to pay this month. */
export function MyClaudePage() {
  const self = useResource(api.self);
  const data = self.data;
  const pay = data?.payInstructions;

  return (
    <>
      <PageHeader
        title="Your Claude payment status"
        subtitle={
          data?.person
            ? `${data.person.email} · ${formatUsd(data.person.amountDueMonthly)}/mo`
            : "Loading…"
        }
      />
      {self.error && (
        <ErrorNote message={self.error} onRetry={() => void self.reload()} />
      )}
      {data && !data.linked && (
        <Card>
          <p>
            No Claude billing is linked to your login — ask neon if you think
            this is wrong. (Make sure your Slack ID or email is on your Claude
            user record.)
          </p>
        </Card>
      )}
      {data?.person?.deactivated && (
        <Card>
          <Badge variant="destructive">Your Claude access is deactivated</Badge>
        </Card>
      )}
      {pay && (
        <Card
          title="Pay this month"
          description={`${formatUsd(pay.amountUsd)} — include the code ${pay.code} so it's matched automatically`}
        >
          <div className="row" style={{ flexWrap: "wrap" }}>
            <a
              className="btn"
              href={pay.transferUrl}
              target="_blank"
              rel="noreferrer"
            >
              Transfer from your HCB org <ExternalLink size={14} />
            </a>
            <a
              className="btn btn-outline"
              href={pay.donationUrl}
              target="_blank"
              rel="noreferrer"
            >
              Donate instead <ExternalLink size={14} />
            </a>
            <a
              className="btn btn-outline"
              href={pay.monthlyDonationUrl}
              target="_blank"
              rel="noreferrer"
            >
              Donate monthly <ExternalLink size={14} />
            </a>
            <a className="btn btn-outline" href="#/autopay">
              Set up auto-pay
            </a>
          </div>
          <p className="stat-note">
            Donating monthly charges you today, then every month. Keep the donor
            name as filled in (not anonymous) so it can be matched, and don't use it
            together with auto-pay.
          </p>
          <p className="stat-note">
            Transferring from an HCB org? Set it as a <em>Payment</em> in the{" "}
            <em>Software / subscriptions</em> category.
          </p>
        </Card>
      )}
      {data?.linked && <PaymentHistoryCard entries={data.person?.entries} />}
    </>
  );
}
