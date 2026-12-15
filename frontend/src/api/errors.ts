// Shared API error handling.
//
// FastAPI returns `detail` as a string for HTTPException, but as a list of
// objects for request validation errors (422). Both are turned into a
// readable message here, so `Error.message` is always human-readable.

export class ApiError extends Error {
  readonly status: number;
  readonly detail: unknown;

  constructor(message: string, status: number, detail: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.detail = detail;
  }
}

type ValidationIssue = {
  loc?: unknown;
  msg?: unknown;
};

function formatValidationIssue(issue: ValidationIssue): string | null {
  if (typeof issue.msg !== "string") return null;

  // loc is e.g. ["body", "quantity"]; the "body"/"query"/"path" prefix is
  // noise for users, the field name is useful.
  const location = Array.isArray(issue.loc)
    ? issue.loc
        .filter(
          (part) =>
            part !== "body" && part !== "query" && part !== "path"
        )
        .join(".")
    : "";

  return location ? `${location}: ${issue.msg}` : issue.msg;
}

export function formatApiErrorDetail(detail: unknown): string | null {
  if (typeof detail === "string" && detail.trim()) {
    return detail;
  }

  if (Array.isArray(detail)) {
    const issues = detail
      .map((issue) =>
        issue && typeof issue === "object"
          ? formatValidationIssue(issue as ValidationIssue)
          : null
      )
      .filter((issue): issue is string => Boolean(issue));

    if (issues.length > 0) {
      // The backend's own words are English and technical; the field
      // names help no one. Pages that know the form translate further.
      return "Någon uppgift är inte giltig. Kontrollera och försök igen.";
    }
  }

  return null;
}

// Message for a failed POST /auth/login. The backend returns a Swedish
// string for wrong credentials and a list of issues (422) when the input is
// invalid, e.g. an address the browser accepts but the backend does not.
export function loginErrorMessage(status: number, detail: unknown): string {
  if (status === 422) {
    return "Ange en giltig e-postadress och ett lösenord.";
  }
  if (typeof detail === "string" && detail.trim()) {
    return detail;
  }
  return "Inloggningen misslyckades. Försök igen.";
}

export const CONNECTION_ERROR_MESSAGE = "Kunde inte ansluta till servern.";

// No answer from the server: no network, or the connection was lost.
export class ConnectionError extends Error {
  constructor() {
    super(CONNECTION_ERROR_MESSAGE);
    this.name = "ConnectionError";
  }
}
