#!/usr/bin/env bun
/**
 * Gate step: everything fetched from outside is pinned by content hash and was published at least
 * 30 days ago, and no container reaches the network without approval. Runs offline.
 *
 * tools/supply-chain/ledger.json records, per pinned item, its hash and publish date. After a
 * dependency change run `bun tools/supply-chain/update-ledger.ts` (needs network); CI re-checks
 * the recorded dates against the registries with `--verify`.
 *
 * Usage: bun tools/validate-dependency-pins.ts [repo-root]
 */
import { join, resolve } from "node:path";
import { readFileSync } from "node:fs";
import { collect } from "./supply-chain/inventory";
import { checkPolicy, COOLDOWN_DAYS } from "./supply-chain/policy";

type Ledger = Record<string, [hash: string, published: string]>;
interface Exception { id: string; hash: string; reason: string }

export function validate(root: string, now = new Date()): string[] {
    const json = (f: string) => JSON.parse(readFileSync(join(root, f), "utf8"));
    const { items, problems } = collect(root);
    problems.push(...checkPolicy(root, items));
    const ledger = json("tools/supply-chain/ledger.json") as Ledger;
    const exceptions = json("tools/supply-chain/exceptions.json") as Exception[];
    const cutoff = new Date(now.getTime() - COOLDOWN_DAYS * 86400_000).toISOString().slice(0, 10);

    for (const { id, hash, where } of items.values()) {
        const entry = ledger[id];
        if (!entry) { problems.push(`${where}: ${id} is not in the ledger (bun tools/supply-chain/update-ledger.ts)`); continue; }
        const [recorded, published] = entry;
        if (recorded !== hash) problems.push(`${where}: ${id} hash differs from the ledger`);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(published)) problems.push(`ledger: ${id} has no publish date`);
        else if (published > cutoff && !exceptions.some(e => e.id === id && e.hash === hash && e.reason)) {
            problems.push(`${where}: ${id} was published ${published}, under ${COOLDOWN_DAYS} days ago`);
        }
    }
    for (const id of Object.keys(ledger)) if (!items.has(id)) problems.push(`ledger: ${id} is no longer used; remove it`);
    return problems;
}

if (import.meta.main) {
    const root = resolve(process.argv[2] ?? join(import.meta.dir, ".."));
    const problems = validate(root);
    if (problems.length) {
        for (const p of problems) console.error(`  ${p}`);
        console.error(`validate-dependency-pins: ${problems.length} problem(s)`);
        process.exit(1);
    }
    console.log("validate-dependency-pins: OK");
}
