import { useState, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { AppShell } from "./src/components/layout/AppShell";
import { ToastProvider } from "./src/components/ui/Toast";
import { api } from "./src/lib/api";
import { useResource, useRoute } from "./src/lib/hooks";
import { InvitesPage } from "./src/pages/InvitesPage";
import { OrgsPage } from "./src/pages/OrgsPage";
import { OverviewPage } from "./src/pages/OverviewPage";
import { PreviewPage } from "./src/pages/PreviewPage";
import { PaymentsPage } from "./src/pages/PaymentsPage";
import { StatusPage } from "./src/pages/StatusPage";
import { UsersPage } from "./src/pages/UsersPage";

function NotFound() {
    return <p className="muted">That page doesn't exist. <a href="#/overview" style={{ textDecoration: "underline" }}>Back to the dashboard</a></p>;
}

function App() {
    const route = useRoute();
    const [search, setSearch] = useState("");
    // "preview" or "preview/<userId>" shows the regular-user view instead of the admin shell.
    const [routeName, previewUserId] = route.split("/");
    const me = useResource(api.me);
    const overview = useResource(api.overview);
    const stats = overview.data?.stats;
    const badges = { users: stats ? stats.seatsTotal - stats.seatsPaid : 0, invites: stats?.pendingInvites ?? 0 };

    // Keyed by route so each page remounts (and refetches) when you navigate to it.
    const pages: Record<string, ReactElement> = {
        overview: <OverviewPage key="overview" />,
        users: <UsersPage key="users" search={search} />,
        payments: <PaymentsPage key="payments" search={search} />,
        invites: <InvitesPage key="invites" search={search} />,
        orgs: <OrgsPage key="orgs" />,
        status: <StatusPage key="status" />,
    };

    if (routeName === "preview") {
        return (
            <ToastProvider>
                <PreviewPage userId={previewUserId} onSelectUser={(id) => { window.location.hash = `#/preview/${id}`; }} onExit={() => { window.location.hash = "#/overview"; }} />
            </ToastProvider>
        );
    }

    return (
        <ToastProvider>
            <AppShell route={route} search={search} onSearchChange={setSearch} badges={badges} user={me.data}>
                {pages[route] ?? <NotFound />}
            </AppShell>
        </ToastProvider>
    );
}

createRoot(document.getElementById("root")!).render(<App />);
