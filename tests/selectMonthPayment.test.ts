import { test, expect } from "bun:test";
import { selectMonthPayment } from "../modules/billing";

/** Builds the minimal Airtable record shape selectMonthPayment reads. */
function makeRecord(id: string, fields: Record<string, unknown>) {
    return { id, fields, _rawJson: { createdTime: "2026-11-01T00:00:00.000Z" } } as never;
}

const MONTH = "November 2026";

test("a paid invite record covers the month, so no second bill is created", () => {
    const invite = makeRecord("recInv", { Month: MONTH, person: ["recUser"], "payment-id-confirmation": "INV1234", "date of payment": "2026-11-05" });
    const result = selectMonthPayment([invite], MONTH);
    expect(result?.id).toBe("recInv");
    expect(result?.paid).toBe(true);
});

test("an unpaid invite record is never treated as the monthly bill", () => {
    const invite = makeRecord("recInv", { Month: MONTH, person: ["recUser"], "payment-id-confirmation": "INV1234" });
    expect(selectMonthPayment([invite], MONTH)).toBeUndefined();
});

test("a paid invite for a different month does not cover this month", () => {
    const invite = makeRecord("recInv", { Month: "October 2026", person: ["recUser"], "payment-id-confirmation": "INV1234", "date of payment": "2026-10-30" });
    expect(selectMonthPayment([invite], MONTH)).toBeUndefined();
});

test("the person's own monthly record wins over a paid invite record", () => {
    const invite = makeRecord("recInv", { Month: MONTH, person: ["recUser"], "payment-id-confirmation": "INV1234", "date of payment": "2026-11-05" });
    const own = makeRecord("recOwn", { Month: MONTH, person: ["recUser"], "payment-id-confirmation": "5678" });
    expect(selectMonthPayment([invite, own], MONTH)?.id).toBe("recOwn");
});
