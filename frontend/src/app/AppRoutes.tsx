import { Suspense, lazy, type ReactNode } from "react";
import { Link, Navigate, Route, Routes, useNavigate, useParams } from "react-router";
import { useApiClient } from "../api/query";
import { browserStorage } from "../shared/storage";
import { WORKSHOP_ROLES, can, canManageDocuments, canManageFeedback, canManageUsers, canViewAuditLog, canUseAiAssistant, hasOwnJobs, worksInTheField } from "../shared/roles";
import type { AppUser } from "../shared/types";
import { maySendMessages } from "../messages/staffMessages";
import Layout from "./Layout";
import { OLD_SETTINGS, PATHS, chosenStart, maySetUp, mayOpenOfficeView, myJobPath, settingsGroups, settingsPath, setupSection, startPath, warehousePath, warehouseTab, type OfficeView } from "./navigation";

// Each area is loaded when it is first opened, so a phone downloads only
// what its user's pages need.
const AuditLogPage = lazy(() => import("../admin/AuditLogPage"));
const FeedbackPage = lazy(() => import("../admin/FeedbackPage"));
const UsersPage = lazy(() => import("../admin/UsersPage"));
const ChatPage = lazy(() => import("../ai/ChatPage"));
const KnowledgePage = lazy(() => import("../ai/KnowledgePage"));
const MyJobsPage = lazy(() => import("../field/MyJobsPage"));
const PhoneCallPage = lazy(() => import("../field/PhoneCallPage"));
const MessagesPage = lazy(() => import("../messages/MessagesPage"));
const MyTimePage = lazy(() => import("../field/MyTimePage"));
const OfficePage = lazy(() => import("../office/OfficePage"));
const WarehousePage = lazy(() => import("../warehouse/WarehousePage"));
const SettingsPage = lazy(() => import("../settings/SettingsPage"));
const SettingsFrame = lazy(() => import("../settings/SettingsFrame"));
const CompanyPage = lazy(() => import("../office/CompanyPage"));
const PricesPage = lazy(() => import("../office/PricesPage"));
const DeviationsPage = lazy(() => import("../deviations/DeviationsPage"));
const TemplatesPage = lazy(() => import("../office/TemplatesPage"));
const ImportCentre = lazy(() => import("../setup/ImportCentre"));
const AddonsPage = lazy(() => import("../addons/AddonsPage"));

type Props = { user: AppUser; onLogout: () => void };

function NotFound({ user }: { user: AppUser }) {
  return (
    <div className="page">
      <h1>Sidan finns inte</h1>
      <p>Adressen finns inte, eller så har din roll inte tillgång till den.</p>
      <p>
        <Link className="button primary" to={startPath(user.role)}>
          Till startsidan
        </Link>
      </p>
    </div>
  );
}

function MyJobsRoute({ user }: { user: AppUser }) {
  const { request } = useApiClient();
  const navigate = useNavigate();
  const { jobId } = useParams();
  return (
    <MyJobsPage
      apiRequest={request}
      currentUser={user}
      openJobId={jobId ?? null}
      onOpenJob={(id) => navigate(id ? myJobPath(id) : PATHS.myJobs)}
    />
  );
}

function OfficeRoute({ user, view }: { user: AppUser; view: OfficeView }) {
  const { request } = useApiClient();
  if (!mayOpenOfficeView(user.role, view)) return <NotFound user={user} />;
  return <OfficePage apiRequest={request} currentUser={user} view={view} />;
}

function SetupRoute({ user }: { user: AppUser }) {
  const { request } = useApiClient();
  const { section: slug } = useParams();
  const section = setupSection(user.role, slug);
  if (!section) return <NotFound user={user} />;
  return <ImportCentre apiRequest={request} role={user.role} section={section} />;
}

function SettingsRoute({ user }: { user: AppUser }) {
  const { request } = useApiClient();
  const { section } = useParams();
  const groups = settingsGroups(user.role);
  const old = section ? OLD_SETTINGS[section] : undefined;
  if (old) return <Navigate to={settingsPath(old)} replace />;
  if (!section) return <SettingsPage currentUser={user} groups={groups} />;
  if (section === "foretaget" && groups.includes("company"))
    return (
      <SettingsFrame groups={groups} open="company" title="Företaget">
        <CompanyPage apiRequest={request} />
      </SettingsFrame>
    );
  if (section === "priser" && groups.includes("billing"))
    return (
      <SettingsFrame groups={groups} open="billing" title="Priser och kampanjer">
        <PricesPage apiRequest={request} currentUser={user} />
      </SettingsFrame>
    );
  if (section === "servicemallar" && groups.includes("billing"))
    return (
      <SettingsFrame groups={groups} open="billing" title="Servicemallar">
        <TemplatesPage />
      </SettingsFrame>
    );
  return <NotFound user={user} />;
}

function WarehouseRoute({ user }: { user: AppUser }) {
  const { request } = useApiClient();
  const navigate = useNavigate();
  const tab = warehouseTab(useParams().tab);
  if (!tab) return <NotFound user={user} />;
  return <WarehousePage apiRequest={request} currentUser={user} tab={tab} onTab={(next) => navigate(warehousePath(next))} />;
}

// Every address of the app, each behind the permission its page needs.
// The backend still checks every request.
function AppRoutes({ user, onLogout }: Props) {
  const workshop = WORKSHOP_ROLES.includes(user.role);
  const field = workshop && worksInTheField(user.role);
  const office = workshop && !field;
  const ownJobs = workshop && hasOwnJobs(user.role);
  const only = (allowed: boolean, page: ReactNode) =>
    allowed ? <Suspense fallback={<p className="muted">Hämtar...</p>}>{page}</Suspense> : <NotFound user={user} />;

  return (
    <Routes>
      <Route element={<Layout user={user} onLogout={onLogout} />}>
        <Route index element={<Navigate to={chosenStart(user.role, browserStorage())} replace />} />

        <Route path="jobb/:jobId?" element={only(ownJobs, <MyJobsRoute user={user} />)} />

        <Route path="samtal" element={only(ownJobs, <PhoneCallPage />)} />

        <Route path="mina-tider" element={only(workshop && (ownJobs || can(user.role, "manage_work_orders")), <MyTimePage currentUser={user} />)} />

        <Route path="arbetsordrar" element={only(office, <OfficeRoute user={user} view="orders" />)} />
        <Route path="arbetsordrar/ny" element={only(office, <OfficeRoute user={user} view="new" />)} />
        <Route path="arbetsordrar/:jobId" element={only(office, <OfficeRoute user={user} view="orders" />)} />
        <Route path="schema" element={only(office, <OfficeRoute user={user} view="schedule" />)} />
        <Route path="tidrapport" element={only(office, <OfficeRoute user={user} view="time" />)} />
        <Route path="kunder/:customerId?" element={only(office, <OfficeRoute user={user} view="registry" />)} />
        <Route path="maskiner" element={only(office, <OfficeRoute user={user} view="machines" />)} />
        {/* The company and the prices are in Inställningar; the old addresses
            still work. */}
        <Route path="foretaget" element={only(office, <Navigate to={PATHS.company} replace />)} />
        <Route path="priser" element={only(office, <Navigate to={PATHS.prices} replace />)} />
        <Route path="pyramid/:section?" element={only(office, <OfficeRoute user={user} view="pyramid" />)} />

        <Route path="lager/:tab?" element={only(workshop, <WarehouseRoute user={user} />)} />
        <Route path="avvikelser/:deviationId?" element={only(workshop && can(user.role, "view_prices"), <DeviationsPage role={user.role} />)} />
        <Route path="lagg-upp/:section?" element={only(maySetUp(user.role), <SetupRoute user={user} />)} />

        <Route path="tillagg/*" element={only(workshop, <AddonsPage user={user} />)} />

        <Route path="meddelanden/:thread?" element={only(maySendMessages(user.role), <MessagesPage />)} />
        <Route path="ai/:conversationId?" element={only(canUseAiAssistant(user.role), <ChatPage role={user.role} />)} />
        <Route path="dokumentation" element={only(canManageDocuments(user.role), <KnowledgePage />)} />
        <Route path="anvandare" element={only(canManageUsers(user.role), <UsersPage currentUser={user} />)} />
        <Route path="andringslogg" element={only(canViewAuditLog(user.role), <AuditLogPage />)} />
        <Route path="feedback" element={only(canManageFeedback(user.role), <FeedbackPage role={user.role} />)} />

        <Route path="installningar/:section?" element={only(true, <SettingsRoute user={user} />)} />

        <Route path="*" element={<NotFound user={user} />} />
      </Route>
    </Routes>
  );
}

export default AppRoutes;
