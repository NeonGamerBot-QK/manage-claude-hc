import { useState, type FormEvent } from "react";
import { api } from "../lib/api";
import { useResource } from "../lib/hooks";
import { Button } from "./ui/Button";
import { Dialog } from "./ui/Dialog";
import { Field, Input } from "./ui/Field";
import { Switch } from "./ui/Switch";
import { SlackUserPicker } from "./SlackUserPicker";
import { useToast } from "./ui/Toast";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SLACK_ID_PATTERN = /^[UW][A-Z0-9]+$/;

/** "Add Claude user" form: creates a pending invite and (live mode) DMs the invitee a payment link. */
export function InviteDialog({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: () => void;
}) {
  const orgs = useResource(api.orgs);
  const notify = useToast();
  const [email, setEmail] = useState("");
  const [slackId, setSlackId] = useState("");
  const [pickedName, setPickedName] = useState<string>();
  const [orgId, setOrgId] = useState("");
  const [premium, setPremium] = useState(false);
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    if (!EMAIL_PATTERN.test(email.trim()))
      return setError("Enter a valid email address.");
    if (!SLACK_ID_PATTERN.test(slackId.trim()))
      return setError(
        "Pick their Slack account or paste a Slack ID (e.g. U01ABC2DEF3).",
      );
    if (!orgId) return setError("Pick a group.");

    setSaving(true);
    try {
      const result = await api.createInvite({
        email: email.trim(),
        slackId: slackId.trim(),
        orgId,
        premium,
      });
      notify(
        `Invite created (PAY-${result.paymentCode}, $${result.amountUsd})`,
      );
      onCreated();
      onClose();
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "Couldn't create the invite.",
      );
      setSaving(false);
    }
  }

  return (
    <Dialog
      title="Add Claude user"
      description="They pay for their seat first; you'll create the Claude account once it lands."
      onClose={onClose}
    >
      <form className="stack" onSubmit={(event) => void submit(event)}>
        <Field label="Email">
          <Input
            type="email"
            autoFocus
            placeholder="name@hackclub.com"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
        </Field>
        <SlackUserPicker
          selectedId={slackId}
          onPick={(member) => {
            setSlackId(member.id);
            setPickedName(member.name);
            if (!email.trim() && member.email) setEmail(member.email);
          }}
        />
        <Field label={pickedName ? `Slack ID (${pickedName})` : "Slack ID"}>
          <Input
            className="input mono"
            placeholder="U01ABC2DEF3"
            value={slackId}
            onChange={(event) => {
              setSlackId(event.target.value);
              setPickedName(undefined);
            }}
          />
        </Field>
        <Field label="Paying group">
          <select
            className="select"
            value={orgId}
            onChange={(event) => setOrgId(event.target.value)}
          >
            <option value="">Select…</option>
            {orgs.data?.map((org) => (
              <option key={org.id} value={org.id}>
                {org.name}
              </option>
            ))}
          </select>
        </Field>
        <div className="row">
          <Switch
            label="Premium seat"
            checked={premium}
            onChange={setPremium}
          />
          <span>Premium seat ($40/mo)</span>
        </div>
        {error && <p className="field-error">{error}</p>}
        <div className="dialog-footer">
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={saving}>
            {saving ? "Creating…" : "Create invite"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
