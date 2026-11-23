import type { ReactNode } from "react";

interface CardProps {
    title?: ReactNode;
    description?: ReactNode;
    action?: ReactNode;
    /** Removes content padding so tables can run edge to edge. */
    flush?: boolean;
    children?: ReactNode;
    className?: string;
}

/** Bordered surface with an optional title row. */
export function Card({ title, description, action, flush, children, className = "" }: CardProps) {
    return (
        <section className={`card ${className}`}>
            {(title || action) && (
                <header className="card-header">
                    <div>
                        {title && <h3 className="card-title">{title}</h3>}
                        {description && <p className="card-description">{description}</p>}
                    </div>
                    {action}
                </header>
            )}
            <div className={`card-content ${flush ? "flush" : ""}`}>{children}</div>
        </section>
    );
}
