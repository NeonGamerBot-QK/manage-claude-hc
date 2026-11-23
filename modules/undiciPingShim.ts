/**
 * Bun's built-in `undici` module has no `ping` export, but @slack/socket-mode calls
 * `undici.ping(websocket, data)` every few seconds to keep its connection alive — without it
 * the Slack socket logs "Failed to send ping to Slack ... ping is not a function" and drops.
 * Bun's WebSocket has a native `ping()`, so delegate to that. Skipped once Bun ships its own.
 */
export function installUndiciPingShim(undici: { ping?: unknown } = require("undici")): void {
    if (typeof undici.ping === "function") return;
    undici.ping = (websocket: { ping(data?: unknown): void }, data?: unknown) => websocket.ping(data);
}
