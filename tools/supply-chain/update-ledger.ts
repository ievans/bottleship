#!/usr/bin/env bun
/**
 * Fills tools/supply-chain/ledger.json with the publish date of every pinned item, asked from
 * whoever publishes it. Needs network; the gate that reads the ledger does not.
 *
 * Usage: bun tools/supply-chain/update-ledger.ts            add missing entries, drop unused ones
 *        bun tools/supply-chain/update-ledger.ts --verify   re-ask for every entry and compare
 *        … --verify --since <git-ref>                       only entries added or changed since ref
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { collect, git, DOWNLOADS, type Download, type Item } from "./inventory";
import { checkPolicy } from "./policy";

const ROOT = resolve(import.meta.dir, "../..");
const LEDGER = join(ROOT, "tools/supply-chain/ledger.json");
const AGENT = { "user-agent": "dependency-ledger" };
type Ledger = Record<string, [string, string]>;

const day = (d: string | number | Date) => new Date(d).toISOString().slice(0, 10);
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

async function get(url: string, headers: Record<string, string> = {}): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
        const r = await fetch(url, { headers: { ...AGENT, ...headers }, signal: AbortSignal.timeout(60_000) }).catch(e => e as Error);
        if (r instanceof Response && r.ok) return r;
        if (attempt >= 4) throw new Error(`${url}: ${r instanceof Response ? r.status : r.message}`);
        await sleep(2000 * 2 ** attempt);
    }
}

const memo = new Map<string, Promise<any>>();
const getJson = (url: string) => memo.get(url) ?? memo.set(url, get(url).then(r => r.json())).get(url)!;

async function npm(spec: string, hash: string): Promise<string> {
    const at = spec.lastIndexOf("@"), name = spec.slice(0, at), version = spec.slice(at + 1);
    const doc = await getJson(`https://registry.npmjs.org/${name.replaceAll("/", "%2F")}`);
    if (doc.versions?.[version]?.dist?.integrity !== hash) throw new Error(`npm ${spec}: registry integrity differs from the lockfile`);
    return day(doc.time[version]);
}

// crates.io asks API clients for at most one request a second.
let crateQueue: Promise<unknown> = Promise.resolve();
function crate(spec: string, hash: string): Promise<string> {
    const [name, version] = spec.split("@");
    const url = `https://crates.io/api/v1/crates/${name}/versions`;
    if (!memo.has(url)) {
        const next = crateQueue.then(async () => { await sleep(1000); return (await get(url)).json(); });
        crateQueue = next.catch(() => {});
        memo.set(url, next);
    }
    return memo.get(url)!.then(doc => {
        const v = doc.versions.find((v: any) => v.num === version);
        if (v?.checksum !== hash) throw new Error(`crate ${spec}: registry checksum differs from the lockfile`);
        return day(v.created_at);
    });
}

async function pypi(spec: string): Promise<string> {
    const [name, version] = spec.split("@");
    const doc = await getJson(`https://pypi.org/pypi/${name}/${version}/json`);
    // The newest file counts: a wheel can be added to an old release.
    return day(Math.max(...doc.urls.map((u: any) => Date.parse(u.upload_time_iso_8601))));
}

/** Commit date of one commit, without cloning history or reading through an account. */
function commitDate(url: string, sha: string): string {
    const dir = mkdtempSync(join(tmpdir(), "dep-ledger-"));
    try {
        git(dir, ["init", "-q", "--bare"]);
        git(dir, ["fetch", "-q", "--depth=1", "--filter=tree:0", url, sha]);
        return day(Number(git(dir, ["show", "-s", "--format=%ct", sha]).trim()) * 1000);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

async function image(ref: string): Promise<string> {
    const [name, digest] = ref.split("@");
    const repoTag = name.replace(/:[^/:]+$/, "");
    const first = repoTag.split("/")[0];
    const registry = first.includes(".") ? first : "registry-1.docker.io";
    let repo = first.includes(".") ? repoTag.slice(first.length + 1) : repoTag;
    if (registry === "registry-1.docker.io" && !repo.includes("/")) repo = `library/${repo}`;
    const auth = registry === "registry-1.docker.io" ? `https://auth.docker.io/token?service=registry.docker.io&scope=repository:${repo}:pull` : `https://${registry}/token?scope=repository:${repo}:pull`;
    const { token } = await getJson(auth);
    const headers = {
        authorization: `Bearer ${token}`,
        accept: "application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json",
    };
    const manifest = async (d: string) => (await get(`https://${registry}/v2/${repo}/manifests/${d}`, headers)).json() as Promise<any>;
    let m = await manifest(digest);
    if (m.manifests) m = await manifest((m.manifests.find((x: any) => x.platform?.architecture === "amd64") ?? m.manifests[0]).digest);
    const config = await (await get(`https://${registry}/v2/${repo}/blobs/${m.config.digest}`, headers)).json() as any;
    return day(config.created);
}

async function download(name: string, d: Download): Promise<string> {
    if (d.commit) return commitDate(d.url, d.commit);
    const toolchain = /\/channel-rust-.*\.toml$/.test(d.url);
    if (toolchain) return /^date = "([\d-]+)"/m.exec(await (await get(d.url)).text())![1];
    const snapshot = /snapshot\.(?:ubuntu\.com|debian\.org)\/.*?(\d{4})(\d{2})(\d{2})T\d{6}Z/.exec(d.url);
    if (snapshot) return `${snapshot[1]}-${snapshot[2]}-${snapshot[3]}`;
    const atCommit = /raw\.githubusercontent\.com\/([\w.-]+\/[\w.-]+)\/([0-9a-f]{40})\//.exec(d.url);
    if (atCommit) return commitDate(`https://github.com/${atCommit[1]}`, atCommit[2]);
    // Release assets and registry tarballs report when the file was stored.
    const r = await fetch(d.url, { method: "HEAD", headers: AGENT });
    const modified = r.headers.get("last-modified");
    if (!r.ok || !modified) throw new Error(`${name}: no publish date from ${d.url} (HTTP ${r.status})`);
    return day(modified);
}

async function published(item: Item): Promise<string> {
    const colon = item.id.indexOf(":"), kind = item.id.slice(0, colon), rest = item.id.slice(colon + 1);
    switch (kind) {
        case "snapshot": return `${rest.slice(0, 4)}-${rest.slice(4, 6)}-${rest.slice(6, 8)}`;
        case "npm": return npm(rest, item.hash);
        case "crate": return crate(rest, item.hash);
        case "pypi": return pypi(rest);
        case "image": return image(rest);
        case "action": {
            const [path, sha] = rest.split("@");
            return commitDate(`https://github.com/${path.split("/").slice(0, 2).join("/")}`, sha);
        }
        case "submodule": {
            const path = rest.split("@")[0];
            const url = git(ROOT, ["config", "-f", ".gitmodules", "--get-regexp", "\\.(path|url)$"]).trim().split("\n").map(l => l.split(" "));
            const section = url.find(([k, v]) => k.endsWith(".path") && v === path)![0].replace(/path$/, "url");
            return commitDate(url.find(([k]) => k === section)![1], item.hash);
        }
        case "download": return download(rest, JSON.parse(readFileSync(join(ROOT, DOWNLOADS), "utf8"))[rest]);
        default: throw new Error(`no publish-date source for ${item.id}`);
    }
}

const argv = process.argv.slice(2);
const verify = argv.includes("--verify");
const since = argv.includes("--since") ? argv[argv.indexOf("--since") + 1] : undefined;

const { items } = collect(ROOT);
checkPolicy(ROOT, items); // adds the images and actions
let ledger: Ledger = {};
try { ledger = JSON.parse(readFileSync(LEDGER, "utf8")); } catch { /* first run */ }
let base: Ledger = {};
if (since) {
    try { base = JSON.parse(git(ROOT, ["show", `${since}:tools/supply-chain/ledger.json`])); } catch { /* ledger is new */ }
}

const wanted = [...items.values()].filter(i => verify
    ? !since || String(base[i.id]) !== String(ledger[i.id])
    : ledger[i.id]?.[0] !== i.hash);
const problems: string[] = [];
let next = 0;
await Promise.all(Array.from({ length: 8 }, async () => {
    while (next < wanted.length) {
        const item = wanted[next++];
        try {
            const date = await published(item);
            if (!verify) ledger[item.id] = [item.hash, date];
            else if (String(ledger[item.id]) !== String([item.hash, date])) problems.push(`${item.id}: ledger says ${ledger[item.id]?.[1]}, publisher says ${date}`);
        } catch (e) {
            problems.push(`${item.id}: ${(e as Error).message}`);
        }
    }
}));

if (!verify) {
    const rows = Object.keys(ledger).filter(id => items.has(id)).sort().map(id => `  ${JSON.stringify(id)}: ${JSON.stringify(ledger[id])}`);
    writeFileSync(LEDGER, `{\n${rows.join(",\n")}\n}\n`);
}
for (const p of problems) console.error(`  ${p}`);
console.log(`update-ledger: ${verify ? "verified" : "added"} ${wanted.length - problems.length} of ${wanted.length} entries`);
process.exit(problems.length ? 1 : 0);
