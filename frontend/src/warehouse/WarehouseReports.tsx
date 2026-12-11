import { useState } from "react";
import { Download } from "lucide-react";
import { useApiClient } from "../api/query";
import DownloadButton from "../shared/DownloadButton";
import { REPORT_FORMATS } from "../shared/download";
import { todayIso } from "../shared/lots";

/** The first day of the month of an ISO date: "2026-12-11" -> "2026-12-01". */
function monthStart(day: string): string {
  return `${day.slice(0, 7)}-01`;
}

/**
 * The warehouse's files for Excel: stock value now, every stock movement
 * in a period (the ledger, to compare with any other system), and parts
 * in stock that nobody has taken for a long time.
 */
function WarehouseReports() {
  const client = useApiClient();
  const today = todayIso();
  const [from, setFrom] = useState(monthStart(today));
  const [to, setTo] = useState(today);
  const [months, setMonths] = useState("12");
  const periodOk = from !== "" && to !== "" && from <= to;

  return (
    <section className="overview-section warehouse-reports">
      <div className="overview-section-heading">
        <h3>Rapporter</h3>
      </div>

      <h4>Lagervärde</h4>
      <p className="part-picker-hint">Saldo per plats och artikel, värderat till dagens inköps- och försäljningspris.</p>
      <div className="download-row">
        {REPORT_FORMATS.map(({ format, label }) => (
          <DownloadButton
            key={format}
            fetchFile={() => client.request(`/workshop/reports/stock-value.${format}`)}
            fileName={`lagervarde.${format}`}
          >
            <Download size={16} /> Lagervärdeslista ({label})
          </DownloadButton>
        ))}
      </div>

      <h4>Lagerhändelser</h4>
      <p className="part-picker-hint">
        Varje in- och utleverans, flytt och inventering under perioden, med saldo efter, användare och referens.
      </p>
      <div className="report-period">
        <label>
          Från
          <input type="date" className="panel-select" value={from} max={to} onChange={(event) => setFrom(event.target.value)} />
        </label>
        <label>
          Till
          <input type="date" className="panel-select" value={to} min={from} onChange={(event) => setTo(event.target.value)} />
        </label>
      </div>
      <div className="download-row">
        {REPORT_FORMATS.map(({ format, label }) => (
          <DownloadButton
            key={format}
            disabled={!periodOk}
            fetchFile={() => client.request(`/workshop/reports/movements.${format}?from=${from}&to=${to}`)}
            fileName={`lagerhandelser.${format}`}
          >
            <Download size={16} /> Lagerhändelser ({label})
          </DownloadButton>
        ))}
      </div>

      <h4>Artiklar som inte används</h4>
      <p className="part-picker-hint">Artiklar i lager som ingen har tagit ut på länge, störst lagervärde först.</p>
      <div className="report-period">
        <label>
          Inget uttag på
          <select className="panel-select" value={months} onChange={(event) => setMonths(event.target.value)}>
            {["6", "12", "24"].map((value) => (
              <option key={value} value={value}>
                {value} månader
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="download-row">
        {REPORT_FORMATS.map(({ format, label }) => (
          <DownloadButton
            key={format}
            fetchFile={() => client.request(`/workshop/reports/slow-movers.${format}?months=${months}`)}
            fileName={`utan-uttag.${format}`}
          >
            <Download size={16} /> Utan uttag ({label})
          </DownloadButton>
        ))}
      </div>
    </section>
  );
}

export default WarehouseReports;
