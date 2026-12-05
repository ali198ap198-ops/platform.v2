#!/bin/sh
# Restores a backup made by backup.sh: the database and the uploaded files.
# Everything written after the backup is lost. See docs/drift.md:
#
#   docker compose stop web backend backup
#   docker compose run --rm --no-deps -v faltkoll_files:/restore-files \
#       backup sh /usr/local/bin/faltkoll-restore 20261205-023000
#   docker compose up -d
#
# The argument is the time in the backup's file names
# (faltkoll-db-<time>.dump and faltkoll-files-<time>.tar.gz). The database
# is restored in one transaction: if anything fails, it is left as it was.
set -eu

BACKUP_DIR="${BACKUP_DIR:-/backups}"
FILES_DIR="${RESTORE_FILES_DIR:-/restore-files}"

log() {
    printf '%s faltkoll-restore: %s\n' "$(date '+%Y-%m-%dT%H:%M:%S%z')" "$*"
}

stamp="${1:-}"
case "$stamp" in
    [0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]-[0-9][0-9][0-9][0-9][0-9][0-9]) ;;
    *)
        echo "usage: faltkoll-restore <YYYYMMDD-HHMMSS>" >&2
        echo "backups in $BACKUP_DIR:" >&2
        find "$BACKUP_DIR" -maxdepth 1 -name 'faltkoll-db-*.dump' \
            | sed -n 's#^.*/faltkoll-db-\(.*\)\.dump$#  \1#p' | sort >&2
        exit 2
        ;;
esac

: "${PGHOST:?PGHOST must be set}"
: "${PGUSER:?PGUSER must be set}"
: "${PGDATABASE:?PGDATABASE must be set}"

database="$BACKUP_DIR/faltkoll-db-$stamp.dump"
files="$BACKUP_DIR/faltkoll-files-$stamp.tar.gz"

[ -f "$database" ] || { log "$database does not exist"; exit 2; }
pg_restore --list "$database" > /dev/null
if [ -f "$files" ]; then
    gzip -t "$files"
    if [ ! -d "$FILES_DIR" ]; then
        log "mount the files volume at $FILES_DIR (see the usage at the top of this script)"
        exit 2
    fi
fi

connections="$(psql -Atc "select count(*) from pg_stat_activity
    where datname = current_database() and pid <> pg_backend_pid()")"
if [ "$connections" != "0" ]; then
    log "$connections other connection(s) to $PGDATABASE: stop web, backend and backup first"
    exit 2
fi

log "restoring the database from $(basename "$database")"
pg_restore --clean --if-exists --no-owner --exit-on-error --single-transaction \
    --dbname="$PGDATABASE" "$database"
log "database restored, at migration $(psql -Atc 'select version_num from alembic_version')"

if [ -f "$files" ]; then
    find "$FILES_DIR" -mindepth 1 -delete
    tar -C "$FILES_DIR" -xzf "$files"
    log "files restored from $(basename "$files")"
else
    log "no $(basename "$files"), so the files were left as they are"
fi
