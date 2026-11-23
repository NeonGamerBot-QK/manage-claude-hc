import { Button } from "./ui/Button";

/** Inline error with a retry button, shown when a page's data fails to load. */
export function ErrorNote({ message, onRetry }: { message: string; onRetry: () => void }) {
    return (
        <div className="card" style={{ padding: "1rem 1.5rem", borderColor: "var(--destructive)" }}>
            <div className="row-between">
                <span style={{ color: "var(--destructive)" }}>Couldn't load this page: {message}</span>
                <Button variant="outline" size="sm" onClick={onRetry}>Retry</Button>
            </div>
        </div>
    );
}
