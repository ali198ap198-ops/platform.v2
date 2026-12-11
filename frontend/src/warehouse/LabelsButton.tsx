import { Printer } from "lucide-react";
import { useApiClient } from "../api/query";
import DownloadButton from "../shared/DownloadButton";

type Props = {
  kind: "parts" | "locations";
  ids: string[];
  children: React.ReactNode;
  className?: string;
};

/** A PDF of labels (A4, 3 x 8 of 70 x 37 mm) for the parts or locations. */
function LabelsButton({ kind, ids, children, className }: Props) {
  const client = useApiClient();
  const key = kind === "parts" ? "part_id" : "location_id";
  const query = ids.map((id) => `${key}=${encodeURIComponent(id)}`).join("&");
  return (
    <DownloadButton
      className={className}
      disabled={ids.length === 0}
      fetchFile={() => client.request(`/workshop/reports/labels/${kind}.pdf?${query}`)}
      fileName={`etiketter-${kind === "parts" ? "artiklar" : "platser"}.pdf`}
    >
      <Printer size={16} /> {children}
    </DownloadButton>
  );
}

export default LabelsButton;
