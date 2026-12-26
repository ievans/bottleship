import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { useProcessTestTimeout } from "./helpers/process-test-timeout";
useProcessTestTimeout();

const SERVER = process.env.SERVER_UNDER_TEST ?? path.resolve(import.meta.dir, "../../deploy/server.ts");
const root = mkdtempSync(path.join(tmpdir(), "bs-server-"));
const dist = path.join(root, "dist");
const apps = path.join(root, "apps");
const outside = path.join(root, "outside.txt");

const canSymlink = (() => {
    const target = path.join(root, "link-target"), link = path.join(root, "link-probe");
    writeFileSync(target, "probe");
    try { symlinkSync(target, link); return true; }
    catch (error) {
        if (!["EPERM", "EACCES", "ENOSYS", "ENOTSUP"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
        return false;
    } finally { rmSync(link, { force: true }); rmSync(target, { force: true }); }
})();

beforeAll(() => {
    mkdirSync(path.join(dist, "assets"), { recursive: true });
    mkdirSync(apps, { recursive: true });
    writeFileSync(path.join(dist, "index.html"), "<!doctype html><title>x</title>");
    writeFileSync(path.join(dist, "assets", "app.js"), "export {}");
    writeFileSync(path.join(dist, "core.wasm"), new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]));
    writeFileSync(path.join(dist, "manifest.webmanifest"), "{}");
    writeFileSync(path.join(apps, "ok.wgb"), new Uint8Array(4096).fill(7));
    writeFileSync(path.join(apps, "page.html"), "<script>alert(1)</script>");
    writeFileSync(path.join(apps, "notes.txt"), "not a bundle");
    writeFileSync(outside, "secret");
    if (canSymlink) symlinkSync(outside, path.join(apps, "escape.wgb"));
    if (canSymlink) symlinkSync(path.join(apps, "ok.wgb"), path.join(apps, "alias.wgb"));
    if (canSymlink) symlinkSync(path.join(apps, "page.html"), path.join(apps, "htmllink.wgb"));
    mkdirSync(path.join(apps, "dir.wgb"));
});

/** Raw request line, so the client cannot normalise the path before it is sent. */
async function rawStatus(base: string, rawPath: string): Promise<number> {
    const url = new URL(base);
    return await new Promise<number>((resolve, reject) => {
        let buf = "";
        void Bun.connect({
            hostname: url.hostname, port: Number(url.port),
            socket: {
                open(sock) { sock.write(`GET ${rawPath} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`); },
                data(_s, d) { buf += d.toString(); },
                close() { resolve(Number(/^HTTP\/1\.1 (\d+)/.exec(buf)?.[1] ?? 0)); },
                error(_s, e) { reject(e); },
            },
        });
    });
}

interface Running { base: string; stop(): Promise<void> }
const running: Running[] = [];
let nextPort = 20000 + Math.floor(Math.random() * 20000);

async function start(env: Record<string, string> = {}): Promise<Running> {
    const port = nextPort++;
    const proc = Bun.spawn(["bun", SERVER], {
        env: { ...process.env, PORT: String(port), BS_DIST_DIR: dist, BS_APPS_DIR: apps, ...env },
        stdout: "ignore", stderr: "ignore",
    });
    const base = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 100; i++) {
        try { if ((await fetch(`${base}/healthz`)).ok) break; } catch { /* not up yet */ }
        await Bun.sleep(50);
    }
    const r = { base, stop: async () => { proc.kill(); await proc.exited; } };
    running.push(r);
    return r;
}
afterAll(async () => { try { for (const r of running) await r.stop(); } finally { rmSync(root, { recursive: true, force: true }); } });

describe("/apps", () => {
    test("serves a bundle, inert if opened as a page, with Range", async () => {
        const { base } = await start();
        const r = await fetch(base + "/apps/ok.wgb");
        expect(r.status).toBe(200);
        expect((await r.arrayBuffer()).byteLength).toBe(4096);
        expect(r.headers.get("content-disposition")).toBe("attachment");
        expect(r.headers.get("content-security-policy")).toBe("sandbox");
        const part = await fetch(base + "/apps/ok.wgb", { headers: { Range: "bytes=10-19" } });
        expect(part.status).toBe(206);
        expect((await part.arrayBuffer()).byteLength).toBe(10);
        expect(part.headers.get("x-content-type-options")).toBe("nosniff");
    });
    test("only .wgb files: planted HTML and other types are not served", async () => {
        const { base } = await start();
        expect((await fetch(base + "/apps/page.html")).status).toBe(404);
        expect((await fetch(base + "/apps/notes.txt")).status).toBe(404);
    });
    test.skipIf(!canSymlink)("a symlink out of the folder is not followed; one inside is", async () => {
        const { base } = await start();
        const esc = await fetch(base + "/apps/escape.wgb");
        expect(esc.status).toBe(404);
        expect(await esc.text()).not.toContain("secret");
        expect((await fetch(base + "/apps/alias.wgb")).status).toBe(200);
    });
    test("a directory named *.wgb is not a bundle, and traversal is refused", async () => {
        const { base } = await start();
        expect((await fetch(base + "/apps/dir.wgb")).status).toBe(404);
        for (const p of ["/apps/../outside.txt", "/apps/%2e%2e/outside.txt", "/apps/..%2foutside.txt", "/apps/%2e%2e%2foutside.txt"]) {
            const status = await rawStatus(base, p);
            expect(status).toBeGreaterThanOrEqual(400);
        }
    });
    test("an encoded /apps prefix gets the same treatment as the plain one", async () => {
        const { base } = await start();
        const r = await fetch(base + "/%61pps/ok.wgb");
        expect(r.status).toBe(200);
        expect(r.headers.get("content-security-policy")).toBe("sandbox");
        expect(r.headers.get("content-disposition")).toBe("attachment");
    });
    test.skipIf(!canSymlink)("a link named .wgb that points at another file type is not served, however it is requested", async () => {
        const { base } = await start();
        for (const p of ["/apps/htmllink.wgb", "/%61pps/htmllink.wgb"]) {
            const r = await fetch(base + p);
            expect(r.status).toBe(404);
            expect(await r.text()).not.toContain("<script>");
        }
    });
    test("bundles are always application/octet-stream", async () => {
        const { base } = await start();
        expect((await fetch(base + "/apps/ok.wgb")).headers.get("content-type")).toBe("application/octet-stream");
    });
    test("a missing apps folder stops the server with a clear message instead of a stack trace", async () => {
        const proc = Bun.spawn(["bun", SERVER], { env: { ...process.env, PORT: String(nextPort++), BS_DIST_DIR: dist, BS_APPS_DIR: path.join(root, "nope") }, stdout: "ignore", stderr: "pipe" });
        expect(await proc.exited).toBe(1);
        expect(await new Response(proc.stderr).text()).toContain("does not exist or cannot be read");
    });
});

describe("/games-catalog.json", () => {
    test("keeps the catalog entries whose bundle is present and adds the bundles it does not name", async () => {
        const inDist = path.join(dist, "games-catalog.json");
        writeFileSync(inDist, JSON.stringify([
            { id: "here", name: "Here", wgbUrl: `/apps/ok.${"a".repeat(64)}.wgb?rev=1`, ownCopy: true },
            { id: "gone", name: "Gone", wgbUrl: "/apps/gone.wgb" },
            { id: "nested", name: "Nested", wgbUrl: "/apps/external-wgb/top.wgb" },
            { id: "remote", name: "Remote", wgbUrl: "https://example.invalid/x.wgb" },
        ]));
        writeFileSync(path.join(apps, "my_game.wgb"), "x");
        writeFileSync(path.join(apps, "top.wgb"), "x");
        const { base } = await start();
        try {
            const list = (await (await fetch(base + "/games-catalog.json")).json()) as { id: string; name: string; ownCopy?: boolean }[];
            expect(list.map((g) => g.id)).toEqual(["here", "nested", "remote", ...(canSymlink ? ["alias"] : []), "my_game"]);
            expect(list[0]!.ownCopy).toBeUndefined();
            expect(list.at(-1)!.name).toBe("my game");
        } finally { rmSync(inDist, { force: true }); rmSync(path.join(apps, "my_game.wgb"), { force: true }); rmSync(path.join(apps, "top.wgb"), { force: true }); }
    });
});

describe("covers beside a bundle", () => {
    test("become the entry's cover and are served as images; other names and types are not", async () => {
        writeFileSync(path.join(apps, "ok.png"), "png");
        writeFileSync(path.join(apps, "ok.svg"), "<svg/>");
        const { base } = await start();
        try {
            const list = (await (await fetch(base + "/games-catalog.json")).json()) as { id: string; coverUrl: string }[];
            expect(list.find((g) => g.id === "ok")!.coverUrl).toBe("/apps/ok.png");
            const cover = await fetch(base + "/apps/ok.png");
            expect(cover.status).toBe(200);
            expect(cover.headers.get("content-type")).toBe("image/png");
            expect((await fetch(base + "/apps/ok.svg")).status).toBe(404);
        } finally { rmSync(path.join(apps, "ok.png"), { force: true }); rmSync(path.join(apps, "ok.svg"), { force: true }); }
    });
});

describe("canonical bundle names", () => {
    test("docs/wgb-names.md lists every catalog bundle", async () => {
        const repo = path.resolve(import.meta.dir, "../..");
        const doc = await Bun.file(path.join(repo, "docs/wgb-names.md")).text();
        const catalog = (await Bun.file(path.join(repo, "public/games-catalog.json")).json()) as { wgbUrl: string }[];
        const names = catalog.filter((g) => g.wgbUrl.startsWith("/apps/"))
            .map((g) => g.wgbUrl.slice("/apps/".length).split("?")[0]!.replace(/\.[a-f0-9]{64}(?=\.wgb$)/, "").replace(/^.*\//, ""));
        expect([...doc.matchAll(/`([^`]+\.wgb)` \|$/gm)].map((m) => m[1])).toEqual(names);
    });
});

describe("catalog covers", () => {
    test("every built-in game has a cover image in public/", async () => {
        const publicDir = path.resolve(import.meta.dir, "../../public");
        const catalog = (await Bun.file(path.join(publicDir, "games-catalog.json")).json()) as { id: string; coverUrl?: string }[];
        const missing: string[] = [];
        for (const game of catalog) {
            if (!game.coverUrl || !await Bun.file(path.join(publicDir, game.coverUrl)).exists()) missing.push(game.id);
        }
        expect(missing).toEqual([]);
    });
});

describe("BS_LAN_SERVER", () => {
    test("is added to deployment.json and allowed by the CSP", async () => {
        const inDist = path.join(dist, "deployment.json");
        writeFileSync(inDist, JSON.stringify({ soundFonts: ["/a.sf3"] }));
        try {
            const { base } = await start({ BS_LAN_SERVER: "http://localhost:9001/", BS_CSP_MODE: "enforce" });
            const r = await fetch(base + "/deployment.json");
            expect(await r.json()).toEqual({ soundFonts: ["/a.sf3"], lanServer: "http://localhost:9001" });
            expect(r.headers.get("content-security-policy")).toContain("connect-src 'self' http://localhost:9001 ws://localhost:9001;");
        } finally { rmSync(inDist, { force: true }); }
    });
    test("anything but a bare http(s) address stops the server", async () => {
        for (const value of ["localhost:9001", "http://user:pw@host", "http://host/path", "ws://host"]) {
            const proc = Bun.spawn(["bun", SERVER], { env: { ...process.env, PORT: String(nextPort++), BS_DIST_DIR: dist, BS_APPS_DIR: apps, BS_LAN_SERVER: value }, stdout: "ignore", stderr: "ignore" });
            expect(await proc.exited).toBe(1);
        }
    });
});
