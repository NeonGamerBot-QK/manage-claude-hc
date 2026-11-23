import type { InputHTMLAttributes, ReactNode } from "react";

/** Label + control + optional error, stacked. */
export function Field({ label, error, children }: { label: string; error?: string; children: ReactNode }) {
    return (
        <label className="field">
            <span className="label">{label}</span>
            {children}
            {error && <span className="field-error">{error}</span>}
        </label>
    );
}

export function Input(props: InputHTMLAttributes<HTMLInputElement>) {
    return <input className="input" {...props} />;
}
