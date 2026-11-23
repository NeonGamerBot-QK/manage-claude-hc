# manage-claude

To install dependencies:

```bash
bun install
```

To run:

```bash
bun run index.ts
```

This project was created using `bun init` in bun v1.3.9. [Bun](https://bun.com) is a fast all-in-one JavaScript runtime.

## Admin dashboard

```bash
bun run dash        # dashboard + the Slack/billing bot (index.ts) in one process — http://127.0.0.1:3100
bun run dash:only   # dashboard alone, with server hot reload
bun run bot         # bot alone
```

shadcn-admin-style UI for users, payments, invites, paying orgs and bot status. There is **no login**, so it only binds to `127.0.0.1` and refuses cross-origin writes.

- With `AIRTABLE_API_KEY` + `AIRTABLE_BASE` set it reads and **writes the live base** (edits are real).
- Set `DASH_DEMO=1` (or leave the keys unset) to use an in-memory demo dataset. `DASH_PORT` changes the port.

### Login (Hack Club Auth)

Set `HCA_CLIENT_ID`, `HCA_CLIENT_SECRET` and (optionally) `HCA_REDIRECT_URI` (default `http://localhost:3100/oauth/callback`) in `.env`. Signing in only proves who you are — access is limited to the bot admin's Slack ID plus anyone in `DASH_ADMIN_SLACK_IDS` / `DASH_ADMIN_EMAILS` (comma-separated). `DASH_AUTH=off` disables the login for local hacking. Sessions are in memory and last 12 hours.
