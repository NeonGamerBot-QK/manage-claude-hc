/** Decides who gets the "set up auto-pay" popup: flagged members without a working auto-pay. */
import type { AutopayStatus } from "../types";

/**
 * @param flagged - Their "No Payment history" checkbox is ticked.
 * @param status - Their auto-pay status.
 * @returns True when they should be asked to set auto-pay up (or fix it).
 */
export function needsAutopaySetup(
  flagged: boolean,
  status: Pick<
    AutopayStatus,
    "available" | "connected" | "enabled" | "needsReconnect"
  >,
): boolean {
  if (!flagged || !status.available) return false;
  return !status.connected || !status.enabled || status.needsReconnect;
}
