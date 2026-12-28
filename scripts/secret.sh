#!/bin/sh
# new NAME: make and save   put NAME: save from stdin   get NAME: read into a pipe or variable
set -eu
if [ -z "${BW_SESSION:-}" ]; then
  [ -r "$HOME/.flicker-session" ] || { echo "vault locked: ask the owner to run flicker-unlock" >&2; exit 3; }
  BW_SESSION=$(cat "$HOME/.flicker-session"); export BW_SESSION
fi
case "$1" in
  get) bw get password "$2" ;;
  new|put)
    if bw get item "$2" >/dev/null 2>&1; then echo "exists: $2" >&2; exit 1; fi
    if [ "$1" = new ]; then v=$(openssl rand -hex 32); else v=$(cat); fi
    bw get template item | V="$v" N="$2" jq '.type=1 | .name=env.N | .notes=null | .login={password:env.V}' \
      | bw encode | bw create item >/dev/null
    echo "saved: $2" ;;
  *) echo "usage: secret.sh new|put|get NAME" >&2; exit 2 ;;
esac
