#!/bin/sh
# new NAME: make and save   put NAME: save from stdin   get NAME: read into a pipe or variable
# get ends with 4 only when the vault was read and has no such item. Every other failure is another code.
set -eu
if [ -z "${BW_SESSION:-}" ]; then
  [ -r "$HOME/.flicker-session" ] || { echo "vault locked: ask the owner to run flicker-unlock" >&2; exit 3; }
  BW_SESSION=$(cat "$HOME/.flicker-session"); export BW_SESSION
fi
[ -n "${2:-}" ] || { echo "usage: secret.sh new|put|get NAME" >&2; exit 2; }
# The items with exactly this name. The vault's own search also finds longer names, so it would give
# the token of flicker/tunnel-preview to someone who asked for flicker/tunnel.
found() {
  items=$(bw list items --search "$1") || { echo "the vault did not answer" >&2; return 1; }
  printf '%s' "$items" | N="$1" jq -c 'map(select(.name == env.N))'
}
case "$1" in
  get)
    all=$(found "$2") || exit 1
    case $(printf '%s' "$all" | jq length) in
      0) echo "not in the vault: $2" >&2; exit 4 ;;
      1) ;;
      *) echo "more than one in the vault: $2" >&2; exit 1 ;;
    esac
    printf '%s' "$all" | jq -er '.[0].login.password | select(. != null and . != "")' ||
      { echo "has no password in the vault: $2" >&2; exit 1; } ;;
  new|put)
    all=$(found "$2") || exit 1
    [ "$(printf '%s' "$all" | jq length)" = 0 ] || { echo "exists: $2" >&2; exit 1; }
    if [ "$1" = new ]; then v=$(openssl rand -hex 32); else v=$(cat); fi
    [ -n "$v" ] || { echo "nothing to save: $2" >&2; exit 1; }
    bw get template item | V="$v" N="$2" jq '.type=1 | .name=env.N | .notes=null | .login={password:env.V}' \
      | bw encode | bw create item >/dev/null
    echo "saved: $2" ;;
  *) echo "usage: secret.sh new|put|get NAME" >&2; exit 2 ;;
esac
