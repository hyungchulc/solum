#!/bin/sh
# Synthetic negative fixture only. No personal signing, TCC or capture.
# Usage: sh native/macos-capture-attestation/test-fixture.sh /canonical/node/include
set -eu
include=${1:?Supply installed Node N-API header directory for synthetic test}
test -f "$include/node_api.h"
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
pin="$here/../macos-capture/Sources/CaptureBuildPin"
scratch=$(mktemp -d /tmp/solum-native-attest-fixture.XXXXXX)
trap 'rm -rf -- "$scratch"' EXIT HUP INT TERM
for mode in unpinned local release dual; do
  case "$mode" in
    unpinned) set -- ;;
    local) set -- '-DSOLUM_CAPTURE_LOCAL_TEAM="ABCDE12345"' ;;
    release) set -- '-DSOLUM_CAPTURE_RELEASE_TEAM="ABCDE12345"' ;;
    dual) set -- '-DSOLUM_CAPTURE_LOCAL_TEAM="ABCDE12345"' '-DSOLUM_CAPTURE_RELEASE_TEAM="ABCDE12345"' ;;
  esac
  clang -std=c11 -D_DARWIN_C_SOURCE -DNAPI_VERSION=8 -Wall -Wextra -Werror "$@" \
    -I"$include" -I"$pin/include" -bundle -undefined dynamic_lookup \
    "$here/attestation.c" "$pin/CaptureBuildPin.c" -framework Security -framework CoreFoundation -lbsm \
    -o "$scratch/$mode.node"
  node -e 'const assert=require("node:assert/strict"),a=require(process.argv[1]);
    assert.equal(a.createAuthority(0),null);assert.equal(a.createAuthority(64.5),null);
    assert.equal(a.createAuthority(64),null);assert.equal(a.current({}),false);
    assert.equal(a.bindHelper({},123,456,0),false);' "$scratch/$mode.node"
  printf '%s\n' "$mode: rejected synthetic untrusted identity/forged handle"
done
