# Battlefield 1942 bundles

Build a WGB from an owned Battlefield 1942 install. One bundle can contain the base game,
both official expansions, and the Desert Combat and Galactic Conquest mods.

## Prepare the install folder

1. Install Battlefield 1942 from your discs. Install **The Road to Rome** and **Secret Weapons
   of WWII** into the same folder if you want them. Their content goes under `Mods/XPack1`
   and `Mods/XPack2`.
2. Update the install to 1.61b. The [official incremental patch][official-patch] expects
   1.6.19. On macOS, you can also [stage the four disc images with BottleShip tools](#stage-from-disc-images).
3. Copy the install to a staging folder. The stock retail executable, including the official
   1.61b executable, displayed a SafeDisc startup error in BottleShip. The tested build used
   `BF1942.exe` and the matching `Mod.dll` files from the
   [community compatibility archive][compat-archive]. Copy the executable to the staging
   root and the DLLs into the corresponding `Mods/bf1942`, `Mods/XPack1`, and `Mods/XPack2`
   folders for the content you installed. Keep the rest of the game files from your install.
4. In `Mods/bf1942/Settings/VideoDefault.con`, set `renderer.setFullScreen 0` for the
   tested windowed setup.

### Add the community mods

- **Desert Combat Final (0.8).** Run the [Desert Combat 0.7 full installer][dc07] first,
  then the [Final client update][dc-final], pointing both at the same Battlefield 1942
  install. Copy both `Mods/DesertCombat` and `Mods/DC_Final` into staging. Final loads its
  own files first, then the 0.7 files, then the base game. Keep the directories separate.
  If you unpack the installers as archives, preserve the installed layout. For example,
  Final's `Texture.rfa` goes in `Mods/DC_Final/Archives`, `Game.rfa` goes in
  `Mods/DC_Final/Archives/bf1942`, and map RFAs go in
  `Mods/DC_Final/Archives/bf1942/Levels`. Keep the 0.7 `Movies/background.bik`,
  `Music/slaughter4.bik`, and `Music/Vehicle4.bik` in `Mods/DesertCombat`.
- **Galactic Conquest 8.5.** Run the [full installer][gc85] and copy its entire
  `Mods/GCMOD` folder into staging. Keep the installer layout, including
  `Mods/GCMOD/init.con` and the map archives under `Mods/GCMOD/Archives/bf1942/levels`.

### Stage from disc images

[`tools/make-bf1942-wgb.sh`](../tools/make-bf1942-wgb.sh) does the staging and packing below in one
step on Linux, without the official patch: `bash tools/make-bf1942-wgb.sh <iso-dir>
<compat.zip> <out.wgb>`. It has not yet been run end to end on real disc images.

Run the following in Bash from a BottleShip checkout after `bun install`. This path was
tested on a case-insensitive macOS filesystem. Set `ISO_DIR` to the directory containing
the four images, `PATCH_EXE` to the downloaded [official patch][official-patch], and
`COMPAT_ZIP` to the downloaded [compatibility archive][compat-archive].

`iso-to-wgb --raw` reads the disc files first. The InstallShield extractor then restores
the install layout and keeps the two expansion payloads separate.

```bash
set -e
work="$(mktemp -d)"

extract_disc() {
  local name="$1"
  shift
  bun tools/iso-to-wgb.ts "$@" "$work/$name.wgb" --raw --exe Setup.exe
  bun tools/wgb.ts extract-dir "$work/$name.wgb" rom "$work/$name"
}

extract_disc base "$ISO_DIR/Battlefield 1942 (CD 1).iso" "$ISO_DIR/Battlefield 1942 (CD 2).iso"
extract_disc rtr "$ISO_DIR/Battlefield 1942 - Road to Rome.iso"
extract_disc sw "$ISO_DIR/Battlefield 1942 - Secret Weapons.iso"

GAME_DIR="$work/game"
bun tools/unshield-extract.ts "$work/base/data1.hdr" "$GAME_DIR" --install-layout --quiet

add_expansion() {
  local disc="$1" mod="$2" source dest
  source="$work/$disc-files"
  dest="$GAME_DIR/Mods/$mod"
  bun tools/unshield-extract.ts "$work/$disc/data1.hdr" "$source" --quiet
  mkdir -p "$dest"
  cp -R "$source/Archives" "$source/Movies" "$source/Music" "$dest/"
  for name in init.con Mod.dll contentCrc32.con lexiconAll.dat DrvMgt.dll \
    SECDRV.SYS bfdist.vlu 00000000.016 00000000.256; do
    if [ -f "$source/$name" ]; then cp "$source/$name" "$dest/"; fi
  done
  for overlay in "$GAME_DIR/Patch Data/$mod" "$GAME_DIR/$mod"; do
    if [ -d "$overlay" ]; then cp -R "$overlay/." "$dest/"; fi
  done
}
add_expansion rtr XPack1
add_expansion sw XPack2

bun tools/cab-extract.ts "$PATCH_EXE" "$work/patch" --quiet
bun tools/unshield-extract.ts "$work/patch/Disk1/data1.hdr" \
  "$work/patch-files" --install-layout --quiet
cp "$work/patch-files/"{BF1942.exe,BF1942_w32ded.exe} "$GAME_DIR/"
cp "$work/patch-files/mods/bf1942/"{init.con,contentCrc32.con} "$GAME_DIR/Mods/bf1942/"

bun tools/zip-extract.ts "$COMPAT_ZIP" "$work/compat"
cp "$work/compat/BF1942.exe" "$GAME_DIR/"
for mod in bf1942 XPack1 XPack2; do
  cp "$work/compat/Mods/$mod/Mod.dll" "$GAME_DIR/Mods/$mod/"
done
printf 'Staged install: %s\n' "$GAME_DIR"
```

Set `renderer.setFullScreen 0` in the staged `Mods/bf1942/Settings/VideoDefault.con`, then
optionally add the community mod folders and run the pack command with this `GAME_DIR`.

## Pack and launch

From the BottleShip checkout after `bun install`, point `GAME_DIR` at the staging folder.
The complete bundle with both expansions and both mods takes about 5 GiB.

```bash
GAME_DIR="/path/to/staged/Battlefield 1942"
OUT="$HOME/Battlefield-1942-Complete.wgb"

bun tools/make-wgb.ts "$GAME_DIR" "$OUT" \
  --name 'Battlefield 1942 + Expansions and Mods' --game-id app:bf1942.mods \
  --exe BF1942.exe --os winxp --width 800 --height 600 --bpp 32 --ram 1536 \
  --app-dir-dlls 'binkw32,msvcr70,mfc70' --skip-video --args '+restart 1'
```

Open the WGB in BottleShip. To switch content, select the expansion or mod under
**Custom Game**, then click **Activate**.

The expansion and mod tests used BottleShip 0.9.3.

| Content | Verified gameplay |
| --- | --- |
| Battlefield 1942 | **Singleplay → Instant Battle**, first-person play on Battle of Britain |
| The Road to Rome | **Singleplay → Instant Battle**, first-person play on Battle for Anzio |
| Secret Weapons of WWII | **Singleplay → Instant Battle**, first-person play on Eagle’s Nest |
| Desert Combat Final | **Singleplay → Instant Battle**, first-person movement on Desert Shield |
| Galactic Conquest 8.5 | **Multiplayer → Create Game → Start Local**, first-person movement in Dantooine's warmup |

To reproduce the Galactic Conquest test, select **Conquest**, add **GC Dantooine** to
the map rotation, and press **Start Local**. A second player is required for the
scored round. Save/load, LAN joining, and an Internet match are still open on [issue #19][issue].

[official-patch]: https://www.gamepressure.com/download/battlefield-1942-v1619-v161b-patch/z319ed
[compat-archive]: https://files.bf1942.online/game/bf1942_master_server_patch.zip
[dc07]: https://www.moddb.com/games/battlefield-1942/downloads/desert-combat-mod-v07-full
[dc-final]: https://www.moddb.com/mods/desert-combat/downloads/desert-combat-07-to-final-update
[gc85]: https://www.moddb.com/mods/battlefield-galactic-conquest/downloads/galactic-conquest-85
[issue]: https://github.com/ievans/bottleship/issues/19
