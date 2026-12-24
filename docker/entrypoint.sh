#!/bin/sh
# What a container does: web, worker, migrate, clean-up, push-keys, or people and its arguments.
set -e
cd /app/apps/web
script() {
  name=$1
  shift
  exec node --import tsx "scripts/$name.ts" "$@"
}
case "$1" in
  web) exec node node_modules/next/dist/bin/next start --hostname 0.0.0.0 --port 3000 ;;
  worker | migrate | push-keys) script "$1" ;;
  people)
    shift
    script people "$@"
    ;;
  clean-up)
    # Every hour, until it's told to stop.
    trap 'exit 0' TERM INT
    while true; do
      node --import tsx scripts/cleanup.ts || echo "Clean-up failed. Trying again in an hour." >&2
      sleep 3600 &
      wait $!
    done
    ;;
  *) exec "$@" ;;
esac
