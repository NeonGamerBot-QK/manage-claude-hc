import { useState } from "react";
import { AlertTriangle, Link2 } from "lucide-react";
import type { AutopayAttemptRow, AutopayStatus } from "../../types";
import { api } from "../lib/api";
import { formatDate } from "../lib/format";
import { useResource } from "../lib/hooks";
import { ErrorNote } from "../components/ErrorNote";
import { PageHeader } from "../components/PageHeader";
import { Badge, type BadgeVariant } from "../components/ui/Badge";
import { Button } from "../components/ui/Button";
import { Card } from "../components/ui/Card";
import { Switch } from "../components/ui/Switch";
import { useToast } from "../components/ui/Toast";

const OUTCOME_BADGES: Record<
  AutopayAttemptRow["outcome"],
  { label: string; variant: BadgeVariant }
> = {
  submitted: { label: "Sent, waiting on HCB", variant: "warning" },
  settled: { label: "Paid", variant: "success" },
  declined: { label: "Declined", variant: "destructive" },
  error: { label: "Failed", variant: "destructive" },
};

/** Connect your own HCB, pick the org to pull from, and see how recent pulls went. */
export function AutopayPage() {
  const status = useResource(api.autopay);
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const data = status.data;

  const run = async (action: () => Promise<unknown>, success: string) => {
    setBusy(true);
    try {
      await action();
      toast(success);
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
        title="Auto-pay"
        subtitle="Pay your Claude seat automatically from your own HCB organization"
      />
      {status.error && (
        <ErrorNote
          message={status.error}
          onRetry={() => void status.reload()}
        />
      )}
      {data && !data.available && (
        <Card>
          <p>Auto-pay isn't set up on this server yet — ask neon.</p>
        </Card>
      )}
      {data?.available && (
        <>
          <Card title="How it works">
            <p style={{ margin: 0 }}>
              Connect your HCB account, pick the organization to pay from, and
              each month we transfer your seat price to the Claude clearinghouse
              as you. If a transfer is declined we retry about a day later;{" "}
              <strong>
                {data.maxFailures} failed attempts in a month deactivate your
                Claude access
              </strong>{" "}
              and alerts neon.
            </p>
          </Card>
          {data.needsReconnect && (
            <Card>
              <span className="row">
                <AlertTriangle size={16} /> Your HCB login stopped working.
                Reconnect it, or auto-pay can't pull.
              </span>
            </Card>
          )}
          {data.failuresThisMonth > 0 && (
            <Card>
              <Badge variant="destructive">
                {data.failuresThisMonth} of {data.maxFailures} failed attempts
                this month
              </Badge>
            </Card>
          )}
          <Card
            title="HCB connection"
            description={
              data.connected
                ? `Connected${data.hcbUserName ? ` as ${data.hcbUserName}` : ""}`
                : "Not connected"
            }
            action={
              <a className="btn btn-outline btn-sm" href="/hcb/connect">
                <Link2 size={14} />{" "}
                {data.connected ? "Reconnect" : "Connect HCB"}
              </a>
            }
          >
            {data.connected ? (
              <OrgPicker
                status={data}
                busy={busy}
                onSave={(sourceOrgId, enabled) =>
                  run(
                    () => api.saveAutopay({ sourceOrgId, enabled }),
                    enabled ? "Auto-pay is on" : "Auto-pay is off",
                  )
                }
              />
            ) : (
              <p className="muted" style={{ margin: 0 }}>
                You'll be sent to HCB to approve access, then back here to
                choose an organization.
              </p>
            )}
            {data.connected && (
              <div style={{ marginTop: "1rem" }}>
                <Button
                  variant="destructive"
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    if (
                      confirm(
                        "Disconnect HCB and stop auto-pay? You'll need to pay by hand.",
                      )
                    )
                      void run(api.disconnectAutopay, "Disconnected");
                  }}
                >
                  Disconnect HCB
                </Button>
              </div>
            )}
          </Card>
          <Card title="Recent attempts" flush>
            <table className="table">
              <tbody>
                {data.attempts.map((attempt) => (
                  <tr key={`${attempt.at}-${attempt.outcome}`}>
                    <td>
                      <strong>{attempt.month}</strong>
                    </td>
                    <td>
                      <Badge variant={OUTCOME_BADGES[attempt.outcome].variant}>
                        {OUTCOME_BADGES[attempt.outcome].label}
                      </Badge>
                    </td>
                    <td className="muted">{attempt.detail}</td>
                    <td className="right muted">{formatDate(attempt.at)}</td>
                  </tr>
                ))}
                {data.attempts.length === 0 && (
                  <tr>
                    <td className="empty">Nothing pulled yet.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </Card>
        </>
      )}
    </>
  );
}

/** Dropdown of the member's HCB orgs plus the on/off switch. Orgs load only once connected. */
function OrgPicker({
  status,
  busy,
  onSave,
}: {
  status: AutopayStatus;
  busy: boolean;
  onSave: (sourceOrgId: string, enabled: boolean) => void;
}) {
  const orgs = useResource(api.autopayOrgs);
  const [selected, setSelected] = useState(status.sourceOrgId ?? "");
  const choice = selected || status.sourceOrgId || "";

  return (
    <div className="stack">
      {orgs.error && (
        <ErrorNote message={orgs.error} onRetry={() => void orgs.reload()} />
      )}
      <label className="stack" style={{ gap: "0.375rem" }}>
        <span>Pull from</span>
        <select
          className="select"
          style={{ width: "100%" }}
          value={choice}
          disabled={busy || !orgs.data}
          onChange={(event) => {
            setSelected(event.target.value);
            onSave(event.target.value, status.enabled);
          }}
        >
          {!choice && <option value="">Choose an organization…</option>}
          {status.sourceOrgId &&
            !orgs.data?.some((org) => org.id === status.sourceOrgId) && (
              <option value={status.sourceOrgId}>{status.sourceOrgName}</option>
            )}
          {orgs.data?.map((org) => (
            <option key={org.id} value={org.id}>
              {org.name}
              {org.balanceCents === undefined
                ? ""
                : ` — $${(org.balanceCents / 100).toFixed(2)}`}
            </option>
          ))}
        </select>
      </label>
      <div className="row-between">
        <span>Automatically pay each month</span>
        <Switch
          label="Auto-pay"
          checked={status.enabled}
          disabled={busy || !choice}
          onChange={(enabled) => onSave(choice, enabled)}
        />
      </div>
    </div>
  );
}
