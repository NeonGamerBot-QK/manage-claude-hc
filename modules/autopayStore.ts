/**
 * Local persistence for member auto-pay: each member's own HCB login (tokens encrypted at rest),
 * the HCB org they pull from, and a log of every pull attempt. SQLite (bun:sqlite) keeps this
 * out of the shared Airtable base, so no schema changes are needed there.
 */
import { Database } from "bun:sqlite";
import type { AutopayAttemptOutcome } from "../dashboard/types";

/** A failed pull of either kind counts toward the three-strikes deactivation. */
export const FAILURE_OUTCOMES: AutopayAttemptOutcome[] = ["declined", "error"];

export interface AutopayAccount {
  userId: string;
  hcbUserName?: string;
  accessToken: string;
  refreshToken: string;
  sourceOrgId?: string;
  sourceOrgName?: string;
  enabled: boolean;
  needsReconnect: boolean;
}

export interface AutopayAttempt {
  id: number;
  userId: string;
  month: string;
  at: string;
  outcome: AutopayAttemptOutcome;
  transferId?: string;
  outgoingTxId?: string;
  detail?: string;
}

const IV_BYTES = 12;

/** AES-256-GCM encryption with a key derived from a passphrase, for tokens stored at rest. */
export class SecretBox {
  private keyPromise: Promise<CryptoKey>;

  constructor(passphrase: string) {
    this.keyPromise = crypto.subtle
      .digest("SHA-256", new TextEncoder().encode(passphrase))
      .then((digest) =>
        crypto.subtle.importKey("raw", digest, "AES-GCM", false, [
          "encrypt",
          "decrypt",
        ]),
      );
  }

  /** @returns base64(iv + ciphertext). A fresh random IV is used every call. */
  async seal(plaintext: string): Promise<string> {
    const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
    const ciphertext = new Uint8Array(
      await crypto.subtle.encrypt(
        { name: "AES-GCM", iv },
        await this.keyPromise,
        new TextEncoder().encode(plaintext),
      ),
    );
    return Buffer.concat([iv, ciphertext]).toString("base64");
  }

  /** @throws if the value was tampered with or sealed under a different key. */
  async open(sealed: string): Promise<string> {
    const bytes = Buffer.from(sealed, "base64");
    const plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: bytes.subarray(0, IV_BYTES) },
      await this.keyPromise,
      bytes.subarray(IV_BYTES),
    );
    return new TextDecoder().decode(plaintext);
  }
}

interface AccountRow {
  user_id: string;
  hcb_user_name: string | null;
  access_token: string;
  refresh_token: string;
  source_org_id: string | null;
  source_org_name: string | null;
  enabled: number;
  needs_reconnect: number;
}

interface AttemptRow {
  id: number;
  user_id: string;
  month: string;
  at: string;
  outcome: AutopayAttemptOutcome;
  transfer_id: string | null;
  outgoing_tx_id: string | null;
  detail: string | null;
}

function toAttempt(row: AttemptRow): AutopayAttempt {
  return {
    id: row.id,
    userId: row.user_id,
    month: row.month,
    at: row.at,
    outcome: row.outcome,
    transferId: row.transfer_id ?? undefined,
    outgoingTxId: row.outgoing_tx_id ?? undefined,
    detail: row.detail ?? undefined,
  };
}

export class AutopayStore {
  private readonly db: Database;

  /** @param path - SQLite file, or ":memory:" for tests. */
  constructor(
    path: string,
    private readonly box: SecretBox,
  ) {
    this.db = new Database(path, { create: true });
    this.db.run("PRAGMA journal_mode = WAL");
    this.db.run(`CREATE TABLE IF NOT EXISTS autopay_accounts (
            user_id TEXT PRIMARY KEY,
            hcb_user_name TEXT,
            access_token TEXT NOT NULL,
            refresh_token TEXT NOT NULL,
            source_org_id TEXT,
            source_org_name TEXT,
            enabled INTEGER NOT NULL DEFAULT 0,
            needs_reconnect INTEGER NOT NULL DEFAULT 0,
            updated_at TEXT NOT NULL
        )`);
    this.db.run(`CREATE TABLE IF NOT EXISTS autopay_attempts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id TEXT NOT NULL,
            month TEXT NOT NULL,
            at TEXT NOT NULL,
            outcome TEXT NOT NULL,
            transfer_id TEXT,
            outgoing_tx_id TEXT,
            detail TEXT
        )`);
    this.db.run(
      "CREATE INDEX IF NOT EXISTS autopay_attempts_user_month ON autopay_attempts (user_id, month)",
    );
  }

  private async toAccount(row: AccountRow): Promise<AutopayAccount> {
    return {
      userId: row.user_id,
      hcbUserName: row.hcb_user_name ?? undefined,
      accessToken: await this.box.open(row.access_token),
      refreshToken: await this.box.open(row.refresh_token),
      sourceOrgId: row.source_org_id ?? undefined,
      sourceOrgName: row.source_org_name ?? undefined,
      enabled: Boolean(row.enabled),
      needsReconnect: Boolean(row.needs_reconnect),
    };
  }

  async getAccount(userId: string): Promise<AutopayAccount | undefined> {
    const row = this.db
      .query<
        AccountRow,
        [string]
      >("SELECT * FROM autopay_accounts WHERE user_id = ?")
      .get(userId);
    return row ? this.toAccount(row) : undefined;
  }

  async listEnabledAccounts(): Promise<AutopayAccount[]> {
    const rows = this.db
      .query<
        AccountRow,
        []
      >("SELECT * FROM autopay_accounts WHERE enabled = 1 AND source_org_id IS NOT NULL")
      .all();
    return Promise.all(rows.map((row) => this.toAccount(row)));
  }

  /**
   * Saves a fresh HCB login for a member. Reconnecting keeps their org choice and enabled flag
   * but clears the "needs reconnect" marker; a first connect starts disabled until they pick an org.
   */
  async saveLogin(
    userId: string,
    login: { accessToken: string; refreshToken: string; hcbUserName?: string },
  ): Promise<void> {
    const access = await this.box.seal(login.accessToken);
    const refresh = await this.box.seal(login.refreshToken);
    this.db
      .query(
        `INSERT INTO autopay_accounts (user_id, hcb_user_name, access_token, refresh_token, updated_at)
            VALUES (?1, ?2, ?3, ?4, ?5)
            ON CONFLICT(user_id) DO UPDATE SET hcb_user_name = COALESCE(?2, hcb_user_name), access_token = ?3, refresh_token = ?4, needs_reconnect = 0, updated_at = ?5`,
      )
      .run(
        userId,
        login.hcbUserName ?? null,
        access,
        refresh,
        new Date().toISOString(),
      );
  }

  /** Stores a refreshed token pair (HCB rotates the refresh token on every use). */
  async saveTokens(
    userId: string,
    tokens: { accessToken: string; refreshToken: string },
  ): Promise<void> {
    this.db
      .query(
        "UPDATE autopay_accounts SET access_token = ?, refresh_token = ?, updated_at = ? WHERE user_id = ?",
      )
      .run(
        await this.box.seal(tokens.accessToken),
        await this.box.seal(tokens.refreshToken),
        new Date().toISOString(),
        userId,
      );
  }

  setSource(
    userId: string,
    source: { orgId: string; orgName: string; enabled: boolean },
  ): void {
    this.db
      .query(
        "UPDATE autopay_accounts SET source_org_id = ?, source_org_name = ?, enabled = ?, updated_at = ? WHERE user_id = ?",
      )
      .run(
        source.orgId,
        source.orgName,
        source.enabled ? 1 : 0,
        new Date().toISOString(),
        userId,
      );
  }

  setNeedsReconnect(userId: string, needsReconnect: boolean): void {
    this.db
      .query(
        "UPDATE autopay_accounts SET needs_reconnect = ? WHERE user_id = ?",
      )
      .run(needsReconnect ? 1 : 0, userId);
  }

  /** Forgets the member's HCB login entirely. Their attempt history stays for the audit trail. */
  deleteAccount(userId: string): void {
    this.db.query("DELETE FROM autopay_accounts WHERE user_id = ?").run(userId);
  }

  recordAttempt(
    attempt: Omit<AutopayAttempt, "id" | "at"> & { at?: string },
  ): number {
    const result = this.db
      .query(
        `INSERT INTO autopay_attempts (user_id, month, at, outcome, transfer_id, outgoing_tx_id, detail)
            VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        attempt.userId,
        attempt.month,
        attempt.at ?? new Date().toISOString(),
        attempt.outcome,
        attempt.transferId ?? null,
        attempt.outgoingTxId ?? null,
        attempt.detail ?? null,
      );
    return Number(result.lastInsertRowid);
  }

  updateAttempt(
    id: number,
    outcome: AutopayAttemptOutcome,
    detail?: string,
  ): void {
    this.db
      .query(
        "UPDATE autopay_attempts SET outcome = ?, detail = COALESCE(?, detail) WHERE id = ?",
      )
      .run(outcome, detail ?? null, id);
  }

  /** Oldest first. */
  listAttempts(userId: string, month: string): AutopayAttempt[] {
    return this.db
      .query<
        AttemptRow,
        [string, string]
      >("SELECT * FROM autopay_attempts WHERE user_id = ? AND month = ? ORDER BY id ASC")
      .all(userId, month)
      .map(toAttempt);
  }

  /** Newest first, across months. */
  listRecentAttempts(userId: string, limit: number): AutopayAttempt[] {
    return this.db
      .query<
        AttemptRow,
        [string, number]
      >("SELECT * FROM autopay_attempts WHERE user_id = ? ORDER BY id DESC LIMIT ?")
      .all(userId, limit)
      .map(toAttempt);
  }
}
