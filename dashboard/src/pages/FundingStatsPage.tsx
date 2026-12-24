import { DollarSign, Landmark, Users } from "lucide-react";
import { api } from "../lib/api";
import { formatDate, formatUsd, toPercent } from "../lib/format";
import { useResource } from "../lib/hooks";
import { ErrorNote } from "../components/ErrorNote";
import { PageHeader } from "../components/PageHeader";
import { StatCard } from "../components/StatCard";
import { Card } from "../components/ui/Card";
import { Progress } from "../components/ui/Progress";

/** The Slack "Claude funding & stats" page: aggregate, anonymous numbers anyone may see. */
export function FundingStatsPage() {
  const result = useResource(api.stats);
  const stats = result.data;
  const hcbGap =
    stats?.hcbBalanceUsd === undefined
      ? undefined
      : stats.hcbBalanceUsd - stats.expectedUsd;

  return (
    <>
      <PageHeader
        title="Claude funding"
        subtitle={
          stats
            ? `Totals for ${stats.month} · updated ${formatDate(stats.generatedAt)}`
            : "Totals for this month"
        }
      />
      {result.error && (
        <ErrorNote
          message={result.error}
          onRetry={() => void result.reload()}
        />
      )}
      <div className="grid grid-4">
        <StatCard
          loading={!stats}
          title="Who has paid"
          icon={Users}
          value={stats && `${stats.seatsPaid} / ${stats.seatsTotal}`}
          note={
            stats &&
            `${stats.standardSeats} standard · ${stats.premiumSeats} premium seats`
          }
        />
        <StatCard
          loading={!stats}
          title="Collected"
          icon={DollarSign}
          value={formatUsd(stats?.collectedUsd)}
          note={stats && `of ${formatUsd(stats.expectedUsd)} needed`}
        />
        <StatCard
          loading={!stats}
          title="HCB balance"
          icon={Landmark}
          value={formatUsd(stats?.hcbBalanceUsd)}
          note={
            hcbGap === undefined
              ? "HCB unavailable right now"
              : hcbGap >= 0
                ? `${formatUsd(hcbGap)} more than needed`
                : `${formatUsd(-hcbGap)} short`
          }
        />
      </div>
      {stats && (
        <Card title="More numbers">
          <div className="stack">
            <div className="stack" style={{ gap: "0.375rem" }}>
              <div className="row-between">
                <span>People paid</span>
                <span className="muted">
                  {toPercent(stats.seatsPaid, stats.seatsTotal)}%
                </span>
              </div>
              <Progress value={toPercent(stats.seatsPaid, stats.seatsTotal)} />
            </div>
            <div className="stack" style={{ gap: "0.375rem" }}>
              <div className="row-between">
                <span>Collected this month</span>
                <span className="muted">
                  {toPercent(stats.collectedUsd, stats.expectedUsd)}%
                </span>
              </div>
              <Progress
                value={toPercent(stats.collectedUsd, stats.expectedUsd)}
              />
            </div>
            <div className="stack" style={{ gap: "0.375rem" }}>
              <div className="row-between">
                <span>HCB covers the bill</span>
                <span className="muted">
                  {stats.hcbBalanceUsd === undefined
                    ? "—"
                    : `${toPercent(stats.hcbBalanceUsd, stats.expectedUsd)}%`}
                </span>
              </div>
              <Progress
                value={
                  stats.hcbBalanceUsd === undefined
                    ? 0
                    : toPercent(stats.hcbBalanceUsd, stats.expectedUsd)
                }
              />
            </div>
            <dl className="stack" style={{ gap: "0.5rem", margin: 0 }}>
              {[
                ["Still unpaid", stats.seatsTotal - stats.seatsPaid],
                ["…not flagged yet", stats.unpaidNotFlagged],
                [
                  "…with late notices",
                  stats.unpaidLateOne + stats.unpaidLateTwo,
                ],
                ["Invites waiting on payment", stats.pendingInvites],
                ["Deactivated (not counted above)", stats.deactivatedPeople],
                [
                  "Anthropic charged so far",
                  formatUsd(stats.anthropicChargedUsd),
                ],
              ].map(([label, value]) => (
                <div key={label} className="row-between">
                  <dt className="muted">{label}</dt>
                  <dd style={{ margin: 0, fontWeight: 500 }}>{value}</dd>
                </div>
              ))}
            </dl>
          </div>
        </Card>
      )}
    </>
  );
}
