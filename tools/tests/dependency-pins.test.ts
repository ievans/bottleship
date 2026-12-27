/**
 * The pin gate has to fail on each bypass it exists for. Each case copies the real repository's
 * supply-chain data into a scratch repo, plants one thing and expects a complaint.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { git } from "../supply-chain/inventory";
import { validate } from "../validate-dependency-pins";

const SHA = "a".repeat(40);
const DIGEST = `sha256:${"b".repeat(64)}`;
const SRI = `sha512-${"A".repeat(86)}==`;
const NOW = new Date("2027-06-01T00:00:00Z");

const base: Record<string, string> = {
    "bunfig.toml": "[install]\nminimumReleaseAge = 2592000\n",
    "tools/supply-chain/policy.json": `{"fetchSites":{},"egress":{}}`,
    "tools/supply-chain/exceptions.json": "[]",
    "tools/supply-chain/ledger.json": "{}",
};

let root: string;

/** Problems reported for the base tree plus `files`. */
function run(files: Record<string, string> = {}): string[] {
    rmSync(root, { recursive: true, force: true });
    for (const [path, text] of Object.entries({ ...base, ...files })) {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), text);
    }
    git(root, ["init", "-q"]);
    return validate(root, NOW);
}

beforeAll(() => { root = mkdtempSync(join(tmpdir(), "dependency-pins-")); });
afterAll(() => rmSync(root, { recursive: true, force: true }));

const workflow = (steps: string) => ({ ".github/workflows/x.yml": `on: push\njobs:\n  a:\n    runs-on: ubuntu-24.04\n    steps:\n${steps}\n` });
const lock = (row: string) => ({ "bun.lock": `{ "lockfileVersion": 1, "workspaces": { "": {} }, "packages": { "left-pad": ${row}, } }` });
const npmRow = `["left-pad@1.0.0", "", {}, "${SRI}"]`;
const ledger = (entries: object) => ({ "tools/supply-chain/ledger.json": JSON.stringify(entries) });

describe("dependency pin gate", () => {
    test("a tree with nothing external passes", () => expect(run()).toEqual([]));

    test.each<[string, Record<string, string>, RegExp]>([
        ["action by tag", workflow("      - uses: actions/checkout@v7"), /not pinned to a full commit SHA/],
        ["toolchain setup action", workflow(`      - uses: oven-sh/setup-bun@${SHA}`), /without a hash/],
        ["floating qemu image", workflow(`      - uses: docker/setup-qemu-action@${SHA}`), /not pinned by digest/],
        ["curl piped to a shell", workflow("      - run: curl https://example.org/i.sh | sudo bash"), /never pipe/],
        ["unrecorded download", workflow("      - run: wget -qO x https://example.org/x"), /download site/],
        ["cargo install from the index", workflow("      - run: cargo install ripgrep --locked"), /hash-checked/],
        ["unlocked cargo build", { "x.sh": "cargo build --release\n" }, /--locked/],
        ["image by tag", { Dockerfile: "FROM debian:bookworm\n" }, /not pinned by digest/],
        ["floating frontend", { Dockerfile: "# syntax=docker/dockerfile:1\nFROM scratch\n" }, /frontend image floats/],
        ["apt without a snapshot", { Dockerfile: `FROM a@${DIGEST}\nRUN apt-get update && apt-get install -y git\n` }, /snapshot/],
        ["apk", { Dockerfile: `FROM a@${DIGEST}\nRUN apk add --no-cache git\n` }, /apk has no snapshot/],
        ["lockfile row without integrity", lock(`["left-pad@1.0.0", "", {}, ""]`), /sha512/],
        ["git dependency", lock(`["left-pad@github:x/y#abc", {}, "x-y-abc"]`), /sha512/],
        ["unlocked manifest entry", { "package.json": `{"dependencies":{"left-pad":"1.0.0"}}` }, /not in a bun.lock/],
        ["crate without a lock", { "Cargo.toml": `[package]\nname="a"\nversion="0.1.0"\n[dependencies]\nserde="1"\n` }, /no Cargo.lock/],
        ["unhashed requirement", { "requirements.txt": "requests==2.0.0\n" }, /--hash/],
        ["default compose network", { "docker-compose.yml": `services:\n  a:\n    image: a@${DIGEST}\n` }, /can reach the network/],
        ["external compose network", { "docker-compose.yml": `services:\n  a:\n    image: a@${DIGEST}\n    networks: [p]\nnetworks:\n  p: { external: true }\n` }, /can reach the network/],
        ["host network", { "docker-compose.yml": `services:\n  a:\n    image: a@${DIGEST}\n    network_mode: host\n` }, /can reach the network/],
        ["docker run with a network", { "x.sh": "docker run --rm img\n" }, /--network none/],
        ["short cooldown in bunfig", { "bunfig.toml": "[install]\nminimumReleaseAge = 1\n" }, /minimumReleaseAge/],
    ])("rejects %s", (_name, files, message) => {
        expect(run(files).join("\n")).toMatch(message);
    });

    test("an internal network needs no approval", () => {
        const compose = `services:\n  a:\n    image: a@${DIGEST}\n    networks: [p]\nnetworks:\n  p: { internal: true }\n`;
        const found = run({ "docker-compose.yml": compose, ...ledger({ [`image:a@${DIGEST}`]: [DIGEST, "2027-01-01"] }) });
        expect(found).toEqual([]);
    });

    test("cooldown, hash mismatch and missing entries", () => {
        const files = lock(npmRow);
        expect(run(files).join()).toMatch(/not in the ledger/);
        expect(run({ ...files, ...ledger({ "npm:left-pad@1.0.0": [SRI, "2027-05-02"] }) })).toEqual([]);
        expect(run({ ...files, ...ledger({ "npm:left-pad@1.0.0": [SRI, "2027-05-03"] }) }).join()).toMatch(/under 30 days/);
        expect(run({ ...files, ...ledger({ "npm:left-pad@1.0.0": ["sha512-other", "2027-01-01"] }) }).join()).toMatch(/differs/);
        expect(run(ledger({ "npm:gone@1.0.0": [SRI, "2027-01-01"] })).join()).toMatch(/no longer used/);
    });

    test("an exception covers one hash only", () => {
        const files = { ...lock(npmRow), ...ledger({ "npm:left-pad@1.0.0": [SRI, "2027-05-30"] }) };
        const except = (hash: string) => ({ "tools/supply-chain/exceptions.json": JSON.stringify([{ id: "npm:left-pad@1.0.0", hash, reason: "advisory" }]) });
        expect(run({ ...files, ...except(SRI) })).toEqual([]);
        expect(run({ ...files, ...except("sha512-other") }).join()).toMatch(/under 30 days/);
    });
});
