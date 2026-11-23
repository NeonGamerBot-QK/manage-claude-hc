/** Pulsing placeholder block shown while data loads. */
export function Skeleton({ height = "1.5rem", width = "100%" }: { height?: string; width?: string }) {
    return <div className="skeleton" style={{ height, width }} />;
}
