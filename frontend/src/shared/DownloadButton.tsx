import { useState, type ReactNode } from "react";
import { saveFile } from "./download";
import { workshopErrorMessage } from "./messages";

type Props = {
  // Fetches the file with the session; resolves to a File (or Blob).
  fetchFile: () => Promise<unknown>;
  // Used when the response names no file.
  fileName: string;
  className?: string;
  disabled?: boolean;
  children: ReactNode;
};

// A button that fetches a PDF, CSV or Excel file and saves it. The file is
// made by the backend when asked for, so it always shows the current data.
function DownloadButton({ fetchFile, fileName, className, disabled, children }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function download() {
    setBusy(true);
    setError("");
    try {
      const file = await fetchFile();
      if (!(file instanceof Blob)) throw new Error("Svaret var ingen fil.");
      saveFile(file, file instanceof File && file.name ? file.name : fileName);
    } catch (err) {
      setError(workshopErrorMessage(err, "Filen kunde inte hämtas."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="download">
      <button type="button" className={className} disabled={disabled || busy} aria-busy={busy} onClick={download}>
        {children}
      </button>
      {error && (
        <span className="download-error" role="alert">
          {error}
        </span>
      )}
    </span>
  );
}

export default DownloadButton;
