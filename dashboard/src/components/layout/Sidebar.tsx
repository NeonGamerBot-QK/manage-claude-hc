import {
  BarChart3,
  CreditCard,
  Landmark,
  LayoutDashboard,
  LogOut,
  Mail,
  Receipt,
  Settings2,
  Users,
  Building2,
  Sparkles,
  type LucideIcon,
} from "lucide-react";
import type { CurrentUser } from "../../../types";
import { api } from "../../lib/api";
import { Button } from "../ui/Button";
import { getInitials } from "../../lib/format";

interface NavItem {
  route: string;
  label: string;
  icon: LucideIcon;
}
interface NavGroup {
  label: string;
  items: NavItem[];
}

const ACCOUNT_GROUP: NavGroup = {
  label: "My account",
  items: [
    { route: "me", label: "My Claude", icon: Receipt },
    { route: "autopay", label: "Auto-pay", icon: Landmark },
    { route: "funding", label: "Funding", icon: BarChart3 },
  ],
};

const ADMIN_NAV_GROUPS: NavGroup[] = [
  {
    label: "General",
    items: [{ route: "overview", label: "Dashboard", icon: LayoutDashboard }],
  },
  {
    label: "Manage",
    items: [
      { route: "users", label: "Users", icon: Users },
      { route: "payments", label: "Payments", icon: CreditCard },
      { route: "invites", label: "Invites", icon: Mail },
      { route: "orgs", label: "Paying orgs", icon: Building2 },
    ],
  },
  ACCOUNT_GROUP,
  {
    label: "System",
    items: [{ route: "status", label: "Bot status", icon: Settings2 }],
  },
];

// Members get exactly what the Slack bot offers everyone (own payments, funding stats, status) plus auto-pay.
const MEMBER_NAV_GROUPS: NavGroup[] = [
  ACCOUNT_GROUP,
  {
    label: "System",
    items: [{ route: "status", label: "Bot status", icon: Settings2 }],
  },
];

/** Single source of truth for navigation: the sidebar, the header breadcrumb and route gating all read it. */
export function navGroupsFor(
  role: CurrentUser["role"] | undefined,
): NavGroup[] {
  return role === "admin" ? ADMIN_NAV_GROUPS : MEMBER_NAV_GROUPS;
}

/** Left navigation. `badges` maps a route to a count shown on its link. */
export function Sidebar({
  route,
  badges,
  user,
}: {
  route: string;
  badges: Record<string, number>;
  user?: CurrentUser;
}) {
  const displayName = user?.name ?? user?.email ?? "Account";
  const signOut = async () => {
    await api.logout();
    window.location.href = "/login";
  };
  return (
    <aside className="sidebar" onClick={(event) => event.stopPropagation()}>
      <div className="sidebar-header">
        <div className="brand">
          <div className="brand-mark">
            <Sparkles size={16} />
          </div>
          <div className="brand-text">
            <div className="brand-name">manage-claude</div>
            <div className="brand-sub">Hack Club</div>
          </div>
        </div>
      </div>
      <nav className="sidebar-nav">
        {navGroupsFor(user?.role).map((group) => (
          <div key={group.label}>
            <div className="nav-group-label">{group.label}</div>
            {group.items.map(({ route: itemRoute, label, icon: Icon }) => (
              <a
                key={itemRoute}
                href={`#/${itemRoute}`}
                className={`nav-link ${route === itemRoute ? "active" : ""}`}
                title={label}
              >
                <Icon size={16} />
                <span className="nav-text">{label}</span>
                {badges[itemRoute] ? (
                  <span className="nav-badge">{badges[itemRoute]}</span>
                ) : null}
              </a>
            ))}
          </div>
        ))}
      </nav>
      <div className="sidebar-footer">
        <div className="user-chip">
          <div className="avatar">
            {getInitials(user?.email ?? displayName)}
          </div>
          <div className="user-text" style={{ minWidth: 0 }}>
            <div className="truncate" style={{ fontWeight: 600 }}>
              {displayName}
            </div>
            <div className="brand-sub truncate">
              {user?.email ??
                (user?.role === "admin" ? "full access" : "member")}
            </div>
          </div>
          {user?.id !== "local" && (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Sign out"
              title="Sign out"
              className="user-text"
              style={{ marginLeft: "auto" }}
              onClick={() => void signOut()}
            >
              <LogOut size={16} />
            </Button>
          )}
        </div>
      </div>
    </aside>
  );
}
