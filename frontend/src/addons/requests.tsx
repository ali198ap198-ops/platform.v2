import { useRef, useState, type ReactNode } from "react";
import type { ApiRequest } from "../api/client";
import { useApiClient, useApiQuery } from "../api/query";
import { workshopErrorMessage } from "../shared/messages";

/** One change at a time: a second press does nothing while the first is
 * being saved. Resolves true when it was saved. */
export function useAction() {
  const { request } = useApiClient();
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  async function run(work: (request: ApiRequest) => Promise<unknown>, message: string): Promise<boolean> {
    if (running.current) return false;
    running.current = true;
    setBusy(true);
    setError("");
    setDone("");
    try {
      await work(request);
      setDone(message);
      return true;
    } catch (err) {
      setError(workshopErrorMessage(err, "Det gick inte att spara."));
      return false;
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  const send = (method: string, path: string, body: unknown, message: string) =>
    run((request) => request(`/workshop/addons${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), message);
  const result = (
    <>
      {error && <p className="job-error" role="alert">{error}</p>}
      {done && <p className="job-note ok" role="status">{done}</p>}
    </>
  );
  return { run, send, busy, result };
}

export type Action = ReturnType<typeof useAction>;

/** GET an add-on's data, with what to show until it is there. */
export function useAddon<T>(path: string | null): { data: T | undefined; waiting: ReactNode; reload: () => void } {
  const query = useApiQuery<T>(path === null ? null : `/workshop/addons${path}`);
  const waiting = query.error !== null && query.data === undefined ? (
    <p className="job-error" role="alert">{workshopErrorMessage(query.error, "Kunde inte hämta uppgifterna.")}</p>
  ) : (
    <p className="job-note">Hämtar...</p>
  );
  return { data: query.data, waiting, reload: query.reload };
}
