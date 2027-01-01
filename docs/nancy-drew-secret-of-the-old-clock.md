# Nancy Drew: Secret of the Old Clock

Bring your own copy. Game files are never committed.

The bundle needs an installed game folder plus the CD: the game checks for `D:\Nancy.cid`
and reads `D:\CDSound\` and `D:\CDVideo\`.

Stage one directory:

- `Nancy Drew\Secret of the Old Clock\`: `DataFiles`, `HBin`, `HDSound`, `HDVideo`,
  `Game.exe`, `Game.ini`, `binkw32.dll`, `Award.BMP` from the installed folder
  (`Game.ini` expects this path).
- At the top level, from the CD: `Nancy.cid`, `CDSound`, `CDVideo`.

```sh
bun tools/make-wgb.ts <stage> nancy-drew.wgb --name "Nancy Drew: Secret of the Old Clock" \
  --game-id app:nancy-drew-old-clock --exe "Nancy Drew/Secret of the Old Clock/Game.exe" \
  --os winxp --width 640 --height 480 --bpp 16 --ram 256 \
  --cd-path 'C:\' --cd-label 26741CDB
```

The menus poll the mouse button, so a harness script needs `clickHold`, not `clickAt`.
