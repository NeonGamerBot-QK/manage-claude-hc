/**
 * What happens when a member's HCB org can't afford an auto-pay transfer: the admin gets a DM and
 * the member's "No Payment history" checkbox is ticked.
 */
import { ADMIN_SLACK_ID } from "./config";

const FLAG_FIELD = "No Payment history";

/** True for HCB's "not enough money" refusal, as opposed to any other failure. */
export function isInsufficientFunds(message: string): boolean {
  return /enough money|insufficient (funds|balance)/i.test(message);
}

export interface ShortfallActions {
  flagUser(userId: string): Promise<void>;
  dmAdmin(text: string): Promise<void>;
}

/** The real Airtable and Slack calls, imported lazily so tests never need credentials. */
const liveActions: ShortfallActions = {
  async flagUser(userId) {
    const { updateRecords } = await import("./airtable");
    const table = process.env.AIRTABLE_CLAUDE_USERS_TABLE ?? "Claude Users";
    await updateRecords(table, [
      { id: userId, fields: { [FLAG_FIELD]: true } },
    ]);
  },
  async dmAdmin(text) {
    const { sendSlackDm } = await import("./slack");
    await sendSlackDm(ADMIN_SLACK_ID, text);
  },
};

/**
 * Flags the member and tells the admin. Never throws, so it can't get in the way of the normal
 * failure handling.
 * @param shortfall - Who it was, and HCB's error message.
 */
export async function reportShortfall(
  shortfall: { userId: string; email: string; detail: string },
  actions: ShortfallActions = liveActions,
): Promise<void> {
  let flagged = `Ticked "${FLAG_FIELD}" on their user.`;
  try {
    await actions.flagUser(shortfall.userId);
  } catch (error) {
    console.error(`[autopay] couldn't flag ${shortfall.email}:`, error);
    flagged = `I couldn't tick "${FLAG_FIELD}", so please do that by hand.`;
  }
  try {
    await actions.dmAdmin(
      `💸 Auto-pay couldn't pull from *${shortfall.email}*'s HCB org: ${shortfall.detail}\n${flagged}`,
    );
  } catch (error) {
    console.error(`[autopay] couldn't DM about ${shortfall.email}:`, error);
  }
}
