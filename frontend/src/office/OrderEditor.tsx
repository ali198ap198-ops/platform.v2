import { useState, type FormEvent } from "react";
import { activeMachines } from "./registryLogic";
import type { Customer, Job, Machine } from "../shared/jobTypes";

type Props = {
  job: Job;
  // Leave out to hide the choice of machine.
  machines?: Machine[];
  customers?: Customer[];
  busy: boolean;
  onSave: (body: Record<string, string | null>) => Promise<boolean>;
};

// The office changes what the job is about, or which machine it is for,
// until the job is completed. Folded away: most visits only plan the job.
function OrderEditor({ job, machines, customers, busy, onSave }: Props) {
  const [description, setDescription] = useState(job.description ?? "");
  const [machineId, setMachineId] = useState(job.machine_id ?? "");
  const [reference, setReference] = useState(job.customer_reference ?? "");
  const [open, setOpen] = useState(false);

  const body: Record<string, string | null> = {};
  const cleaned = description.trim() || null;
  if (cleaned !== job.description) body.description = cleaned;
  if ((reference.trim() || null) !== (job.customer_reference ?? null)) body.customer_reference = reference.trim() || null;
  if (machines && (machineId || null) !== job.machine_id) body.machine_id = machineId || null;
  const changed = Object.keys(body).length > 0;
  const choices = machines ? activeMachines(machines, customers ?? [], job.machine_id) : [];
  const owner = (machine: Machine) => customers?.find((c) => c.id === machine.customer_id)?.name ?? "";

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!changed || busy) return;
    if (await onSave(body)) setOpen(false);
  }

  return (
    <details className="order-edit" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Ändra uppdrag, er referens{machines ? " eller maskin" : ""}</summary>
      <form className="job-form" onSubmit={(event) => void submit(event)}>
        <label className="job-field">
          <span>Uppdrag</span>
          <textarea
            rows={3}
            value={description}
            maxLength={10_000}
            onChange={(event) => setDescription(event.target.value)}
            placeholder="Vad ska göras? T.ex. 500-timmarsservice, läcker hydraulolja."
          />
        </label>
        <label className="job-field">
          <span>Er referens</span>
          <input
            value={reference}
            maxLength={100}
            onChange={(event) => setReference(event.target.value)}
            placeholder="Kundens namn, rekvisition eller ordernummer"
          />
        </label>
        {machines && (
          <label className="job-field">
            <span>Maskin</span>
            <select value={machineId} onChange={(event) => setMachineId(event.target.value)}>
              <option value="">Ingen maskin</option>
              {choices.map((machine) => (
                <option key={machine.id} value={machine.id}>
                  {machine.machine_number} · {machine.model} · {owner(machine)}
                </option>
              ))}
            </select>
          </label>
        )}
        <div className="job-row">
          <button type="submit" className="button primary" disabled={busy || !changed}>
            Spara
          </button>
          {changed && (
            <button
              type="button"
              className="button ghost"
              onClick={() => {
                setDescription(job.description ?? "");
                setMachineId(job.machine_id ?? "");
                setReference(job.customer_reference ?? "");
              }}
            >
              Ångra
            </button>
          )}
        </div>
      </form>
    </details>
  );
}

export default OrderEditor;
