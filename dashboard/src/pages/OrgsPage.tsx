import { api } from "../lib/api";
import { formatUsd } from "../lib/format";
import { useResource } from "../lib/hooks";
import { ErrorNote } from "../components/ErrorNote";
import { PageHeader } from "../components/PageHeader";
import { Card } from "../components/ui/Card";

export function OrgsPage() {
    const orgs = useResource(api.orgs);
    return (
        <>
            <PageHeader title="Paying orgs" subtitle="Groups people are billed under. Billing itself is per person." />
            {orgs.error && <ErrorNote message={orgs.error} onRetry={() => void orgs.reload()} />}
            <Card flush>
                <div className="table-wrap">
                    <table className="table">
                        <thead><tr><th>Group</th><th>HCB source org</th><th className="right">Active members</th><th className="right">Monthly total</th></tr></thead>
                        <tbody>
                            {orgs.data?.map((org) => (
                                <tr key={org.id}>
                                    <td>{org.name}</td>
                                    <td className="mono muted">{org.hcbSourceOrg ?? "—"}</td>
                                    <td className="right">{org.memberCount}</td>
                                    <td className="right">{formatUsd(org.monthlyUsd)}</td>
                                </tr>
                            ))}
                            {!orgs.data && !orgs.error && <tr><td colSpan={4} className="empty">Loading…</td></tr>}
                        </tbody>
                    </table>
                </div>
            </Card>
        </>
    );
}
