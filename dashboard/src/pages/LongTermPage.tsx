import { useState } from "react";
import { ExternalLink } from "lucide-react";
import type { LongTermStatus } from "../../types";
import { api } from "../lib/api";
import { formatUsd } from "../lib/format";
import { useResource } from "../lib/hooks";
import { ErrorNote } from "../components/ErrorNote";
import { PageHeader } from "../components/PageHeader";
import { Button } from "../components/ui/Button";
import { Card } from "../components/ui/Card";
import { useToast } from "../components/ui/Toast";

/** Prepay 6 or 12 months. Confirming takes typing the phrase, because the plan then locks. */
export function LongTermPage() {
  const status = useResource(api.longTerm);
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const data = status.data;

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await action();
      await status.reload();
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader
        title="Long term payment"
        subtitle="Pay for 6 or 12 months at once"
      />
      {status.error && (
        <ErrorNote
          message={status.error}
          onRetry={() => void status.reload()}
        />
      )}
      {data && !data.available && (
        <Card>
          <p>Long term payment isn't available on this server.</p>
        </Card>
      )}
      {data?.active && (
        <Card title={`${data.active.months} month plan`} description="Paid">
          <p>
            You're covered from <strong>{data.active.startMonth}</strong> to{" "}
            <strong>{data.active.endMonth}</strong> on the{" "}
            {data.active.premium ? "premium" : "standard"} plan. It can't be
            changed until then.
          </p>
        </Card>
      )}
      {data?.pending && (
        <Card
          title={`Pay ${formatUsd(data.pending.amountUsd)} for ${data.pending.months} months`}
          description={`Keep the code ${data.pending.code} in the payment so it's matched`}
        >
          <p>
            <strong>
              Once this payment arrives, you cannot change your plan type until
              the {data.pending.months} months are over.
            </strong>
          </p>
          <div className="row" style={{ flexWrap: "wrap" }}>
            <a
              className="btn"
              href={data.pending.transferUrl}
              target="_blank"
              rel="noreferrer"
            >
              Transfer from your HCB org <ExternalLink size={14} />
            </a>
            <a
              className="btn btn-outline"
              href={data.pending.donationUrl}
              target="_blank"
              rel="noreferrer"
            >
              Donate instead <ExternalLink size={14} />
            </a>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => void run(api.cancelLongTerm)}
            >
              Cancel
            </Button>
          </div>
        </Card>
      )}
      {data?.available && !data.active && !data.pending && (
        <PlanForm
          status={data}
          busy={busy}
          onConfirm={(months, confirmation) =>
            void run(() => api.startLongTerm({ months, confirmation }))
          }
        />
      )}
    </>
  );
}

/** Pick a length, read the warning, type the phrase. */
function PlanForm({
  status,
  busy,
  onConfirm,
}: {
  status: LongTermStatus;
  busy: boolean;
  onConfirm: (months: number, confirmation: string) => void;
}) {
  const [months, setMonths] = useState<number>();
  const [typed, setTyped] = useState("");
  const choice = status.options.find((option) => option.months === months);

  return (
    <Card
      title="Choose a length"
      description={`You're on the ${status.premium ? "premium" : "standard"} plan`}
    >
      <div className="row" style={{ flexWrap: "wrap" }}>
        {status.options.map((option) => (
          <Button
            key={option.months}
            variant={option.months === months ? "default" : "outline"}
            onClick={() => {
              setMonths(option.months);
              setTyped("");
            }}
          >
            {option.months} months: {formatUsd(option.amountUsd)}
          </Button>
        ))}
      </div>
      {choice && (
        <form
          className="stack"
          style={{ marginTop: "1rem" }}
          onSubmit={(event) => {
            event.preventDefault();
            onConfirm(choice.months, typed);
          }}
        >
          <p style={{ margin: 0 }}>
            <strong>
              Warning: once you pay, you cannot change your plan type until the{" "}
              {choice.months} months are over. Cancel any monthly donation too,
              or it will keep charging you.
            </strong>
          </p>
          <label className="stack" style={{ gap: "0.375rem" }}>
            <span>
              Type <strong>{choice.phrase}</strong> to confirm
            </span>
            <input
              className="input"
              style={{ width: "100%" }}
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
            />
          </label>
          <div>
            <Button type="submit" disabled={busy || typed !== choice.phrase}>
              Confirm {choice.months} months
            </Button>
          </div>
        </form>
      )}
    </Card>
  );
}
