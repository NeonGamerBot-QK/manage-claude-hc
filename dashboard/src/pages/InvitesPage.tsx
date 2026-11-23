import { useMemo, useState } from "react";
import { Trash2, UserPlus } from "lucide-react";
import type { InviteRow } from "../../types";
import { api } from "../lib/api";
import { formatDate, formatRelative, formatUsd } from "../lib/format";
import { useResource } from "../lib/hooks";
import { ErrorNote } from "../components/ErrorNote";
import { InviteDialog } from "../components/InviteDialog";
import { PageHeader } from "../components/PageHeader";
import { Badge } from "../components/ui/Badge";
import { Button } from "../components/ui/Button";
import { Card } from "../components/ui/Card";
import { ConfirmDialog } from "../components/ui/Dialog";
import { useToast } from "../components/ui/Toast";

export function InvitesPage({ search }: { search: string }) {
    const invites = useResource(api.invites);
    const notify = useToast();
    const [creating, setCreating] = useState(false);
    const [cancelling, setCancelling] = useState<InviteRow>();

    const visible = useMemo(() => {
        const term = search.trim().toLowerCase();
        return (invites.data ?? []).filter((invite) => !term || `${invite.email} ${invite.code} ${invite.orgName}`.toLowerCase().includes(term));
    }, [invites.data, search]);

    async function cancelInvite(invite: InviteRow): Promise<void> {
        try {
            await api.cancelInvite(invite.paymentRecordId);
            invites.setData((current) => current?.filter((row) => row.paymentRecordId !== invite.paymentRecordId));
            notify(`Cancelled invite for ${invite.email}`);
        } catch (error) {
            notify(error instanceof Error ? error.message : "Cancel failed", true);
        }
    }

    return (
        <>
            <PageHeader title="Invites" subtitle="People who've been invited but haven't paid for their seat yet" actions={<Button onClick={() => setCreating(true)}><UserPlus size={16} /> New invite</Button>} />
            {invites.error && <ErrorNote message={invites.error} onRetry={() => void invites.reload()} />}
            <Card flush>
                <div className="table-wrap">
                    <table className="table">
                        <thead><tr><th>Invitee</th><th>Group</th><th>Seat</th><th>Code</th><th>Invited</th><th>Slack</th><th className="right">Actions</th></tr></thead>
                        <tbody>
                            {visible.map((invite) => (
                                <tr key={invite.paymentRecordId}>
                                    <td>{invite.email}</td>
                                    <td className="muted">{invite.orgName}</td>
                                    <td>{invite.premium ? <Badge variant="default">Premium</Badge> : <Badge>Standard</Badge>} <span className="muted">{formatUsd(invite.amountUsd)}</span></td>
                                    <td className="mono muted">PAY-{invite.code}</td>
                                    <td className="muted" title={formatDate(invite.createdAt)}>{formatRelative(invite.createdAt)}</td>
                                    <td>{invite.slackId ? <span className="mono muted">{invite.slackId}</span> : <Badge variant="warning">no Slack ID</Badge>}</td>
                                    <td className="right"><Button variant="ghost" size="icon-sm" aria-label={`Cancel invite for ${invite.email}`} onClick={() => setCancelling(invite)}><Trash2 size={16} /></Button></td>
                                </tr>
                            ))}
                            {invites.data && visible.length === 0 && <tr><td colSpan={7} className="empty">No pending invites.</td></tr>}
                            {!invites.data && !invites.error && <tr><td colSpan={7} className="empty">Loading…</td></tr>}
                        </tbody>
                    </table>
                </div>
            </Card>
            {creating && <InviteDialog onClose={() => setCreating(false)} onCreated={() => void invites.reload()} />}
            {cancelling && <ConfirmDialog destructive title="Cancel this invite?" confirmLabel="Cancel invite" description={`${cancelling.email}'s unpaid invite and placeholder user row will be deleted.`} onClose={() => setCancelling(undefined)} onConfirm={() => void cancelInvite(cancelling)} />}
        </>
    );
}
