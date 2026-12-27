#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
BUILD_DIR="${BS_VORBIS_BUILD_DIR:-$PROJECT_ROOT/.build-vorbis}"
ZIG="${ZIG:-zig}"
OUT_TS="$PROJECT_ROOT/packages/formats/src/audio/vorbis-wasm.generated.ts"

mkdir -p "$BUILD_DIR"
"$PROJECT_ROOT/tools/supply-chain/fetch.sh" stb_vorbis "$BUILD_DIR/stb_vorbis.c"

"$ZIG" version
"$ZIG" cc -target wasm32-wasi -O2 -mexec-model=reactor -I"$BUILD_DIR" \
    -o "$BUILD_DIR/vorbis-decoder.wasm" "$SCRIPT_DIR/vorbis_api.c" -Wl,--strip-all

{
    echo "export const VORBIS_DECODER_WASM_BASE64 ="
    echo "    \"$(base64 -w0 "$BUILD_DIR/vorbis-decoder.wasm")\";"
} > "$OUT_TS"
sha256sum "$BUILD_DIR/vorbis-decoder.wasm"
wc -c "$BUILD_DIR/vorbis-decoder.wasm" "$OUT_TS"
