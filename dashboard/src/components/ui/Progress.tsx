/** Horizontal progress bar; value is a 0–100 percentage. */
export function Progress({ value }: { value: number }) {
    return <div className="progress" role="progressbar" aria-valuenow={value} aria-valuemin={0} aria-valuemax={100}><div style={{ width: `${value}%` }} /></div>;
}
