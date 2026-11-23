import { useCallback, useEffect, useState } from "react";

/** Current hash route without the leading "#/", e.g. "users". Defaults to "overview". */
export function useRoute(): string {
    const read = () => window.location.hash.replace(/^#\/?/, "") || "overview";
    const [route, setRoute] = useState(read);
    useEffect(() => {
        const onChange = () => setRoute(read());
        window.addEventListener("hashchange", onChange);
        return () => window.removeEventListener("hashchange", onChange);
    }, []);
    return route;
}

export interface Resource<T> {
    data: T | undefined;
    error: string | undefined;
    loading: boolean;
    reload: () => Promise<void>;
    /** Replaces the cached data locally, for optimistic updates after an edit. */
    setData: (updater: (current: T | undefined) => T | undefined) => void;
}

/** Loads data on mount and exposes reload + local mutation. Keeps stale data visible while reloading. */
export function useResource<T>(load: () => Promise<T>): Resource<T> {
    const [data, setDataState] = useState<T>();
    const [error, setError] = useState<string>();
    const [loading, setLoading] = useState(true);

    const reload = useCallback(async () => {
        setLoading(true);
        try {
            setDataState(await load());
            setError(undefined);
        } catch (caught) {
            setError(caught instanceof Error ? caught.message : String(caught));
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => { void reload(); }, [reload]);

    return { data, error, loading, reload, setData: (updater) => setDataState(updater) };
}

/** localStorage-backed boolean that never throws (private windows, blocked storage). */
export function usePersistedFlag(key: string, initial = false): [boolean, (value: boolean) => void] {
    const [value, setValue] = useState(() => {
        try { return localStorage.getItem(key) === null ? initial : localStorage.getItem(key) === "1"; } catch { return initial; }
    });
    const update = (next: boolean) => {
        setValue(next);
        try { localStorage.setItem(key, next ? "1" : "0"); } catch { /* storage unavailable */ }
    };
    return [value, update];
}
