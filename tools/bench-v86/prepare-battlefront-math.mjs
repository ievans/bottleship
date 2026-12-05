// Build a content-addressed lab engine without mutating the vendor checkout.
import { createHash } from "node:crypto";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const vendor = join(root, "vendor/v86");
const work = mkdtempSync(join(tmpdir(), "battlefront-math-"));
for (const entry of [".cargo", "Cargo.toml", "src", "crates", "gen", "lib", "tools"]) {
    cpSync(join(vendor, entry), join(work, entry), { recursive: true });
}
if (existsSync(join(vendor, "Cargo.lock"))) copyFileSync(join(vendor, "Cargo.lock"), join(work, "Cargo.lock"));
copyFileSync(join(root, "rust-toolchain.toml"), join(work, "rust-toolchain.toml"));
mkdirSync(join(work, "build"));
execFileSync("patch", ["-p1", "-i", fileURLToPath(new URL("./experiments/battlefront-math.patch", import.meta.url))], {
    cwd: work, stdio: "inherit",
});
for (const kind of ["jit", "interpreter", "analyzer"]) {
    for (const table of [kind, kind + "0f"]) {
        execFileSync(process.execPath, [`gen/generate_${kind}.js`, "--output-dir", "build/", "--table", table], {
            cwd: work, stdio: "inherit",
        });
    }
}
execFileSync(process.execPath, ["gen/generate_flag_contracts.js"], { cwd: work, stdio: "inherit" });
execFileSync("clang", ["--target=wasm32", "-O3", "-flto", "-nostdlib", "-fvisibility=hidden", "-ffunction-sections",
    "-fdata-sections", "-DZSTDLIB_VISIBILITY=", "-c", "lib/zstd/zstddeclib.c", "-o", "build/zstddeclib.o"], {
    cwd: work, stdio: "inherit",
});
const linker = process.platform === "win32" ? "tools/rust-lld-wrapper.cmd" : "tools/rust-lld-wrapper";
execFileSync("cargo", ["rustc", "--release", "--target", "wasm32-unknown-unknown", "--", "-C", `linker=${linker}`,
    "-C", "link-args=--import-table --global-base=4096", "-C", "link-args=build/zstddeclib.o",
    "-C", "target-feature=+bulk-memory,+multivalue,+simd128"], { cwd: work, stdio: "inherit" });

const image = join(work, "build/wasm32-unknown-unknown/release/v86.wasm");
const digest = createHash("sha256").update(readFileSync(image)).digest("hex");
const engines = join(root, "public/apps/source-pair-lab/engines");
mkdirSync(engines, { recursive: true });
copyFileSync(image, join(engines, `${digest}.wasm`));
console.log(`Battlefront math lab engine SHA-256: ${digest}`);
