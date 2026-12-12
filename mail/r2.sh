#!/usr/bin/env bash
# Copy the mail archive to Cloudflare R2, or pull it down on another machine.
# Keys come from kay-os/.env (gitignored) if it exists, else from 1Password.
#
# Usage:
#   mail/r2.sh check    confirm the keys work and show what's in the bucket
#   mail/r2.sh push     upload new raw mail and a fresh copy of the search index
#   mail/r2.sh push you@example.com   upload only that account's raw mail
#   mail/r2.sh push-calendar          upload calendar exports (Takeout .ics), by account
#   mail/r2.sh pull     download the search index (enough to search and read mail)
#   mail/r2.sh pull --raw   also download every original .eml
#   mail/r2.sh push-contacts   upload the contacts pipeline (db, staging, page, runs)
#   mail/r2.sh pull-contacts   download it on another machine (--force to replace)
#
# Needs: rclone, and either kay-os/.env or the 1Password CLI (`op`, signed in).
# Keys: described under "Secrets" in the README.
set -euo pipefail

env_file="$(cd "$(dirname "$0")/.." && pwd)/.env"
if [ -f "$env_file" ]; then
  set -a; . "$env_file"; set +a
  export RCLONE_CONFIG_KAYR2_ACCESS_KEY_ID="$R2_ACCESS_KEY_ID"
  export RCLONE_CONFIG_KAYR2_SECRET_ACCESS_KEY="$R2_SECRET_ACCESS_KEY"
  export RCLONE_CONFIG_KAYR2_ENDPOINT="$R2_ENDPOINT"
  export KAYR2_RESOLVED=1
fi

vault="${KAYOS_OP_VAULT:-Lossless Accounts}"
item="${KAYOS_OP_ITEM:-kzjkc4imuewgr7gdorgohh4w7u}"   # "Cloudlfare kay-os-mail"
bucket_name="${KAYOS_R2_BUCKET:-kay-os-mail}"
data="${KAYMAIL_DATA:-$HOME/.local/share/kay-os/mail}"
calendar="${KAYOS_CALENDAR_DATA:-$HOME/.local/share/kay-os/calendar}"
contacts="${KAYOS_CONTACTS_DATA:-$HOME/.local/share/kay-os/contacts}"
config="${KAYMAIL_CONFIG:-$HOME/.config/kay-os/mail/accounts.toml}"

die() { echo "r2.sh: $*" >&2; exit 1; }

[ -n "${KAYR2_RESOLVED:-}" ] || command -v op >/dev/null || die "needs the 1Password CLI (op). https://developer.1password.com/docs/cli/get-started/"
if command -v rclone >/dev/null; then
  rclone=(rclone)
elif command -v nix >/dev/null; then
  rclone=(nix run nixpkgs#rclone --)
else
  die "needs rclone: 'brew install rclone' on macOS, 'sudo pacman -S rclone' on Arch/Omarchy"
fi

# rclone reads its remote from these variables; `op run` swaps each op:// reference
# for the real value, in the child process only.
ref() { echo "op://$vault/$item/$1"; }
export RCLONE_CONFIG_KAYR2_TYPE=s3
export RCLONE_CONFIG_KAYR2_PROVIDER=Cloudflare
if [ -z "${KAYR2_RESOLVED:-}" ]; then
  export RCLONE_CONFIG_KAYR2_ACCESS_KEY_ID="$(ref "Access Key ID")"
  export RCLONE_CONFIG_KAYR2_SECRET_ACCESS_KEY="$(ref "Secret Access Key")"
  export RCLONE_CONFIG_KAYR2_ENDPOINT="$(ref "S3 API Endpoint")"
fi
export RCLONE_CONFIG_KAYR2_NO_CHECK_BUCKET=true

# Resolve the keys once, then re-run this script with them in its environment
# (memory only), so a push lasting hours never stops at a second 1Password prompt.
if [ -z "${KAYR2_RESOLVED:-}" ] && [ -n "${1:-}" ]; then
  exec op run -- env KAYR2_RESOLVED=1 "$0" "$@"
fi
r2() { "${rclone[@]}" "$@"; }
# Live progress in a terminal; one summary line a minute in a log.
if [ -t 1 ]; then progress=(--progress); else progress=(--stats 1m --stats-one-line --stats-log-level NOTICE); fi
b="$bucket_name"

cmd="${1:-}"
case "$cmd" in
  check)
    echo "Bucket: $b"
    r2 size "kayr2:$b"
    ;;

  push)
    [ -d "$data/raw" ] || die "no archive at $data"
    # Raw files are named by their hash and never change, so --immutable skips
    # anything already uploaded and refuses to overwrite.
    if [ -n "${2:-}" ]; then
      [ -d "$data/raw/$2" ] || die "no archive for $2 at $data/raw/$2"
      r2 copy "$data/raw/$2" "kayr2:$b/raw/$2" --immutable --size-only \
        --transfers 64 --checkers 64 "${progress[@]}"
      echo "Pushed $2's raw mail $(date -Is)"
      exit
    fi
    r2 copy "$data/raw" "kayr2:$b/raw" --immutable --size-only \
      --transfers 64 --checkers 64 "${progress[@]}"
    # Snapshot the index first: a sync may be writing to it right now.
    snap="$(mktemp -d)"
    trap 'rm -rf "$snap"' EXIT
    python3 -c 'import sqlite3,sys; s=sqlite3.connect(sys.argv[1]); d=sqlite3.connect(sys.argv[2]); s.backup(d); d.close()' \
      "$data/index.sqlite" "$snap/index.sqlite"
    r2 copyto "$snap/index.sqlite" "kayr2:$b/index/index.sqlite" "${progress[@]}"
    echo "Pushed $(date -Is)"
    ;;

  push-calendar)
    # Exports are filed as <account>/takeout/<export-date>/ and never change once
    # downloaded, so, like raw mail, they're only ever added: --immutable refuses to
    # overwrite. A newer export is a new dated folder.
    [ -d "$calendar" ] || die "no calendar exports at $calendar"
    r2 copy "$calendar" "kayr2:$b/calendar" --immutable --size-only \
      --exclude "*.tmp" --transfers 16 "${progress[@]}"
    echo "Pushed calendar exports $(date -Is)"
    ;;

  push-contacts)
    # The contacts pipeline changes as it runs, so this is a mirror, not add-only:
    # contacts/latest/ is replaced each push, and the database is also kept as a
    # dated copy so a bad push never loses paid lookups or saved decisions.
    [ -f "$contacts/contacts.sqlite" ] || die "no contacts database at $contacts"
    snap="$(mktemp -d)"
    trap 'rm -rf "$snap"' EXIT
    python3 -c 'import sqlite3,sys; s=sqlite3.connect(sys.argv[1]); d=sqlite3.connect(sys.argv[2]); s.backup(d); d.close()' \
      "$contacts/contacts.sqlite" "$snap/contacts.sqlite"
    stamp="$(date +%Y%m%d-%H%M%S)"
    r2 copyto "$snap/contacts.sqlite" "kayr2:$b/contacts/latest/contacts.sqlite" "${progress[@]}"
    r2 copyto "$snap/contacts.sqlite" "kayr2:$b/contacts/snapshots/$stamp/contacts.sqlite" "${progress[@]}"
    for d in staging page runs; do
      if [ -d "$contacts/$d" ]; then r2 sync "$contacts/$d" "kayr2:$b/contacts/latest/$d" "${progress[@]}"; fi
    done
    echo "Pushed contacts $(date -Is) (snapshot $stamp)"
    ;;

  pull-contacts)
    # Refuse to replace a local database unless asked: it may hold newer
    # decisions or lookups than the bucket.
    if [ -f "$contacts/contacts.sqlite" ] && [ "${2:-}" != "--force" ]; then
      die "$contacts/contacts.sqlite exists; push it first, or pass --force to replace it"
    fi
    mkdir -p "$contacts" && chmod 700 "$contacts"
    rm -f "$contacts/contacts.sqlite-wal" "$contacts/contacts.sqlite-shm"
    r2 copy "kayr2:$b/contacts/latest" "$contacts" "${progress[@]}"
    chmod -R go-rwx "$contacts"
    echo "Pulled contacts to $contacts. Review: cd dashboard && pnpm install && pnpm dev"
    ;;

  pull)
    # A machine that syncs mail owns its index; pulling would overwrite it.
    [ -e "$config" ] && die "this machine syncs mail ($config exists); pull is for machines that only read"
    mkdir -p "$data" && chmod 700 "$data"
    r2 copyto "kayr2:$b/index/index.sqlite" "$data/index.sqlite" "${progress[@]}"
    chmod 600 "$data/index.sqlite"
    if [ "${2:-}" = "--raw" ]; then
      r2 copy "kayr2:$b/raw" "$data/raw" --immutable --size-only --transfers 64 "${progress[@]}"
    fi
    echo "Pulled to $data. Try: python3 mail/kaymail.py search 'invoice'"
    ;;

  *)
    sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'
    exit 1
    ;;
esac
