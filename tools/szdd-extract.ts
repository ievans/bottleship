#!/usr/bin/env bun
/**
 * szdd-extract: Unpack every SZDD (COMPRESS.EXE) stream in a file, whether the file is
 * one `.DL_` or a setup program carrying its payload as embedded streams.
 *
 * A PE payload is written under the name in its export directory (QuickTime for
 * Windows' installer, for example, yields QTIM32.DLL and its `.qtc` codecs);
 * anything else is named by its stream index.
 *
 * Usage:
 *   bun tools/szdd-extract.ts <file> <out-dir> [--list]
 */
import { mkdirSync, readFileSync, writeFileSync } from "fs";
import { tryResolveArchiveExtractPath } from "./internal/archive-extract-path";
import { decompressSzdd, findSzddStreams } from "@bottleship/formats/szdd";
import { parsePeExports } from "@bottleship/formats/pe";

const list = process.argv.includes("--list");
const [source, outDir] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
if (!source || (!outDir && !list)) {
    console.error("Usage: bun tools/szdd-extract.ts <file> <out-dir> [--list]");
    process.exit(1);
}

const data = new Uint8Array(readFileSync(source));
const offsets = findSzddStreams(data);
if (offsets.length === 0) {
    console.error("No SZDD streams found");
    process.exit(1);
}
if (!list) mkdirSync(outDir!, { recursive: true });

const used = new Set<string>();
offsets.forEach((offset, index) => {
    const bytes = decompressSzdd(data, offset);
    let name = parsePeExports(bytes).dllName || `stream-${index}.bin`;
    if (used.has(name.toLowerCase())) name = `${index}-${name}`;
    used.add(name.toLowerCase());
    console.log(`${String(bytes.length).padStart(9)}  ${name}`);
    if (list) return;
    const target = tryResolveArchiveExtractPath(outDir!, name);
    if (!target.ok) {
        console.warn(`  skipped: unsafe name (${target.reason})`);
        return;
    }
    writeFileSync(target.path, bytes);
});
