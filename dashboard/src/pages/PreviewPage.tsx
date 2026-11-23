import { useEffect, useState } from "react";
import { Eye, ExternalLink, X } from "lucide-react";
import type { PersonView } from "../../types";
import { api } from "../lib/api";
import { formatDate, formatUsd } from "../lib/format";
import { useResource } from "../lib/hooks";
import { ErrorNote } from "../components/ErrorNote";
import { Badge, type BadgeVariant } from "../components/ui/Badge";
import { Button } from "../components/ui/Button";
import { Card } from "../components/ui/Card";

const HCB_TXN_LINK_BASE = "https://hcbscan.3kh0.net/txn/";

type Entry = PersonView["entries"][number];

/** Same wording the Slack Home tab uses for each month's state. */
function describeEntry(entry: Entry): { label: string; variant: BadgeVariant } {
    if (entry.paid) return { label: entry.paymentDate ? `Paid on ${formatDate(entry.paymentDate)}` : "Paid", variant: "success" };
    if (entry.demoted) return { label: "Missing — access deactivated", variant: "destructive" };
    if (entry.lateTwo) return { label: "Missing (second late notice sent)", variant: "destructive" };
    if (entry.lateOne) return { label: "Missing (late notice sent)", variant: "warning" };
    return { label: "Missing, not yet flagged", variant: "secondary" };
}

/**
 * The admin's "view as user" preview: a normal person's page, with no admin navigation and no
 * edit controls. `userId` picks who is being previewed; the banner switches person or exits.
 */
export function PreviewPage({ userId, onSelectUser, onExit }: { userId?: string; onSelectUser: (id: string) => void; onExit: () => void }) {
    const users = useResource(api.users);
    const people = (users.data ?? []).filter((user) => user.orgIds.length > 0 || user.billingState !== "noRecord");
    const selectedId = userId ?? people[0]?.id;

    // No person in the URL yet: land on the first one once the list arrives.
    useEffect(() => { if (!userId && selectedId) onSelectUser(selectedId); }, [userId, selectedId]);

    // Fetched per person with a plain effect: useResource captures its loader once, so it can't follow the selection.
    const [data, setData] = useState<PersonView>();
    const [error, setError] = useState<string>();
    useEffect(() => {
        if (!selectedId) return;
        let cancelled = false;
        setData(undefined);
        api.personView(selectedId).then(
            (result) => { if (!cancelled) { setData(result); setError(undefined); } },
            (caught) => { if (!cancelled) setError(caught instanceof Error ? caught.message : String(caught)); },
        );
        return () => { cancelled = true; };
    }, [selectedId]);

    return (
        <div style={{ minHeight: "100%" }}>
            <div style={{ background: "var(--primary)", color: "var(--primary-foreground)", padding: "0.5rem 1.25rem" }} className="row-between">
                <span className="row"><Eye size={16} /> Previewing as a regular user — read-only, nothing here is editable</span>
                <div className="row">
                    <select className="select" value={selectedId ?? ""} onChange={(event) => onSelectUser(event.target.value)} aria-label="Preview as" style={{ color: "var(--foreground)" }}>
                        {people.map((user) => <option key={user.id} value={user.id}>{user.email}</option>)}
                    </select>
                    <Button variant="outline" size="sm" onClick={onExit}><X size={14} /> Exit preview</Button>
                </div>
            </div>

            <div className="content" style={{ margin: "0 auto", maxWidth: "44rem" }}>
                <div>
                    <h1 className="page-title">Your Claude payment status</h1>
                    <p className="page-sub">{data ? `${data.email} · ${formatUsd(data.amountDueMonthly)}/mo` : "Loading…"}</p>
                </div>
                {error && <ErrorNote message={error} onRetry={() => selectedId && onSelectUser(selectedId)} />}
                {data?.deactivated && <Card><Badge variant="destructive">Your Claude access is deactivated</Badge></Card>}
                <Card title="Payment history" description="Most recent month first" flush>
                    <table className="table">
                        <tbody>
                            {data?.entries.map((entry) => {
                                const { label, variant } = describeEntry(entry);
                                return (
                                    <tr key={entry.id}>
                                        <td><strong>{entry.month}</strong></td>
                                        <td><Badge variant={variant}>{label}</Badge></td>
                                        <td className="right">{entry.txnId && <a href={`${HCB_TXN_LINK_BASE}${entry.txnId}`} target="_blank" rel="noreferrer" className="row" style={{ justifyContent: "flex-end" }}>view on HCB <ExternalLink size={12} /></a>}</td>
                                    </tr>
                                );
                            })}
                            {data && data.entries.length === 0 && <tr><td className="empty">No payment records yet.</td></tr>}
                        </tbody>
                    </table>
                </Card>
            </div>
        </div>
    );
}
