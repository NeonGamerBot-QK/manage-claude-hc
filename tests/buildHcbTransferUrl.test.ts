import { test, expect } from "bun:test";
import { buildHcbTransferUrl } from "../modules/hcb";

test("transfer links are prefilled as a Software / subscriptions payment", () => {
    const url = new URL(buildHcbTransferUrl(800, "PAY-1234"));
    expect(url.origin + url.pathname).toBe("https://hcb.hackclub.com/disbursements/new");
    expect(url.searchParams.get("amount")).toBe("800");
    expect(url.searchParams.get("message")).toBe("PAY-1234");
    expect(url.searchParams.get("transfer_type")).toBe("payment");
    expect(url.searchParams.get("disbursement[payment_category_slug]")).toBe("software-subscriptions");
});
