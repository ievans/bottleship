# Oregon Trail II

Building `oregon-trail-2.wgb` from the Windows and Macintosh CD (version 1.32). Tested with a
disc image whose SHA-1 is `9468c3ca109ff995c8927699b50a4bf09efec2e3`. The game is copyrighted;
use your own copy and keep it out of the repository.

The installer does two things a plain disc copy misses: it installs QuickTime for Windows, which
the game needs for its movies, and it rewrites `OregonII.ini`. Without them the game stops on a
blank screen after start.

```bash
work=$(mktemp -d)
bun tools/iso-to-wgb.ts OTII.ISO oregon-trail-2.wgb --raw --name "Oregon Trail II" \
  --game-id app:oregon-trail-2 --exe DATA/OTII32.EXE --width 640 --height 480 --bpp 8 \
  --ram 128 --cd-path 'C:\' --cd-label OTII

# QuickTime, from the installer on the disc
bun tools/wgb.ts extract oregon-trail-2.wgb rom/DATA/QTW/QT32INST.EXE "$work/QT32INST.EXE"
bun tools/szdd-extract.ts "$work/QT32INST.EXE" "$work/qt"
mkdir "$work/system"
cp "$work"/qt/{QTIM32,CMGR32,QTOLE32,HNDLR32}.dll "$work"/qt/*.qtc "$work/system/"
bun tools/wgb.ts add-dir oregon-trail-2.wgb rom/WINDOWS/SYSTEM "$work/system"

# The settings an install writes
printf '[Sound]\r\nmusic=off\r\nsfx=on\r\nspeech=on\r\nbuffers=20,2000\r\n\r\n[cdrom]\r\nrsrcpath=d:\\data\\\r\n\r\n[game]\r\nintromovieid=100\r\n\r\nspeed=1\r\n' > "$work/OREGONII.INI"
bun tools/wgb.ts replace oregon-trail-2.wgb rom/DATA/OREGONII.INI "$work/OREGONII.INI"
```

The opening movie takes a few minutes under software rendering before the main menu appears.
