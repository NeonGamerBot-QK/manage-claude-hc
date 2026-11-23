import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { Card } from "./ui/Card";
import { Skeleton } from "./ui/Skeleton";

interface StatCardProps {
    title: string;
    value: ReactNode;
    note?: ReactNode;
    icon: LucideIcon;
    loading?: boolean;
}

/** Headline number with a small caption, like shadcn-admin's dashboard tiles. */
export function StatCard({ title, value, note, icon: Icon, loading }: StatCardProps) {
    return (
        <Card title={title} action={<Icon size={16} className="muted" />}>
            {loading ? <Skeleton height="2.5rem" width="60%" /> : <div className="stat-value">{value}</div>}
            {note && !loading && <div className="stat-note">{note}</div>}
        </Card>
    );
}
