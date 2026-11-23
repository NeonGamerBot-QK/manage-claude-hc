import { describe, expect, test } from "bun:test";
import { installUndiciPingShim } from "../modules/undiciPingShim";

describe("undici ping shim", () => {
    test("adds a ping that delegates to the WebSocket's native ping", () => {
        const fakeUndici: { ping?: unknown } = {};
        const sent: unknown[] = [];
        installUndiciPingShim(fakeUndici);

        (fakeUndici.ping as (ws: { ping(data: unknown): void }, data: unknown) => void)({ ping: (data) => sent.push(data) }, "hello");
        expect(sent).toEqual(["hello"]);
    });

    test("leaves an existing ping alone", () => {
        const original = () => {};
        const fakeUndici = { ping: original };
        installUndiciPingShim(fakeUndici);
        expect(fakeUndici.ping).toBe(original);
    });

    test("is already applied to the real undici import by the preload", () => {
        expect(typeof require("undici").ping).toBe("function");
    });
});
