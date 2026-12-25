import { useState, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import type { CurrentUser } from "./types";
import { navGroupsFor } from "./src/components/layout/Sidebar";
import { AppShell } from "./src/components/layout/AppShell";
import { ToastProvider } from "./src/components/ui/Toast";
import { api } from "./src/lib/api";
import { useResource, useRoute } from "./src/lib/hooks";
import { AutopayPage } from "./src/pages/AutopayPage";
import { FundingStatsPage } from "./src/pages/FundingStatsPage";
import { InvitesPage } from "./src/pages/InvitesPage";
import { MyClaudePage } from "./src/pages/MyClaudePage";
import { OrgsPage } from "./src/pages/OrgsPage";
import { OverviewPage } from "./src/pages/OverviewPage";
import { PreviewPage } from "./src/pages/PreviewPage";
import { PaymentsPage } from "./src/pages/PaymentsPage";
import { StatusPage } from "./src/pages/StatusPage";
import { UsersPage } from "./src/pages/UsersPage";

import { LongTermPage } from "./src/pages/LongTermPage";
import { AutopayPrompt } from "./src/components/AutopayPrompt";
function NotFound() {
  return (
    <p className="muted">
      That page doesn't exist.{" "}
      <a href="#/overview" style={{ textDecoration: "underline" }}>
        Back to the dashboard
      </a>
    </p>
  );
}

/** Loads who is signed in first, so the signed-in app below can pick its loaders by role on mount. */
function App() {
  const me = useResource(api.me);
  if (!me.data)
    return me.error ? (
      <p className="muted" style={{ padding: "2rem" }}>
        Couldn't load your account: {me.error}
      </p>
    ) : null;
  return <SignedInApp me={me.data} />;
}

function SignedInApp({ me }: { me: CurrentUser }) {
  const route = useRoute();
  const [search, setSearch] = useState("");
  // "preview" or "preview/<userId>" shows the regular-user view instead of the admin shell.
  const [routeName, previewUserId] = route.split("/");
  const isAdmin = me.role === "admin";
  // Only admins load the admin overview; members would just get a 403.
  const overview = useResource(() =>
    isAdmin ? api.overview() : Promise.resolve(undefined),
  );
  const stats = overview.data?.stats;
  const badges = {
    users: stats ? stats.seatsTotal - stats.seatsPaid : 0,
    invites: stats?.pendingInvites ?? 0,
  };

  // Keyed by route so each page remounts (and refetches) when you navigate to it.
  const adminPages: Record<string, ReactElement> = {
    overview: <OverviewPage key="overview" />,
    users: <UsersPage key="users" search={search} />,
    payments: <PaymentsPage key="payments" search={search} />,
    invites: <InvitesPage key="invites" search={search} />,
    orgs: <OrgsPage key="orgs" />,
    status: <StatusPage key="status" />,
  };
  const sharedPages: Record<string, ReactElement> = {
    me: <MyClaudePage key="me" />,
    autopay: <AutopayPage key="autopay" />,
    "long-term": <LongTermPage key="long-term" />,
    funding: <FundingStatsPage key="funding" />,
  };
  const pages = isAdmin ? { ...adminPages, ...sharedPages } : sharedPages;

  if (isAdmin && routeName === "preview") {
    return (
      <ToastProvider>
        <PreviewPage
          userId={previewUserId}
          onSelectUser={(id) => {
            window.location.hash = `#/preview/${id}`;
          }}
          onExit={() => {
            window.location.hash = "#/overview";
          }}
        />
      </ToastProvider>
    );
  }

  // Members land on their own page; the default "overview" route is admin-only.
  const memberDefault =
    !isAdmin &&
    !navGroupsFor(me.role).some((group) =>
      group.items.some((item) => item.route === route),
    );

  return (
    <ToastProvider>
      <AppShell
        route={memberDefault ? "me" : route}
        search={search}
        onSearchChange={setSearch}
        badges={badges}
        user={me}
      >
        {memberDefault ? sharedPages.me : (pages[route] ?? <NotFound />)}
      </AppShell>
      <AutopayPrompt route={route} />
    </ToastProvider>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
