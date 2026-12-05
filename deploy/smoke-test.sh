#!/bin/sh
# Checks a running Fältkoll stack from the outside, through Caddy and HTTPS.
# Used by CI against SITE_DOMAIN=localhost, and useful after a deployment:
#
#   deploy/smoke-test.sh                 against SITE_DOMAIN from .env
#   SMOKE_CREATE_TENANT=1 deploy/smoke-test.sh
#                                        also creates a throwaway tenant and
#                                        signs in (test servers only)
#
# Run from the directory with docker-compose.yml. Exits non-zero on the
# first failed check.
set -eu

ENV_FILE="${ENV_FILE:-.env}"
if [ -z "${SITE_DOMAIN:-}" ] && [ -f "$ENV_FILE" ]; then
    SITE_DOMAIN="$(sed -n 's/^SITE_DOMAIN=//p' "$ENV_FILE" | tail -n 1)"
fi
: "${SITE_DOMAIN:?SITE_DOMAIN is not set}"
HTTPS_PORT="${HTTPS_PORT:-443}"
HTTP_PORT="${HTTP_PORT:-80}"
BASE="https://$SITE_DOMAIN:$HTTPS_PORT"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# Caddy uses its own certificate authority for localhost; trust it here.
CURL="curl --silent --show-error --max-time 20"
if [ "$SITE_DOMAIN" = "localhost" ]; then
    docker compose exec -T web cat /data/caddy/pki/authorities/local/root.crt > "$work/root.crt"
    CURL="$CURL --cacert $work/root.crt"
fi

pass() { printf 'ok   %s\n' "$*"; }
fail() { printf 'FAIL %s\n' "$*" >&2; exit 1; }

status_of() { $CURL -o /dev/null -w '%{http_code}' "$@"; }

expect_header() {
    grep -qi "^$1: $2" "$work/headers" || fail "$3: header $1 is not $2"
}

# 1. The API is up, connected to the database and fully migrated.
ready=""
for _ in $(seq 1 60); do
    ready="$(status_of "$BASE/api/health/ready" || true)"
    [ "$ready" = "200" ] && break
    sleep 2
done
[ "$ready" = "200" ] || fail "/api/health/ready answered $ready"
pass "/api/health/ready answers 200 over HTTPS"

# 2. Plain http is redirected to https.
redirect="$($CURL -o /dev/null -w '%{http_code} %{redirect_url}' "http://$SITE_DOMAIN:$HTTP_PORT/")"
case "$redirect" in
    30[178]\ https://*) pass "http redirects to https" ;;
    *) fail "http answered '$redirect'" ;;
esac

# 3. The app, with its security headers, also on paths inside the app.
$CURL -D "$work/headers" -o "$work/index.html" "$BASE/"
grep -q '<div id="root">' "$work/index.html" || fail "the app's index.html was not served"
expect_header Strict-Transport-Security "max-age=31536000" "the app"
expect_header Content-Security-Policy "default-src 'self'" "the app"
expect_header X-Frame-Options DENY "the app"
if grep -qi '^server:' "$work/headers"; then fail "the app reveals a Server header"; fi
[ "$(status_of "$BASE/arbetsordrar/123")" = "200" ] || fail "a path inside the app did not get index.html"
pass "the app is served with HSTS, CSP and frame protection"

# 4. The API's own headers, and no interactive docs in production.
$CURL -D "$work/headers" -o /dev/null "$BASE/api/health"
grep -qi '^x-request-id: ' "$work/headers" || fail "the API sent no X-Request-ID"
expect_header X-Content-Type-Options nosniff "the API"
[ "$(status_of "$BASE/api/docs")" = "404" ] || fail "/api/docs is reachable in production"
[ "$(status_of "$BASE/api/openapi.json")" = "404" ] || fail "/api/openapi.json is reachable in production"
pass "the API sends a request id and security headers, docs are off"

# 5. A protected endpoint refuses an anonymous caller.
[ "$(status_of "$BASE/api/auth/me")" = "401" ] || fail "/api/auth/me did not answer 401 without a token"
pass "protected endpoints answer 401 without a token"

if [ "${SMOKE_CREATE_TENANT:-0}" != "1" ]; then
    echo "All checks passed."
    exit 0
fi

# 6. A tenant created with the admin command can sign in, and the refresh
#    cookie is Secure, HttpOnly and limited to /api/auth.
suffix="$(date +%s)"
email="smoke-$suffix@example.com"
password="$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')"
printf '%s\n' "$password" | docker compose exec -T backend python -m app.manage create-tenant \
    --name "Smoke $suffix" --slug "smoke-$suffix" --admin-email "$email" > /dev/null \
    || fail "python -m app.manage create-tenant failed"
pass "a tenant and its administrator were created with app.manage"

printf '{"email":"%s","password":"%s"}' "$email" "$password" > "$work/login.json"
$CURL -D "$work/headers" -c "$work/cookies" -o "$work/token.json" \
    -H 'Content-Type: application/json' --data @"$work/login.json" "$BASE/api/auth/login"
grep -q '"access_token"' "$work/token.json" || fail "login failed: $(cat "$work/token.json")"
cookie="$(grep -i '^set-cookie: faltkoll_refresh=' "$work/headers" || true)"
for flag in "Secure" "HttpOnly" "Path=/api/auth" "SameSite=strict"; do
    printf '%s' "$cookie" | grep -qi "$flag" || fail "the refresh cookie lacks $flag: $cookie"
done
pass "login works and the refresh cookie is Secure, HttpOnly, SameSite=Strict, Path=/api/auth"

token="$(sed 's/.*"access_token":"\([^"]*\)".*/\1/' "$work/token.json")"
me="$($CURL -H "Authorization: Bearer $token" "$BASE/api/auth/me")"
printf '%s' "$me" | grep -q "\"$email\"" || fail "/api/auth/me did not return the user: $me"
pass "the access token works through the proxy"

$CURL -b "$work/cookies" -c "$work/cookies" -o "$work/refreshed.json" -X POST "$BASE/api/auth/refresh"
grep -q '"access_token"' "$work/refreshed.json" || fail "refresh failed: $(cat "$work/refreshed.json")"
pass "the refresh cookie gives a new access token"

echo "All checks passed."
