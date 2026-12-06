// "A new version is ready": shown above the page once the new version of
// the app is downloaded; pressing Uppdatera reloads into it.
import { RefreshCw } from "lucide-react";
import { useContext, useState, useSyncExternalStore } from "react";
import { AppUpdateContext } from "./AppUpdateContext";

function UpdateBanner() {
  const updates = useContext(AppUpdateContext);
  const ready = useSyncExternalStore(updates.subscribe, updates.ready);
  const [pressed, setPressed] = useState(false);
  if (!ready) return null;
  return (
    <div className="update-banner" role="status">
      <span>En ny version av Fältkoll är hämtad.</span>
      <button
        type="button"
        className="button secondary"
        disabled={pressed}
        onClick={() => {
          setPressed(true);
          updates.activate();
        }}
      >
        <RefreshCw size={18} aria-hidden="true" />
        {pressed ? "Uppdaterar..." : "Uppdatera"}
      </button>
    </div>
  );
}

export default UpdateBanner;
