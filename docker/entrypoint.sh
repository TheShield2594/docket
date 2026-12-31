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
  # Once, now. The worker does it every hour.
  clean-up) script cleanup ;;
  storage-to-s3) script storage-to-s3 ;;
  *) exec "$@" ;;
esac
