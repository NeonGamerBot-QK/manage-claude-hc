import { createContext, useCallback, useContext, useState, type ReactNode } from "react";

interface ToastItem { id: number; message: string; error: boolean }
type Notify = (message: string, error?: boolean) => void;

const ToastContext = createContext<Notify>(() => {});

/** Lets any component call `useToast()("Saved")` to show a transient message. */
export const useToast = () => useContext(ToastContext);

export function ToastProvider({ children }: { children: ReactNode }) {
    const [toasts, setToasts] = useState<ToastItem[]>([]);

    const notify = useCallback<Notify>((message, error = false) => {
        const id = Date.now() + Math.random();
        setToasts((current) => [...current, { id, message, error }]);
        setTimeout(() => setToasts((current) => current.filter((toast) => toast.id !== id)), error ? 6000 : 3000);
    }, []);

    return (
        <ToastContext.Provider value={notify}>
            {children}
            <div className="toasts" aria-live="polite">
                {toasts.map((toast) => <div key={toast.id} className={`toast ${toast.error ? "error" : ""}`}>{toast.message}</div>)}
            </div>
        </ToastContext.Provider>
    );
}
