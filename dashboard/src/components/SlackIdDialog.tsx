import { useState } from "react";
import type { SlackUserMatch } from "../../types";
import { Button } from "./ui/Button";
import { Dialog } from "./ui/Dialog";
import { Field, Input } from "./ui/Field";
import { SlackUserPicker } from "./SlackUserPicker";

const SLACK_ID_PATTERN = /^[UW][A-Z0-9]+$/;

interface SlackIdDialogProps {
    /** Who the Slack ID is for, shown in the description. */
    email: string;
    currentSlackId?: string;
    /** Persists the new ID ("" clears it); should throw with a readable message on failure. */
    onSave: (slackId: string) => Promise<void>;
    onClose: () => void;
}

/** Edit a user's Slack ID: fuzzy-pick a workspace member, or paste an ID by hand. */
export function SlackIdDialog({ email, currentSlackId, onSave, onClose }: SlackIdDialogProps) {
    const [slackId, setSlackId] = useState(currentSlackId ?? "");
    const [pickedName, setPickedName] = useState<string>();
    const [error, setError] = useState<string>();
    const [saving, setSaving] = useState(false);

    function pick(member: SlackUserMatch): void {
        setSlackId(member.id);
        setPickedName(member.name);
        setError(undefined);
    }

    async function save(): Promise<void> {
        const trimmed = slackId.trim();
        if (trimmed && !SLACK_ID_PATTERN.test(trimmed)) return setError("That doesn't look like a Slack ID (e.g. U01ABC2DEF3).");
        setSaving(true);
        try {
            await onSave(trimmed);
            onClose();
        } catch (caught) {
            setError(caught instanceof Error ? caught.message : "Couldn't save the Slack ID.");
            setSaving(false);
        }
    }

    return (
        <Dialog title="Set Slack ID" description={`Find ${email} in the workspace, or paste an ID.`} onClose={onClose}>
            <SlackUserPicker onPick={pick} selectedId={slackId} />
            <Field label={pickedName ? `Slack ID (${pickedName})` : "Slack ID"} error={error}>
                <Input className="input mono" placeholder="U01ABC2DEF3" value={slackId} onChange={(event) => { setSlackId(event.target.value); setPickedName(undefined); }} />
            </Field>
            <div className="dialog-footer">
                <Button variant="outline" onClick={onClose}>Cancel</Button>
                <Button onClick={() => void save()} disabled={saving}>{saving ? "Saving…" : slackId.trim() ? "Save" : "Clear Slack ID"}</Button>
            </div>
        </Dialog>
    );
}
