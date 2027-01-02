import { useEffect, useState } from "react";
import { useApiClient, useApiQuery } from "../api/query";
import type { StockPart } from "../shared/jobTypes";
import { can, type UserRole } from "../shared/roles";
import type { StockLocation } from "../shared/types";
import { formatDateTime } from "../shared/utils";
import { MatchRow, type Match } from "./ArticlesView";
import { useAction, useAddon } from "./requests";
import { Card, ChoosePart, Empty, Field, Page } from "./ui";

type Unknown = {
  id: string; status: string; label_text: string | null; measures: string | null; comment: string | null; location_name: string | null; part_id: string | null; part_name: string | null;
  article_number: string | null; created_by: string | null; created_at: string; decided_by: string | null; decided_at: string | null;
};

const STATUS: Record<string, string> = { open: "Väntar", linked: "Kopplad", unidentified: "Oidentifierad" };

/** The source photo, fetched with the session. */
function Photo({ id }: { id: string }) {
  const { request } = useApiClient();
  const [url, setUrl] = useState("");
  useEffect(() => {
    let made = "";
    let gone = false;
    request(`/workshop/addons/identifications/${id}/image`).then(
      (file) => {
        if (gone || !(file instanceof Blob)) return;
        made = URL.createObjectURL(file);
        setUrl(made);
      },
      () => undefined,
    );
    return () => {
      gone = true;
      if (made) URL.revokeObjectURL(made);
    };
  }, [request, id]);
  return url ? <img className="addon-image" src={url} alt="Foto av etiketten eller delen" /> : <p className="job-note">Hämtar bilden...</p>;
}

function Decision({ row, parts }: { row: Unknown; parts: StockPart[] }) {
  const { data, waiting } = useAddon<Match[]>(`/identifications/${row.id}/matches`);
  const action = useAction();
  const [chosen, setChosen] = useState<StockPart | null>(null);
  const [comment, setComment] = useState("");
  const decide = (partId: string | null, message: string) => void action.send("POST", `/identifications/${row.id}/decision`, { part_id: partId, comment: comment.trim() || null }, message);
  return (
    <div className="addon-form">
      <h3>Möjliga artiklar</h3>
      {!data ? waiting : data.length === 0 ? <Empty>Ingen artikel liknar det som skrivits av.</Empty> : (
        <ul className="addon-rows">{data.map((match) => <li key={match.part_id}><MatchRow match={match} /><div className="addon-actions"><button type="button" className="button secondary small" disabled={action.busy} onClick={() => decide(match.part_id, "Kopplad till artikeln.")}>Det är den här</button></div></li>)}</ul>
      )}
      <ChoosePart parts={parts} label="Välj en annan artikel" chosen={chosen} onPick={setChosen} />
      <Field label="Kommentar (frivilligt)"><input value={comment} onChange={(event) => setComment(event.target.value)} /></Field>
      {action.result}
      <div className="addon-actions">
        {chosen && <button type="button" className="button primary" disabled={action.busy} onClick={() => decide(chosen.id, "Kopplad till artikeln.")}>Koppla till {chosen.name}</button>}
        <button type="button" className="button ghost" disabled={action.busy} onClick={() => decide(null, "Delen är sparad som oidentifierad.")}>Går inte att avgöra</button>
      </div>
    </div>
  );
}

export function UnknownParts({ role }: { role: UserRole }) {
  const { data, waiting } = useAddon<Unknown[]>("/identifications");
  const parts = useApiQuery<StockPart[]>("/workshop/parts").data ?? [];
  const locations = (useApiQuery<StockLocation[]>("/workshop/locations").data ?? []).filter((each) => !each.archived_at);
  const action = useAction();
  const [file, setFile] = useState<File | null>(null);
  const [form, setForm] = useState({ label: "", measures: "", location: "" });
  const [round, setRound] = useState(0);
  const [open, setOpen] = useState<string | null>(null);
  const worker = can(role, "work_on_jobs") || can(role, "manage_work_orders");
  return (
    <Page title="Okända delar" lead="Ta ett foto och skriv av det som går att läsa. Texten läses inte automatiskt ur bilden, och ingen del kopplas utan att någon bekräftar.">
      {worker && (
        <Card title="Ny okänd del">
          <form
            className="addon-form"
            onSubmit={(event) => {
              event.preventDefault();
              if (!file) return;
              const body = new FormData();
              body.append("file", file);
              if (form.label.trim()) body.append("label_text", form.label);
              if (form.measures.trim()) body.append("measures", form.measures);
              if (form.location) body.append("location_id", form.location);
              void action.run((request) => request("/workshop/addons/identifications", { method: "POST", body }), "Sparad. Lagret kan nu identifiera delen.").then((saved) => {
                if (!saved) return;
                setFile(null);
                setForm({ label: "", measures: "", location: "" });
                setRound(round + 1);
              });
            }}
          >
            <Field label="Foto"><input key={round} type="file" accept="image/jpeg,image/png,image/webp" onChange={(event) => setFile(event.target.files?.[0] ?? null)} /></Field>
            <div className="addon-fields">
              <Field label="Text och nummer på etiketten"><textarea rows={3} value={form.label} onChange={(event) => setForm({ ...form, label: event.target.value })} maxLength={2000} /></Field>
              <Field label="Mått och kännetecken"><input value={form.measures} onChange={(event) => setForm({ ...form, measures: event.target.value })} maxLength={200} /></Field>
              <Field label="Var den ligger"><select value={form.location} onChange={(event) => setForm({ ...form, location: event.target.value })}><option value="">Vet inte</option>{locations.map((each) => <option key={each.id} value={each.id}>{each.name} ({each.code})</option>)}</select></Field>
            </div>
            {action.result}
            <button type="submit" className="button primary" disabled={action.busy || !file}>Spara</button>
          </form>
        </Card>
      )}
      {!data ? waiting : data.length === 0 ? <Empty>Inga okända delar.</Empty> : data.map((row) => (
        <Card key={row.id} title={row.part_name ?? (row.label_text?.split("\n")[0] || "Okänd del")} lead={[row.article_number, row.created_by, formatDateTime(row.created_at)].filter(Boolean).join(", ")}>
          <p><span className={`addon-tag${row.status === "open" ? " warn" : ""}`}>{STATUS[row.status]}</span>{row.decided_by && <span className="addon-muted"> Avgjort av {row.decided_by}, {formatDateTime(row.decided_at)}</span>}</p>
          <p>{[row.label_text, row.measures, row.location_name && `Ligger i ${row.location_name}`, row.comment].filter(Boolean).join(". ")}</p>
          <button type="button" className="button ghost small" aria-expanded={open === row.id} onClick={() => setOpen(open === row.id ? null : row.id)}>{open === row.id ? "Stäng" : "Visa bilden och möjliga artiklar"}</button>
          {open === row.id && <><Photo id={row.id} />{can(role, "manage_parts") && <Decision row={row} parts={parts} />}</>}
        </Card>
      ))}
    </Page>
  );
}
