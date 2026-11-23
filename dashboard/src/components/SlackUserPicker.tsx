import { useEffect, useState } from "react";
import type { SlackUserMatch } from "../../types";
import { api } from "../lib/api";
import { getInitials } from "../lib/format";
import { Input } from "./ui/Field";

const SEARCH_DEBOUNCE_MS = 250;

interface SlackUserPickerProps {
    /** Called with the member the admin clicks. */
    onPick: (member: SlackUserMatch) => void;
    /** Slack ID to highlight as the current selection. */
    selectedId?: string;
}

/** Search box + result list that fuzzy-finds Slack workspace members by name, handle or email. */
export function SlackUserPicker({ onPick, selectedId }: SlackUserPickerProps) {
    const [query, setQuery] = useState("");
    const [results, setResults] = useState<SlackUserMatch[]>([]);
    const [error, setError] = useState<string>();
    const [searching, setSearching] = useState(false);

    useEffect(() => {
        const term = query.trim();
        if (!term) { setResults([]); setError(undefined); return; }

        // Ignore responses from searches the admin has already typed past.
        let cancelled = false;
        const timer = setTimeout(async () => {
            setSearching(true);
            try {
                const matches = await api.searchSlackUsers(term);
                if (!cancelled) { setResults(matches); setError(undefined); }
            } catch (caught) {
                if (!cancelled) setError(caught instanceof Error ? caught.message : "Slack search failed.");
            } finally {
                if (!cancelled) setSearching(false);
            }
        }, SEARCH_DEBOUNCE_MS);
        return () => { cancelled = true; clearTimeout(timer); };
    }, [query]);

    return (
        <div className="stack">
            <Input autoFocus placeholder="Search Slack by name, handle or email…" value={query} onChange={(event) => setQuery(event.target.value)} aria-label="Search Slack users" />
            {error && <p className="field-error">{error}</p>}
            <ul className="picker-list" aria-live="polite">
                {results.map((member) => (
                    <li key={member.id}>
                        <button type="button" className="picker-item" data-selected={member.id === selectedId} onClick={() => onPick(member)}>
                            {member.avatarUrl ? <img className="avatar" src={member.avatarUrl} alt="" /> : <span className="avatar">{getInitials(member.name)}</span>}
                            <span className="picker-text">
                                <span>{member.name}{member.displayName && member.displayName !== member.name && <span className="muted"> · {member.displayName}</span>}</span>
                                <span className="muted picker-sub">{member.email ?? "no email visible"}</span>
                            </span>
                            <span className="mono muted">{member.id}</span>
                        </button>
                    </li>
                ))}
                {!searching && !error && query.trim() && results.length === 0 && <li className="empty">No Slack users match.</li>}
            </ul>
        </div>
    );
}
