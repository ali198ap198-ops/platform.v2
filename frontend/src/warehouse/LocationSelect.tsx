import type { Part, StockLocation } from "../shared/types";
import { balanceAt, isActive, KIND_LABELS, locationLabel, treeRows } from "../shared/locations";
import { formatQuantity } from "../shared/quantities";

type Props = {
  locations: StockLocation[];
  value: string;
  onChange: (locationId: string) => void;
  // With a part, each option shows the part's stock there.
  part?: Pick<Part, "stock_balances" | "unit"> | null;
  // Text of the empty choice; without it a location must be chosen.
  emptyLabel?: string;
  // Not offered, e.g. the other end of a transfer.
  excludeId?: string;
  disabled?: boolean;
  id?: string;
};

// A select of the active locations in tree order, indented under their
// warehouse and zone, with the vans last.
function LocationSelect({ locations, value, onChange, part, emptyLabel, excludeId, disabled, id }: Props) {
  const rows = treeRows(locations.filter(isActive)).filter((row) => row.location.id !== excludeId);

  return (
    <select
      id={id}
      className="user-role-select"
      value={value}
      onChange={(event) => onChange(event.target.value)}
      disabled={disabled}
      required={emptyLabel === undefined}
    >
      <option value="">{emptyLabel ?? "Välj plats"}</option>
      {rows.map(({ location, depth }) => (
        <option key={location.id} value={location.id}>
          {"  ".repeat(depth)}
          {location.kind === "vehicle" ? `${KIND_LABELS.vehicle}: ` : ""}
          {locationLabel(location)}
          {part ? ` (${formatQuantity(balanceAt(part, location.id), part.unit)})` : ""}
        </option>
      ))}
    </select>
  );
}

export default LocationSelect;
