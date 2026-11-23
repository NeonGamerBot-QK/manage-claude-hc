import { useMemo, useState } from "react";
import { Pencil, Trash2, UserCheck, UserX, UserPlus } from "lucide-react";
import type { UserPatch, UserRow } from "../../types";
import { api } from "../lib/api";
import { formatUsd, getInitials } from "../lib/format";
import { useResource } from "../lib/hooks";
import { BillingBadge } from "../components/BillingBadge";
import { ErrorNote } from "../components/ErrorNote";
import { InviteDialog } from "../components/InviteDialog";
import { PageHeader } from "../components/PageHeader";
import { SlackIdDialog } from "../components/SlackIdDialog";
import { Badge } from "../components/ui/Badge";
import { Button } from "../components/ui/Button";
import { Card } from "../components/ui/Card";
import { ConfirmDialog } from "../components/ui/Dialog";
import { Switch } from "../components/ui/Switch";
import { useToast } from "../components/ui/Toast";

type Filter = "all" | "paid" | "unpaid" | "late" | "deactivated";

const FILTERS: { value: Filter; label: string }[] = [
    { value: "all", label: "All users" },
    { value: "paid", label: "Paid" },
    { value: "unpaid", label: "Unpaid" },
    { value: "late", label: "Late" },
    { value: "deactivated", label: "Deactivated" },
];

function matchesFilter(user: UserRow, filter: Filter): boolean {
    switch (filter) {
        case "paid": return user.billingState === "paid";
        case "unpaid": return user.billingState === "unpaid" || user.billingState === "noRecord";
        case "late": return user.billingState === "lateOne" || user.billingState === "lateTwo";
        case "deactivated": return user.deactivated;
        default: return true;
    }
}

type Pending = { kind: "delete" | "deactivate" | "reactivate" | "slackId"; user: UserRow };

export function UsersPage({ search }: { search: string }) {
    const users = useResource(api.users);
    const notify = useToast();
    const [filter, setFilter] = useState<Filter>("all");
    const [pending, setPending] = useState<Pending>();
    const [inviting, setInviting] = useState(false);
    const [busyId, setBusyId] = useState<string>();

    const visible = useMemo(() => {
        const term = search.trim().toLowerCase();
        return (users.data ?? []).filter((user) => matchesFilter(user, filter) && (!term || `${user.email} ${user.slackId ?? ""} ${user.orgNames.join(" ")}`.toLowerCase().includes(term)));
    }, [users.data, filter, search]);

    /** Saves an edit and swaps the returned row into the table. Throws on failure so dialogs can show the error. */
    async function saveUserOrThrow(user: UserRow, patch: UserPatch, success: string): Promise<void> {
        setBusyId(user.id);
        try {
            const updated = await api.updateUser(user.id, patch);
            users.setData((current) => current?.map((row) => (row.id === updated.id ? updated : row)));
            notify(success);
        } finally {
            setBusyId(undefined);
        }
    }

    /** Same as saveUserOrThrow, but reports failures as a toast (for inline controls). */
    async function saveUser(user: UserRow, patch: UserPatch, success: string): Promise<void> {
        try {
            await saveUserOrThrow(user, patch, success);
        } catch (error) {
            notify(error instanceof Error ? error.message : "Update failed", true);
        }
    }

    async function deleteUser(user: UserRow): Promise<void> {
        try {
            await api.deleteUser(user.id);
            users.setData((current) => current?.filter((row) => row.id !== user.id));
            notify(`Deleted ${user.email}`);
        } catch (error) {
            notify(error instanceof Error ? error.message : "Delete failed", true);
        }
    }

    return (
        <>
            <PageHeader
                title="Users"
                subtitle={`${users.data?.length ?? "…"} people in the Claude Users table`}
                actions={<Button onClick={() => setInviting(true)}><UserPlus size={16} /> Add user</Button>}
            />
            {users.error && <ErrorNote message={users.error} onRetry={() => void users.reload()} />}

            <div className="toolbar">
                {FILTERS.map(({ value, label }) => (
                    <Button key={value} size="sm" variant={filter === value ? "default" : "outline"} onClick={() => setFilter(value)}>{label}</Button>
                ))}
            </div>

            <Card flush>
                <div className="table-wrap">
                    <table className="table">
                        <thead><tr><th>User</th><th>Group</th><th>This month</th><th className="right">Seat</th><th>Premium</th><th>Slack</th><th className="right">Actions</th></tr></thead>
                        <tbody>
                            {visible.map((user) => (
                                <tr key={user.id} style={user.deactivated ? { opacity: 0.6 } : undefined}>
                                    <td>
                                        <div className="row">
                                            <div className="avatar">{getInitials(user.email)}</div>
                                            <div>
                                                <div>{user.email}</div>
                                                {!user.hasClaudeUuid && <div className="stat-note">no Claude UUID on file</div>}
                                            </div>
                                        </div>
                                    </td>
                                    <td className="muted">{user.orgNames.join(", ") || <Badge variant="outline">pending invite</Badge>}</td>
                                    <td><BillingBadge state={user.billingState} />{user.paymentCode && <span className="mono muted"> PAY-{user.paymentCode}</span>}</td>
                                    <td className="right">{formatUsd(user.monthlyUsd)}</td>
                                    <td><Switch label={`Premium for ${user.email}`} checked={user.premium} disabled={busyId === user.id} onChange={(premium) => void saveUser(user, { premium }, `${user.email} is ${premium ? "now" : "no longer"} premium`)} /></td>
                                    <td className="nowrap">
                                        <span className="mono muted">{user.slackId ?? "—"}</span>
                                        <Button variant="ghost" size="icon-sm" aria-label={`Edit Slack ID for ${user.email}`} title="Find / edit Slack ID" onClick={() => setPending({ kind: "slackId", user })}><Pencil size={14} /></Button>
                                    </td>
                                    <td className="right nowrap">
                                        {user.deactivated ? (
                                            <Button variant="ghost" size="icon-sm" aria-label={`Reactivate ${user.email}`} title="Reactivate" onClick={() => setPending({ kind: "reactivate", user })}><UserCheck size={16} /></Button>
                                        ) : (
                                            <Button variant="ghost" size="icon-sm" aria-label={`Deactivate ${user.email}`} title="Mark deactivated" onClick={() => setPending({ kind: "deactivate", user })}><UserX size={16} /></Button>
                                        )}
                                        <Button variant="ghost" size="icon-sm" aria-label={`Delete ${user.email}`} title="Delete" onClick={() => setPending({ kind: "delete", user })}><Trash2 size={16} /></Button>
                                    </td>
                                </tr>
                            ))}
                            {users.data && visible.length === 0 && <tr><td colSpan={7} className="empty">No users match.</td></tr>}
                            {!users.data && !users.error && <tr><td colSpan={7} className="empty">Loading…</td></tr>}
                        </tbody>
                    </table>
                </div>
            </Card>

            {pending?.kind === "delete" && (
                <ConfirmDialog destructive title="Delete this user?" confirmLabel="Delete" description={`${pending.user.email} and their Airtable row will be removed. This can't be undone.`} onClose={() => setPending(undefined)} onConfirm={() => void deleteUser(pending.user)} />
            )}
            {pending?.kind === "deactivate" && (
                <ConfirmDialog destructive title="Mark as deactivated?" confirmLabel="Deactivate" description={`${pending.user.email} stops being billed and counted. This only sets the flag — pulling their Claude seat is still separate.`} onClose={() => setPending(undefined)} onConfirm={() => void saveUser(pending.user, { deactivated: true }, `${pending.user.email} marked deactivated`)} />
            )}
            {pending?.kind === "reactivate" && (
                <ConfirmDialog title="Reactivate this user?" confirmLabel="Reactivate" description={`${pending.user.email} counts toward billing again. Restoring their actual Claude seat is still a manual step.`} onClose={() => setPending(undefined)} onConfirm={() => void saveUser(pending.user, { deactivated: false }, `${pending.user.email} reactivated`)} />
            )}
            {pending?.kind === "slackId" && (
                <SlackIdDialog email={pending.user.email} currentSlackId={pending.user.slackId} onClose={() => setPending(undefined)} onSave={(slackId) => saveUserOrThrow(pending.user, { slackId }, slackId ? `Slack ID set for ${pending.user.email}` : `Slack ID cleared for ${pending.user.email}`)} />
            )}
            {inviting && <InviteDialog onClose={() => setInviting(false)} onCreated={() => void users.reload()} />}
        </>
    );
}
