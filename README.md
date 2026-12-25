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
bun run dash      # dashboard + the Slack/billing bot (index.ts) in one process — http://127.0.0.1:3100
bun run dash:only # dashboard alone, with server hot reload
bun run bot       # bot alone
```

shadcn-admin-style UI for users, payments, invites, paying orgs and bot status. There is **no login**, so it only binds to `127.0.0.1` and refuses cross-origin writes.

- With `AIRTABLE_API_KEY` + `AIRTABLE_BASE` set it reads and **writes the live base** (edits are real).
- Set `DASH_DEMO=1` (or leave the keys unset) to use an in-memory demo dataset. `DASH_PORT` changes the port.

### Login (Hack Club Auth)

Set `HCA_CLIENT_ID`, `HCA_CLIENT_SECRET` and (optionally) `HCA_REDIRECT_URI` (default `http://localhost:3100/oauth/callback`) in `.env`. Anyone with a Hack Club login can sign in. Admin pages are limited to anyone in `DASH_ADMIN_SLACK_IDS` / `DASH_ADMIN_EMAILS` (comma-separated); everyone else is a _member_ and gets their own payment history, how to pay, funding stats and auto-pay (matched to their Claude user by Slack ID, then email). `DASH_AUTH=off` disables the login for local hacking; without it, a dashboard on live data with no login configured refuses every request. Sessions are in memory and last 12 hours.

### Member auto-pay (own HCB login)

Members connect their own HCB account on the **Auto-pay** page, pick one of their HCB orgs, and the bot transfers their seat price to `hq-claude-clearinghouse` as them each month (memo carries the `PAY-` code, so normal payment detection marks them paid). A declined/errored pull is retried after 24h; the **third failed pull in a month DMs neon and deactivates the seat**. At most one successful pull is made per person per month.

Env: `HCB_CLIENT_ID` (+ `HCB_CLIENT_SECRET`), `AUTOPAY_ENCRYPTION_KEY` (any long random string; encrypts members' HCB tokens and the bot's own HCB token at rest), HCB redirects to `/auth/hcb`: `https://<live host>/auth/hcb` in production (taken from `HCA_REDIRECT_URI`), or `http://localhost:3000/auth/hcb` locally, which the dashboard forwards to itself. Logins and pull history live in the Airtable tables `Autopay Accounts` and `Autopay Attempts`. Without the key/client, the page shows "not set up". `DRY_RUN` logs pulls instead of making them.

**Try auto-pay without HCB:** `DASH_DEMO=1 DASH_AUTH=off DASH_DEMO_AS=linus@hackclub.com bun dashboard/server.ts` signs you in as a demo member with a fake Auto-pay (add `DASH_DEMO_ROLE=admin` for the admin view). "Demo Robotics Club" settles; "Demo Hackathon" has too little balance and records a declined attempt.

## Disabling billing

Set `DISABLE_BILLING=true` to stop scheduled billing runs (reminders, late notices, deactivations) and auto-pay pulls. Payment detection, invites and manual admin actions keep working.

## Monthly donations

Members can choose "Donate monthly". Charges are matched by the `[SUB-<record id>]` tag in the donor name, because HCB only copies the message onto the first charge.
