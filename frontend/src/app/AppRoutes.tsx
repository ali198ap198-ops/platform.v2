import { Suspense, lazy, type ReactNode } from "react";
import { Link, Navigate, Route, Routes, useLocation, useNavigate, useParams } from "react-router";
import { useApiClient } from "../api/query";
import { WORKSHOP_ROLES, canManageDocuments, canManageFeedback, canManageUsers, canViewAuditLog, canUseAiAssistant, hasOwnJobs, worksInTheField } from "../shared/roles";
import type { AppUser } from "../shared/types";
import Layout from "./Layout";
import { PATHS, maySetUp, mayOpenOfficeView, myJobPath, startPath, warehousePath, warehouseTab, type OfficeView } from "./navigation";

// Each area is loaded when it is first opened, so a phone downloads only
// what its user's pages need.
const AuditLogPage = lazy(() => import("../admin/AuditLogPage"));
const FeedbackPage = lazy(() => import("../admin/FeedbackPage"));
const UsersPage = lazy(() => import("../admin/UsersPage"));
const ChatPage = lazy(() => import("../ai/ChatPage"));
const KnowledgePage = lazy(() => import("../ai/KnowledgePage"));
const MyJobsPage = lazy(() => import("../field/MyJobsPage"));
const OfficePage = lazy(() => import("../office/OfficePage"));
const WarehousePage = lazy(() => import("../warehouse/WarehousePage"));
const SetupImportPage = lazy(() => import("../setup/SetupImportPage"));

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
  return <SetupImportPage apiRequest={request} role={user.role} />;
}

function WarehouseRoute({ user }: { user: AppUser }) {
  const { request } = useApiClient();
  const navigate = useNavigate();
  const tab = warehouseTab(useParams().tab);
  // A link with ?artikel= or ?inventering= opens its card, also when the
  // warehouse is already open.
  const { search } = useLocation();
  if (!tab) return <NotFound user={user} />;
  return <WarehousePage key={search} apiRequest={request} currentUser={user} tab={tab} onTab={(next) => navigate(warehousePath(next))} />;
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
        <Route index element={<Navigate to={startPath(user.role)} replace />} />

        <Route path="jobb/:jobId?" element={only(ownJobs, <MyJobsRoute user={user} />)} />

        <Route path="arbetsordrar" element={only(office, <OfficeRoute user={user} view="orders" />)} />
        <Route path="arbetsordrar/ny" element={only(office, <OfficeRoute user={user} view="new" />)} />
        <Route path="arbetsordrar/:jobId" element={only(office, <OfficeRoute user={user} view="orders" />)} />
        <Route path="schema" element={only(office, <OfficeRoute user={user} view="schedule" />)} />
        <Route path="kunder/:customerId?" element={only(office, <OfficeRoute user={user} view="registry" />)} />
        <Route path="maskiner" element={only(office, <OfficeRoute user={user} view="machines" />)} />
        <Route path="foretaget" element={only(office, <OfficeRoute user={user} view="company" />)} />
        <Route path="priser" element={only(office, <Navigate to={PATHS.company} replace />)} />
        <Route path="pyramid/:section?" element={only(office, <OfficeRoute user={user} view="pyramid" />)} />

        <Route path="lager/:tab?" element={only(workshop, <WarehouseRoute user={user} />)} />
        <Route path="lagg-upp" element={only(maySetUp(user.role), <SetupRoute user={user} />)} />

        <Route path="ai/:conversationId?" element={only(canUseAiAssistant(user.role), <ChatPage role={user.role} />)} />
        <Route path="dokumentation" element={only(canManageDocuments(user.role), <KnowledgePage />)} />
        <Route path="anvandare" element={only(canManageUsers(user.role), <UsersPage currentUser={user} />)} />
        <Route path="andringslogg" element={only(canViewAuditLog(user.role), <AuditLogPage />)} />
        <Route path="feedback" element={only(canManageFeedback(user.role), <FeedbackPage role={user.role} />)} />

        <Route path="*" element={<NotFound user={user} />} />
      </Route>
    </Routes>
  );
}

export default AppRoutes;
