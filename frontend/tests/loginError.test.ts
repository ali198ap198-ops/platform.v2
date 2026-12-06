// Run with: npm test  (node --test; Node strips the TypeScript types).
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { loginErrorMessage } from "../src/api/errors.ts";

describe("loginErrorMessage", () => {
  it("shows the backend's message for wrong credentials", () => {
    assert.equal(
      loginErrorMessage(401, "Felaktig e-postadress eller lösenord."),
      "Felaktig e-postadress eller lösenord.",
    );
  });

  it("never shows [object Object] for a 422 validation list", () => {
    const detail = [{ type: "value_error", loc: ["body", "email"], msg: "value is not a valid email address" }];
    const message = loginErrorMessage(422, detail);
    assert.equal(message, "Ange en giltig e-postadress och ett lösenord.");
    assert.doesNotMatch(message, /object Object/);
  });

  it("falls back to a generic message when there is no readable detail", () => {
    for (const detail of [undefined, null, "", "   ", { error: "x" }]) {
      assert.equal(loginErrorMessage(500, detail), "Inloggningen misslyckades. Försök igen.");
    }
  });
});
