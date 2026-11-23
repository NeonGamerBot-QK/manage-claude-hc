import type { ReactNode } from "react";

export type BadgeVariant = "default" | "secondary" | "outline" | "success" | "warning" | "destructive";

/** Small pill label, colored by meaning. */
export function Badge({ variant = "secondary", children }: { variant?: BadgeVariant; children: ReactNode }) {
    return <span className={`badge badge-${variant}`}>{children}</span>;
}
