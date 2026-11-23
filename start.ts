/**
 * Runs everything in one process: the admin dashboard first (it's quick to come up), then the
 * Slack/billing bot from index.ts. Sharing a process also means they share one HCB token cache,
 * so they can't race each other rotating the refresh token.
 *
 * Use `bun run dash:only` for the dashboard alone or `bun run bot` for just the bot.
 */
await import("./dashboard/server");
await import("./index");
