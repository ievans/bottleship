/**
 * The shapes that would bypass the ledger: unpinned actions and images, ad-hoc downloads,
 * package installs outside a lockfile, and containers that can reach the network.
 */
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { DOWNLOADS, listFiles, type Item } from "./inventory";

export const POLICY = "tools/supply-chain/policy.json";
export interface Policy {
    /** Per file, the exact number of lines allowed to fetch something, and how that is verified. */
    fetchSites: Record<string, { count: number; why: string }>;
    /** `file#service` containers with a route off the host, each approved by the owner. */
    egress: Record<string, string>;
}
export const COOLDOWN_DAYS = 30;

const DIGEST = /@sha256:[0-9a-f]{64}$/;

/** Command shapes that bring bytes in from outside. Each hit needs a `fetchSites` entry. */
const FETCH: [RegExp, string][] = [
    [/(^|[\s;&|(`$"'])(curl|wget)\s+(?!-q -O- http:\/\/127\.0\.0\.1)/, "download"],
    [/\bgit\s+(-C\s+\S+\s+)?(clone|fetch)\b/, "git download"],
    [/\b(Invoke-WebRequest|iwr|DownloadFile)\b/, "download"],
];
/** Command shapes with no pinned form: never allowed. */
const BANNED: [RegExp, string][] = [
    [/\bapk\s+add\b/, "apk has no snapshot to pin against"],
    [/\bnpm\s+(i|install|add|ci|exec)\b|\bnpx\s|\byarn\s|\bpnpm\s/, "install from a bun.lock instead"],
    [/\bbunx\s+(?!.*--no-install)/, "bunx downloads what is missing: pass --no-install"],
    [/\bbun\s+(add|x)\b/, "add dependencies to package.json and bun.lock"],
    [/\bbun\s+install\b(?!.*--frozen-lockfile)/, "bun install needs --frozen-lockfile"],
    [/\bpip3?\s+install\b(?!.*--require-hashes)/, "pip install needs --require-hashes"],
    [/\bcargo\s+install\b(?!.*--path)/, "install a hash-checked .crate with --path (tools/supply-chain/cargo-install.sh)"],
    [/\bcargo\s+install\b(?!.*--locked)/, "cargo install needs --locked"],
    [/\bcargo\s+(\+\S+\s+)?(build|test|run|rustc|fetch)\b(?!.*--(locked|offline))/, "cargo needs --locked"],
    [/\bdocker\s+run\b(?!.*--network[ =]none)/, "docker run needs --network none"],
    [/\bdocker\s+build\b.*--network[ =]host/, "no host network for builds"],
    [/(curl|wget)[^|]*\|\s*(sudo\s+)?(ba|z)?sh\b|\bbash\s+<\(/, "never pipe a download into a shell"],
];

export function checkPolicy(root: string, items: Map<string, Item>): string[] {
    const problems: string[] = [];
    const read = (f: string) => readFileSync(join(root, f), "utf8");
    const files = listFiles(root).filter(f => !f.startsWith("vendor/"));
    const policy = JSON.parse(read(POLICY)) as Policy;
    const sites = new Map<string, number>();
    const add = (id: string, hash: string, where: string) => { items.set(id, { id, hash, where }); };

    const shell = (file: string, text: string) => {
        for (const raw of text.replace(/\\\r?\n/g, " ").split("\n")) {
            const line = raw.replace(/(^|\s)#(?![!{]).*$/, "").trim();
            if (!line || /^(echo|printf)\s/.test(line)) continue;
            for (const [re, why] of BANNED) if (re.test(line)) problems.push(`${file}: ${why}: ${line.slice(0, 100)}`);
            if (/\bapt(-get)?\s.*\binstall\b/.test(line) && !/snapshot\.(debian\.org|ubuntu\.com)/.test(read(file))) {
                problems.push(`${file}: apt installs need a dated snapshot.debian.org / snapshot.ubuntu.com source`);
            }
            if (FETCH.some(([re]) => re.test(line))) sites.set(file, (sites.get(file) ?? 0) + 1);
        }
    };

    const image = (file: string, ref: string) => {
        if (!DIGEST.test(ref)) { problems.push(`${file}: image ${ref} is not pinned by digest`); return; }
        add(`image:${ref}`, ref.slice(ref.indexOf("@") + 1), file);
    };

    for (const f of files.filter(f => /^\.github\/(workflows|actions)\/.*\.ya?ml$/.test(f))) workflow(f, Bun.YAML.parse(read(f)), { shell, image, add, problems });
    for (const f of files.filter(f => /(^|\/)Dockerfile[^/]*$|\.dockerfile$/i.test(f))) dockerfile(f, read(f), { shell, image, add, problems });
    for (const f of files.filter(f => /(^|\/)(docker-)?compose[^/]*\.ya?ml$/.test(f))) compose(f, root, policy, image, problems);
    for (const f of files.filter(f => f.endsWith(".sh") || f.startsWith(".githooks/"))) shell(f, read(f));
    for (const f of files.filter(f => basename(f) === "package.json")) {
        shell(f, Object.values(JSON.parse(read(f)).scripts ?? {}).join("\n"));
    }
    // Code that downloads: a remote URL and a way to fetch it in the same tool file.
    for (const f of files.filter(f => /^(tools|deploy)\/.*\.(ts|mjs|js|py|ps1)$/.test(f) && !/^tools\/(tests|supply-chain)\//.test(f))) {
        const code = read(f).split("\n").filter(l => !/^\s*(\/\/|\*|#|\/\*)/.test(l)).join("\n");
        const remote = /["'`]https:\/\/(?!(localhost|127\.0\.0\.1))/.test(code);
        const calls = code.match(/\bfetch\(|\bcurl\b|\bwget\b|\bgit clone\b|\burlopen\(|pip install|Invoke-WebRequest/g);
        if (remote && calls) sites.set(f, calls.length);
    }

    for (const [file, n] of sites) {
        const allowed = policy.fetchSites[file]?.count ?? 0;
        if (n !== allowed) problems.push(`${file}: ${n} download site(s), ${POLICY} records ${allowed}. Verify the content by hash and update the entry.`);
    }
    for (const file of Object.keys(policy.fetchSites)) {
        if (!sites.has(file)) problems.push(`${POLICY}: fetchSites entry for ${file} matches nothing`);
    }

    // A commit or digest written into a fetching file must be one the ledger dates.
    const pinned = new Set([...items.values()].map(i => i.hash));
    for (const file of sites.keys()) {
        for (const [hex] of read(file).matchAll(/\b([0-9a-f]{40}|[0-9a-f]{64})\b/g)) {
            if (![...pinned].some(h => h.endsWith(hex))) problems.push(`${file}: ${hex.slice(0, 12)}… is not a pin in ${DOWNLOADS}`);
        }
    }

    settings(files, read, problems);
    return problems;
}

interface Sinks {
    shell(file: string, text: string): void;
    image(file: string, ref: string): void;
    add(id: string, hash: string, where: string): void;
    problems: string[];
}

function workflow(file: string, doc: any, { shell, image, add, problems }: Sinks): void {
    const step = (s: any) => {
        if (s.run) shell(file, s.run);
        if (!s.uses || s.uses.startsWith("./")) return;
        uses(s.uses);
        const action = s.uses.split("@")[0];
        // These actions pull a floating image unless told otherwise.
        if (action === "docker/setup-qemu-action") image(file, String(s.with?.image ?? "(default binfmt image)"));
        if (action === "docker/setup-buildx-action") image(file, /image=(\S+)/.exec(String(s.with?.["driver-opts"] ?? ""))?.[1] ?? "(default buildkit image)");
        if (/(^|\/)setup-(?!qemu-action|buildx-action)/.test(action)) problems.push(`${file}: ${action} downloads a toolchain without a hash; use a pinned download`);
    };
    const uses = (ref: string) => {
        const m = /^([\w.-]+\/[\w./-]+)@([0-9a-f]{40})$/.exec(ref);
        if (!m) problems.push(`${file}: ${ref} is not pinned to a full commit SHA`);
        else add(`action:${ref}`, m[2], file);
    };
    for (const s of doc?.runs?.steps ?? []) step(s);
    for (const job of Object.values<any>(doc?.jobs ?? {})) {
        if (String(job["runs-on"] ?? "").endsWith("-latest")) problems.push(`${file}: runs-on ${job["runs-on"]} floats; name a release`);
        if (job.uses && !job.uses.startsWith("./")) uses(job.uses);
        for (const c of [job.container, ...Object.values<any>(job.services ?? {})]) if (c) image(file, c.image ?? c);
        for (const s of job.steps ?? []) step(s);
    }
}

function dockerfile(file: string, text: string, { shell, image, add, problems }: Sinks): void {
    if (/^#\s*syntax\s*=(?!.*@sha256:)/m.test(text)) problems.push(`${file}: the "# syntax=" frontend image floats; remove it or pin its digest`);
    for (const [, stamp] of text.matchAll(/\b(\d{8}T\d{6}Z)\b/g)) add(`snapshot:${stamp}`, stamp, file);
    const stages = new Set<string>();
    for (const line of text.replace(/^\s*#.*$/gm, "").replace(/\\\r?\n/g, " ").split("\n")) {
        const from = /^\s*FROM\s+(?:--\S+\s+)*(\S+)(?:\s+AS\s+(\S+))?/i.exec(line);
        if (from) {
            if (from[1] !== "scratch" && !stages.has(from[1])) image(file, from[1]);
            if (from[2]) stages.add(from[2]);
            continue;
        }
        const copy = /^\s*COPY\s+.*--from=(\S+)/i.exec(line);
        if (copy && !stages.has(copy[1]) && !/^\d+$/.test(copy[1])) image(file, copy[1]);
        if (/^\s*ADD\s+.*\bhttps?:\/\//i.test(line) && !/--checksum=sha256:/.test(line)) problems.push(`${file}: ADD of a URL needs --checksum`);
        const run = /^\s*RUN\s+(?:--\S+\s+)*(.*)$/i.exec(line);
        if (run) shell(file, run[1]);
    }
}

/**
 * A container has no route off the host when every network it joins is declared `internal` in the
 * same file. Anything else (the default bridge, host mode, an external network) needs an entry.
 */
function compose(file: string, root: string, policy: Policy, image: Sinks["image"], problems: string[]): void {
    const doc = Bun.YAML.parse(readFileSync(join(root, file), "utf8")) as any;
    for (const [name, s] of Object.entries<any>(doc?.services ?? {})) {
        if (s.image && !s.build) image(file, s.image);
        const extendsBase = !s.image && !s.build && !s.networks && !s.network_mode;
        if (extendsBase) continue;
        if (s.build?.network && s.build.network !== "none") problems.push(`${file}#${name}: build.network is not allowed`);
        if (s.privileged || s.cap_add?.length) problems.push(`${file}#${name}: privileged / cap_add can undo network isolation`);
        if (s.network_mode === "none") continue;
        const nets: string[] = Array.isArray(s.networks) ? s.networks : Object.keys(s.networks ?? { default: null });
        const open = s.network_mode !== undefined || nets.some(n => doc.networks?.[n]?.internal !== true);
        if (open && !policy.egress[`${file}#${name}`]) problems.push(`${file}#${name}: can reach the network. Put it on an "internal: true" network, or get it approved in ${POLICY}`);
    }
}

function settings(files: string[], read: (f: string) => string, problems: string[]): void {
    const bunfig = files.includes("bunfig.toml") ? Bun.TOML.parse(read("bunfig.toml")) as any : {};
    if (!(bunfig.install?.minimumReleaseAge >= COOLDOWN_DAYS * 86400)) problems.push(`bunfig.toml: install.minimumReleaseAge must be at least ${COOLDOWN_DAYS} days in seconds`);
    if (bunfig.install?.minimumReleaseAgeExcludes?.length) problems.push("bunfig.toml: no minimumReleaseAgeExcludes");
    if (!files.includes(".github/dependabot.yml")) return;
    for (const u of (Bun.YAML.parse(read(".github/dependabot.yml")) as any).updates) {
        if (!(u.cooldown?.["default-days"] >= COOLDOWN_DAYS)) problems.push(`.github/dependabot.yml: ${u["package-ecosystem"]} cooldown is under ${COOLDOWN_DAYS} days`);
    }
}
