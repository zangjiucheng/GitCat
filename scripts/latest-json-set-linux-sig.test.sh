#!/usr/bin/env bash
# Tests for latest-json-set-linux-sig.py.
#
# v1.5.1 and v1.6.0 shipped a latest.json whose x86_64 AppImage entries pointed
# at a deleted asset: the repack uploads the AppImage again with --clobber,
# which gives it a NEW asset id, and the script moved only the signature. Every
# x86_64 AppImage user's updater then got a 404. The URL has to move with the
# bytes, exactly like the signature.
set -uo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
script="$here/latest-json-set-linux-sig.py"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
fail=0

old="https://api.github.com/repos/o/r/releases/assets/100"
new="https://api.github.com/repos/o/r/releases/assets/200"
cat >"$tmp/latest.json" <<JSON
{"version":"9.9.9","platforms":{
  "linux-x86_64":          {"signature":"OLD","url":"$old"},
  "linux-x86_64-appimage": {"signature":"OLD","url":"$old"},
  "linux-x86_64-deb":      {"signature":"DEB","url":"https://api.github.com/repos/o/r/releases/assets/101"},
  "linux-x86_64-rpm":      {"signature":"RPM","url":"https://api.github.com/repos/o/r/releases/assets/102"}
}}
JSON
printf 'NEWSIG\n' >"$tmp/app.sig"

python3 "$script" "$tmp/latest.json" "$tmp/app.sig" linux-x86_64-appimage "$new" >/dev/null || { echo "FAIL: script exited non-zero"; fail=1; }

check() { # key field expected
  got="$(python3 -c "import json,sys;print(json.load(open(sys.argv[1]))['platforms'][sys.argv[2]][sys.argv[3]])" "$tmp/latest.json" "$1" "$2")"
  if [ "$got" = "$3" ]; then echo "ok   $1.$2"; else echo "FAIL $1.$2: got '$got', want '$3'"; fail=1; fi
}
check linux-x86_64-appimage signature NEWSIG
check linux-x86_64-appimage url "$new"
check linux-x86_64 signature NEWSIG
check linux-x86_64 url "$new"
check linux-x86_64-deb signature DEB
check linux-x86_64-deb url "https://api.github.com/repos/o/r/releases/assets/101"
check linux-x86_64-rpm signature RPM

# The new URL is required: a call that forgets it must fail, not quietly keep
# the dead one.
if python3 "$script" "$tmp/latest.json" "$tmp/app.sig" linux-x86_64-appimage >/dev/null 2>&1; then
  echo "FAIL: missing new-url argument was accepted"; fail=1
else
  echo "ok   missing new-url is refused"
fi

exit $fail
