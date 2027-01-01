# Mavis Beacon Teaches Typing 10

Build the bundle from an installed copy of the Special Edition.

1. Put the installed folder at `stage/Program Files/Broderbund/Mavis Beacon Teaches Typing Special Edition 10/`.
2. Add `MFC42.DLL` beside `Mavis10.exe`. The installer puts it in the Windows system folder, so an
   installed-folder copy lacks it. Take it from that PC (`C:\Windows\SysWOW64`, or `System32` on
   32-bit Windows) or from Microsoft's Visual C++ 6 redistributable.
3. Delete the contents of `MavUser/` so the previous students' records stay out of the bundle.
4. Pack it:

```sh
bun tools/make-wgb.ts stage mavis-beacon.wgb \
  --name "Mavis Beacon Teaches Typing SE 10" --game-id app:mavis-beacon-10 \
  --exe "Program Files/Broderbund/Mavis Beacon Teaches Typing Special Edition 10/Mavis10.exe" \
  --os win98 --width 640 --height 480 --bpp 16 --ram 128
```
