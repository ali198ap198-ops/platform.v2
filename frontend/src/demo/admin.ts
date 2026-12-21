// Signing in, the users and the audit log, as backend/app/security and
// backend/app/audit answer them.
//
// The demo has no secrets to protect: a signed-in browser holds a token
// that names the user, and the "refresh cookie" is the user id kept in this
// browser (install.ts). What is checked is what the backend checks: the
// password, that the account is active, the role on every request and the
// rules for who may change which user.

import { companyManagedRoles, type UserRole } from "../shared/roles.ts";
import {
  Fail,
  TENANT_ID,
  forbidden,
  newId,
  record,
  type Body,
  type State,
  type User,
} from "./core.ts";

const TOKEN_PREFIX = "demo.";
// The backend's ACCESS_TOKEN_MINUTES default.
const ACCESS_TOKEN_SECONDS = 15 * 60;
const MIN_PASSWORD_LENGTH = 12;
const MAX_PASSWORD_LENGTH = 128;

export const WRONG_CREDENTIALS = "Felaktig e-postadress eller lösenord.";
export const SESSION_ENDED = "Sessionen har gått ut. Logga in igen.";
const NO_ACCESS = "Du saknar behörighet.";

const ROLES: readonly UserRole[] = ["platform_admin", "customer_admin", "workshop_manager", "office", "warehouse", "technician", "viewer"];

// The roles the company's own user administrator manages (COMPANY_USER_ADMINS),
// or null for someone who is not one.
function managed(actor: User): readonly UserRole[] | null {
  return companyManagedRoles(actor.role);
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function unauthorized(detail: string): Fail {
  return new Fail(401, detail);
}

function bodyIssue(field: string | null, msg: string, type = "value_error"): Fail {
  return new Fail(422, [{ loc: field ? ["body", field] : ["body"], msg, type }]);
}

function emailField(body: Body, field = "email"): string {
  const value = body[field];
  if (typeof value !== "string") throw bodyIssue(field, "Field required", "missing");
  const email = value.trim().toLowerCase();
  if (!EMAIL.test(email)) {
    throw bodyIssue(field, "value is not a valid email address: An email address must have an @-sign.");
  }
  return email;
}

function passwordField(body: Body, field: string, minLength = 0): string {
  const value = body[field];
  if (typeof value !== "string") throw bodyIssue(field, "Field required", "missing");
  if (value.length < minLength) throw bodyIssue(field, `String should have at least ${minLength} character`);
  if (value.length > MAX_PASSWORD_LENGTH) {
    throw bodyIssue(field, `String should have at most ${MAX_PASSWORD_LENGTH} characters`);
  }
  return value;
}

function roleField(body: Body): UserRole {
  const value = body.role;
  if (typeof value !== "string" || !ROLES.includes(value as UserRole)) {
    throw bodyIssue("role", `Input should be ${ROLES.map((role) => `'${role}'`).join(", ")}`, "enum");
  }
  return value as UserRole;
}

/** Why `password` is not acceptable as a new password, or null
 * (backend/app/security/schemas.py password_problem). */
export function passwordProblem(password: string, email: string | null): string | null {
  if (password.length < MIN_PASSWORD_LENGTH) return `Lösenordet måste ha minst ${MIN_PASSWORD_LENGTH} tecken.`;
  if (password.length > MAX_PASSWORD_LENGTH) return `Lösenordet får ha högst ${MAX_PASSWORD_LENGTH} tecken.`;
  if (new Set(password).size < 4) return "Lösenordet är för enkelt.";
  if (email && password.toLowerCase().includes((email.split("@")[0] ?? "").toLowerCase())) {
    return "Lösenordet får inte innehålla e-postadressen.";
  }
  return null;
}

export function userResponse(user: User) {
  return { id: user.id, email: user.email, role: user.role, tenant_id: TENANT_ID, is_active: user.is_active };
}

function tokenFor(user: User) {
  return { access_token: `${TOKEN_PREFIX}${user.id}`, token_type: "bearer", expires_in: ACCESS_TOKEN_SECONDS };
}

/** The active user a token belongs to, or 401 (dependencies.user_from_token). */
export function userFromToken(state: State, token: string | null): User {
  if (!token) throw unauthorized("Autentisering krävs.");
  if (!token.startsWith(TOKEN_PREFIX)) throw unauthorized("Ogiltig eller utgången token.");
  const user = state.users.find((each) => each.id === token.slice(TOKEN_PREFIX.length));
  if (!user || !user.is_active) throw unauthorized("Användaren finns inte eller är inaktiv.");
  return user;
}

/** POST /auth/login. Returns the token and the user, whose id the caller
 * keeps as the refresh cookie. */
export function login(state: State, body: Body) {
  const email = emailField(body);
  const password = passwordField(body, "password", 1);
  const user = state.users.find((each) => each.email === email);
  if (!user || !user.is_active || user.password !== password) throw unauthorized(WRONG_CREDENTIALS);
  return { user, body: tokenFor(user) };
}

/** POST /auth/refresh with the cookie's user id. */
export function refresh(state: State, userId: string | null) {
  const user = userId ? state.users.find((each) => each.id === userId) : undefined;
  if (!user || !user.is_active) throw unauthorized(SESSION_ENDED);
  return tokenFor(user);
}

/** POST /auth/password: your own password. */
export function changeOwnPassword(state: State, user: User, body: Body) {
  const current = passwordField(body, "current_password", 1);
  const next = passwordField(body, "new_password");
  const problem = passwordProblem(next, user.email);
  if (problem) throw new Fail(422, problem);
  if (current !== user.password) throw forbidden("Nuvarande lösenord stämmer inte.");
  user.password = next;
  record(state, "user.password_changed", user.id, "user", user.id, { email: user.email });
  return tokenFor(user);
}

function requireAdmin(actor: User) {
  if (!managed(actor) && actor.role !== "platform_admin") throw forbidden(NO_ACCESS);
}

function target(state: State, userId: string): User {
  const user = state.users.find((each) => each.id === userId);
  if (!user) throw new Fail(404, "Användaren hittades inte.");
  return user;
}

function requireManaged(actor: User, user: User) {
  const roles = managed(actor);
  if (roles && !roles.includes(user.role)) {
    throw forbidden("Du får inte ändra denna användare.");
  }
}

/** GET /users. */
export function listUsers(state: State, actor: User) {
  if (!managed(actor) && actor.role !== "platform_admin") {
    throw forbidden("Du saknar behörighet att lista användare.");
  }
  return state.users.map(userResponse);
}

/** POST /users. A customer administrator creates tenant roles in their own
 * tenant only. */
export function createUser(state: State, actor: User, body: Body) {
  const email = emailField(body);
  const password = passwordField(body, "password");
  const role = roleField(body);
  const problem = passwordProblem(password, email);
  if (problem) throw bodyIssue(null, `Value error, ${problem}`);
  const roles = managed(actor);
  if (roles) {
    if (!roles.includes(role)) throw forbidden("Du får inte skapa denna användarroll.");
  } else if (actor.role === "platform_admin") {
    if (role === "platform_admin") {
      throw new Fail(400, "Plattformsadministratörer får inte tillhöra en kundmiljö.");
    }
  } else {
    throw forbidden("Du saknar behörighet att skapa användare.");
  }
  if (state.users.some((each) => each.email === email)) throw new Fail(409, "Användaren finns redan.");
  const user: User = { id: newId(), email, role, is_active: true, password };
  state.users.push(user);
  record(state, "user.created", actor.id, "user", user.id, { email, role });
  return userResponse(user);
}

/** PATCH /users/{id}/role. Takes effect at once. */
// A company never loses its last active administrator (users_router.py).
function keepOneAdmin(state: State, user: User) {
  if (user.role !== "customer_admin" || !user.is_active) return;
  if (!state.users.some((other) => other.id !== user.id && other.role === "customer_admin" && other.is_active)) {
    throw new Fail(409, "Företaget måste ha minst en aktiv administratör. Gör någon annan till administratör först.");
  }
}

export function changeRole(state: State, actor: User, userId: string, body: Body) {
  requireAdmin(actor);
  const role = roleField(body);
  if (actor.id === userId) throw forbidden("Du får inte ändra din egen roll.");
  const user = target(state, userId);
  requireManaged(actor, user);
  const roles = managed(actor);
  if (roles && !roles.includes(role)) {
    throw forbidden("Du får inte tilldela denna roll.");
  }
  if (actor.role === "platform_admin" && role === "platform_admin") {
    throw new Fail(400, "Plattformsadministratörer får inte tillhöra en kundmiljö.");
  }
  if (role !== "customer_admin") keepOneAdmin(state, user);
  if (user.role !== role) {
    record(state, "user.role_changed", actor.id, "user", user.id, { email: user.email, from: user.role, to: role });
    user.role = role;
  }
  return userResponse(user);
}

/** PATCH /users/{id}/status. A deactivated user's token stops working at
 * once, since the account is read on every request. */
export function changeStatus(state: State, actor: User, userId: string, body: Body) {
  requireAdmin(actor);
  if (typeof body.is_active !== "boolean") {
    throw bodyIssue("is_active", "Input should be a valid boolean", "bool_type");
  }
  const active = body.is_active;
  if (actor.id === userId && !active) throw forbidden("Du får inte inaktivera ditt eget konto.");
  const user = target(state, userId);
  requireManaged(actor, user);
  if (!active) keepOneAdmin(state, user);
  if (user.is_active !== active) {
    record(state, active ? "user.activated" : "user.deactivated", actor.id, "user", user.id, { email: user.email });
    user.is_active = active;
  }
  return userResponse(user);
}

/** POST /users/{id}/password: a new password for someone who forgot theirs. */
export function resetPassword(state: State, actor: User, userId: string, body: Body) {
  requireAdmin(actor);
  const password = passwordField(body, "new_password");
  if (actor.id === userId) throw forbidden("Byt ditt eget lösenord under Mitt konto.");
  const user = target(state, userId);
  requireManaged(actor, user);
  const problem = passwordProblem(password, user.email);
  if (problem) throw new Fail(422, problem);
  user.password = password;
  record(state, "user.password_reset", actor.id, "user", user.id, { email: user.email });
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function queryIssue(field: string, msg: string, type: string): Fail {
  return new Fail(422, [{ loc: ["query", field], msg, type }]);
}

/** GET /audit-log: newest first, with the backend's filters. */
export function auditLog(state: State, query: URLSearchParams) {
  const limitText = query.get("limit");
  const limit = limitText === null ? 50 : Number(limitText);
  if (!Number.isInteger(limit)) throw queryIssue("limit", "Input should be a valid integer", "int_parsing");
  if (limit < 1) throw queryIssue("limit", "Input should be greater than or equal to 1", "greater_than_equal");
  if (limit > 200) throw queryIssue("limit", "Input should be less than or equal to 200", "less_than_equal");

  const beforeText = query.get("before");
  const before = beforeText ? Date.parse(beforeText) : null;
  if (before !== null && Number.isNaN(before)) {
    throw queryIssue("before", "Input should be a valid datetime", "datetime_from_date_parsing");
  }
  const actions = query.getAll("action");
  const entityType = query.get("entity_type");
  if (entityType && entityType.length > 32) {
    throw queryIssue("entity_type", "String should have at most 32 characters", "string_too_long");
  }
  const entityId = query.get("entity_id");
  if (entityId && !UUID.test(entityId)) throw queryIssue("entity_id", "Input should be a valid UUID", "uuid_parsing");

  const emails = new Map(state.users.map((user) => [user.id, user.email]));
  return state.audit
    .filter((entry) => before === null || Date.parse(entry.created_at) < before)
    .filter((entry) => actions.length === 0 || actions.includes(entry.action))
    .filter((entry) => !entityType || entry.entity_type === entityType)
    .filter((entry) => !entityId || entry.entity_id === entityId)
    .sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0))
    .slice(0, limit)
    .map((entry) => ({
      id: entry.id,
      created_at: entry.created_at,
      tenant_id: TENANT_ID,
      actor_id: entry.actor_id,
      actor_email: entry.actor_id ? (emails.get(entry.actor_id) ?? null) : null,
      action: entry.action,
      entity_type: entry.entity_type,
      entity_id: entry.entity_id,
      details: entry.details,
      request_id: entry.request_id ?? null,
    }));
}
