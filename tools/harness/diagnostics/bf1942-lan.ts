/**
 * Two Battlefield 1942 clients on a virtual LAN: one hosts Battle of Britain, the other finds it
 * in the LAN list, joins, and both spawn. Needs the dev server and a LAN relay already running,
 * and a bundle built as in docs/battlefield-1942.md (800x600).
 *
 *   BF_WGB=/path/to/bf1942.wgb bun tools/harness/diagnostics/bf1942-lan.ts
 *
 * BS_WGB_ROOTS must cover the bundle. Without a GPU, point BS_CHROME_PATH at a wrapper that adds
 * `--enable-unsafe-swiftshader --use-angle=swiftshader` and no WebGPU flags: the app then falls
 * back to WebGL2, which software-renders an order of magnitude faster than software WebGPU.
 * Screenshots and timings go to a fresh logs/bf1942-lan-* directory.
 */
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { CdpSession, findOrCreateTab, launchOrAttachChrome, pageEval } from "../../cdp-core";

const bundle = process.env.BF_WGB;
assert(bundle, "BF_WGB must name the bundle");
const web = process.env.BS_DEV_ORIGIN ?? "http://localhost:5174";
const relay = process.env.BF_RELAY ?? "http://127.0.0.1:9001";
const runId = Date.now().toString(36);
const output = resolve("logs", "bf1942-lan-" + runId);
mkdirSync(output, { recursive: true });

type Player = { role: string; session: CdpSession };
type Rect = [number, number, number, number];

/** Mean colour of a fixed rectangle (fractions of the frame) that identifies a screen. */
const SCREENS: Record<"profile" | "briefing" | "servers" | "hud", { rect: Rect; rgb: number[] }> = {
    profile: { rect: [0.695, 0.624, 0.75, 0.648], rgb: [95, 100, 70] },
    // Table headers, not buttons: a button changes colour under the cursor.
    briefing: { rect: [0.4, 0.352, 0.6, 0.37], rgb: [132, 125, 76] },
    servers: { rect: [0.098, 0.256, 0.255, 0.282], rgb: [132, 125, 76] },
    hud: { rect: [0.04, 0.01, 0.115, 0.04], rgb: [69, 68, 60] },
};

/** Button centres in guest pixels of the 800x600 menus. */
const AT = {
    useProfile: [582, 382], multiplay: [186, 98], local: [293, 98], createGame: [401, 98],
    addLevel: [581, 321], startLocal: [617, 548], join: [726, 548], ready: [392, 438],
    alliedSpawn: [407, 196], axisSpawn: [361, 470], done: [683, 571],
} as const;
/** The menu cursor is DirectInput-relative and travels this many guest pixels per mouse count. */
const PIXELS_PER_COUNT = 1.63;

async function steps(p: Player, list: unknown[]): Promise<any> {
    const result: any = await pageEval(p.session, `window.__BS__.harness.__runSteps(${JSON.stringify(list)})`, { timeoutMs: 200_000 });
    assert(result.ok, `${p.role}: ${JSON.stringify(result.error ?? result)}`);
    return result;
}

async function click(p: Player, [x, y]: readonly [number, number]): Promise<void> {
    const frames = { cmd: "tickFrames", args: [3] };
    await steps(p, [
        { cmd: "moveRelative", args: [-2000, -2000] }, frames,
        { cmd: "moveRelative", args: [Math.round(x / PIXELS_PER_COUNT), Math.round(y / PIXELS_PER_COUNT)] }, frames,
        { cmd: "clickHere", args: [] }, frames,
    ]);
}

async function frame(p: Player): Promise<string> {
    const result = await steps(p, [{ cmd: "shot", args: [{ source: "screen" }] }]);
    return result.steps[0].result.base64;
}

async function meanColour(p: Player, png: string, [x0, y0, x1, y1]: Rect): Promise<number[]> {
    return pageEval(p.session, `(async () => {
        const blob = await (await fetch("data:image/png;base64,${png}")).blob();
        const image = await createImageBitmap(blob);
        const canvas = new OffscreenCanvas(image.width, image.height);
        const context = canvas.getContext("2d");
        context.drawImage(image, 0, 0);
        const x = Math.floor(${x0} * image.width), y = Math.floor(${y0} * image.height);
        const data = context.getImageData(x, y, Math.floor(${x1} * image.width) - x, Math.floor(${y1} * image.height) - y).data;
        const sum = [0, 0, 0];
        for (let i = 0; i < data.length; i += 4) for (let c = 0; c < 3; c++) sum[c] += data[i + c];
        return sum.map(v => v / (data.length / 4));
    })()`);
}

async function save(p: Player, name: string, png?: string): Promise<void> {
    writeFileSync(join(output, `${p.role}-${name}.png`), Buffer.from(png ?? await frame(p), "base64"));
}

async function waitScreen(p: Player, name: keyof typeof SCREENS, seconds = 300): Promise<void> {
    const { rect, rgb } = SCREENS[name];
    const end = Date.now() + seconds * 1000;
    while (Date.now() < end) {
        // Capture fails until the guest has presented its first frame.
        const png = await frame(p).catch(() => null);
        if (!png) { await Bun.sleep(1000); continue; }
        const colour = await meanColour(p, png, rect);
        if (colour.every((v, i) => Math.abs(v - rgb[i]) < 12)) return save(p, name, png);
        await Bun.sleep(1000);
    }
    await save(p, "timeout-" + name);
    throw Error(`${p.role} never reached the ${name} screen; see ${output}`);
}

/** Open the Multiplay submenu. A click during a menu transition is dropped, and the next one then
 *  lands on whatever is underneath, so confirm the button turned from grey to tan. */
async function openMultiplay(p: Player): Promise<void> {
    for (let attempt = 0; attempt < 6; attempt++) {
        await steps(p, [{ cmd: "tickFrames", args: [20] }]);
        await click(p, AT.multiplay);
        await steps(p, [{ cmd: "tickFrames", args: [20] }]);
        const [r, , b] = await meanColour(p, await frame(p), [0.174, 0.112, 0.19, 0.125]);
        if (r - b > 15) return;
    }
    await save(p, "timeout-multiplay");
    throw Error(`${p.role}: the Multiplay menu never opened; see ${output}`);
}

/** Click a button that leaves `name`, retrying while the screen is still up (a dropped click). */
async function clickAway(p: Player, button: readonly [number, number], name: keyof typeof SCREENS): Promise<void> {
    const { rect, rgb } = SCREENS[name];
    for (let attempt = 0; attempt < 6; attempt++) {
        await steps(p, [{ cmd: "tickFrames", args: [20] }]);
        await click(p, button);
        await steps(p, [{ cmd: "tickFrames", args: [20] }]);
        const colour = await meanColour(p, await frame(p), rect);
        if (!colour.every((v, i) => Math.abs(v - rgb[i]) < 12)) return;
    }
    await save(p, "timeout-leave-" + name);
    throw Error(`${p.role} never left the ${name} screen; see ${output}`);
}

const timings: Record<string, number> = {};
async function timed(name: string, work: () => Promise<unknown>): Promise<void> {
    const start = Date.now();
    await work();
    timings[name] = Math.round((Date.now() - start) / 100) / 10;
    console.log(`${name}: ${timings[name]} s`);
}

async function player(role: string, port: number): Promise<Player> {
    await launchOrAttachChrome({ port, profile: join(resolve("logs"), "bf1942-profile-" + role), autoplay: true });
    const target = await findOrCreateTab(web + "/?game=dev", { port });
    const session = await CdpSession.connect(target.webSocketDebuggerUrl!, { timeoutMs: 30_000 });
    const end = Date.now() + 120_000;
    while (Date.now() < end) {
        try {
            if (await pageEval(session, "Boolean(window.__BS__?.harness && window.loadApp)", { timeoutMs: 5000 })) return { role, session };
        } catch { /* the page is still loading */ }
        await Bun.sleep(500);
    }
    throw Error(role + ": page never became ready");
}

/** Load the bundle, join the relay room and dismiss the profile dialog. */
async function boot(p: Player): Promise<void> {
    const url = "/__wgb/?path=" + encodeURIComponent(resolve(bundle!));
    await pageEval(p.session, `window.__BS__.harness.openWgb(${JSON.stringify(url)})`, { timeoutMs: 200_000 });
    const config = { serverUrl: relay, room: "bf1942-" + runId };
    await pageEval(p.session, `window.worker.postMessage({type:"set_network",network:${JSON.stringify(config)}})`);
    await waitScreen(p, "profile");
    await click(p, AT.useProfile);
}

try {
    let host!: Player, joiner!: Player;
    await timed("boot both to menu", async () => {
        // One at a time: two software renderers booting together starve each other.
        host = await player("host", Number(process.env.BF_HOST_CDP ?? 9333));
        await boot(host);
        joiner = await player("joiner", Number(process.env.BF_JOIN_CDP ?? 9334));
        await boot(joiner);
    });
    await timed("host loads the level", async () => {
        await openMultiplay(host);
        for (const button of [AT.createGame, AT.addLevel, AT.startLocal]) {
            await click(host, button);
            await steps(host, [{ cmd: "tickFrames", args: [20] }]);
        }
        await waitScreen(host, "briefing", 900);
    });
    await timed("joiner finds the server", async () => {
        await openMultiplay(joiner);
        await click(joiner, AT.local);
        await waitScreen(joiner, "servers");
    });
    await timed("joiner loads the level", async () => {
        await clickAway(joiner, AT.join, "servers");
        await waitScreen(joiner, "briefing", 900);
    });
    await timed("both spawn", async () => {
        for (const [p, spawn] of [[host, AT.alliedSpawn], [joiner, AT.axisSpawn]] as const) {
            await clickAway(p, AT.ready, "briefing");
            await steps(p, [{ cmd: "tickFrames", args: [20] }]);
            await click(p, spawn);
            await click(p, AT.done);
            await waitScreen(p, "hud");
        }
    });
    console.log(`PASS total ${Object.values(timings).reduce((a, b) => a + b, 0).toFixed(1)} s, evidence in ${output}`);
} finally {
    writeFileSync(join(output, "timings.json"), JSON.stringify(timings, null, 2));
}
process.exit(0);
