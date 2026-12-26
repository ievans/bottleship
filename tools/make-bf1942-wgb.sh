#!/usr/bin/env bash
# Turn Battlefield 1942 disc images into a .wgb. Run from a BottleShip checkout after
# `bun install --frozen-lockfile`. Follows docs/battlefield-1942.md without the 1.61b patch.
#
#   bash tools/make-bf1942-wgb.sh <iso-dir> <compat.zip> <out-dir | out.wgb>
#
# Given a folder, the bundle is written as bf1942.wgb, the name the game library looks for.
# Disc names can be overridden with CD1=, CD2=, RTR=, SW= (full paths).
# Expansions are included only if their image exists. Nothing here uses the network.
set -euo pipefail

[ $# -eq 3 ] || { sed -n '2,10p' "$0"; exit 1; }
ISO_DIR=$1 COMPAT_ZIP=$2 OUT=$3
case $OUT in *.wgb) ;; *) OUT=${OUT%/}/bf1942.wgb ;; esac
[ "$(basename "$OUT")" = bf1942.wgb ] || echo "Note: the library only titles this game when the file is named bf1942.wgb" >&2
CD1=${CD1:-$ISO_DIR/Battlefield 1942 (CD 1).iso}
CD2=${CD2:-$ISO_DIR/Battlefield 1942 (CD 2).iso}
RTR=${RTR:-$ISO_DIR/Battlefield 1942 - Road to Rome.iso}
SW=${SW:-$ISO_DIR/Battlefield 1942 - Secret Weapons.iso}

[ -f tools/make-wgb.ts ] || { echo "Run this from the bottleship checkout." >&2; exit 1; }
for f in "$CD1" "$CD2" "$COMPAT_ZIP"; do
  [ -f "$f" ] || { echo "Missing: $f" >&2; exit 1; }
done
echo "684af63a5db2a0f03396a341ec49d5aaf86d5dd99f4978b3eb1925f3c9108592  $COMPAT_ZIP" | sha256sum -c

mkdir -p -- "$(dirname "$OUT")"
work=$(mktemp -d "$(dirname "$OUT")/bf1942-work.XXXXXX")
trap 'rm -rf -- "$work"' EXIT
game=$work/game

extract_disc() {
  local name=$1; shift
  bun tools/iso-to-wgb.ts "$@" "$work/$name.wgb" --raw --exe Setup.exe
  bun tools/wgb.ts extract-dir "$work/$name.wgb" rom "$work/$name"
  rm -- "$work/$name.wgb"
}

extract_disc base "$CD1" "$CD2"
bun tools/unshield-extract.ts "$work/base/data1.hdr" "$game" --install-layout --quiet
mods=(bf1942)

add_expansion() {
  local disc=$1 mod=$2 image=$3 source=$work/$1-files dest=$game/Mods/$2 name overlay
  if [ ! -f "$image" ]; then echo "Skipping $mod, no image at $image"; return; fi
  extract_disc "$disc" "$image"
  bun tools/unshield-extract.ts "$work/$disc/data1.hdr" "$source" --quiet
  mkdir -p "$dest"
  cp -R "$source/Archives" "$source/Movies" "$source/Music" "$dest/"
  for name in init.con Mod.dll contentCrc32.con lexiconAll.dat DrvMgt.dll \
    SECDRV.SYS bfdist.vlu 00000000.016 00000000.256; do
    if [ -f "$source/$name" ]; then cp "$source/$name" "$dest/"; fi
  done
  for overlay in "$game/Patch Data/$mod" "$game/$mod"; do
    if [ -d "$overlay" ]; then cp -R "$overlay/." "$dest/"; fi
  done
  mods+=("$mod")
}
add_expansion rtr XPack1 "$RTR"
add_expansion sw XPack2 "$SW"

bun tools/zip-extract.ts "$COMPAT_ZIP" "$work/compat"
cp "$work/compat/BF1942.exe" "$game/"
for mod in "${mods[@]}"; do
  cp "$work/compat/Mods/$mod/Mod.dll" "$game/Mods/$mod/"
done

video=$game/Mods/bf1942/Settings/VideoDefault.con
sed -i 's/^\(renderer\.setFullScreen\) 1/\1 0/' "$video"
grep -q '^renderer\.setFullScreen 0' "$video" || { echo "Could not set windowed mode in $video" >&2; exit 1; }

bun tools/make-wgb.ts "$game" "$OUT" \
  --name 'Battlefield 1942' --game-id app:bf1942.mods \
  --exe BF1942.exe --os winxp --width 800 --height 600 --bpp 32 --ram 1536 \
  --app-dir-dlls 'binkw32,msvcr70,mfc70' --skip-video --args '+restart 1'
echo "Done: $OUT"
