import type {
  AutopayConfigInput,
  DevPreview,
  LongTermStatus,
  AutopayStatus,
  BotStatus,
  CurrentUser,
  HcbOrgOption,
  InviteRow,
  NewInviteInput,
  OrgRow,
  Overview,
  PaymentPatch,
  PaymentRow,
  OverviewStats,
  PersonView,
  SelfView,
  SlackUserMatch,
  UserPatch,
  UserRow,
} from "../../types";

/** Sends a JSON request and returns the parsed body, throwing the server's error message on failure. */
async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: init?.body ? { "Content-Type": "application/json" } : undefined,
  });
  // Session expired or never started: hand off to the Hack Club Auth login flow.
  if (response.status === 401) {
    window.location.href = "/login";
    throw new Error("Redirecting to sign-in…");
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => undefined)) as
      | { error?: string }
      | undefined;
    throw new Error(body?.error ?? `Request failed (${response.status})`);
  }
  return response.status === 204
    ? (undefined as T)
    : ((await response.json()) as T);
}

const send = (method: string, body?: unknown): RequestInit => ({
  method,
  body: body === undefined ? undefined : JSON.stringify(body),
});

export const api = {
  me: () => request<CurrentUser>("/api/me"),
  logout: () => fetch("/logout", { method: "POST" }),
  self: () => request<SelfView>("/api/self"),
  stats: () => request<OverviewStats>("/api/stats"),
  autopay: () => request<AutopayStatus>("/api/autopay"),
  longTerm: () => request<LongTermStatus>("/api/long-term"),
  startLongTerm: (input: { months: number; confirmation: string }) =>
    request<LongTermStatus>("/api/long-term", send("POST", input)),
  cancelLongTerm: () =>
    request<{ ok: boolean }>("/api/long-term", send("DELETE")),
  devMode: () => request<{ enabled: boolean }>("/api/dev"),
  devPreview: () => request<DevPreview>("/api/dev/preview"),
  devPull: () =>
    request<{ transferId: string; status: string }>(
      "/api/dev/pull",
      send("POST"),
    ),
  autopayOrgs: () => request<HcbOrgOption[]>("/api/autopay/orgs"),
  saveAutopay: (input: AutopayConfigInput) =>
    request<AutopayStatus>("/api/autopay", send("PUT", input)),
  disconnectAutopay: () => request<void>("/api/autopay", send("DELETE")),
  overview: () => request<Overview>("/api/overview"),
  status: () => request<BotStatus>("/api/status"),
  orgs: () => request<OrgRow[]>("/api/orgs"),
  personView: (userId: string) => request<PersonView>(`/api/preview/${userId}`),
  users: () => request<UserRow[]>("/api/users"),
  updateUser: (id: string, patch: UserPatch) =>
    request<UserRow>(`/api/users/${id}`, send("PATCH", patch)),
  deleteUser: (id: string) => request<void>(`/api/users/${id}`, send("DELETE")),
  searchSlackUsers: (query: string) =>
    request<SlackUserMatch[]>(
      `/api/slack/users?q=${encodeURIComponent(query)}`,
    ),
  payments: () => request<PaymentRow[]>("/api/payments"),
  updatePayment: (id: string, patch: PaymentPatch) =>
    request<PaymentRow>(`/api/payments/${id}`, send("PATCH", patch)),
  invites: () => request<InviteRow[]>("/api/invites"),
  createInvite: (input: NewInviteInput) =>
    request<{ paymentCode: string; amountUsd: number }>(
      "/api/invites",
      send("POST", input),
    ),
  cancelInvite: (id: string) =>
    request<void>(`/api/invites/${id}`, send("DELETE")),
};
