/**
 * RUSTC_WRAPPER for the wasm builds. Cargo's -C metadata for a unit folds in its dependencies'
 * hashes, and build scripts and proc macros are compiled for the HOST, so they hash the host
 * triple. -C metadata seeds StableCrateId and with it every TypeId, so any crate downstream of a
 * build script embedded different constants on macOS and Linux. A wasm unit's metadata is instead
 * derived from what identifies it within one build graph: package, version, crate, target, cfgs.
 */
import { spawnSync } from "node:child_process";

const [rustc, ...argv] = process.argv.slice(2);

function value(flag: string, i: number): string | undefined {
    if (argv[i] === flag) return argv[i + 1];
    return argv[i].startsWith(flag + "=") ? argv[i].slice(flag.length + 1) : undefined;
}

const target = argv.map((_, i) => value("--target", i)).find(v => v !== undefined);
const out = [...argv];
if (target?.startsWith("wasm32-")) {
    const identity = [`${process.env.CARGO_PKG_NAME}@${process.env.CARGO_PKG_VERSION}`, target];
    for (let i = 0; i < argv.length; i++) {
        for (const flag of ["--crate-name", "--crate-type", "--edition", "--cfg"]) {
            const v = value(flag, i);
            if (v !== undefined) identity.push(`${flag}=${v}`);
        }
    }
    const metadata = `metadata=${identity.join(" ")}`;
    for (let i = 0; i < out.length; i++) {
        if (out[i] === "-C" && out[i + 1]?.startsWith("metadata=")) out[i + 1] = metadata;
        else if (out[i].startsWith("-Cmetadata=")) out[i] = `-C${metadata}`;
    }
}

// The jobserver fds cargo advertises are not inherited through this process; rustc falls back to its own.
const env = { ...process.env };
delete env.CARGO_MAKEFLAGS;
const r = spawnSync(rustc, out, { stdio: "inherit", env });
if (r.error) throw r.error;
process.exit(r.status ?? 1);
