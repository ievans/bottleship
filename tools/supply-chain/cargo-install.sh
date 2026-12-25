#!/usr/bin/env bash
# `cargo install` of a hash-checked .crate, built with the Cargo.lock it ships.
# Usage: tools/supply-chain/cargo-install.sh <downloads.json name>
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
"$here/fetch.sh" "$1" "$tmp/c.crate"
mkdir "$tmp/src"
tar -xzf "$tmp/c.crate" -C "$tmp/src" --strip-components=1
CARGO_TARGET_DIR="$tmp/target" cargo install --locked --path "$tmp/src"
