// Run with: npm test  (node --test; Node strips the TypeScript types).
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { canSend, describeBrowser, feedbackFields, feedbackListPath, type FeedbackContext } from "../src/feedback/feedback.ts";

const CONTEXT: FeedbackContext = {
  page: "/jobb/42",
  role: "technician",
  appVersion: "8dba2d7 2026-12-07",
  userAgent: "x",
  screen: "390x844",
};

describe("feedbackFields", () => {
  it("sends the text trimmed with the page, version and screen", () => {
    const fields = feedbackFields({ kind: "problem", message: "  Spara gör inget \n", image: null }, CONTEXT);
    assert.deepEqual(fields, [
      ["kind", "problem"],
      ["message", "Spara gör inget"],
      ["page", "/jobb/42"],
      ["app_version", "8dba2d7 2026-12-07"],
      ["screen", "390x844"],
    ]);
  });

  it("cuts a long address to what the server keeps", () => {
    const fields = feedbackFields({ kind: "idea", message: "a", image: null }, { ...CONTEXT, page: `/${"x".repeat(400)}` });
    assert.equal(fields.find(([name]) => name === "page")?.[1].length, 300);
  });
});

describe("canSend", () => {
  it("needs some text, but not too much", () => {
    assert.equal(canSend({ kind: "problem", message: "   ", image: null }), false);
    assert.equal(canSend({ kind: "problem", message: "Hej", image: null }), true);
    assert.equal(canSend({ kind: "problem", message: "x".repeat(4001), image: null }), false);
  });
});

describe("describeBrowser", () => {
  it("names the browser and the system", () => {
    assert.equal(
      describeBrowser("Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"),
      "Chrome 131 på Android",
    );
    assert.equal(
      describeBrowser("Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1"),
      "Safari 18.1 på iPhone",
    );
    assert.equal(
      describeBrowser("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0"),
      "Edge 131 på Windows",
    );
    assert.equal(describeBrowser("Mozilla/5.0 (Macintosh; Intel Mac OS X 14.1; rv:133.0) Gecko/20100101 Firefox/133.0"), "Firefox 133 på Mac");
    assert.equal(describeBrowser(null), "Okänd webbläsare");
  });
});

describe("feedbackListPath", () => {
  it("asks for one status or all", () => {
    assert.equal(feedbackListPath("new"), "/feedback?status=new");
    assert.equal(feedbackListPath(null), "/feedback");
  });
});
