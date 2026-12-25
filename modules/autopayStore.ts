/**
 * Persistence for member auto-pay, in two Airtable tables: each member's own HCB login (tokens
 * encrypted before they leave this process) with the org they pull from, and a log of every pull.
 */
import type { AutopayAttemptOutcome } from "../dashboard/types";

export const AUTOPAY_ACCOUNTS_TABLE = "Autopay Accounts";
export const AUTOPAY_ATTEMPTS_TABLE = "Autopay Attempts";

/** The few record operations the store needs; tests swap in an in-memory version. */
export interface AutopayTables {
  list(
    table: string,
    formula: string,
  ): Promise<{ id: string; fields: Record<string, unknown> }[]>;
  create(
    table: string,
    fields: Record<string, string | boolean | number>,
  ): Promise<string>;
  update(
    table: string,
    id: string,
    fields: Record<string, string | boolean | number>,
  ): Promise<void>;
  remove(table: string, id: string): Promise<void>;
}

/** The real tables. The Airtable client is imported lazily so tests never need credentials. */
export const airtableTables: AutopayTables = {
  async list(table, formula) {
    const { getRecords } = await import("./airtable");
    return getRecords(table, { filterByFormula: formula });
  },
  async create(table, fields) {
    const { createRecords } = await import("./airtable");
    return (await createRecords(table, [fields]))[0]!.id;
  },
  async update(table, id, fields) {
    const { updateRecords } = await import("./airtable");
    await updateRecords(table, [{ id, fields }]);
  },
  async remove(table, id) {
    const { deleteRecords } = await import("./airtable");
    await deleteRecords(table, [id]);
  },
};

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
  /** Airtable record ID. */
  id: string;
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

type Row = { id: string; fields: Record<string, unknown> };

/** Reads an optional text field. */
function readText(row: Row, field: string): string | undefined {
  return (row.fields[field] as string | undefined) || undefined;
}

/** A filterByFormula matching one user's rows, with quotes escaped. */
function matchUser(userId: string): string {
  return `{user_id} = "${userId.replace(/["\\]/g, "\\$&")}"`;
}

function toAttempt(row: Row): AutopayAttempt {
  return {
    id: row.id,
    userId: readText(row, "user_id")!,
    month: readText(row, "month")!,
    at: readText(row, "at")!,
    outcome: readText(row, "outcome") as AutopayAttemptOutcome,
    transferId: readText(row, "transfer_id"),
    outgoingTxId: readText(row, "outgoing_tx_id"),
    detail: readText(row, "detail"),
  };
}

export class AutopayStore {
  constructor(
    private readonly tables: AutopayTables,
    private readonly box: SecretBox,
  ) {}

  private async toAccount(row: Row): Promise<AutopayAccount> {
    return {
      userId: readText(row, "user_id")!,
      hcbUserName: readText(row, "hcb_user_name"),
      accessToken: await this.box.open(readText(row, "access_token")!),
      refreshToken: await this.box.open(readText(row, "refresh_token")!),
      sourceOrgId: readText(row, "source_org_id"),
      sourceOrgName: readText(row, "source_org_name"),
      // Airtable omits unticked checkboxes entirely.
      enabled: Boolean(row.fields["enabled"]),
      needsReconnect: Boolean(row.fields["needs_reconnect"]),
    };
  }

  private async findAccountRow(userId: string): Promise<Row | undefined> {
    return (
      await this.tables.list(AUTOPAY_ACCOUNTS_TABLE, matchUser(userId))
    )[0];
  }

  /** Updates a member's account row, doing nothing if they have none. */
  private async patchAccount(
    userId: string,
    fields: Record<string, string | boolean>,
  ): Promise<void> {
    const row = await this.findAccountRow(userId);
    if (row) await this.tables.update(AUTOPAY_ACCOUNTS_TABLE, row.id, fields);
  }

  async getAccount(userId: string): Promise<AutopayAccount | undefined> {
    const row = await this.findAccountRow(userId);
    return row ? this.toAccount(row) : undefined;
  }

  async listEnabledAccounts(): Promise<AutopayAccount[]> {
    const rows = await this.tables.list(
      AUTOPAY_ACCOUNTS_TABLE,
      'AND({enabled}, {source_org_id} != "")',
    );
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
    const fields: Record<string, string | boolean> = {
      access_token: await this.box.seal(login.accessToken),
      refresh_token: await this.box.seal(login.refreshToken),
      needs_reconnect: false,
    };
    if (login.hcbUserName) fields["hcb_user_name"] = login.hcbUserName;
    const row = await this.findAccountRow(userId);
    if (row) await this.tables.update(AUTOPAY_ACCOUNTS_TABLE, row.id, fields);
    else
      await this.tables.create(AUTOPAY_ACCOUNTS_TABLE, {
        ...fields,
        user_id: userId,
      });
  }

  /** Stores a refreshed token pair (HCB rotates the refresh token on every use). */
  async saveTokens(
    userId: string,
    tokens: { accessToken: string; refreshToken: string },
  ): Promise<void> {
    await this.patchAccount(userId, {
      access_token: await this.box.seal(tokens.accessToken),
      refresh_token: await this.box.seal(tokens.refreshToken),
    });
  }

  async setSource(
    userId: string,
    source: { orgId: string; orgName: string; enabled: boolean },
  ): Promise<void> {
    await this.patchAccount(userId, {
      source_org_id: source.orgId,
      source_org_name: source.orgName,
      enabled: source.enabled,
    });
  }

  async setNeedsReconnect(
    userId: string,
    needsReconnect: boolean,
  ): Promise<void> {
    await this.patchAccount(userId, { needs_reconnect: needsReconnect });
  }

  /** Forgets the member's HCB login entirely. Their attempt history stays for the audit trail. */
  async deleteAccount(userId: string): Promise<void> {
    const row = await this.findAccountRow(userId);
    if (row) await this.tables.remove(AUTOPAY_ACCOUNTS_TABLE, row.id);
  }

  async recordAttempt(
    attempt: Omit<AutopayAttempt, "id" | "at"> & { at?: string },
  ): Promise<string> {
    const fields: Record<string, string> = {
      user_id: attempt.userId,
      month: attempt.month,
      at: attempt.at ?? new Date().toISOString(),
      outcome: attempt.outcome,
    };
    if (attempt.transferId) fields["transfer_id"] = attempt.transferId;
    if (attempt.outgoingTxId) fields["outgoing_tx_id"] = attempt.outgoingTxId;
    if (attempt.detail) fields["detail"] = attempt.detail;
    return this.tables.create(AUTOPAY_ATTEMPTS_TABLE, fields);
  }

  /** Changes an attempt's outcome; detail and transfer IDs are only overwritten when given. */
  async updateAttempt(
    id: string,
    outcome: AutopayAttemptOutcome,
    changes: {
      detail?: string;
      transferId?: string;
      outgoingTxId?: string;
    } = {},
  ): Promise<void> {
    const fields: Record<string, string> = { outcome };
    if (changes.detail) fields["detail"] = changes.detail;
    if (changes.transferId) fields["transfer_id"] = changes.transferId;
    if (changes.outgoingTxId) fields["outgoing_tx_id"] = changes.outgoingTxId;
    await this.tables.update(AUTOPAY_ATTEMPTS_TABLE, id, fields);
  }

  /** Removes an attempt that never became a transfer (dev-mode test pulls only). */
  async deleteAttempt(id: string): Promise<void> {
    await this.tables.remove(AUTOPAY_ATTEMPTS_TABLE, id);
  }

  /** Oldest first. */
  async listAttempts(userId: string, month: string): Promise<AutopayAttempt[]> {
    const all = await this.listAllAttempts(userId);
    return all.filter((attempt) => attempt.month === month);
  }

  /** Newest first, across months. */
  async listRecentAttempts(
    userId: string,
    limit: number,
  ): Promise<AutopayAttempt[]> {
    const all = await this.listAllAttempts(userId);
    return all.reverse().slice(0, limit);
  }

  private async listAllAttempts(userId: string): Promise<AutopayAttempt[]> {
    const rows = await this.tables.list(
      AUTOPAY_ATTEMPTS_TABLE,
      matchUser(userId),
    );
    return rows.map(toAttempt).sort((a, b) => a.at.localeCompare(b.at));
  }
}
