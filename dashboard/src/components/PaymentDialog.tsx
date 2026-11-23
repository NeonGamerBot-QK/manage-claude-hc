import { useState } from "react";
import type { PaymentPatch, PaymentRow } from "../../types";
import { Button } from "./ui/Button";
import { Dialog } from "./ui/Dialog";
import { Field, Input } from "./ui/Field";
import { Switch } from "./ui/Switch";

/** Edits one payment record: paid state + date + txn, and the escalation flags billing sets. */
export function PaymentDialog({ payment, onSave, onClose }: { payment: PaymentRow; onSave: (patch: PaymentPatch) => Promise<void>; onClose: () => void }) {
    const [paid, setPaid] = useState(payment.paid);
    const [paymentDate, setPaymentDate] = useState(payment.paymentDate ?? new Date().toISOString().slice(0, 10));
    const [txnId, setTxnId] = useState(payment.txnId ?? "");
    const [lateOne, setLateOne] = useState(payment.lateOne);
    const [lateTwo, setLateTwo] = useState(payment.lateTwo);
    const [demoted, setDemoted] = useState(payment.demoted);
    const [saving, setSaving] = useState(false);

    async function save(): Promise<void> {
        setSaving(true);
        // Only send what changed, so an edit never overwrites fields the bot set in the meantime.
        const patch: PaymentPatch = {};
        if (paid !== payment.paid || (paid && paymentDate !== payment.paymentDate)) { patch.paid = paid; if (paid) patch.paymentDate = paymentDate; }
        if (paid && txnId !== (payment.txnId ?? "")) patch.txnId = txnId;
        if (lateOne !== payment.lateOne) patch.lateOne = lateOne;
        if (lateTwo !== payment.lateTwo) patch.lateTwo = lateTwo;
        if (demoted !== payment.demoted) patch.demoted = demoted;
        if (Object.keys(patch).length === 0) return onClose();
        try { await onSave(patch); onClose(); } finally { setSaving(false); }
    }

    return (
        <Dialog title={`${payment.month} — ${payment.personEmail}`} description="Edit this payment record directly." onClose={onClose}
            footer={<><Button variant="outline" onClick={onClose}>Cancel</Button><Button disabled={saving} onClick={() => void save()}>{saving ? "Saving…" : "Save changes"}</Button></>}>
            <div className="row"><Switch label="Paid" checked={paid} onChange={setPaid} /><span>Paid</span></div>
            {paid && (
                <>
                    <Field label="Date of payment"><Input type="date" value={paymentDate} onChange={(event) => setPaymentDate(event.target.value)} /></Field>
                    <Field label="HCB transaction id"><Input placeholder="txn_…" value={txnId} onChange={(event) => setTxnId(event.target.value)} /></Field>
                </>
            )}
            <div className="row"><Switch label="Late notice one" checked={lateOne} onChange={setLateOne} /><span>Late notice 1 sent</span></div>
            <div className="row"><Switch label="Late notice two" checked={lateTwo} onChange={setLateTwo} /><span>Late notice 2 sent</span></div>
            <div className="row"><Switch label="Demoted" checked={demoted} onChange={setDemoted} /><span>Access deactivated (demoted)</span></div>
        </Dialog>
    );
}
