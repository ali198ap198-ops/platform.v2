// Run with: npm test  (node --test; Node strips the TypeScript types).
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { fileNameFrom, isFileType, REPORT_FORMATS } from "../src/shared/download.ts";

describe("isFileType", () => {
  it("knows the files the API sends", () => {
    for (const type of [
      "image/webp",
      "application/pdf",
      "text/csv; charset=utf-8",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Application/PDF",
      "application/xml",
      "text/xml; charset=windows-1252",
    ]) {
      assert.equal(isFileType(type), true, type);
    }
  });

  it("leaves JSON, errors and a missing type to the JSON reader", () => {
    for (const type of ["application/json", "text/plain; charset=utf-8", "", null]) {
      assert.equal(isFileType(type), false, String(type));
    }
  });
});

describe("fileNameFrom", () => {
  it("prefers the UTF-8 name, so å, ä and ö survive", () => {
    assert.equal(
      fileNameFrom(
        `attachment; filename="lagervarde-2026-12-05.xlsx"; filename*=UTF-8''lagerv%C3%A4rde%20%C3%96st.xlsx`,
      ),
      "lagervärde Öst.xlsx",
    );
  });

  it("reads a plain quoted or bare name", () => {
    assert.equal(fileNameFrom(`attachment; filename="servicerapport-1006.pdf"`), "servicerapport-1006.pdf");
    assert.equal(fileNameFrom(`attachment; filename=rapport.csv`), "rapport.csv");
    assert.equal(fileNameFrom(`attachment; filename="a \\"citat\\".pdf"`), `a "citat".pdf`);
  });

  it("falls back to the plain name when the UTF-8 name is broken", () => {
    assert.equal(fileNameFrom(`attachment; filename="ok.pdf"; filename*=UTF-8''%E0%A4%A`), "ok.pdf");
  });

  it("never returns a path", () => {
    assert.equal(fileNameFrom(`attachment; filename*=UTF-8''..%2F..%2Fetc%2Fpasswd`), "passwd");
    assert.equal(fileNameFrom(`attachment; filename="C:\\\\temp\\\\x.pdf"`), "x.pdf");
  });

  it("is empty when there is no name", () => {
    assert.equal(fileNameFrom(null), "");
    assert.equal(fileNameFrom("inline"), "");
    assert.equal(fileNameFrom(`attachment; filename=""`), "");
  });
});

describe("REPORT_FORMATS", () => {
  it("offers CSV and Excel, as the API serves them", () => {
    assert.deepEqual(
      REPORT_FORMATS.map((item) => item.format),
      ["csv", "xlsx"],
    );
  });
});
