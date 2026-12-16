import { useMemo, useState } from "react";
import { machineFields, searchList } from "./search";
import type { Customer, Machine } from "./jobTypes";

type Props = {
  machines: Machine[];
  customerById: Map<string, Customer>;
  value: string;
  onChange: (machineId: string) => void;
  disabled?: boolean;
};

// Choosing a machine for a work order: type part of the MK number, model,
// reg.nr or owner and the list narrows; one hit is chosen at once.
function MachinePicker({ machines, customerById, value, onChange, disabled = false }: Props) {
  const [query, setQuery] = useState("");
  const hits = useMemo(
    () => searchList(machines, query, (m) => machineFields(m, customerById.get(m.customer_id))),
    [machines, query, customerById],
  );
  const selected = machines.find((m) => m.id === value);
  // The chosen machine stays in the list even when the search hides it.
  const choices = selected && !hits.includes(selected) ? [selected, ...hits] : hits;
  const searching = query.trim() !== "";

  function search(text: string) {
    setQuery(text);
    if (text.trim() === "") return;
    const found = searchList(machines, text, (m) => machineFields(m, customerById.get(m.customer_id)));
    const [only] = found;
    if (found.length === 1 && only) onChange(only.id);
  }

  const label = (m: Machine) => [m.machine_number, m.model, customerById.get(m.customer_id)?.name].filter(Boolean).join(" · ");

  return (
    <div className="machine-picker">
      <input
        type="search"
        value={query}
        disabled={disabled}
        onChange={(event) => search(event.target.value)}
        placeholder="Sök MK-nr, modell, reg.nr eller kund"
        aria-label="Sök maskin"
      />
      <select value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)} aria-label="Maskin">
        <option value="">{searching ? `Ingen maskin (${hits.length} träffar)` : "Ingen maskin"}</option>
        {choices.map((m) => (
          <option key={m.id} value={m.id}>
            {label(m)}
          </option>
        ))}
      </select>
      {searching && hits.length === 0 && <p className="job-note warn">Ingen maskin matchar "{query.trim()}".</p>}
    </div>
  );
}

export default MachinePicker;
