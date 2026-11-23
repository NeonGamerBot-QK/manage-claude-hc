import { useMemo, useState } from "react";
import { Check, ExternalLink, Pencil } from "lucide-react";
import type { PaymentPatch, PaymentRow } from "../../types";
import { api } from "../lib/api";
import { formatDate, formatUsd } from "../lib/format";
import { useResource } from "../lib/hooks";
import { ErrorNote } from "../components/ErrorNote";
import { PageHeader } from "../components/PageHeader";
import { PaymentDialog } from "../components/PaymentDialog";
import { Badge } from "../components/ui/Badge";
import { Button } from "../components/ui/Button";
import { Card } from "../components/ui/Card";
import { useToast } from "../components/ui/Toast";

const HCB_TXN_LINK_BASE = "https://hcbscan.3kh0.net/txn/";
const ALL_MONTHS = "all";

function PaymentStatusBadge({ payment }: { payment: PaymentRow }) {
    if (payment.paid) return <Badge variant="success">Paid</Badge>;
    if (payment.demoted) return <Badge variant="destructive">Deactivated</Badge>;
    if (payment.lateTwo) return <Badge variant="destructive">Late notice 2</Badge>;
    if (payment.lateOne) return <Badge variant="warning">Late notice 1</Badge>;
    return <Badge>Unpaid</Badge>;
}

export function PaymentsPage({ search }: { search: string }) {
    const payments = useResource(api.payments);
    const notify = useToast();
    const [month, setMonth] = useState(ALL_MONTHS);
    const [unpaidOnly, setUnpaidOnly] = useState(false);
    const [editing, setEditing] = useState<PaymentRow>();

    const months = useMemo(() => [...new Set((payments.data ?? []).map((payment) => payment.month))], [payments.data]);
    // Default to the newest month once data arrives (the list is sorted newest first).
    const activeMonth = month === ALL_MONTHS ? months[0] ?? ALL_MONTHS : month;

    const visible = useMemo(() => {
        const term = search.trim().toLowerCase();
        return (payments.data ?? []).filter((payment) =>
            (activeMonth === ALL_MONTHS || payment.month === activeMonth) &&
            (!unpaidOnly || !payment.paid) &&
            (!term || `${payment.personEmail} ${payment.code ?? ""} ${payment.txnId ?? ""}`.toLowerCase().includes(term)));
    }, [payments.data, activeMonth, unpaidOnly, search]);

    const collected = visible.filter((payment) => payment.paid).reduce((sum, payment) => sum + payment.amountUsd, 0);

    async function savePayment(payment: PaymentRow, patch: PaymentPatch, success = "Payment updated"): Promise<void> {
        try {
            const updated = await api.updatePayment(payment.id, patch);
            payments.setData((current) => current?.map((row) => (row.id === updated.id ? updated : row)));
            notify(success);
        } catch (error) {
            notify(error instanceof Error ? error.message : "Update failed", true);
            throw error;
        }
    }

    return (
        <>
            <PageHeader title="Payments" subtitle={`${visible.length} records · ${formatUsd(collected)} collected in view`} />
            {payments.error && <ErrorNote message={payments.error} onRetry={() => void payments.reload()} />}

            <div className="toolbar">
                <select className="select" value={activeMonth} onChange={(event) => setMonth(event.target.value)} aria-label="Month">
                    <option value={ALL_MONTHS}>All months</option>
                    {months.map((label) => <option key={label}>{label}</option>)}
                </select>
                <Button size="sm" variant={unpaidOnly ? "default" : "outline"} onClick={() => setUnpaidOnly(!unpaidOnly)}>Unpaid only</Button>
            </div>

            <Card flush>
                <div className="table-wrap">
                    <table className="table">
                        <thead><tr><th>Person</th><th>Month</th><th>Status</th><th className="right">Amount</th><th>Paid on</th><th>Code</th><th>Transaction</th><th className="right">Actions</th></tr></thead>
                        <tbody>
                            {visible.map((payment) => (
                                <tr key={payment.id}>
                                    <td>{payment.personEmail}</td>
                                    <td className="muted">{payment.month}</td>
                                    <td><PaymentStatusBadge payment={payment} /></td>
                                    <td className="right">{formatUsd(payment.amountUsd)}</td>
                                    <td className="muted">{formatDate(payment.paymentDate)}</td>
                                    <td className="mono muted">{payment.code ? `PAY-${payment.code}` : "—"}</td>
                                    <td className="mono">{payment.txnId ? <a href={`${HCB_TXN_LINK_BASE}${payment.txnId}`} target="_blank" rel="noreferrer" className="row">{payment.txnId.slice(0, 12)} <ExternalLink size={12} /></a> : <span className="muted">—</span>}</td>
                                    <td className="right nowrap">
                                        {!payment.paid && <Button variant="outline" size="sm" onClick={() => void savePayment(payment, { paid: true }, `Marked ${payment.month} paid for ${payment.personEmail}`).catch(() => {})}><Check size={14} /> Mark paid</Button>}
                                        <Button variant="ghost" size="icon-sm" aria-label="Edit payment" onClick={() => setEditing(payment)}><Pencil size={16} /></Button>
                                    </td>
                                </tr>
                            ))}
                            {payments.data && visible.length === 0 && <tr><td colSpan={8} className="empty">No payment records match.</td></tr>}
                            {!payments.data && !payments.error && <tr><td colSpan={8} className="empty">Loading…</td></tr>}
                        </tbody>
                    </table>
                </div>
            </Card>

            {editing && <PaymentDialog payment={editing} onClose={() => setEditing(undefined)} onSave={(patch) => savePayment(editing, patch)} />}
        </>
    );
}
