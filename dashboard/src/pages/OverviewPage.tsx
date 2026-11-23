import { AlertTriangle, DollarSign, Landmark, Users } from "lucide-react";
import { api } from "../lib/api";
import { formatUsd, toPercent } from "../lib/format";
import { useResource } from "../lib/hooks";
import { BillingBadge } from "../components/BillingBadge";
import { ErrorNote } from "../components/ErrorNote";
import { MonthlyChart } from "../components/MonthlyChart";
import { PageHeader } from "../components/PageHeader";
import { StatCard } from "../components/StatCard";
import { Button } from "../components/ui/Button";
import { Card } from "../components/ui/Card";
import { Progress } from "../components/ui/Progress";

const ATTENTION_ROWS_SHOWN = 8;

export function OverviewPage() {
    const overview = useResource(api.overview);
    const { data, loading } = overview;
    const stats = data?.stats;

    const hcbGap = stats?.hcbBalanceUsd === undefined ? undefined : stats.hcbBalanceUsd - stats.expectedUsd;
    const unpaid = stats ? stats.seatsTotal - stats.seatsPaid : 0;

    return (
        <>
            <PageHeader
                title="Dashboard"
                subtitle={stats ? `Claude billing for ${stats.month}` : "Claude billing"}
                actions={<Button variant="outline" onClick={() => void overview.reload()} disabled={loading}>{loading ? "Refreshing…" : "Refresh"}</Button>}
            />
            {overview.error && <ErrorNote message={overview.error} onRetry={() => void overview.reload()} />}

            <div className="grid grid-4">
                <StatCard loading={!stats} title="Collected this month" icon={DollarSign} value={formatUsd(stats?.collectedUsd)} note={stats && `of ${formatUsd(stats.expectedUsd)} expected (${toPercent(stats.collectedUsd, stats.expectedUsd)}%)`} />
                <StatCard loading={!stats} title="Seats paid" icon={Users} value={stats && `${stats.seatsPaid} / ${stats.seatsTotal}`} note={stats && `${stats.standardSeats} standard · ${stats.premiumSeats} premium`} />
                <StatCard loading={!stats} title="HCB balance" icon={Landmark} value={formatUsd(stats?.hcbBalanceUsd)} note={hcbGap === undefined ? "HCB unavailable" : hcbGap >= 0 ? `${formatUsd(hcbGap)} more than needed` : `${formatUsd(-hcbGap)} short of this month's need`} />
                <StatCard loading={!stats} title="Needs attention" icon={AlertTriangle} value={unpaid} note={stats && `${stats.unpaidLateOne + stats.unpaidLateTwo} late · ${stats.pendingInvites} invites waiting`} />
            </div>

            <div className="grid grid-main">
                <Card title="Collected vs expected" description="Last six months of payment records">
                    {data ? <MonthlyChart history={data.history} /> : <div className="skeleton" style={{ height: 220 }} />}
                </Card>
                <Card title="This month" description="How the money is tracking">
                    {stats && (
                        <div className="stack">
                            <div className="stack" style={{ gap: "0.375rem" }}>
                                <div className="row-between"><span>People paid</span><span className="muted">{toPercent(stats.seatsPaid, stats.seatsTotal)}%</span></div>
                                <Progress value={toPercent(stats.seatsPaid, stats.seatsTotal)} />
                            </div>
                            <div className="stack" style={{ gap: "0.375rem" }}>
                                <div className="row-between"><span>HCB covers the bill</span><span className="muted">{stats.hcbBalanceUsd === undefined ? "—" : `${toPercent(stats.hcbBalanceUsd, stats.expectedUsd)}%`}</span></div>
                                <Progress value={stats.hcbBalanceUsd === undefined ? 0 : toPercent(stats.hcbBalanceUsd, stats.expectedUsd)} />
                            </div>
                            <dl className="stack" style={{ gap: "0.5rem", margin: 0 }}>
                                {[
                                    ["Anthropic charged so far", formatUsd(stats.anthropicChargedUsd)],
                                    ["Unpaid, not flagged yet", stats.unpaidNotFlagged],
                                    ["Late notice 1", stats.unpaidLateOne],
                                    ["Late notice 2", stats.unpaidLateTwo],
                                    ["Deactivated", stats.deactivatedPeople],
                                ].map(([label, value]) => (
                                    <div key={label} className="row-between"><dt className="muted">{label}</dt><dd style={{ margin: 0, fontWeight: 500 }}>{value}</dd></div>
                                ))}
                            </dl>
                        </div>
                    )}
                </Card>
            </div>

            <Card title="Needs attention" description="Unpaid this month, most escalated first" flush action={<a className="btn btn-outline btn-sm" href="#/users">Manage users</a>}>
                <div className="table-wrap">
                    <table className="table">
                        <thead><tr><th>User</th><th>Status</th><th>Group</th><th className="right">Amount</th></tr></thead>
                        <tbody>
                            {data?.needsAttention.slice(0, ATTENTION_ROWS_SHOWN).map((user) => (
                                <tr key={user.id}>
                                    <td>{user.email}</td>
                                    <td><BillingBadge state={user.billingState} /></td>
                                    <td className="muted">{user.orgNames.join(", ") || "—"}</td>
                                    <td className="right">{formatUsd(user.monthlyUsd)}</td>
                                </tr>
                            ))}
                            {data && data.needsAttention.length === 0 && <tr><td colSpan={4} className="empty">Everyone has paid. 🎉</td></tr>}
                        </tbody>
                    </table>
                </div>
            </Card>
        </>
    );
}
