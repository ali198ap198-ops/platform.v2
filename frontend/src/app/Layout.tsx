import { Fragment, Suspense, lazy, useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router";
import { Blocks, CircleHelp, TriangleAlert, Sparkles, X, ClipboardList, Ellipsis, FileText, FileUp, History, Inbox, LogOut, Menu, MessageSquarePlus, MessagesSquare, Monitor, Moon, Package, Settings, Sun, Users, Wrench, type LucideIcon } from "lucide-react";
import { THEME_LABELS, applyTheme, nextTheme, readTheme, subscribeTheme, type ThemeChoice } from "../design/theme";
import { useOffline } from "../offline/OfflineContext";
import SyncStatus from "../offline/SyncStatus";
import BrandMark from "./BrandMark";
import UpdateBanner from "./UpdateBanner";
import HelpPanel from "./HelpPanel";
import { browserStorage } from "../shared/storage";
import FeedbackDialog from "../feedback/FeedbackDialog";
import { useApiClient, useApiQuery } from "../api/query";
import { helpSeen, markHelpSeen } from "./help";
import { TourCard, WelcomeCard } from "./Introduction";
import { tourFor } from "./tour";
import { useCompanyLogo } from "./useCompanyLogo";
import { WORKSHOP_ROLES, canManageFeedback, roleLabel, type UserRole } from "../shared/roles";
import { PATHS, WAREHOUSE_MENU, activeItem, bottomNavigation, navigationFor, warehousePath, warehouseTab, type NavItem, type NavKey } from "./navigation";
import { APP_NAME } from "../shared/appName";
import { personName } from "../shared/utils";
import { maySendMessages, unreadCount, type StaffThread } from "../messages/staffMessages";
import { useMessagePolling } from "../messages/useMessagePolling";
import { ADDONS_PATH, menuPath, type Addon } from "../addons/addons";
import { hasAssistant, opensAsPanel, urgentCount, type Briefing } from "../ai/assistant";

// Loaded when the panel is first opened.
const AssistantView = lazy(() => import("../ai/AssistantView"));

const THEME_ICONS: Record<ThemeChoice, LucideIcon> = { auto: Monitor, light: Sun, dark: Moon };

const ICONS: Record<NavKey, LucideIcon> = {
  jobs: ClipboardList,
  myJobs: Wrench,
  warehouse: Package,
  deviations: TriangleAlert,
  setup: FileUp,
  messages: MessagesSquare,
  chat: Sparkles,
  documents: FileText,
  users: Users,
  audit: History,
  feedback: Inbox,
};

// Same breakpoint as the narrow-screen rules in app.css. On such screens the
// sidebar starts closed and covers the content while it is open.
const NARROW_SCREEN = "(max-width: 700px)";

function isNarrowScreen(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia(NARROW_SCREEN).matches;
}

/** What a page can ask the frame to do (useOutletContext). */
export type FrameActions = { reportProblem: () => void; logout: () => void };

type Props = {
  user: { email: string; role: UserRole; is_new?: boolean };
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
  // Someone new is greeted until they have been shown around or skip it. The
  // server remembers it for all their devices. This device does too, so it
  // holds without a connection; the server is then told the next time.
  const { request } = useApiClient();
  const navigate = useNavigate();
  const [welcome, setWelcome] = useState(() => user.is_new === true && !helpSeen(browserStorage(), user.email));
  const tellServer = useCallback(() => {
    request("/auth/introduced", { method: "POST" }).catch(() => undefined);
  }, [request]);
  useEffect(() => {
    if (user.is_new && helpSeen(browserStorage(), user.email)) tellServer();
  }, [user, tellServer]);
  const tour = tourFor(user.role);
  const [tourStep, setTourStep] = useState<number | null>(null);
  const showStep = (index: number) => {
    const step = tour[index];
    if (!step) return;
    setTourStep(index);
    navigate(step.path);
  };
  const endIntroduction = () => {
    setTourStep(null);
    if (!welcome) return;
    markHelpSeen(browserStorage(), user.email);
    setWelcome(false);
    tellServer();
  };
  const theme = useSyncExternalStore(subscribeTheme, () => readTheme());
  // The assistant beside any page, on a computer; the button shows how many
  // of today's priorities are urgent. On a phone it opens the assistant page.
  const assistant = hasAssistant(user.role);
  const [assistantOpen, setAssistantOpen] = useState(false);
  const urgent = urgentCount(useApiQuery<Briefing>(assistant ? "/assistant/briefing" : null).data);
  // Unread messages from colleagues, fetched again while the app is open.
  const threads = useApiQuery<StaffThread[]>(maySendMessages(user.role) ? "/workshop/staff-messages" : null);
  const unread = unreadCount(threads.data ?? []);
  useMessagePolling(threads.reload);
  // Signing out with changes that wait asks first.
  const [confirmLogout, setConfirmLogout] = useState(false);
  const waiting = useOffline().entries.length;
  // The company's own logo under the app's name, once it has one.
  const company = useCompanyLogo(WORKSHOP_ROLES.includes(user.role));
  const ThemeIcon = THEME_ICONS[theme];
  const { pathname } = useLocation();
  const navigation = navigationFor(user.role);
  const current = activeItem(navigation, pathname);
  // The optional add-ons are in the menu only when the company has one on.
  const addons = useApiQuery<Addon[]>(WORKSHOP_ROLES.includes(user.role) ? "/workshop/addons/switches" : null).data;
  const inAddons = pathname === ADDONS_PATH || pathname.startsWith(`${ADDONS_PATH}/`);
  const inSettings = pathname.startsWith(PATHS.settings);
  const bottom = bottomNavigation(navigation);
  const currentInMore = bottom.more && !bottom.tabs.some((item) => item.key === current?.key);

  function logout() {
    if (waiting > 0 && !confirmLogout) {
      // The warning is in the menu, which may be closed.
      setConfirmLogout(true);
      setSidebarOpen(true);
      return;
    }
    setConfirmLogout(false);
    // The next user starts on their own start page.
    navigate("/", { replace: true });
    onLogout();
  }

  const closeOnPhone = () => {
    if (isNarrowScreen()) setSidebarOpen(false);
  };
  const openTab = current?.key === "warehouse" ? warehouseTab(pathname.split("/")[2]) : null;

  const actions: FrameActions = { reportProblem: () => setFeedbackOpen(true), logout };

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
        {item.key === "messages" && unread > 0 && (
          <span className="nav-badge" aria-label={`${unread} olästa`}>
            {unread}
          </span>
        )}
        {item.key === "feedback" && waitingFeedback > 0 && (
          <span className="nav-badge" aria-label={`${waitingFeedback} nya`}>
            {waitingFeedback}
          </span>
        )}
      </NavLink>
    );
  };

  return (
    <div className={`app${sidebarOpen ? " with-menu" : ""}`}>
      <aside className={`sidebar ${sidebarOpen ? "" : "closed"}`}>
        <div className="brand">
          <BrandMark />
        </div>
        {company.url && (
          <div className="company-mark">
            <img src={company.url} alt={company.name ?? "Företagets logga"} />
          </div>
        )}
        <nav aria-label="Meny">
          {navigation.map((item) => (
            <Fragment key={item.key}>
              {link(item, "nav-item", 20, closeOnPhone)}
              {/* In the warehouse its pages are listed under it, by task. */}
              {item.key === "warehouse" && current?.key === "warehouse" && (
                <div className="nav-sub">
                  {WAREHOUSE_MENU.map((group) => (
                    <div key={group.heading ?? "main"} role="group" aria-label={group.heading ?? "Lager"}>
                      {group.heading && <span className="nav-sub-heading">{group.heading}</span>}
                      {group.items.map(({ tab, label }) => (
                        <NavLink
                          key={tab}
                          to={warehousePath(tab)}
                          end
                          className={`nav-sub-item${openTab === tab ? " active" : ""}`}
                          onClick={closeOnPhone}
                        >
                          {label}
                        </NavLink>
                      ))}
                    </div>
                  ))}
                </div>
              )}
            </Fragment>
          ))}
          {addons?.some((each) => each.enabled) && (
            <NavLink to={menuPath(pathname)} className={`nav-item${inAddons ? " active" : ""}`} aria-current={inAddons ? "page" : undefined} onClick={closeOnPhone}>
              <Blocks size={20} aria-hidden="true" />
              <span>Tillägg</span>
            </NavLink>
          )}
        </nav>
        <div className="sidebar-bottom">
          <NavLink
            to={PATHS.settings}
            className={`nav-item${inSettings ? " active" : ""}`}
            onClick={() => {
              if (isNarrowScreen()) setSidebarOpen(false);
            }}
          >
            <Settings size={20} aria-hidden="true" />
            <span>Inställningar</span>
          </NavLink>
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
            onClick={logout}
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
          <span className="topbar-title">{current?.label ?? (inSettings ? "Inställningar" : inAddons ? "Tillägg" : APP_NAME)}</span>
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
            onClick={() => setHelpOpen(true)}
            aria-label="Hjälp: så funkar det"
            title="Hjälp"
          >
            <CircleHelp size={20} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="menu-button theme-button"
            onClick={() => {
              applyTheme(nextTheme(theme));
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
          {welcome && tourStep === null && (
            <WelcomeCard
              onTour={tour.length > 0 ? () => showStep(0) : null}
              onFilm={() => setHelpOpen(true)}
              onSkip={endIntroduction}
            />
          )}
          <Outlet context={actions} />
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

      {tourStep !== null && <TourCard steps={tour} index={tourStep} onStep={showStep} onEnd={endIntroduction} />}

      {helpOpen && (
        <HelpPanel
          role={user.role}
          onClose={() => setHelpOpen(false)}
          onTour={
            tour.length > 0
              ? () => {
                  setHelpOpen(false);
                  showStep(0);
                }
              : null
          }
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
