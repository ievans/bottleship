/**
 * DeleteObject releases a DIB section's bits. A toolkit that creates one per repaint
 * (Java AWT) otherwise exhausts the heap within minutes.
 */
import { afterEach, expect, test } from "bun:test";
import { System } from "../../src/worker/core/system";
import { createPaintingExports } from "../../src/worker/modules/gdi32/painting";

const BMI = 0x100, PPV = 0x200, BITS = 0x1000;
const system = System.getInstance() as unknown as { process: unknown };
const saved = system.process;
afterEach(() => { system.process = saved; });

test("DeleteObject frees the bits CreateDIBSection allocated", () => {
    const freed: number[] = [];
    system.process = {
        memory: { alloc: () => BITS, free: (addr: number) => { freed.push(addr); } },
        getModule: () => undefined,
    };
    const mem = new Uint8Array(0x2000);
    const view = new DataView(mem.buffer);
    view.setUint32(BMI, 40, true);
    view.setInt32(BMI + 4, 4, true);
    view.setInt32(BMI + 8, 4, true);
    view.setUint16(BMI + 14, 16, true);
    const api = createPaintingExports() as unknown as
        Record<string, (ctx: unknown, mem: Uint8Array, args: number[]) => number>;

    const hbm = api["CreateDIBSection"]({}, mem, [0, BMI, 0, PPV, 0, 0]);
    expect(view.getUint32(PPV, true)).toBe(BITS);
    expect(api["DeleteObject"]({}, mem, [hbm])).toBe(1);
    expect(freed).toEqual([BITS]);
});
