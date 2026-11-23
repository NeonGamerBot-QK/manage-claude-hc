import { useEffect, type ReactNode } from "react";
import { Button } from "./Button";

interface DialogProps {
    title: string;
    description?: string;
    onClose: () => void;
    children?: ReactNode;
    footer?: ReactNode;
}

/** Modal dialog; closes on Escape or a click on the backdrop. */
export function Dialog({ title, description, onClose, children, footer }: DialogProps) {
    useEffect(() => {
        const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [onClose]);

    return (
        <div className="overlay" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
            <div className="dialog" role="dialog" aria-modal="true" aria-label={title}>
                <div>
                    <h2 className="dialog-title">{title}</h2>
                    {description && <p className="muted">{description}</p>}
                </div>
                {children}
                {footer && <div className="dialog-footer">{footer}</div>}
            </div>
        </div>
    );
}

interface ConfirmDialogProps {
    title: string;
    description: string;
    confirmLabel: string;
    destructive?: boolean;
    onConfirm: () => void;
    onClose: () => void;
}

/** Yes/no dialog for actions that are hard to undo. */
export function ConfirmDialog({ title, description, confirmLabel, destructive, onConfirm, onClose }: ConfirmDialogProps) {
    return (
        <Dialog
            title={title}
            description={description}
            onClose={onClose}
            footer={
                <>
                    <Button variant="outline" onClick={onClose}>Cancel</Button>
                    <Button variant={destructive ? "destructive" : "default"} onClick={() => { onConfirm(); onClose(); }}>{confirmLabel}</Button>
                </>
            }
        />
    );
}
