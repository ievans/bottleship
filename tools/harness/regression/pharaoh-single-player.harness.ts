/**
 * Pharaoh + Cleopatra (GOG, packed from an owned installer) single player, end to end:
 *
 *  - boot to the main menu and create a family;
 *  - start the first campaign mission and build housing;
 *  - Save game writes the city into the family's save directory;
 *  - a fresh worker loads that save back and reads the file.
 *
 * Prereqs: `bun tools/harness.ts up`. WGB = a bundle from `tools/gog-to-wgb.ts`, with the
 * intro movies turned off: `bun tools/wgb.ts patch-manifest <wgb> emulator.skipVideo true`.
 * Writes evidence to logs/<BS_TAB>/pharaoh-sp/. The run owns one family, `breg`: it removes
 * the previous run's copy before creating it.
 */
import { mkdirSync } from "node:fs";
import { relative, resolve } from "node:path";
import { harness, closeHarnessConnection } from "../../harness";
import { decodePng } from "../../png-diff";

const wgb = process.env.WGB;
if (!wgb) throw new Error("WGB must point to the packed Pharaoh bundle (a local owned copy)");
// Typed one key at a time: the name field drops characters that arrive in one burst.
const FAMILY = "breg";
const CITY_SAVE = "My Egyptian City.sav";

// Guest coordinates, 640x480.
const UI = {
    title: [320, 300], play: [319, 111], createFamily: [206, 343], familyContinue: [476, 259],
    beginHistory: [319, 140], beginMission: [610, 450], skipCinematic: [320, 240], toCity: [590, 437],
    closePopup: [611, 453], housing: [502, 306], fileMenu: [22, 11], saveGame: [66, 102],
    confirm: [410, 346], proceed: [458, 343], loadSaved: [319, 236],
} as const;
// Free ground beside the road in the first mission's opening view.
const PLOTS = [[300, 375], [325, 362], [350, 350]] as const;
// Tight around PLOTS: the rest of the view animates on its own.
const BUILT_AREA = [270, 320, 380, 395] as const;

type Chain = ReturnType<typeof harness>;
type Point = readonly [number, number];

const out = resolve("logs", process.env.BS_TAB ?? "pharaoh-sp", "pharaoh-sp");
mkdirSync(out, { recursive: true });

function fail(msg: string): never { throw new Error(msg); }

async function step(what: string, chain: Chain): Promise<Record<string, any>> {
    const r = await chain.run();
    if (!r.ok) fail(`${what}: ${JSON.stringify(r.error)}`);
    return r.named as Record<string, any>;
}

async function click(at: Point, settleMs: number): Promise<void> {
    await step("click", harness().move(at[0], at[1]).sleep(800).clickHold(at[0], at[1], 600).sleep(settleMs));
}

async function shot(label: string): Promise<ReturnType<typeof decodePng>> {
    const s = (await step("shot", harness().shot())).shot as { base64: string };
    const bytes = Buffer.from(s.base64, "base64");
    await Bun.write(resolve(out, `${label}.png`), bytes);
    return decodePng(new Uint8Array(bytes));
}

/** Mean per-channel difference over a guest-space rectangle. */
function meanDiff(a: ReturnType<typeof decodePng>, b: ReturnType<typeof decodePng>, r: readonly number[]): number {
    const k = a.width / 640;
    let sum = 0, n = 0;
    for (let y = Math.floor(r[1]! * k); y < Math.floor(r[3]! * k); y++) {
        for (let x = Math.floor(r[0]! * k); x < Math.floor(r[2]! * k); x++) {
            const i = (y * a.width + x) * 4;
            sum += Math.abs(a.data[i]! - b.data[i]!) + Math.abs(a.data[i + 1]! - b.data[i + 1]!) + Math.abs(a.data[i + 2]! - b.data[i + 2]!);
            n += 3;
        }
    }
    return sum / n;
}

async function guestHealth(what: string): Promise<void> {
    const r = (await step("report", harness().report())).report as { crash: unknown; faults: unknown[] };
    if (r.crash || (r.faults ?? []).length) fail(`${what}: guest fault ${JSON.stringify(r.faults ?? r.crash).slice(0, 400)}`);
}

async function list(path: string): Promise<{ name: string; path: string; kind: string; size: number }[]> {
    return (await step("fsList", harness().fsList(path))).fsList ?? [];
}

async function bootToMenu(): Promise<string> {
    await step("boot", harness().openWgb(wgb!).sleep(25_000));
    await click(UI.title, 6000);
    const st = (await step("cwd", harness().call("fsList", "C:/Games"))).fsList as { path: string }[];
    const root = st.find((e) => /gog-/i.test(e.path))?.path;
    if (!root) fail("no GOG game directory under C:/Games");
    return `${root}/Save`;
}

try {
    // 1. Main menu → new family → first mission.
    let saveDir = await bootToMenu();
    for (const f of await list(`${saveDir}/${FAMILY}`)) await step("drop old save", harness().fsDelete(f.path));
    await step("drop old family", harness().fsDelete(`${saveDir}/${FAMILY}.dat`));
    const others = (await list(saveDir)).filter((e) => e.name.toLowerCase().endsWith(".dat"));
    await click(UI.play, 6000);
    // With no families on record the game asks for a name at once.
    if (others.length) await click(UI.createFamily, 5000);
    for (const c of FAMILY) await step("type family name", harness().type(c).sleep(1000));
    await click(UI.familyContinue, 6000);
    if (!(await list(saveDir)).some((e) => e.name.toLowerCase() === `${FAMILY}.dat`)) fail("the family was not created");
    await click(UI.beginHistory, 8000);
    await click(UI.beginMission, 10_000);
    await click(UI.skipCinematic, 10_000);
    await click(UI.toCity, 12_000);
    await click(UI.closePopup, 5000);

    // 2. Build housing.
    const empty = await shot("01-city");
    await click(UI.housing, 2000);
    for (const p of PLOTS) await click(p, 3000);
    const built = await shot("02-housing");
    const change = meanDiff(empty, built, BUILT_AREA);
    if (change < 10) fail(`no houses appeared on the plots (diff ${change.toFixed(1)})`);
    await guestHealth("first mission");

    // 3. Save game.
    await click(UI.fileMenu, 4000);
    await click(UI.saveGame, 5000);
    await shot("03-save-dialog");
    await click(UI.confirm, 8000);
    const savePath = `${saveDir}/${FAMILY}/${CITY_SAVE}`;
    const st = (await step("fsStat", harness().fsStat(savePath))).fsStat as { exists?: boolean; size?: number } | null;
    if (!st || st.exists === false || (st.size ?? 0) < 100_000) fail(`Save game wrote no save at ${savePath}: ${JSON.stringify(st)}`);

    await step("flush", harness().fsFlush());

    // 4. Fresh worker: load the save back.
    saveDir = await bootToMenu();
    const families = (await list(saveDir)).map((e) => e.name.toLowerCase())
        .filter((n) => n.endsWith(".dat")).map((n) => n.slice(0, -4)).sort();
    await click(UI.play, 6000);
    const row = families.indexOf(FAMILY);
    if (row < 0) fail("the family did not survive the reload");
    await click([181, 134 + 16 * row], 3000);
    await click(UI.proceed, 6000);
    await click(UI.loadSaved, 6000);
    await shot("04-load-dialog");
    await step("io reset", harness().call("fsIoReport", { reset: true, top: 1 }));
    await click(UI.confirm, 15_000);
    await shot("05-loaded");
    const io = (await step("io", harness().call("fsIoReport", { top: 400, sort: "reads" }))).fsIoReport as
        { enabled: boolean; top: Array<{ path: string; reads: number }> };
    if (!io.enabled) fail("file I/O census is disabled; cannot tell which save was loaded");
    if (!io.top.some((r) => r.path.toLowerCase().endsWith(CITY_SAVE.toLowerCase()) && r.reads > 0)) {
        fail(`Load did not read ${savePath}`);
    }
    await guestHealth("loaded save");
    console.log(`OK — Pharaoh single player: family, first mission, housing, save, fresh-worker load; ` +
                `evidence: ${relative(process.cwd(), out)}`);
} finally {
    closeHarnessConnection();
}
