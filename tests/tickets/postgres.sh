#!/bin/sh
# Use a private, disposable Unix socket. Never connect to a configured Supabase instance.
set -eu
cd "$(dirname "$0")/../.."
unset PGHOST PGHOSTADDR PGDATABASE PGSERVICE PGSERVICEFILE PGOPTIONS PGPASSFILE PGUSER PGPORT
umask 077
dir=$(mktemp -d /tmp/gms-tickets.XXXXXXXX)
cleanup(){
  if [ -e "$dir/db/postmaster.pid" ]; then
    pg_ctl -D "$dir/db" -m fast -w stop >/dev/null || return 1
  fi
  case "$dir" in /tmp/gms-tickets.????????) rm -rf "$dir";; esac
}
trap cleanup EXIT
initdb --no-locale -E UTF8 --auth-local=trust --auth-host=reject -U gms_local -D "$dir/db" >/dev/null
pg_ctl -D "$dir/db" -l "$dir/log" -o "-c listen_addresses='' -k $dir" -w start
psql -X -h "$dir" -U gms_local -d postgres -v ON_ERROR_STOP=1 \
  -f tests/tickets/fixture.sql -f supabase/migration_gms_tickets.sql -f tests/tickets/verify.sql
