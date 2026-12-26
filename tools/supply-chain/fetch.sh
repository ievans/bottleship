#!/usr/bin/env bash
# Fetch one entry of downloads.json and refuse it unless its sha256 matches.
# Usage: tools/supply-chain/fetch.sh <name> <destination file>
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
url=$(jq -er --arg n "$1" '.[$n].url' "$here/downloads.json")
sum=$(jq -er --arg n "$1" '.[$n].sha256' "$here/downloads.json")
[ -f "$2" ] || curl --proto '=https' --tlsv1.2 -fsSL --retry 3 -o "$2" "$url"
echo "$sum  $2" | sha256sum -c - >/dev/null || { echo "$1: sha256 mismatch, deleting $2" >&2; rm -f "$2"; exit 1; }
