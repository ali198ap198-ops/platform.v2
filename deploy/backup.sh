#!/bin/sh
# Backups of the Fältkoll database and uploaded files.
#
# Runs in the "backup" service of docker-compose.yml (a postgres image, so
# pg_dump matches the server version). The connection comes from the PG*
# variables; the files volume is mounted read-only at /files and the backups
# are written to /backups.
#
#   faltkoll-backup once       one backup now, then exit
#   faltkoll-backup schedule   one backup every day at BACKUP_TIME (HH:MM, TZ)
#
# Every run writes faltkoll-db-<time>.dump (pg_dump custom format, checked
# with pg_restore --list) and faltkoll-files-<time>.tar.gz, and deletes
# backups older than BACKUP_KEEP_DAYS days. A failed run leaves no partial
# file behind and exits with a non-zero status. A successful run touches
# .last-success, which the service's health check looks at.
set -eu

BACKUP_DIR="${BACKUP_DIR:-/backups}"
FILES_DIR="${FILES_DIR:-/files}"
BACKUP_TIME="${BACKUP_TIME:-02:30}"
BACKUP_KEEP_DAYS="${BACKUP_KEEP_DAYS:-14}"

log() {
    printf '%s faltkoll-backup: %s\n' "$(date '+%Y-%m-%dT%H:%M:%S%z')" "$*"
}

check_settings() {
    : "${PGHOST:?PGHOST must be set}"
    : "${PGUSER:?PGUSER must be set}"
    : "${PGDATABASE:?PGDATABASE must be set}"
    : "${PGPASSWORD:?PGPASSWORD must be set}"

    case "$BACKUP_KEEP_DAYS" in
        '' | *[!0-9]*) log "BACKUP_KEEP_DAYS must be a whole number of days"; exit 2 ;;
    esac
    case "$BACKUP_TIME" in
        [0-1][0-9]:[0-5][0-9] | 2[0-3]:[0-5][0-9]) ;;
        *) log "BACKUP_TIME must be HH:MM, for example 02:30"; exit 2 ;;
    esac
    if [ ! -d "$BACKUP_DIR" ] || [ ! -w "$BACKUP_DIR" ]; then
        log "$BACKUP_DIR is not a writable directory"
        exit 2
    fi
}

backup_once() {
    umask 077
    stamp="$(date '+%Y%m%d-%H%M%S')"
    database="$BACKUP_DIR/faltkoll-db-$stamp.dump"
    files="$BACKUP_DIR/faltkoll-files-$stamp.tar.gz"
    partial="$BACKUP_DIR/.partial-$stamp"

    trap 'rm -f "$partial.dump" "$partial.tar.gz"' EXIT

    pg_dump --format=custom --compress=6 --no-owner --file="$partial.dump"
    pg_restore --list "$partial.dump" > /dev/null
    mv "$partial.dump" "$database"
    log "database saved to $(basename "$database") ($(du -h "$database" | cut -f1))"

    if [ -d "$FILES_DIR" ]; then
        tar -C "$FILES_DIR" -czf "$partial.tar.gz" .
        gzip -t "$partial.tar.gz"
        mv "$partial.tar.gz" "$files"
        log "files saved to $(basename "$files") ($(du -h "$files" | cut -f1))"
    else
        log "no $FILES_DIR directory, so no files were saved"
    fi

    trap - EXIT
    date +%s > "$BACKUP_DIR/.last-success"

    find "$BACKUP_DIR" -maxdepth 1 -type f -name 'faltkoll-*' -mtime +"$BACKUP_KEEP_DAYS" \
        -print -delete | while read -r removed; do
        log "removed $(basename "$removed"), older than $BACKUP_KEEP_DAYS days"
    done
}

seconds_until_next_run() {
    now="$(date +%s)"
    next="$(date -d "$(date +%Y-%m-%d) $BACKUP_TIME" +%s)"
    if [ "$next" -le "$now" ]; then
        next=$((next + 86400))
    fi
    echo $((next - now))
}

schedule() {
    # Stop at once on docker compose stop, also while sleeping.
    trap 'log "stopping"; exit 0' TERM INT
    log "daily backup at $BACKUP_TIME ($(date +%Z)), keeping $BACKUP_KEEP_DAYS days"
    while :; do
        wait_seconds="$(seconds_until_next_run)"
        sleep "$wait_seconds" &
        wait $!
        # A failed run is logged and retried the next day; the container
        # keeps running so the next backup is not lost.
        if ! (backup_once); then
            log "BACKUP FAILED, see the lines above"
        fi
    done
}

case "${1:-}" in
    once)
        check_settings
        backup_once
        ;;
    schedule)
        check_settings
        schedule
        ;;
    *)
        echo "usage: faltkoll-backup once|schedule" >&2
        exit 2
        ;;
esac
