#!/bin/sh
# Writes .env for compose.yaml, with new secrets. Never changes one that's there.
#   docker/setup.sh docket.example.org     with a certificate, for a name that points here
#   docker/setup.sh                        only on this machine, at http://localhost:3000
set -eu
cd "$(dirname "$0")/.."
if [ -e .env ]; then
  echo ".env is here already. Change it by hand: new secrets would lock you out of what's saved." >&2
  exit 1
fi
domain=${1:-}
case "$domain" in *[!a-zA-Z0-9.-]*) echo "Give only the name, like docket.example.org." >&2; exit 1 ;; esac
secret() { od -An -N32 -tx1 /dev/urandom | tr -d ' \n'; }
umask 077
{
  echo "# Keep this file safe, and back it up: without it, saved passwords and tokens can't be read."
  if [ -n "$domain" ]; then
    echo "DOMAIN=$domain"
    echo "APP_URL=https://$domain"
    echo "# Starts Caddy too, which gets the certificate. Take this out to use a proxy of your own."
    echo "COMPOSE_PROFILES=https"
  else
    echo "APP_URL=http://localhost:3000"
  fi
  echo
  for name in POSTGRES_PASSWORD SESSION_SECRET STORAGE_SECRET SPAM_SECRET MAIL_SECRET; do echo "$name=$(secret)"; done
  echo
  echo "# Anything else in .env.example can be set here too, such as mail or calls."
} > .env
echo "Wrote .env. Next: docker compose up -d --build"
