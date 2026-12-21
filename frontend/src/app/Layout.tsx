import { Suspense, lazy, useState } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router";
import { CircleHelp, Sparkles, X, ClipboardList, Ellipsis, FileText, FileUp, History, Inbox, LogOut, Menu, MessageSquare, MessageSquarePlus, Monitor, Moon, Package, Sun, Users, Wrench, type LucideIcon } from "lucide-react";
import { THEME_LABELS, applyTheme, nextTheme, readTheme, type ThemeChoice } from "../design/theme";
import { useOffline } from "../offline/OfflineContext";
import SyncStatus from "../offline/SyncStatus";
import UpdateBanner from "./UpdateBanner";
import HelpPanel from "./HelpPanel";
import FeedbackDialog from "../feedback/FeedbackDialog";
import { useApiQuery } from "../api/query";
import { helpSeen, markHelpSeen } from "./help";
import { useCompanyLogo } from "./useCompanyLogo";
import { WORKSHOP_ROLES, canManageFeedback, roleLabel, type UserRole } from "../shared/roles";
import { PATHS, activeItem, bottomNavigation, navigationFor, type NavItem, type NavKey } from "./navigation";
import { personName } from "../shared/utils";
import { hasAssistant, opensAsPanel, urgentCount, type Briefing } from "../ai/assistant";

// Loaded when the panel is first opened.
const AssistantView = lazy(() => import("../ai/AssistantView"));

const THEME_ICONS: Record<ThemeChoice, LucideIcon> = { auto: Monitor, light: Sun, dark: Moon };

const ICONS: Record<NavKey, LucideIcon> = {
  jobs: ClipboardList,
  myJobs: Wrench,
  warehouse: Package,
  setup: FileUp,
  chat: MessageSquare,
  documents: FileText,
  users: Users,
  audit: History,
  feedback: Inbox,
};

// Same breakpoint as the narrow-screen rules in app.css. On such screens the
// sidebar starts closed and covers the content while it is open.
const NARROW_SCREEN = "(max-width: 700px)";

function browserStorage(): Storage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

function isNarrowScreen(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia(NARROW_SCREEN).matches;
}

type Props = {
  user: { email: string; role: UserRole };
  onLogout: () => void;
};

// The frame around every page: the menu (a sidebar, and a tab bar at the
// bottom on phones), the top bar with the page name and who is signed in.
function Layout({ user, onLogout }: Props) {
  const [sidebarOpen, setSidebarOpen] = useState(() => !isNarrowScreen());
  const [helpOpen, setHelpOpen] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  // Administrators see in the menu how much feedback waits.
  const waitingFeedback = useApiQuery<{ new: number }>(canManageFeedback(user.role) ? "/feedback/count" : null).data?.new ?? 0;
  // A welcome card until the user has opened the help or put the card away.
  const [welcome, setWelcome] = useState(() => !helpSeen(browserStorage(), user.email));
  const putAwayWelcome = () => {
    markHelpSeen(browserStorage(), user.email);
    setWelcome(false);
  };
  const [theme, setTheme] = useState<ThemeChoice>(readTheme);
  // The assistant beside any page, on a computer; the button shows how many
  // of today's priorities are urgent. On a phone it opens the assistant page.
  const assistant = hasAssistant(user.role);
  const [assistantOpen, setAssistantOpen] = useState(false);
  const urgent = urgentCount(useApiQuery<Briefing>(assistant ? "/assistant/briefing" : null).data);
  // Signing out with changes that wait asks first.
  const [confirmLogout, setConfirmLogout] = useState(false);
  const waiting = useOffline().entries.length;
  // The company's own logo under the app's name, once it has one.
  const company = useCompanyLogo(WORKSHOP_ROLES.includes(user.role));
  const ThemeIcon = THEME_ICONS[theme];
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const navigation = navigationFor(user.role);
  const current = activeItem(navigation, pathname);
  const bottom = bottomNavigation(navigation);
  const currentInMore = bottom.more && !bottom.tabs.some((item) => item.key === current?.key);

  const link = (item: NavItem, className: string, iconSize: number, onClick?: () => void) => {
    const Icon = ICONS[item.key];
    const active = current?.key === item.key;
    return (
      <NavLink
        key={item.key}
        to={item.path}
        className={`${className}${active ? " active" : ""}`}
        aria-current={active ? "page" : undefined}
        onClick={onClick}
      >
        <Icon size={iconSize} aria-hidden="true" />
        <span>{item.label}</span>
        {item.key === "feedback" && waitingFeedback > 0 && (
          <span className="nav-badge" aria-label={`${waitingFeedback} nya`}>
            {waitingFeedback}
          </span>
        )}
      </NavLink>
    );
  };

  return (
    <div className="app">
      <aside className={`sidebar ${sidebarOpen ? "" : "closed"}`}>
        <div className="brand">
          <Wrench size={28} aria-hidden="true" />
          <span>Fältkoll</span>
        </div>
        {company.url && (
          <div className="company-mark">
            <img src={company.url} alt={company.name ?? "Företagets logga"} />
          </div>
        )}
        <nav aria-label="Meny">
          {navigation.map((item) =>
            link(item, "nav-item", 20, () => {
              if (isNarrowScreen()) setSidebarOpen(false);
            }),
          )}
        </nav>
        <div className="sidebar-bottom">
          <button
            type="button"
            className="nav-item"
            onClick={() => {
              if (isNarrowScreen()) setSidebarOpen(false);
              setFeedbackOpen(true);
            }}
          >
            <MessageSquarePlus size={20} aria-hidden="true" />
            <span>Rapportera ett problem</span>
          </button>
          {confirmLogout && (
            <div className="logout-warning" role="alert">
              <p>
                {waiting === 1 ? "1 ändring" : `${waiting} ändringar`} har inte skickats än. De sparas på enheten och skickas
                när du loggar in igen här.
              </p>
              <button type="button" className="button secondary small" onClick={() => setConfirmLogout(false)}>
                Avbryt
              </button>
            </div>
          )}
          <button
            type="button"
            className="nav-item"
            onClick={() => {
              if (waiting > 0 && !confirmLogout) {
                setConfirmLogout(true);
                return;
              }
              setConfirmLogout(false);
              // The next user starts on their own start page.
              navigate("/", { replace: true });
              onLogout();
            }}
          >
            <LogOut size={20} aria-hidden="true" />
            <span>{confirmLogout ? "Logga ut ändå" : "Logga ut"}</span>
          </button>
        </div>
      </aside>

      {sidebarOpen && (
        // Only displayed on narrow screens, where the open sidebar covers
        // the content: a tap outside it closes it.
        <button type="button" className="sidebar-backdrop" aria-label="Stäng menyn" onClick={() => setSidebarOpen(false)} />
      )}

      <main className="main">
        <header className="topbar">
          <button
            type="button"
            className="menu-button"
            onClick={() => setSidebarOpen(!sidebarOpen)}
            aria-label={sidebarOpen ? "Dölj menyn" : "Visa menyn"}
            aria-expanded={sidebarOpen}
          >
            <Menu size={22} aria-hidden="true" />
          </button>
          <span className="topbar-title">{current?.label ?? "Fältkoll"}</span>
          <SyncStatus />
          {assistant && (
            <button
              type="button"
              className={`menu-button assistant-button${assistantOpen ? " active" : ""}`}
              onClick={() => {
                if (opensAsPanel(window.innerWidth)) setAssistantOpen(!assistantOpen);
                else navigate(PATHS.chat);
              }}
              aria-label={`Assistent${urgent ? `, ${urgent} viktiga punkter idag` : ""}`}
              aria-expanded={assistantOpen}
              title="Assistent"
            >
              <Sparkles size={20} aria-hidden="true" />
              {urgent > 0 && <span className="assistant-button-badge">{urgent}</span>}
            </button>
          )}
          <button
            type="button"
            className="menu-button"
            onClick={() => {
              putAwayWelcome();
              setHelpOpen(true);
            }}
            aria-label="Hjälp: så funkar det"
            title="Hjälp"
          >
            <CircleHelp size={20} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="menu-button theme-button"
            onClick={() => {
              const next = nextTheme(theme);
              applyTheme(next);
              setTheme(next);
            }}
            aria-label={`Färgtema: ${THEME_LABELS[theme]}. Byt till ${THEME_LABELS[nextTheme(theme)].toLowerCase()}.`}
            title={`Färgtema: ${THEME_LABELS[theme]}`}
          >
            <ThemeIcon size={20} aria-hidden="true" />
          </button>
          <span className="user-label">
            <span className="user-email" title={user.email}>{personName(user.email)}</span>
            {/* A shared account such as kontor@ is already named after its role. */}
            {personName(user.email) !== roleLabel(user.role) && <span className="user-role-badge">{roleLabel(user.role)}</span>}
          </span>
        </header>

        <UpdateBanner />
        <section className="content">
          {welcome && (
            <div className="welcome-card" role="note">
              <div>
                <strong>Ny här?</strong> Se hur appen funkar i några korta steg.
              </div>
              <div className="welcome-actions">
                <button
                  type="button"
                  className="button primary small"
                  onClick={() => {
                    putAwayWelcome();
                    setHelpOpen(true);
                  }}
                >
                  Visa
                </button>
                <button type="button" className="button ghost small" onClick={putAwayWelcome}>
                  Inte nu
                </button>
              </div>
            </div>
          )}
          <Outlet />
        </section>
      </main>

      {assistantOpen && (
        <aside className="assistant-panel" aria-label="Assistent">
          <div className="assistant-panel-head">
            <strong>Assistent</strong>
            <button type="button" className="menu-button" onClick={() => setAssistantOpen(false)} aria-label="Stäng assistenten">
              <X size={18} aria-hidden="true" />
            </button>
          </div>
          <Suspense fallback={<p className="muted">Hämtar...</p>}>
            <AssistantView role={user.role} />
          </Suspense>
        </aside>
      )}

      {helpOpen && (
        <HelpPanel
          role={user.role}
          onClose={() => setHelpOpen(false)}
          onFeedback={() => {
            setHelpOpen(false);
            setFeedbackOpen(true);
          }}
        />
      )}
      {feedbackOpen && <FeedbackDialog role={user.role} onClose={() => setFeedbackOpen(false)} />}

      {/* Phones: the pages as tabs at the bottom, within thumb's reach. */}
      <nav className="bottom-nav" aria-label="Sidor">
        {bottom.tabs.map((item) => link(item, "bottom-nav-item", 24))}
        {bottom.more && (
          <button
            type="button"
            className={`bottom-nav-item${currentInMore ? " active" : ""}`}
            onClick={() => setSidebarOpen(true)}
            aria-expanded={sidebarOpen}
          >
            <Ellipsis size={24} aria-hidden="true" />
            <span>Mer</span>
          </button>
        )}
      </nav>
    </div>
  );
}

export default Layout;
