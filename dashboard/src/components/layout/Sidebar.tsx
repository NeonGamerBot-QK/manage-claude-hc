import { CreditCard, LayoutDashboard, LogOut, Mail, Settings2, Users, Building2, Sparkles, type LucideIcon } from "lucide-react";
import type { CurrentUser } from "../../../types";
import { api } from "../../lib/api";
import { Button } from "../ui/Button";
import { getInitials } from "../../lib/format";

interface NavItem { route: string; label: string; icon: LucideIcon }
interface NavGroup { label: string; items: NavItem[] }

/** Single source of truth for navigation: the sidebar and the header breadcrumb both read it. */
export const NAV_GROUPS: NavGroup[] = [
    { label: "General", items: [{ route: "overview", label: "Dashboard", icon: LayoutDashboard }] },
    {
        label: "Manage",
        items: [
            { route: "users", label: "Users", icon: Users },
            { route: "payments", label: "Payments", icon: CreditCard },
            { route: "invites", label: "Invites", icon: Mail },
            { route: "orgs", label: "Paying orgs", icon: Building2 },
        ],
    },
    { label: "System", items: [{ route: "status", label: "Bot status", icon: Settings2 }] },
];

/** Left navigation. `badges` maps a route to a count shown on its link. */
export function Sidebar({ route, badges, user }: { route: string; badges: Record<string, number>; user?: CurrentUser }) {
    const displayName = user?.name ?? user?.email ?? "Admin";
    const signOut = async () => { await api.logout(); window.location.href = "/login"; };
    return (
        <aside className="sidebar" onClick={(event) => event.stopPropagation()}>
            <div className="sidebar-header">
                <div className="brand">
                    <div className="brand-mark"><Sparkles size={16} /></div>
                    <div className="brand-text">
                        <div className="brand-name">manage-claude</div>
                        <div className="brand-sub">Hack Club</div>
                    </div>
                </div>
            </div>
            <nav className="sidebar-nav">
                {NAV_GROUPS.map((group) => (
                    <div key={group.label}>
                        <div className="nav-group-label">{group.label}</div>
                        {group.items.map(({ route: itemRoute, label, icon: Icon }) => (
                            <a key={itemRoute} href={`#/${itemRoute}`} className={`nav-link ${route === itemRoute ? "active" : ""}`} title={label}>
                                <Icon size={16} />
                                <span className="nav-text">{label}</span>
                                {badges[itemRoute] ? <span className="nav-badge">{badges[itemRoute]}</span> : null}
                            </a>
                        ))}
                    </div>
                ))}
            </nav>
            <div className="sidebar-footer">
                <div className="user-chip">
                    <div className="avatar">{getInitials(user?.email ?? displayName)}</div>
                    <div className="user-text" style={{ minWidth: 0 }}>
                        <div className="truncate" style={{ fontWeight: 600 }}>{displayName}</div>
                        <div className="brand-sub truncate">{user?.email ?? "full access"}</div>
                    </div>
                    {user?.id !== "local" && <Button variant="ghost" size="icon-sm" aria-label="Sign out" title="Sign out" className="user-text" style={{ marginLeft: "auto" }} onClick={() => void signOut()}><LogOut size={16} /></Button>}
                </div>
            </div>
        </aside>
    );
}
