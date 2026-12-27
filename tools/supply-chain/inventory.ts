/**
 * Everything the repo fetches from outside itself, read from the tracked files. Shared by the
 * offline gate (tools/validate-dependency-pins.ts) and the ledger updater. No network, no
 * dependencies beyond Bun builtins.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { basename, dirname, join } from "node:path";

export interface Item { id: string; hash: string; where: string }
export interface Inventory { items: Map<string, Item>; problems: string[] }

export const DOWNLOADS = "tools/supply-chain/downloads.json";
export interface Download { url: string; sha256?: string; commit?: string }

const CRATES_IO = "registry+https://github.com/rust-lang/crates.io-index";
/** Submodules whose dependencies we build. `vendor/v86` is optional in a gate checkout. */
const SUBMODULE_ROOTS = ["vendor/webwindows", "vendor/v86"];
const PYTHON_REQUIREMENTS = /(^|\/)requirements[^/]*\.txt$/;

export function git(root: string, args: string[]): string {
    const r = spawnSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64 << 20 });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout;
}

/** Tracked and about-to-be-tracked files, so a new file cannot dodge the check before `git add`. */
export function listFiles(root: string): string[] {
    return git(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"])
        .split("\0").filter(f => f && existsSync(join(root, f)));
}

export function collect(root: string): Inventory {
    const items = new Map<string, Item>();
    const problems: string[] = [];
    const read = (f: string) => readFileSync(join(root, f), "utf8");
    const add = (id: string, hash: string, where: string) => {
        const old = items.get(id);
        if (old && old.hash !== hash) problems.push(`${where}: ${id} has a different hash than in ${old.where}`);
        else if (!old) items.set(id, { id, hash, where });
    };

    const files = listFiles(root);
    const submoduleFiles: string[] = [];
    for (const sub of SUBMODULE_ROOTS) {
        if (!existsSync(join(root, sub, ".git"))) {
            if (sub === "vendor/webwindows" && existsSync(join(root, ".gitmodules")) && read(".gitmodules").includes(sub)) {
                problems.push(`${sub}: not checked out, its Cargo.lock cannot be checked (git submodule update --init ${sub})`);
            }
            continue;
        }
        for (const f of git(join(root, sub), ["ls-files", "-z"]).split("\0")) {
            if (/(^|\/)(Cargo\.toml|Cargo\.lock)$/.test(f)) submoduleFiles.push(`${sub}/${f}`);
        }
    }

    for (const line of git(root, ["ls-files", "-s", "-z"]).split("\0")) {
        const m = /^160000 ([0-9a-f]{40}) \d\t(.+)$/.exec(line);
        if (m) add(`submodule:${m[2]}@${m[1]}`, m[1], ".gitmodules");
    }

    for (const f of files.filter(f => basename(f) === "bun.lock")) npmLock(f, read(f), add, problems);
    packageManifests(files.filter(f => basename(f) === "package.json" && !f.startsWith("vendor/")), files, read, problems);
    for (const f of files.filter(f => /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|go\.mod|Gemfile|Pipfile|poetry\.lock)$/.test(f))) {
        problems.push(`${f}: this package manager is not covered by the pin check`);
    }

    const cargo = [...files, ...submoduleFiles];
    const locks = new Set(cargo.filter(f => basename(f) === "Cargo.lock"));
    for (const f of locks) cargoLock(f, read(f), add, problems);
    for (const f of cargo.filter(f => basename(f) === "Cargo.toml")) cargoManifest(f, read(f), locks, problems);

    for (const f of files.filter(f => PYTHON_REQUIREMENTS.test(f))) requirements(f, read(f), add, problems);

    if (files.includes(DOWNLOADS)) {
        for (const [name, d] of Object.entries(JSON.parse(read(DOWNLOADS)) as Record<string, Download>)) {
            const hash = d.sha256 ?? d.commit ?? "";
            if (!/^([0-9a-f]{64}|[0-9a-f]{40})$/.test(hash)) problems.push(`${DOWNLOADS}: ${name} needs a sha256 or a commit`);
            if (!d.url?.startsWith("https://")) problems.push(`${DOWNLOADS}: ${name} needs an https url`);
            add(`download:${name}`, hash, DOWNLOADS);
        }
    }
    return { items, problems };
}

type Add = (id: string, hash: string, where: string) => void;

function npmLock(file: string, text: string, add: Add, problems: string[]): void {
    const lock = Bun.JSONC.parse(text) as { lockfileVersion: number; packages: Record<string, unknown[]> };
    if (lock.lockfileVersion !== 1 && lock.lockfileVersion !== 2) problems.push(`${file}: unsupported lockfileVersion ${lock.lockfileVersion}`);
    for (const [key, row] of Object.entries(lock.packages ?? {})) {
        const spec = String(row[0]);
        if (spec.includes("@workspace:")) continue;
        // [spec, registry, meta, integrity]; git and tarball dependencies have other shapes.
        const [, registry, , integrity] = row as string[];
        if (row.length !== 4 || registry !== "" || !/^sha512-[A-Za-z0-9+/]{86}==$/.test(String(integrity))) {
            problems.push(`${file}: ${key} (${spec}) is not a default-registry package with a sha512 integrity`);
            continue;
        }
        add(`npm:${spec}`, integrity, file);
    }
}

/** A dependency added to package.json without re-locking has no hash yet. */
function packageManifests(manifests: string[], files: string[], read: (f: string) => string, problems: string[]): void {
    const workspaces = new Map<string, Record<string, Record<string, string>>>();
    for (const lockFile of files.filter(f => basename(f) === "bun.lock")) {
        const lock = Bun.JSONC.parse(read(lockFile)) as { workspaces: Record<string, Record<string, Record<string, string>>> };
        for (const [dir, ws] of Object.entries(lock.workspaces ?? {})) workspaces.set(join(dirname(lockFile), dir), ws);
    }
    for (const file of manifests) {
        const pkg = JSON.parse(read(file));
        const locked = workspaces.get(dirname(file));
        for (const field of ["dependencies", "devDependencies", "optionalDependencies"]) {
            for (const [name, spec] of Object.entries(pkg[field] ?? {})) {
                if (locked?.[field]?.[name] !== spec) problems.push(`${file}: ${name}@${spec} is not in a bun.lock (run bun install)`);
            }
        }
    }
}

function cargoLock(file: string, text: string, add: Add, problems: string[]): void {
    const lock = Bun.TOML.parse(text) as { package?: { name: string; version: string; source?: string; checksum?: string }[] };
    for (const p of lock.package ?? []) {
        if (!p.source) continue; // path member of this repository
        if (p.source !== CRATES_IO || !/^[0-9a-f]{64}$/.test(p.checksum ?? "")) {
            problems.push(`${file}: ${p.name} ${p.version} is not a crates.io package with a checksum`);
            continue;
        }
        add(`crate:${p.name}@${p.version}`, p.checksum!, file);
    }
}

/** A crate with no lockfile above it may only depend on other crates in the tree. */
function cargoManifest(file: string, text: string, locks: Set<string>, problems: string[]): void {
    for (let dir = dirname(file); ; dir = dirname(dir)) {
        if (locks.has(join(dir, "Cargo.lock"))) return;
        if (dir === ".") break;
    }
    const toml = Bun.TOML.parse(text) as Record<string, any>;
    const tables = [toml, ...Object.values(toml.target ?? {}) as Record<string, any>[]];
    for (const table of tables) {
        for (const field of ["dependencies", "build-dependencies", "dev-dependencies"]) {
            for (const [name, spec] of Object.entries(table[field] ?? {})) {
                if (typeof spec !== "object" || !(spec as { path?: string }).path) problems.push(`${file}: ${name} has no Cargo.lock to pin it`);
            }
        }
    }
}

/** pip is only reproducible with `--require-hashes`, so every line carries its hashes. */
function requirements(file: string, text: string, add: Add, problems: string[]): void {
    for (const line of text.replace(/\\\r?\n/g, " ").split("\n")) {
        const spec = line.replace(/(^|\s)#.*$/, "").trim();
        if (!spec) continue;
        const m = /^([A-Za-z0-9_.-]+)==([0-9A-Za-z.+!-]+)\s+(?:;[^-]+)?((?:--hash=sha256:[0-9a-f]{64}\s*)+)$/.exec(spec);
        if (!m) { problems.push(`${file}: "${spec.slice(0, 60)}" needs name==version --hash=sha256:…`); continue; }
        const hashes = [...m[3].matchAll(/sha256:([0-9a-f]{64})/g)].map(h => h[1]).sort();
        add(`pypi:${m[1].toLowerCase()}@${m[2]}`, createHash("sha256").update(hashes.join()).digest("hex"), file);
    }
}
