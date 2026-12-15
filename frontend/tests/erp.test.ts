// Run with: npm test  (node --test; Node strips the TypeScript types).
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  profileForm,
  stockDiffText,
  changeText,
  fieldLabel,
  problemText,
  runSummary,
  runTitle,
  settingsForm,
  settingsPayload,
  trialMatches,
  type IntegrationRun,
  type IntegrationSettings,
  type SettingsForm,
} from "../src/office/erpLogic.ts";

// GET /workshop/integration/settings before anything is saved: the
// backend's default_config() and field catalog.
const DEFAULTS: IntegrationSettings = {
  "configured": false,
  "system": "pyramid",
  "config": {
    "file_format": "csv",
    "encoding": "windows-1252",
    "delimiter": ";",
    "decimal_separator": ",",
    "date_format": "YYYY-MM-DD",
    "has_header": true,
    "decimal_units": [
      "kg",
      "l",
      "m"
    ],
    "customers": {
      "columns": [
        {
          "field": "customer_number",
          "column": "Kundnr"
        },
        {
          "field": "name",
          "column": "Namn"
        },
        {
          "field": "org_number",
          "column": "Orgnr"
        },
        {
          "field": "address",
          "column": "Adress"
        },
        {
          "field": "phone",
          "column": "Telefon"
        },
        {
          "field": "email",
          "column": "Epost"
        },
        {
          "field": "hourly_rate",
          "column": "Timpris"
        },
        {
          "field": "parts_discount_percent",
          "column": "Rabatt"
        },
        {
          "field": "terms",
          "column": "Villkor"
        }
      ],
      "xml_root": "Kunder",
      "xml_record": "Kund"
    },
    "parts": {
      "columns": [
        {
          "field": "article_number",
          "column": "Artikelnr"
        },
        {
          "field": "name",
          "column": "Benamning"
        },
        {
          "field": "description",
          "column": "Beskrivning"
        },
        {
          "field": "unit",
          "column": "Enhet"
        },
        {
          "field": "unit_price",
          "column": "Pris"
        },
        {
          "field": "purchase_price",
          "column": "Inpris"
        }
      ],
      "xml_root": "Artiklar",
      "xml_record": "Artikel"
    },
    "invoices": {
      "order_columns": [
        {
          "field": "order_number",
          "column": "Ordernr"
        },
        {
          "field": "invoice_date",
          "column": "Fakturadatum"
        },
        {
          "field": "customer_number",
          "column": "Kundnr"
        },
        {
          "field": "customer_name",
          "column": "Kundnamn"
        },
        {
          "field": "org_number",
          "column": "Orgnr"
        },
        {
          "field": "machine",
          "column": "Maskin"
        },
        {
          "field": "work_text",
          "column": "Arbetsbeskrivning"
        },
        {
          "field": "net_amount",
          "column": "Netto"
        },
        {
          "field": "vat_amount",
          "column": "Moms"
        },
        {
          "field": "total_amount",
          "column": "Totalt"
        }
      ],
      "line_columns": [
        {
          "field": "line_number",
          "column": "Radnr"
        },
        {
          "field": "article_number",
          "column": "Artikelnr"
        },
        {
          "field": "description",
          "column": "Benamning"
        },
        {
          "field": "quantity",
          "column": "Antal"
        },
        {
          "field": "unit",
          "column": "Enhet"
        },
        {
          "field": "unit_price",
          "column": "Apris"
        },
        {
          "field": "discount_percent",
          "column": "Rabatt"
        },
        {
          "field": "amount",
          "column": "Belopp"
        }
      ],
      "xml_root": "Ordrar",
      "xml_order": "Order",
      "xml_lines": "Rader",
      "xml_line": "Rad",
      "labor_article": "ARB",
      "travel_article": "RES",
      "callout_article": "FRAM",
      "mileage_article": "MIL"
    }
  },
  "export_invoices_from": null,
  "updated_at": null,
  "updated_by": null,
  "fields": {
    "stock": [
      { "name": "article_number", "kind": "text", "key": true, "required": false },
      { "name": "quantity", "kind": "quantity", "key": false, "required": true }
    ],
    "customers": [
      {
        "name": "customer_number",
        "kind": "text",
        "key": true,
        "required": false
      },
      {
        "name": "name",
        "kind": "text",
        "key": false,
        "required": true
      },
      {
        "name": "org_number",
        "kind": "text",
        "key": false,
        "required": false
      },
      {
        "name": "address",
        "kind": "text",
        "key": false,
        "required": false
      },
      {
        "name": "phone",
        "kind": "text",
        "key": false,
        "required": false
      },
      {
        "name": "email",
        "kind": "email",
        "key": false,
        "required": false
      },
      {
        "name": "hourly_rate",
        "kind": "money",
        "key": false,
        "required": false
      },
      {
        "name": "parts_discount_percent",
        "kind": "percent",
        "key": false,
        "required": false
      },
      {
        "name": "terms",
        "kind": "text",
        "key": false,
        "required": false
      }
    ],
    "parts": [
      {
        "name": "article_number",
        "kind": "text",
        "key": true,
        "required": false
      },
      {
        "name": "name",
        "kind": "text",
        "key": false,
        "required": false
      },
      {
        "name": "description",
        "kind": "text",
        "key": false,
        "required": false
      },
      {
        "name": "unit",
        "kind": "text",
        "key": false,
        "required": false
      },
      {
        "name": "unit_price",
        "kind": "money",
        "key": false,
        "required": false
      },
      {
        "name": "purchase_price",
        "kind": "money",
        "key": false,
        "required": false
      }
    ],
    "invoice_orders": [
      {
        "name": "order_number",
        "kind": "text",
        "key": true,
        "required": false
      },
      {
        "name": "customer_number",
        "kind": "text",
        "key": false,
        "required": true
      },
      {
        "name": "invoice_date",
        "kind": "date",
        "key": false,
        "required": false
      },
      {
        "name": "completed_date",
        "kind": "date",
        "key": false,
        "required": false
      },
      {
        "name": "customer_name",
        "kind": "text",
        "key": false,
        "required": false
      },
      {
        "name": "org_number",
        "kind": "text",
        "key": false,
        "required": false
      },
      {
        "name": "address",
        "kind": "text",
        "key": false,
        "required": false
      },
      {
        "name": "email",
        "kind": "text",
        "key": false,
        "required": false
      },
      {
        "name": "terms",
        "kind": "text",
        "key": false,
        "required": false
      },
      {
        "name": "machine",
        "kind": "text",
        "key": false,
        "required": false
      },
      {
        "name": "work_text",
        "kind": "text",
        "key": false,
        "required": false
      },
      {
        "name": "net_amount",
        "kind": "money",
        "key": false,
        "required": false
      },
      {
        "name": "vat_percent",
        "kind": "percent",
        "key": false,
        "required": false
      },
      {
        "name": "vat_amount",
        "kind": "money",
        "key": false,
        "required": false
      },
      {
        "name": "total_amount",
        "kind": "money",
        "key": false,
        "required": false
      }
    ],
    "invoice_lines": [
      {
        "name": "line_number",
        "kind": "quantity",
        "key": false,
        "required": false
      },
      {
        "name": "article_number",
        "kind": "text",
        "key": false,
        "required": true
      },
      {
        "name": "description",
        "kind": "text",
        "key": false,
        "required": false
      },
      {
        "name": "quantity",
        "kind": "quantity",
        "key": false,
        "required": true
      },
      {
        "name": "unit",
        "kind": "text",
        "key": false,
        "required": false
      },
      {
        "name": "unit_price",
        "kind": "money",
        "key": false,
        "required": false
      },
      {
        "name": "discount_percent",
        "kind": "percent",
        "key": false,
        "required": false
      },
      {
        "name": "amount",
        "kind": "money",
        "key": false,
        "required": false
      }
    ]
  }
};

function form(change: (form: SettingsForm) => void = () => {}): SettingsForm {
  const result = settingsForm(structuredClone(DEFAULTS));
  change(result);
  return result;
}

function problem(change: (form: SettingsForm) => void): string {
  const result = settingsPayload(form(change), DEFAULTS.fields);
  assert.ok("problem" in result, "expected a problem");
  return result.problem;
}

const byField = (columns: { field: string; column: string }[]) =>
  [...columns].sort((a, b) => a.field.localeCompare(b.field));

function run(overrides: Partial<IntegrationRun>): IntegrationRun {
  return {
    id: "r1",
    system: "pyramid",
    direction: "import",
    entity: "customers",
    file_format: "csv",
    dry_run: false,
    status: "succeeded",
    file_name: "kunder.csv",
    file_size: 120,
    summary: {},
    has_file: false,
    repeat_of: null,
    created_by: "u1",
    created_at: "2026-12-06T10:00:00Z",
    ...overrides,
  };
}

describe("settingsForm and settingsPayload", () => {
  it("gives back the saved settings unchanged", () => {
    const result = settingsPayload(form(), DEFAULTS.fields);
    assert.ok("body" in result);
    const { config } = result.body;
    const saved = DEFAULTS.config;
    assert.equal(config.file_format, "csv");
    assert.equal(config.encoding, "windows-1252");
    assert.equal(config.delimiter, ";");
    assert.equal(config.decimal_separator, ",");
    assert.deepEqual(config.decimal_units, saved.decimal_units);
    assert.deepEqual(byField(config.customers.columns), byField(saved.customers.columns));
    assert.deepEqual(byField(config.parts.columns), byField(saved.parts.columns));
    assert.deepEqual(byField(config.invoices.order_columns), byField(saved.invoices.order_columns));
    assert.deepEqual(byField(config.invoices.line_columns), byField(saved.invoices.line_columns));
    assert.equal(config.invoices.labor_article, "ARB");
    assert.equal(config.invoices.xml_line, "Rad");
    assert.equal(result.body.export_invoices_from, null);
  });

  it("leaves out fields without a column and trims the rest", () => {
    const result = settingsPayload(
      form((f) => {
        f.columns.customers.terms = "";
        f.columns.customers.phone = "  Tel  ";
        f.decimal_units = " l ,, kg ";
        f.export_invoices_from = "2026-12-01";
      }),
      DEFAULTS.fields,
    );
    assert.ok("body" in result);
    const columns = result.body.config.customers.columns;
    assert.equal(columns.find((item) => item.field === "terms"), undefined);
    assert.equal(columns.find((item) => item.field === "phone")?.column, "Tel");
    assert.deepEqual(result.body.config.decimal_units, ["l", "kg"]);
    assert.equal(result.body.export_invoices_from, "2026-12-01");
  });

  it("needs the key and required fields", () => {
    assert.match(problem((f) => (f.columns.customers.customer_number = "")), /Kundnummer.*måste finnas/);
    assert.match(problem((f) => (f.columns.invoice_lines.quantity = " ")), /rader.*måste finnas/);
  });

  it("refuses the same column twice", () => {
    assert.match(problem((f) => (f.columns.customers.phone = "namn")), /kolumnen namn används två gånger/);
  });

  it("refuses a CSV column shared by the order and its lines", () => {
    assert.match(problem((f) => (f.columns.invoice_lines.description = "Maskin")), /både för ordern och raderna/);
  });

  it("allows the same element name for the order and its lines in XML", () => {
    const result = settingsPayload(
      form((f) => {
        f.file_format = "xml";
        f.columns.invoice_lines.description = "Maskin";
      }),
      DEFAULTS.fields,
    );
    assert.ok("body" in result);
  });

  it("needs column numbers without a header row", () => {
    assert.match(problem((f) => (f.has_header = false)), /kolumnens nummer, 1 till 200/);
    const numbered = form((f) => {
      f.has_header = false;
      let position = 1;
      for (const mapping of Object.values(f.columns)) {
        for (const field of Object.keys(mapping)) mapping[field] = String(position++);
      }
    });
    // An invoice file has the order's and the lines' columns on the same
    // row, so they are numbered together.
    assert.ok("body" in settingsPayload(numbered, DEFAULTS.fields));
    assert.match(problem((f) => {
      f.has_header = false;
      for (const mapping of Object.values(f.columns)) for (const field of Object.keys(mapping)) mapping[field] = "";
      f.columns.customers.customer_number = "201";
    }), /1 till 200/);
  });

  it("refuses quotes and the delimiter in a header name", () => {
    assert.match(problem((f) => (f.columns.customers.phone = 'Tel"')), /citattecken/);
    assert.match(problem((f) => (f.columns.customers.phone = "Tel;nr")), /avgränsaren/);
    const comma = settingsPayload(
      form((f) => {
        f.columns.customers.phone = "Tel;nr";
        f.delimiter = ",";
      }),
      DEFAULTS.fields,
    );
    assert.ok("body" in comma);
  });

  it("checks XML names", () => {
    assert.match(
      problem((f) => {
        f.file_format = "xml";
        f.columns.customers.phone = "1Tel";
      }),
      /giltigt XML-elementnamn/,
    );
    assert.match(problem((f) => (f.xml.customers_root = "xmlKunder")), /giltigt XML-elementnamn/);
    assert.match(problem((f) => (f.xml.parts_record = "")), /måste anges/);
    const swedish = settingsPayload(form((f) => (f.xml.parts_record = "Artikelrad_ÅÄÖ")), DEFAULTS.fields);
    assert.ok("body" in swedish);
  });

  it("needs article numbers, short units and a real date", () => {
    assert.match(problem((f) => (f.articles.mileage_article = "")), /milersättning: måste anges/);
    assert.match(problem((f) => (f.decimal_units = "kilogrammeter")), /högst 10 tecken/);
    assert.match(problem((f) => (f.export_invoices_from = "1/12")), /Datumet/);
  });
});

describe("problemText", () => {
  it("names the row, field and column", () => {
    assert.equal(
      problemText({ code: "invalid_number", row: 4, field: "hourly_rate", column: "Timpris", value: "12.50" }, "customers"),
      "Rad 4, Timpris (Timpris): är inget tal: 12.50.",
    );
  });

  it("explains file problems", () => {
    assert.match(problemText({ code: "missing_column", column: "Kundnr", field: "customer_number" }, "customers"), /Kundnr saknas/);
    assert.match(problemText({ code: "invalid_encoding", value: "utf-8" }, "parts"), /utf-8/);
    assert.match(problemText({ code: "wrong_root", value: "Items", column: "Artiklar" }, "parts"), /<Items>.*<Artiklar>/);
    assert.match(problemText({ code: "forbidden_xml" }, "parts"), /DTD/);
  });

  it("handles invoice files and unknown codes", () => {
    assert.equal(problemText({ code: "no_customer_number", value: "1006" }, "invoices"), "Kunden på order 1006 saknar kundnummer.");
    assert.equal(problemText({ code: "required", field: "quantity", row: 2 }, "invoices"), "Rad 2, Antal: saknar värde.");
    assert.equal(problemText({ code: "something_new", row: 1 }, "parts"), "Rad 1: something_new.");
  });
});

describe("runs", () => {
  it("titles imports, trials and repeated exports", () => {
    assert.equal(runTitle(run({ dry_run: true })), "Import av kunder (provkörning)");
    assert.equal(runTitle(run({ direction: "export", entity: "invoices" })), "Export av fakturaunderlag");
    assert.equal(runTitle(run({ direction: "export", entity: "invoices", repeat_of: "r0" })), "Ny fil för fakturaunderlag");
  });

  it("summarises what an import did or would do", () => {
    const summary = { rows: 3, created: 1, updated: 1, linked: 0, unchanged: 1, errors: 0 };
    assert.equal(runSummary(run({ summary })), "3 rader: blev 1 ny, 1 ändrad, 0 kopplade och 1 oförändrad.");
    assert.match(runSummary(run({ summary, dry_run: true })), /skulle bli/);
    assert.equal(runSummary(run({ status: "failed", summary: { rows: 1, errors: 2 } })), "Inget sparades: 2 fel i 1 rad.");
    assert.equal(runSummary(run({ status: "failed", summary: { rows: 0, errors: 1 } })), "Inget sparades: 1 fel.");
  });

  it("summarises exports", () => {
    const invoices = run({ direction: "export", entity: "invoices", summary: { orders: 2, skipped: 1, total_amount: "1250.00" } });
    assert.match(runSummary(invoices), /^2 order, 1\s?250,00 kr inkl. moms; 1 väntar/);
    const customers = run({ direction: "export", summary: { records: 5, without_number: 2 } });
    assert.equal(runSummary(customers), "5 kunder, varav 2 utan kundnummer.");
    assert.equal(runSummary(run({ direction: "export", entity: "parts", summary: { records: 1 } })), "1 artikel.");
  });

  it("describes changes", () => {
    assert.equal(
      changeText(
        { action: "updated", key: "K100", name: "Berg AB", fields: { hourly_rate: { from: "850.00", to: "900.00" } } },
        "customers",
      ),
      "Ändras K100 Berg AB: Timpris 850.00 → 900.00",
    );
    assert.equal(
      changeText(
        { action: "created", key: "A1", name: "Filter", fields: { name: { from: null, to: "Filter" }, whole_units: { from: null, to: true } } },
        "parts",
      ),
      `Ny A1 Filter: ${fieldLabel("parts", "name")} Filter`,
    );
  });

  it("allows an import only after a successful trial of the same file", () => {
    const trial = run({ dry_run: true, file_size: 120 });
    assert.equal(trialMatches(trial, "customers", { size: 120 }), true);
    assert.equal(trialMatches(trial, "parts", { size: 120 }), false);
    assert.equal(trialMatches(trial, "customers", { size: 121 }), false);
    assert.equal(trialMatches({ ...trial, status: "failed" }, "customers", { size: 120 }), false);
    assert.equal(trialMatches(run({ file_size: 120 }), "customers", { size: 120 }), false);
    assert.equal(trialMatches(null, "customers", { size: 120 }), false);
  });
});

describe("stock comparison and profiles", () => {
  it("says how much Fältkoll differs from the ERP, in plain Swedish", () => {
    const base = { part_id: "p", article_number: "HY-1", name: "Olja", unit: "l", ours: 5, theirs: 7.5, value: null };
    assert.equal(stockDiffText({ ...base, diff: -2.5 }), "2,5 l färre i Fältkoll");
    assert.equal(stockDiffText({ ...base, diff: 3 }), "3 l fler i Fältkoll");
  });

  it("fills the form from a profile and keeps the saved mapping for stock", () => {
    const winbas = structuredClone(DEFAULTS.config);
    winbas.stock = { columns: [{ field: "article_number", column: "Artikelnummer" }, { field: "quantity", column: "Lagersaldo" }], xml_root: "Saldon", xml_record: "Saldo" };
    const form = profileForm({ key: "winbas", label: "Winbas", note: "", config: winbas }, DEFAULTS);
    assert.equal(form.columns.stock?.quantity, "Lagersaldo");
    const payload = settingsPayload(form, DEFAULTS.fields);
    assert.ok("body" in payload);
    assert.deepEqual(payload.body.config.stock?.columns.map((c) => c.column), ["Artikelnummer", "Lagersaldo"]);
  });
});
