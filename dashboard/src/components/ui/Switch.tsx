interface SwitchProps {
    checked: boolean;
    onChange: (checked: boolean) => void;
    label: string;
    disabled?: boolean;
}

/** Accessible toggle; `label` is read by screen readers. */
export function Switch({ checked, onChange, label, disabled }: SwitchProps) {
    return <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} className="switch" onClick={() => onChange(!checked)} />;
}
