#!/usr/bin/env bun
/**
 * Turn the Microsoft Combat Flight Simulator (WWII Europe Series) CD image into a .wgb.
 *
 *   bun tools/make-cfs-wgb.ts <disc.iso> <out.wgb>
 *
 * The disc stores files under short names. Its setup (setupenu.dll) carries the table of
 * disc path → installed path, so the install is replayed from that table: NUL-terminated
 * records of source, destination, component mask and a flag. Nothing here uses the network.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { BufferSource } from "@bottleship/formats/unpack/source";
import { IsoImage, detectSectorLayout, parseIso9660 } from "@bottleship/formats/iso";

const RECORD = /\0([^\0\x01-\x1f%]{2,160})\0([^\0\x01-\x1f%]{2,160})(?=\0\d+\0\d+\0)/g;

/** Installed path → disc path (lower case). `onDisc` rejects matches that are not file records. */
export function parseSetupTable(dll: Uint8Array, onDisc: (path: string) => boolean): Map<string, string> {
    const table = new Map<string, string>();
    for (const [, rawSrc, rawDst] of Buffer.from(dll).toString("latin1").matchAll(RECORD)) {
        const src = rawSrc!.replace(/\\/g, "/").toLowerCase();
        // The japanese.* records overwrite the English language file.
        if (!onDisc(src) || src.startsWith("japanese.")) continue;
        const dst = rawDst!.replace(/\\/g, "/");
        if (dst.startsWith("/") || dst.includes(":") || dst.split("/").includes("..")) {
            throw new Error(`setup table: unsafe destination ${JSON.stringify(dst)}`);
        }
        table.set(dst, src);
    }
    return table;
}

function main(): void {
    const [isoPath, outPath] = process.argv.slice(2);
    if (!isoPath || !outPath) {
        console.error("usage: bun tools/make-cfs-wgb.ts <disc.iso> <out.wgb>");
        process.exit(1);
    }
    const source = new BufferSource(readFileSync(isoPath));
    const layout = detectSectorLayout(source);
    if (!layout) throw new Error("not a disc image");
    const image = new IsoImage(source, layout);
    const files = new Map(parseIso9660(image).files.map(f => [f.path.toLowerCase(), f]));
    const read = (path: string) => {
        const f = files.get(path);
        if (!f) throw new Error(`not on this disc: ${path}`);
        return image.readExtent(f.lba, f.size);
    };
    const table = parseSetupTable(read("setupenu.dll"), path => files.has(path));
    if (!table.has("COMBATFS.EXE")) throw new Error("setup table has no COMBATFS.EXE; wrong disc?");

    const out = resolve(outPath);
    mkdirSync(dirname(out), { recursive: true });
    const work = mkdtempSync(join(dirname(out), "cfs-work."));
    try {
        for (const [dst, src] of table) {
            mkdirSync(dirname(join(work, dst)), { recursive: true });
            writeFileSync(join(work, dst), read(src));
        }
        console.log(`installed ${table.size} files`);
        const made = Bun.spawnSync([process.execPath, join(import.meta.dir, "make-wgb.ts"), work, out,
            "--name", "Microsoft Combat Flight Simulator", "--game-id", "app:ms-combat-flight-simulator",
            "--exe", "COMBATFS.EXE", "--os", "win98", "--width", "640", "--height", "480", "--bpp", "16",
            "--ram", "128",
            "--reg-path", "SOFTWARE\\Microsoft\\Microsoft Games\\Combat Flight Simulator\\1.00",
            "--reg-name", "InstalledTo", "--reg-install", "C:\\",
            "--reg-value", "InstalledFrom=D:\\", "--reg-value", "InstallType=15",
            "--cd-path", "C:\\", "--cd-label", "COMBATFS",
        ], { stdout: "inherit", stderr: "inherit" });
        if (made.exitCode !== 0) throw new Error(`make-wgb exited ${made.exitCode}`);
    } finally {
        rmSync(work, { recursive: true, force: true });
    }
}

if (import.meta.main) main();
