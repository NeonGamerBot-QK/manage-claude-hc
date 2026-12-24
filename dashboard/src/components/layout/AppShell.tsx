import { useState, type ReactNode } from "react";
import { Eye, Menu, Moon, PanelLeft, Search, Sun } from "lucide-react";
import type { CurrentUser } from "../../../types";
import { usePersistedFlag } from "../../lib/hooks";
import { Button } from "../ui/Button";
import { Sidebar, navGroupsFor } from "./Sidebar";

interface AppShellProps {
  route: string;
  search: string;
  onSearchChange: (value: string) => void;
  badges: Record<string, number>;
  user?: CurrentUser;
  children: ReactNode;
}

/** Sidebar + sticky header + page slot. Sidebar collapse and theme persist across reloads. */
export function AppShell({
  route,
  search,
  onSearchChange,
  badges,
  user,
  children,
}: AppShellProps) {
  const [collapsed, setCollapsed] = usePersistedFlag("sidebar-collapsed");
  const [dark, setDark] = usePersistedFlag("theme-dark");
  const [mobileOpen, setMobileOpen] = useState(false);

  const toggleTheme = () => {
    document.documentElement.classList.toggle("dark", !dark);
    // index.html reads "theme" before first paint, so keep it in sync with the persisted flag.
    try {
      localStorage.setItem("theme", dark ? "light" : "dark");
    } catch {
      /* storage unavailable */
    }
    setDark(!dark);
  };

  const isAdmin = user?.role === "admin";
  const currentItem = navGroupsFor(user?.role)
    .flatMap((group) => group.items)
    .find((item) => item.route === route);

  return (
    <div
      className={`shell ${collapsed ? "collapsed" : ""} ${mobileOpen ? "mobile-open" : ""}`}
      onClick={() => mobileOpen && setMobileOpen(false)}
    >
      <Sidebar route={route} badges={badges} user={user} />
      <div className="main">
        <header className="header">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Toggle sidebar"
            onClick={(event) => {
              event.stopPropagation();
              if (window.innerWidth <= 768) setMobileOpen(!mobileOpen);
              else setCollapsed(!collapsed);
            }}
          >
            {window.innerWidth <= 768 ? (
              <Menu size={16} />
            ) : (
              <PanelLeft size={16} />
            )}
          </Button>
          <nav className="crumbs" aria-label="Breadcrumb">
            <span>{isAdmin ? "Claude Admin" : "Claude"}</span>
            <span>/</span>
            <strong>{currentItem?.label ?? "Not found"}</strong>
          </nav>
          <div className="header-spacer" />
          {isAdmin && (
            <div className="search">
              <Search size={14} />
              <input
                className="input"
                placeholder="Search users, codes, txns…"
                value={search}
                onChange={(event) => onSearchChange(event.target.value)}
                aria-label="Search"
              />
            </div>
          )}
          {isAdmin && (
            <a
              className="btn btn-outline btn-sm"
              href="#/preview"
              title="See the dashboard as a regular user sees it"
            >
              <Eye size={14} /> View as user
            </a>
          )}
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Toggle theme"
            onClick={toggleTheme}
          >
            {dark ? <Sun size={16} /> : <Moon size={16} />}
          </Button>
        </header>
        <main className="content">{children}</main>
      </div>
    </div>
  );
}
