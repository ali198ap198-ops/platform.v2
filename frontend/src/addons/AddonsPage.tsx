import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useApiQuery } from "../api/query";
import { jobPath } from "../app/navigation";
import { STATUS_LABELS } from "../shared/jobLogic";
import type { Job } from "../shared/jobTypes";
import { can, worksInTheField, type UserRole } from "../shared/roles";
import { SwitchRow } from "../settings/rows";
import type { AppUser } from "../shared/types";
import { ADDONS_PATH, ORDER_SECTIONS, PAGES, addonPath, mayTurnOn, orderAddonPath, visible, type Addon } from "./addons";
import { BasisList, BasisOrder, MaterialCheck, QuestionList } from "./BasisView";
import { PlanningBoard } from "./BoardView";
import { Differences, NumberSearch } from "./ArticlesView";
import { OrderWithdrawals, RegisterMaterial, Shipments } from "./FieldView";
import { UnknownParts } from "./IdentifyView";
import { KitList, OrderKits } from "./KitsView";
import { ClaimList, MachineTimeline, OrderPayers } from "./MachineView";
import { OrderQuotes } from "./QuotesView";
import { useAction, useAddon } from "./requests";
import { Card, Empty, Page } from "./ui";
import "../shared/jobs.css";
import "../settings/settings.css";
import "./addons.css";

function Missing() {
  return (
    <Page title="Sidan finns inte">
      <p>Tillägget är avstängt, eller så har din roll inte tillgång till sidan.</p>
      <p><Link className="button primary" to={ADDONS_PATH}>Till Tillägg</Link></p>
    </Page>
  );
}

/** Tillägg: what is on, the orders to open it for, and the switches. */
function Start({ user, addons }: { user: AppUser; addons: Addon[] }) {
  const action = useAction();
  const pages = visible(PAGES, user.role, addons);
  const sections = visible(ORDER_SECTIONS, user.role, addons);
  const jobs = useApiQuery<Job[]>(sections.length ? "/workshop/work-orders" : null).data ?? [];
  const mine = (job: Job) => !worksInTheField(user.role) || job.assigned_to === user.id;
  const active = jobs.filter((job) => ["in_progress", "paused", "open"].includes(job.status) && mine(job));
  const order = { in_progress: 0, paused: 1, open: 2 } as Record<string, number>;
  active.sort((a, b) => (order[a.status] ?? 3) - (order[b.status] ?? 3) || a.order_number.localeCompare(b.order_number));
  return (
    <Page title="Tillägg" lead="Frivilliga funktioner bredvid det vanliga arbetet. Allt annat i Havra fungerar som förut.">
      {pages.length > 0 && (
        <ul className="job-list">
          {pages.map((page) => (
            <li key={page.slug}>
              <Link className="job-list-item" to={addonPath(page.slug)}>
                <span className="job-list-main"><strong>{page.label}</strong><span className="addon-muted">{page.hint}</span></span>
                <ChevronRight size={18} aria-hidden="true" />
              </Link>
            </li>
          ))}
        </ul>
      )}
      {sections.length > 0 && (
        <Card title="För en order" lead={sections.map((each) => each.label).join(", ")}>
          {active.length === 0 ? <Empty>Inga öppna ordrar.</Empty> : (
            <ul className="addon-rows">{active.slice(0, 15).map((job) => <li key={job.id}><Link to={orderAddonPath(job.id)}><strong>Order {job.order_number}</strong></Link> {job.description} <span className="addon-muted">{STATUS_LABELS[job.status]}</span></li>)}</ul>
          )}
          <p className="addon-muted">Står du på en order och trycker på Tillägg i menyn kommer du direkt hit för den ordern.</p>
        </Card>
      )}
      {pages.length === 0 && sections.length === 0 && <Empty>Inga tillägg är på{mayTurnOn(user.role) ? ". Slå på det ni vill prova nedan." : "."}</Empty>}
      {mayTurnOn(user.role) && (
        <section className="settings-group">
          <h2>Slå på och av</h2>
          <p className="settings-hint">Gäller hela företaget. Avstängda tillägg behåller sina uppgifter.</p>
          {action.result}
          <div className="settings-card">
            {addons.map((each) => (
              <SwitchRow key={each.key} label={each.title} hint={each.description} on={each.enabled} onChange={(on) => void action.send("PUT", `/switches/${each.key}`, { enabled: on }, `${each.title} är ${on ? "på" : "av"}.`)} />
            ))}
          </div>
        </section>
      )}
    </Page>
  );
}

function OrderPage({ orderId, slug, user, addons }: { orderId: string; slug: string | undefined; user: AppUser; addons: Addon[] }) {
  const { role } = user;
  const [params] = useSearchParams();
  const sections = visible(ORDER_SECTIONS, role, addons);
  const query = useApiQuery<Job[]>("/workshop/work-orders");
  const job = query.data?.find((each) => each.id === orderId);
  const section = slug ? sections.find((each) => each.slug === slug) : undefined;
  if (slug && !section) return <Missing />;
  if (!job) return <Page title="Order">{query.data ? <Empty>Ordern hittades inte.</Empty> : query.error ? <p className="job-error">Kunde inte hämta ordern.</p> : <p className="job-note">Hämtar...</p>}</Page>;
  const from = params.get("fran");
  const machine = visible(PAGES, role, addons).some((each) => each.slug === "maskin") ? (from ?? job.machine_id) : null;
  const mine = can(role, "manage_work_orders") || (can(role, "work_on_jobs") && (!job.assigned_to || job.assigned_to === user.id));
  return (
    <Page title={`Order ${job.order_number}`} lead={[job.description, STATUS_LABELS[job.status]].filter(Boolean).join(" · ")}>
      <div className="addon-tabs">
        {mine && <Link to={jobPath(role, job.id)}><ChevronLeft size={14} aria-hidden="true" /> Till ordern</Link>}
        {machine && <Link to={addonPath("maskin", machine)}>{from ? "Tillbaka till maskinen" : "Maskinens historik"}</Link>}
      </div>
      <nav className="addon-tabs" aria-label="Tillägg för ordern">
        {sections.map((each) => <Link key={each.slug} to={orderAddonPath(orderId, each.slug)} aria-current={each.slug === slug ? "page" : undefined}>{each.label}</Link>)}
      </nav>
      {!section && <ul className="addon-rows job-card">{sections.map((each) => <li key={each.slug}><Link to={orderAddonPath(orderId, each.slug)}><strong>{each.label}</strong></Link><div className="addon-muted">{each.hint}</div></li>)}</ul>}
      {section?.slug === "registrera" && <RegisterMaterial key={orderId} job={job} user={user} />}
      {section?.slug === "uttag" && <OrderWithdrawals job={job} worker={can(role, "work_on_jobs")} />}
      {section?.slug === "fragor" && <MaterialCheck orderId={orderId} mayInvoice={can(role, "invoice")} />}
      {section?.slug === "underlag" && <BasisOrder orderId={orderId} />}
      {section?.slug === "paket" && <OrderKits job={job} role={role} />}
      {section?.slug === "betalare" && <OrderPayers orderId={orderId} role={role} />}
      {section?.slug === "offert" && <OrderQuotes orderId={orderId} role={role} />}
    </Page>
  );
}

function Content({ slug, id, user }: { slug: string; id: string | undefined; user: AppUser }) {
  const navigate = useNavigate();
  const role: UserRole = user.role;
  switch (slug) {
    case "underlag": return <BasisList />;
    case "fragor": return <QuestionList />;
    case "sandningar": return <Shipments user={user} mover={can(role, "move_stock")} />;
    case "maskin": return <MachineTimeline machineId={id ?? null} role={role} onChoose={(next) => navigate(addonPath("maskin", next))} />;
    case "garanti": return <ClaimList role={role} />;
    case "artiklar": return <NumberSearch role={role} />;
    case "differenser": return <Differences />;
    case "planering": return <PlanningBoard role={role} />;
    case "servicepaket": return <KitList role={role} />;
    case "okanda": return <UnknownParts role={role} />;
    default: return <Missing />;
  }
}

/** Every address under /tillagg. */
function AddonsPage({ user }: { user: AppUser }) {
  const [slug, id, section] = (useParams()["*"] ?? "").split("/").filter(Boolean);
  const { data: addons, waiting } = useAddon<Addon[]>("/switches");
  if (!addons) return <Page title="Tillägg">{waiting}</Page>;
  if (!slug) return <Start user={user} addons={addons} />;
  if (slug === "order" && id) return <OrderPage orderId={id} slug={section} user={user} addons={addons} />;
  if (!visible(PAGES, user.role, addons).some((each) => each.slug === slug)) return <Missing />;
  return (
    <>
      <p><Link className="button ghost back" to={ADDONS_PATH}><ChevronLeft size={18} aria-hidden="true" /> Tillägg</Link></p>
      <Content slug={slug} id={id} user={user} />
    </>
  );
}

export default AddonsPage;
