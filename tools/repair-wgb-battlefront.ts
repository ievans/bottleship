#!/usr/bin/env bun
/**
 * Repair a GOG Star Wars Battlefront (2004) WGB for native movie playback.
 *
 * Usage: bun tools/repair-wgb-battlefront.ts <input.wgb> <output.wgb>
 *
 * Battlefront uses its own Bink I/O callbacks for movies in shell.mvs, including
 * the profile and main-menu backgrounds. Let the shipped DLL handle those
 * movies. Restore the retail executable if an earlier bring-up applied any of
 * the three known patches. The profile-save patch forced the demo-build flag
 * into the save subsystem initializer, enabling in-memory profile handling.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, linkSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { WgbManifest } from "../src/worker/runtime/filesystem/wgb-loader";

const exeEntry = "rom/Battlefront.exe";
const retailSha256 = "f5d7b3c2fd4ae6602180d20630869a89c415f3100228ee250cf8493f80826596";
const earlierPatches = [
    { offset: 0x1430c5, patched: "9090909090", retail: "e80be4ecff" },
    { offset: 0x1460ee, patched: "b8010000009090", retail: "0fb60540ff8500" },
    { offset: 0x2bf6a0, patched: "e90000000085c97503d9eec3d94118c3", retail: "d94118c3cccccccccccccccccccccccc" },
];

function wgb(...args: string[]): string {
    return execFileSync(process.execPath, [join(import.meta.dir, "wgb.ts"), ...args], { encoding: "utf8" });
}

function repair(input: string, output: string): void {
    if (existsSync(output)) throw new Error(`Output already exists: ${output}`);
    const manifest: WgbManifest = JSON.parse(wgb("manifest", input));
    const entries = wgb("list", input).split("\n").map(line => line.trim().replace(/^\d+\s+/, "").toLowerCase());
    if (manifest.entrypoint?.toLowerCase() !== exeEntry.toLowerCase() || !entries.includes("rom/binkw32.dll")) {
        throw new Error("Expected Battlefront.exe and its shipped binkw32.dll under rom/.");
    }
    const emulator = manifest.emulator ??= {};
    emulator.skipVideo = false;
    const dlls = emulator.appDirDlls ?? [];
    if (!dlls.some(name => /^binkw32(?:\.dll)?$/i.test(name))) {
        emulator.appDirDlls = [...dlls, "binkw32.dll"];
    }
    // The WGB uses GameData as its ROM root. The game opens C:\\SaveGames directly.
    const dirs = (emulator.createDirs ?? []).filter(path => !/^gamedata[\\/]savegames$/i.test(path));
    emulator.createDirs = dirs.some(path => /^savegames$/i.test(path)) ? dirs : [...dirs, "SaveGames"];

    const staging = mkdtempSync(join(dirname(output), ".battlefront-repair-"));
    try {
        const exePath = join(staging, "Battlefront.exe");
        const manifestPath = join(staging, "manifest.json");
        const archivePath = join(staging, "battlefront.wgb");
        wgb("extract", input, exeEntry, exePath);
        const exe = readFileSync(exePath);
        for (const { offset, patched, retail } of earlierPatches) {
            const modified = Buffer.from(patched, "hex");
            if (exe.subarray(offset, offset + modified.length).equals(modified)) {
                Buffer.from(retail, "hex").copy(exe, offset);
            }
        }
        if (createHash("sha256").update(exe).digest("hex") !== retailSha256) {
            throw new Error("Battlefront.exe does not match the verified GOG retail build.");
        }
        writeFileSync(exePath, exe);
        writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
        wgb("replace", input, exeEntry, exePath, archivePath);
        wgb("set-manifest", archivePath, manifestPath);
        // Publish the fully written archive without overwriting an existing file.
        linkSync(archivePath, output);
        console.log(`Repaired Battlefront bundle written to ${output}`);
    } finally {
        rmSync(staging, { recursive: true, force: true });
    }
}

const [input, output, ...extra] = process.argv.slice(2);
if (!input || !output || extra.length > 0) {
    console.error("Usage: bun tools/repair-wgb-battlefront.ts <input.wgb> <output.wgb>");
    process.exitCode = 1;
} else {
    try {
        repair(resolve(input), resolve(output));
    } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
    }
}
