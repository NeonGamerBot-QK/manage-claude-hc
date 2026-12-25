/** "$1,234.50" */
export function formatUsd(amount: number | undefined): string {
  if (amount === undefined) return "—";
  return amount.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: amount % 1 === 0 ? 0 : 2,
  });
}

/** "Nov 22, 2026" from an ISO string or YYYY-MM-DD; "—" when missing. */
export function formatDate(value: string | undefined): string {
  if (!value) return "—";
  const date = new Date(value.length === 10 ? `${value}T00:00:00` : value);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric",
      });
}

/** "3 days ago" / "in 4 days" relative to now. */
export function formatRelative(value: string | undefined): string {
  if (!value) return "never";
  const days = Math.round(
    (new Date(value).getTime() - Date.now()) / 86_400_000,
  );
  if (days === 0) return "today";
  return days < 0
    ? `${-days} day${days === -1 ? "" : "s"} ago`
    : `in ${days} day${days === 1 ? "" : "s"}`;
}

/** Two-letter avatar initials from an email. */
export function getInitials(email: string): string {
  return email.split("@")[0]!.slice(0, 2).toUpperCase();
}

/** Percentage 0–100, safe against a zero denominator. */
export function toPercent(part: number, total: number): number {
  return total > 0 ? Math.min(100, Math.round((part / total) * 100)) : 0;
}

/** "Nov 2026" from "November 2026" for tight chart labels. */
export function shortMonth(month: string): string {
  const [name, year] = month.split(" ");
  return `${name?.slice(0, 3)} ${year?.slice(2)}`;
}

/**
 * Builds the HCB page URL for a transaction. HCB's path takes the ID without its "txn_" prefix.
 * Other IDs ("don_…" donations) aren't transaction IDs, so those still go through hcbscan.
 * @param txnId - The stored transaction ID, e.g. "txn_abc123".
 * @returns The transaction's URL on hcb.hackclub.com.
 */
export function buildHcbTransactionUrl(txnId: string): string {
  const id = txnId.trim();
  if (!id.startsWith("txn_"))
    return `https://hcbscan.3kh0.net/txn/${encodeURIComponent(id)}`;
  return `https://hcb.hackclub.com/transactions/${encodeURIComponent(id.slice(4))}`;
}
