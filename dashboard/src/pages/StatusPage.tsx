import type { BotStatus, PublicStatus } from "../../types";
import { api } from "../lib/api";
import { formatDate, formatRelative } from "../lib/format";
import { useResource } from "../lib/hooks";
import { ErrorNote } from "../components/ErrorNote";
import { PageHeader } from "../components/PageHeader";
import { Badge } from "../components/ui/Badge";
import { Card } from "../components/ui/Card";

/** `memberView` shows the member-safe status (no configuration table). */
export function StatusPage({ memberView = false }: { memberView?: boolean }) {
  const status = useResource<PublicStatus | BotStatus>(
    memberView ? api.publicStatus : api.status,
  );
  const data = status.data;
  return (
    <>
      <PageHeader
        title="Bot status"
        subtitle="How the dashboard and the billing bot are configured"
      />
      {status.error && (
        <ErrorNote
          message={status.error}
          onRetry={() => void status.reload()}
        />
      )}
      {data && (
        <div className="grid grid-4">
          <Card title="Mode">
            <Badge variant={data.mode === "live" ? "success" : "warning"}>
              {data.mode}
            </Badge>
          </Card>
          <Card title="Data source">
            <Badge
              variant={data.dataSource === "airtable" ? "success" : "warning"}
            >
              {data.dataSource}
            </Badge>
          </Card>
          <Card title="Last billing run">
            <div>{formatDate(data.lastBillingRunAt)}</div>
            <div className="stat-note">
              {formatRelative(data.lastBillingRunAt)}
            </div>
          </Card>
          <Card title="Next billing run">
            <div>{formatDate(data.nextBillingRunAt)}</div>
            <div className="stat-note">
              {formatRelative(data.nextBillingRunAt)}
            </div>
          </Card>
          <Card title="Last HCB poll">
            <div>{formatRelative(data.lastPollAt)}</div>
            {data.lastPollError && (
              <div className="stat-note">{data.lastPollError}</div>
            )}
          </Card>
          <Card title="Last billing check">
            <div>{formatRelative(data.lastDailyCheckAt)}</div>
            {data.lastDailyCheckError && (
              <div className="stat-note">{data.lastDailyCheckError}</div>
            )}
          </Card>
        </div>
      )}
      {data && "config" in data && (
        <Card
          title="Configuration"
          description="Read from modules/config.ts and the environment"
          flush
        >
          <table className="table">
            <tbody>
              {data.config.map((item) => (
                <tr key={item.label}>
                  <td className="muted">{item.label}</td>
                  <td>{item.value}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </>
  );
}
