import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeftRight,
  ClipboardCheck,
  ClipboardList,
  LayoutDashboard,
  ListChecks,
  MapPin,
  Package,
  PackagePlus,
  ShoppingCart,
  Truck,
  Wrench,
} from "lucide-react";
import type {
  ApiRequest,
  Part,
  PartAliasCreate,
  PartBarcodeCreate,
  PartCreate,
  PartNumber,
  PartTrackingChange,
  PartUpdate,
  PartWithdrawal,
  PartWithdrawalCreate,
  PrimaryNumberChange,
  Reconciliation,
  ReconciliationCreate,
  ReviewDecision,
  StockCountDetail,
  StockCountLine,
  StockCountSummary,
  StockCountUnknown,
  StockLocation,
  StockLocationCreate,
  StockLocationUpdate,
  StockLot,
  StockMovement,
  StockReceipt,
  StockReceiptCreate,
  StockTransfer,
  StockTransferCreate,
  WorkOrder,
  WorkOrderCreate,
  WorkshopUser,
  WorkshopUserIdentity,
} from "../shared/types";
import { isQueued } from "../api/client";
import { workshopErrorMessage } from "../shared/messages";
import { can } from "../shared/roles";
import { buildUserDirectory, indexById } from "../shared/utils";
import { UserDirectoryContext } from "../shared/userDirectory";
import WorkOrdersTab from "./WorkOrdersTab";
import PartsTab from "./PartsTab";
import WithdrawalsTab from "./WithdrawalsTab";
import ReconciliationsTab from "./ReconciliationsTab";
import ReceiptsTab from "./ReceiptsTab";
import OverviewTab from "./OverviewTab";
import BriefingPanel from "../ai/BriefingPanel";
import { hasAssistant } from "../ai/assistant";
import { warehousePath, type WarehouseTab } from "../app/navigation";
import { useNavigate } from "react-router";
import LocationsTab, { type LocationActions } from "./LocationsTab";
import TransfersTab from "./TransfersTab";
import StockCountsTab from "./StockCountsTab";
import PurchasingTab from "./PurchasingTab";
import RefillTab from "./RefillTab";
import type { StockCountActions } from "./StockCountView";
import type { MovementFilter } from "./StockHistory";
import { LotLoaderContext } from "./partLots";
import { EXPIRY_WARNING_DAYS, addDays, todayIso } from "../shared/lots";

type Tab = WarehouseTab;

type Resource =
  | "workOrders"
  | "parts"
  | "withdrawals"
  | "receipts"
  | "reconciliations"
  | "locations"
  | "transfers"
  | "technicians"
  | "users"
  | "expiringLots"
  | "stockCounts";

const ENDPOINTS: Record<Resource, string> = {
  workOrders: "/workshop/work-orders",
  parts: "/workshop/parts",
  withdrawals: "/workshop/withdrawals",
  receipts: "/workshop/receipts",
  reconciliations: "/workshop/reconciliations",
  locations: "/workshop/locations",
  transfers: "/workshop/transfers",
  technicians: "/workshop/technicians",
  users: "/workshop/users",
  expiringLots: "/workshop/stock-lots",
  stockCounts: "/workshop/stock-counts",
};

// Lots in stock whose best-before date has passed or is near, for the
// overview; asked for with today's date, so loaded with the parts.
function resourceUrl(resource: Resource): string {
  if (resource !== "expiringLots") return ENDPOINTS[resource];
  const params = new URLSearchParams({
    expires_before: addDays(todayIso(), EXPIRY_WARNING_DAYS),
    limit: "200",
  });
  return `${ENDPOINTS.expiringLots}?${params}`;
}

const ALL_RESOURCES: Resource[] = [
  "workOrders",
  "parts",
  "withdrawals",
  "receipts",
  "reconciliations",
  "locations",
  "transfers",
  "technicians",
  "users",
  "expiringLots",
  "stockCounts",
];

type WorkshopData = {
  workOrders: WorkOrder[];
  parts: Part[];
  withdrawals: PartWithdrawal[];
  receipts: StockReceipt[];
  reconciliations: Reconciliation[];
  locations: StockLocation[];
  transfers: StockTransfer[];
  // Who can be given a van.
  technicians: WorkshopUserIdentity[];
  // Users referenced in the records, for showing who did what.
  users: WorkshopUserIdentity[];
  expiringLots: StockLot[];
  // The latest counts (inventeringar), newest first.
  stockCounts: StockCountSummary[];
};

const EMPTY_DATA: WorkshopData = {
  workOrders: [],
  parts: [],
  withdrawals: [],
  receipts: [],
  reconciliations: [],
  locations: [],
  transfers: [],
  technicians: [],
  users: [],
  expiringLots: [],
  stockCounts: [],
};

type WarehousePageProps = {
  apiRequest: ApiRequest;
  currentUser: WorkshopUser;
  // The tab, from the address, and how to go to another.
  tab: Tab;
  onTab: (tab: Tab) => void;
};

function WarehousePage({ apiRequest, currentUser, tab, onTab: setTab }: WarehousePageProps) {
  const navigate = useNavigate();
  const [showMore, setShowMore] = useState(false);
  // Mirrors backend permissions; the backend remains the authority.
  const canPlanJobs = can(currentUser.role, "manage_work_orders");
  const canManageParts = can(currentUser.role, "manage_parts");
  const canReceive = can(currentUser.role, "receive_goods");
  const canCount = can(currentUser.role, "count_stock");
  const canApprove = can(currentUser.role, "approve_counts");
  const canWithdraw = can(currentUser.role, "work_on_jobs");
  const canMove = can(currentUser.role, "move_stock");
  const managesStock = canManageParts || canReceive || canCount;

  const [data, setData] = useState<WorkshopData>(EMPTY_DATA);
  // `loading` covers only the first load; a manual refresh keeps the tabs
  // (and their form state) mounted.
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState("");

  // apiRequest is recreated on every App render; the initial load must run
  // once, so it reads the latest function through a ref.
  const apiRef = useRef(apiRequest);
  useEffect(() => {
    apiRef.current = apiRequest;
  });

  async function fetchResources(api: ApiRequest, resources: Resource[]) {
    const results = await Promise.all(
      resources.map((resource) => api(resourceUrl(resource)))
    );
    return Object.fromEntries(
      resources.map((resource, index) => [resource, results[index]])
    ) as Partial<WorkshopData>;
  }

  async function refresh(...resources: Resource[]) {
    try {
      // A new record may reference a user that is not in the directory
      // yet; stock changes can change which lots expire where.
      const withUsers = Array.from(
        new Set<Resource>([...resources, "users", ...(resources.includes("parts") ? ["expiringLots" as const] : [])]),
      );
      const updates = await fetchResources(apiRequest, withUsers);
      setData((previous) => ({ ...previous, ...updates }));
    } catch (err) {
      setLoadError(workshopErrorMessage(err, "Kunde inte uppdatera verkstadsdata."));
    }
  }

  async function reload() {
    setRefreshing(true);
    setLoadError("");
    await refresh(...ALL_RESOURCES.filter((resource) => resource !== "users"));
    setRefreshing(false);
  }

  useEffect(() => {
    let cancelled = false;

    fetchResources(apiRef.current, ALL_RESOURCES)
      .then((loaded) => {
        if (!cancelled) setData({ ...EMPTY_DATA, ...loaded });
      })
      .catch((err) => {
        if (!cancelled) {
          setLoadError(workshopErrorMessage(err, "Kunde inte hämta verkstadsdata."));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const partsById = useMemo(() => indexById(data.parts), [data.parts]);
  const locationsById = useMemo(() => indexById(data.locations), [data.locations]);
  const userDirectory = useMemo(() => buildUserDirectory(data.users), [data.users]);

  async function createWorkOrder(payload: WorkOrderCreate) {
    await apiRequest(ENDPOINTS.workOrders, {
      method: "POST",
      body: JSON.stringify(payload),
    });
    await refresh("workOrders");
  }

  async function createPart(payload: PartCreate) {
    await apiRequest(ENDPOINTS.parts, {
      method: "POST",
      body: JSON.stringify(payload),
    });
    await refresh("parts");
  }

  // Locations. Every change reloads them afterwards, also on failure (a 409
  // often means someone else changed them), and the parts, whose location
  // codes and balances refer to them.
  async function changeLocations(path: string, options: RequestInit) {
    try {
      await apiRequest(path, options);
    } finally {
      await refresh("locations", "parts");
    }
  }

  async function loadMovements(filter: MovementFilter, beforeSequence: number | null, limit: number) {
    const params = new URLSearchParams({ limit: String(limit) });
    if (filter.part_id) params.set("part_id", filter.part_id);
    if (filter.location_id) params.set("location_id", filter.location_id);
    if (beforeSequence !== null) params.set("before_sequence", String(beforeSequence));
    return (await apiRequest(`/workshop/stock-movements?${params}`)) as StockMovement[];
  }

  const locationActions: LocationActions = {
    create: (payload: StockLocationCreate) =>
      changeLocations(ENDPOINTS.locations, { method: "POST", body: JSON.stringify(payload) }),
    update: (locationId: string, payload: StockLocationUpdate) =>
      changeLocations(`${ENDPOINTS.locations}/${locationId}`, {
        method: "PATCH",
        body: JSON.stringify(payload),
      }),
    makeDefault: (locationId: string) =>
      changeLocations(`${ENDPOINTS.locations}/${locationId}/default`, { method: "POST" }),
    archive: (locationId: string) =>
      changeLocations(`${ENDPOINTS.locations}/${locationId}/archive`, { method: "POST" }),
    loadMovements,
  };

  // As for receipts, the key identifies one logical transfer.
  async function createTransfer(payload: StockTransferCreate, idempotencyKey: string) {
    let transfer: StockTransfer;
    try {
      transfer = (await apiRequest(ENDPOINTS.transfers, {
        method: "POST",
        headers: { "Idempotency-Key": idempotencyKey },
        body: JSON.stringify(payload),
      })) as StockTransfer;
    } catch (err) {
      await refresh("parts", "locations");
      throw err;
    }
    await refresh("transfers", "parts");
    return transfer;
  }

  // Part number history. Every change reloads the parts afterwards, also on
  // failure: a 409 often means someone else changed the numbers, and the
  // part list (primary number, aliases, retired numbers) must show that.
  async function loadPartNumbers(partId: string) {
    return (await apiRequest(
      `${ENDPOINTS.parts}/${partId}/numbers`
    )) as PartNumber[];
  }

  async function changePartNumbers(path: string, payload?: unknown) {
    try {
      await apiRequest(path, {
        method: "POST",
        body: payload === undefined ? undefined : JSON.stringify(payload),
      });
    } finally {
      await refresh("parts");
    }
  }

  async function addPartAlias(partId: string, payload: PartAliasCreate) {
    await changePartNumbers(`${ENDPOINTS.parts}/${partId}/aliases`, payload);
  }

  async function retirePartAlias(partId: string, numberId: string) {
    await changePartNumbers(
      `${ENDPOINTS.parts}/${partId}/numbers/${numberId}/retire`
    );
  }

  async function changePrimaryNumber(partId: string, payload: PrimaryNumberChange) {
    await changePartNumbers(`${ENDPOINTS.parts}/${partId}/primary-number`, payload);
  }

  // The part card. Every change reloads the parts afterwards, also on
  // failure, for the same reason as the number changes above.
  async function changePart(path: string, options: RequestInit) {
    try {
      await apiRequest(path, options);
    } finally {
      await refresh("parts");
    }
  }

  const cardActions = {
    scrap: canCount ? createReconciliation : null,
    update: (partId: string, data: PartUpdate) =>
      changePart(`${ENDPOINTS.parts}/${partId}`, { method: "PATCH", body: JSON.stringify(data) }),
    addBarcode: (partId: string, data: PartBarcodeCreate) =>
      changePart(`${ENDPOINTS.parts}/${partId}/barcodes`, { method: "POST", body: JSON.stringify(data) }),
    removeBarcode: (partId: string, barcodeId: string) =>
      changePart(`${ENDPOINTS.parts}/${partId}/barcodes/${barcodeId}`, { method: "DELETE" }),
    setImage: (partId: string, file: File) => {
      const form = new FormData();
      form.append("file", file);
      return changePart(`${ENDPOINTS.parts}/${partId}/image`, { method: "PUT", body: form });
    },
    removeImage: (partId: string) =>
      changePart(`${ENDPOINTS.parts}/${partId}/image`, { method: "DELETE" }),
    // image_file in the URL: a new image is a new URL, so the browser never
    // shows a cached old one.
    loadImage: async (partId: string, imageFile: string) =>
      (await apiRequest(
        `${ENDPOINTS.parts}/${partId}/image?v=${encodeURIComponent(imageFile)}`,
      )) as Blob,
    lots: {
      changeTracking: (partId: string, data: PartTrackingChange) =>
        changePart(`${ENDPOINTS.parts}/${partId}/tracking`, { method: "POST", body: JSON.stringify(data) }),
      updateLot: (lotId: string, bestBefore: string | null) =>
        changePart(`/workshop/stock-lots/${lotId}`, {
          method: "PATCH",
          body: JSON.stringify({ best_before: bestBefore }),
        }),
    },
  };

  // The batches or serial numbers of a part, for the stock forms and the
  // part card (usePartLots).
  async function loadLots(partId: string) {
    return (await apiRequest(`${ENDPOINTS.parts}/${partId}/lots`)) as StockLot[];
  }

  async function createWithdrawal(payload: PartWithdrawalCreate) {
    let withdrawal: PartWithdrawal;
    try {
      withdrawal = (await apiRequest(ENDPOINTS.withdrawals, {
        method: "POST",
        body: JSON.stringify(payload),
      })) as PartWithdrawal;
    } catch (err) {
      // E.g. 409 when a batch must be named: show the current stock next
      // to the error.
      await refresh("parts");
      throw err;
    }
    await refresh("withdrawals", "parts");
    return withdrawal;
  }

  // The key identifies one logical receipt: the tab sends the same key when
  // the same receipt is retried, so a lost response cannot register it twice.
  async function createReceipt(payload: StockReceiptCreate, idempotencyKey: string) {
    try {
      await apiRequest(ENDPOINTS.receipts, {
        method: "POST",
        headers: { "Idempotency-Key": idempotencyKey },
        body: JSON.stringify(payload),
      });
    } catch (err) {
      // Show the current stock next to the error.
      await refresh("parts");
      throw err;
    }
    // Stock has increased, which can make a pending count stale. A receipt
    // straight onto a work order is also a withdrawal.
    await refresh("receipts", "parts", "withdrawals");
  }

  async function createReconciliation(payload: ReconciliationCreate) {
    await apiRequest(ENDPOINTS.reconciliations, {
      method: "POST",
      body: JSON.stringify(payload),
    });
    // Creating a reconciliation never changes stock; parts are not reloaded.
    await refresh("reconciliations");
  }

  async function reviewReconciliation(id: string, decision: ReviewDecision) {
    try {
      await apiRequest(`${ENDPOINTS.reconciliations}/${id}/review`, {
        method: "POST",
        body: JSON.stringify({ decision }),
      });
    } finally {
      // On success stock may have changed; on 409 (stale or already
      // reviewed) the lists must show the current state.
      await refresh("reconciliations", "parts");
    }
  }

  // Stock counts. A change reloads the list; approval changes stock, so the
  // parts too, also when it fails (a 409 often means stock moved).
  const countPath = (countId: string, action = "") =>
    `${ENDPOINTS.stockCounts}/${countId}${action ? `/${action}` : ""}`;
  const post = (path: string, body?: unknown) =>
    apiRequest(path, { method: "POST", body: body === undefined ? undefined : JSON.stringify(body) });

  async function changeCount(path: string, body?: unknown) {
    try {
      return (await post(path, body)) as StockCountDetail;
    } finally {
      await refresh("stockCounts");
    }
  }

  const stockCountActions: StockCountActions = {
    load: async (countId) => (await apiRequest(countPath(countId))) as StockCountDetail,
    create: (payload) => changeCount(ENDPOINTS.stockCounts, payload),
    addEntries: async (countId, entries) => {
      const saved = await apiRequest(countPath(countId, "entries"), {
        method: "POST",
        queue: true,
        body: JSON.stringify({ entries }),
      });
      return isQueued(saved) ? null : (saved as StockCountLine[]);
    },
    updateLine: async (countId, lineId, payload) =>
      (await apiRequest(countPath(countId, `lines/${lineId}`), {
        method: "PATCH",
        body: JSON.stringify(payload),
      })) as StockCountLine,
    addUnknown: async (countId, payload) =>
      (await post(countPath(countId, "unknowns"), payload)) as StockCountUnknown,
    resolveUnknown: async (countId, unknownId, payload) =>
      (await post(countPath(countId, `unknowns/${unknownId}/resolve`), payload)) as StockCountUnknown,
    submit: (countId) => changeCount(countPath(countId, "submit")),
    recount: (countId, lineIds) => changeCount(countPath(countId, "recount"), { line_ids: lineIds }),
    approve: async (countId) => {
      try {
        return await changeCount(countPath(countId, "approve"));
      } finally {
        await refresh("parts");
      }
    },
    cancel: (countId) => changeCount(countPath(countId, "cancel")),
    report: (countId, format) => apiRequest(countPath(countId, `report.${format}`)),
  };

  const openCounts = data.stockCounts.filter(
    (count) => count.status === "counting" || count.status === "review"
  ).length;

  const pendingCount = data.reconciliations.filter(
    (item) => item.status === "pending"
  ).length;

  // Four tabs cover the everyday work; the rest sit under "Mer" so that the
  // page does not open with nine choices.
  const tabs: { id: Tab; label: string; icon: typeof Wrench; more?: boolean }[] = [
    { id: "overview", label: "Översikt", icon: LayoutDashboard },
    { id: "parts", label: "Artiklar", icon: Package },
    { id: "receipts", label: "Ta emot varor", icon: PackagePlus },
    {
      id: "stock-counts",
      label: openCounts > 0 ? `Inventering (${openCounts})` : "Inventering",
      icon: ListChecks,
    },
    { id: "purchasing", label: "Inköp", icon: ShoppingCart, more: true },
    { id: "refill", label: "Fyll på bilar", icon: Truck, more: true },
    { id: "withdrawals", label: "Uttag till jobb", icon: Wrench, more: true },
    { id: "transfers", label: "Flytta varor", icon: ArrowLeftRight, more: true },
    { id: "work-orders", label: "Arbetsordrar", icon: ClipboardList, more: true },
    { id: "locations", label: "Platser", icon: MapPin, more: true },
    {
      id: "reconciliations",
      label: pendingCount > 0 ? `Avstämning (${pendingCount})` : "Avstämning",
      icon: ClipboardCheck,
      more: true,
    },
  ];
  const activeIsMore = tabs.some((item) => item.more && item.id === tab);
  const visibleTabs = tabs.filter((item) => !item.more || showMore || activeIsMore);

  return (
    <div className="page workshop-page">
      <div className="page-heading">
        <div>
          <h1>Lager</h1>
          <p>
            {managesStock
              ? "Varor, saldo och inventering. Det som behöver göras står på översikten."
              : canWithdraw
                ? "Ta material till ett jobb, fyll på bilen och se saldot."
                : "Se varor, saldo och inventeringar."}
          </p>
        </div>

        <button
          className="button secondary"
          onClick={() => void reload()}
          disabled={loading || refreshing}
        >
          {loading || refreshing ? "Hämtar..." : "Uppdatera"}
        </button>
      </div>

      <div className="workshop-tabs" role="tablist">
        {visibleTabs.map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              className={`workshop-tab ${tab === item.id ? "active" : ""}`}
              onClick={() => setTab(item.id)}
            >
              <Icon size={17} />
              <span>{item.label}</span>
            </button>
          );
        })}
        {!activeIsMore && (
          <button
            type="button"
            className="workshop-tab more"
            aria-expanded={showMore}
            onClick={() => setShowMore((value) => !value)}
          >
            <span>{showMore ? "Färre" : "Mer"}</span>
          </button>
        )}
      </div>

      {loadError && <div className="notice error">{loadError}</div>}

      {loading ? (
        <p>Hämtar verkstadsdata...</p>
      ) : (
        <LotLoaderContext.Provider value={loadLots}>
        <UserDirectoryContext.Provider value={userDirectory}>
          <div hidden={tab !== "overview"}>
            {tab === "overview" && hasAssistant(currentUser.role) && <BriefingPanel />}
            <OverviewTab
              workOrders={data.workOrders}
              parts={data.parts}
              partsById={partsById}
              locations={data.locations}
              withdrawals={data.withdrawals}
              reconciliations={data.reconciliations}
              stockCounts={data.stockCounts}
              expiringLots={data.expiringLots}
              currentUser={currentUser}
              onNavigate={setTab}
            />
          </div>

          {/* Tabs stay mounted so form state (e.g. the selected work order)
              survives switching tabs. */}
          <div hidden={tab !== "withdrawals"}>
            <WithdrawalsTab
              workOrders={data.workOrders}
              parts={data.parts}
              partsById={partsById}
              locations={data.locations}
              locationsById={locationsById}
              withdrawals={data.withdrawals}
              currentUser={currentUser}
              canWithdraw={canWithdraw}
              onCreate={createWithdrawal}
            />
          </div>

          <div hidden={tab !== "work-orders"}>
            <WorkOrdersTab
              workOrders={data.workOrders}
              withdrawals={data.withdrawals}
              partsById={partsById}
              currentUser={currentUser}
              canManage={canPlanJobs}
              onCreate={createWorkOrder}
            />
          </div>

          <div hidden={tab !== "parts"}>
            <PartsTab
              parts={data.parts}
              partsById={partsById}
              locations={data.locations}
              locationsById={locationsById}
              loadMovements={loadMovements}
              currentUser={currentUser}
              canManage={canManageParts}
              onCreate={createPart}
              numberActions={{
                load: loadPartNumbers,
                addAlias: addPartAlias,
                retireAlias: retirePartAlias,
                changePrimary: changePrimaryNumber,
              }}
              cardActions={cardActions}
            />
          </div>

          <div hidden={tab !== "receipts"}>
            <ReceiptsTab
              parts={data.parts}
              partsById={partsById}
              locations={data.locations}
              locationsById={locationsById}
              workOrders={data.workOrders}
              receipts={data.receipts}
              currentUser={currentUser}
              canManage={canReceive}
              onCreate={createReceipt}
            />
          </div>

          <div hidden={tab !== "purchasing"}>
            {tab === "purchasing" && (
              <PurchasingTab
                parts={data.parts}
                partsById={partsById}
                currentUser={currentUser}
                canPurchase={canManageParts || canReceive}
                onOpenPart={(partId) => navigate(`${warehousePath("parts")}?artikel=${encodeURIComponent(partId)}`)}
                onReceive={() => setTab("receipts")}
              />
            )}
          </div>

          <div hidden={tab !== "refill"}>
            {tab === "refill" && (
              <RefillTab
                parts={data.parts}
                partsById={partsById}
                locations={data.locations}
                currentUser={currentUser}
                canManage={canManageParts}
                canMove={can(currentUser.role, "move_stock")}
                onTransfer={createTransfer}
              />
            )}
          </div>

          <div hidden={tab !== "transfers"}>
            <TransfersTab
              locations={data.locations}
              parts={data.parts}
              partsById={partsById}
              transfers={data.transfers}
              currentUser={currentUser}
              canMove={canMove}
              onCreate={createTransfer}
            />
          </div>

          <div hidden={tab !== "locations"}>
            <LocationsTab
              locations={data.locations}
              parts={data.parts}
              partsById={partsById}
              technicians={data.technicians}
              currentUser={currentUser}
              canManage={canManageParts}
              actions={locationActions}
            />
          </div>

          <div hidden={tab !== "stock-counts"}>
            <StockCountsTab
              counts={data.stockCounts}
              parts={data.parts}
              locations={data.locations}
              locationsById={locationsById}
              currentUser={currentUser}
              canCount={canCount}
              canApprove={canApprove}
              actions={stockCountActions}
            />
          </div>

          <div hidden={tab !== "reconciliations"}>
            <ReconciliationsTab
              reconciliations={data.reconciliations}
              parts={data.parts}
              partsById={partsById}
              locations={data.locations}
              locationsById={locationsById}
              currentUser={currentUser}
              canCount={canCount}
              mayReview={canApprove}
              onCreate={createReconciliation}
              onReview={reviewReconciliation}
            />
          </div>
        </UserDirectoryContext.Provider>
        </LotLoaderContext.Provider>
      )}
    </div>
  );
}

export default WarehousePage;
