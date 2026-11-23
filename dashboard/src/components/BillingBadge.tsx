import type { BillingState } from "../../types";
import { Badge, type BadgeVariant } from "./ui/Badge";

const BILLING_LABELS: Record<BillingState, { label: string; variant: BadgeVariant }> = {
    paid: { label: "Paid", variant: "success" },
    unpaid: { label: "Unpaid", variant: "secondary" },
    noRecord: { label: "No record", variant: "outline" },
    lateOne: { label: "Late notice 1", variant: "warning" },
    lateTwo: { label: "Late notice 2", variant: "destructive" },
    deactivated: { label: "Deactivated", variant: "destructive" },
};

/** Colored pill for a person's current-month billing state. */
export function BillingBadge({ state }: { state: BillingState }) {
    const { label, variant } = BILLING_LABELS[state];
    return <Badge variant={variant}>{label}</Badge>;
}
