/**
 * Reading codes out of the free text payers send with a donation or transfer. Kept free of
 * Airtable and HCB calls so anything can use it.
 */

// INV codes count with or without their "PAY-" prefix; LT codes are long-term plans.
const CODE_PATTERN = /(?:PAY-)?(INV\d+)|PAY-([A-Za-z0-9]+)|(LT-[A-Z0-9]+)/g;

/**
 * Lists the distinct payment codes in a message. A payment for one person or plan must name
 * exactly one, otherwise a single payment could be counted once for every code it lists.
 * @param text - Donation message, or a transfer's memo, reason and comments.
 * @returns Each code once, without any "PAY-" prefix.
 */
export function listPaymentCodes(text: string): string[] {
  const codes = [...text.matchAll(CODE_PATTERN)].map(
    (match) => (match[1] ?? match[2] ?? match[3])!,
  );
  return [...new Set(codes)];
}
