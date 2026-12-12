/**
 * Start at the GOG Battlefront (2004) main menu in the active dev harness tab.
 *
 * bun tools/harness.ts run tools/harness/battlefront-bespin.harness.ts
 */
import { harness } from "../harness";

const cursor = `
    const memory = System.getInstance().process.getCurrentMemory();
    const view = new DataView(memory.buffer, memory.byteOffset, memory.byteLength);
    return [view.getInt32(0x8a4644, true), view.getInt32(0x8a4648, true)];
`;

// Battlefront's menu cursor uses logical 1024×768 coordinates. Reading its
// position allows relative mouse input regardless of the Chrome window size.
const route = [
    { label: "Singleplayer", x: 370, y: 467, waitMs: 2600 },
    { label: "Instant Action", x: 261, y: 439, waitMs: 1800 },
    { label: "Bespin: Platforms", x: 151, y: 196, waitMs: 850 },
    { label: "Add selected map", x: 512, y: 358, waitMs: 1200 },
    { label: "Clone Wars", x: 183, y: 353, waitMs: 750, doubleClick: true },
    { label: "Launch", x: 912, y: 716, waitMs: 24000 },
];

for (const { label, x, y, waitMs, doubleClick } of route) {
    const pointer = await harness().call("evalWorker", cursor).run();
    if (!pointer.ok) throw new Error(`${label}: ${pointer.error?.message}`);
    const position = pointer.named.evalWorker as [number, number];
    const click = harness().moveRelative(x - position[0], y - position[1])
        .sleep(160).clickHere(130);
    if (doubleClick) click.sleep(220).clickHere(130);
    const result = await click.sleep(waitMs).run();
    if (!result.ok) throw new Error(`${label}: ${result.error?.message}`);
    console.log(label);
}

// The spawn screen switches its input handling after Launch. Its keyboard
// controls reliably accept the default class and spawn without reading pixels.
const spawn = await harness().keyHold("Enter", 350).sleep(1600)
    .keyHold("Space", 350).sleep(2400).run();
if (!spawn.ok) throw new Error(`Spawn: ${spawn.error?.message}`);
console.log("Spawn");
