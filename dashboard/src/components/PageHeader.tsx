import type { ReactNode } from "react";

/** Page title row with an optional actions slot on the right. */
export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: ReactNode }) {
    return (
        <div className="row-between">
            <div>
                <h1 className="page-title">{title}</h1>
                {subtitle && <p className="page-sub">{subtitle}</p>}
            </div>
            {actions && <div className="toolbar">{actions}</div>}
        </div>
    );
}
