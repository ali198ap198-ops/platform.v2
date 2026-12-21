import { useState } from "react";
import { workshopErrorMessage } from "../shared/messages";
import type { ApiRequest } from "../shared/types";

/** Sends a change to customers or machines and keeps the message to show.
 * `send` is true when the change went through. */
export function useRegistrySend(apiRequest: ApiRequest, onChanged: () => void) {
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);

  async function send(path: string, method: string, body: unknown, success: string): Promise<boolean> {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await apiRequest(path, { method, body: body === undefined ? undefined : JSON.stringify(body) });
      setNotice(success);
      onChanged();
      return true;
    } catch (err) {
      setError(workshopErrorMessage(err, "Kunde inte spara."));
      return false;
    } finally {
      setBusy(false);
    }
  }

  return { error, notice, busy, send };
}
