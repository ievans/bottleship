import { expect, test } from "bun:test";
import { createPaintingExports } from "../../src/worker/modules/gdi32/painting";

const DEFAULT_PALETTE = (0x80000000 | 15) >>> 0;

test("the stock DEFAULT_PALETTE holds the 20 static system colours", () => {
    const exports = createPaintingExports() as Record<string, any>;
    const mem = new Uint8Array(256).fill(0xee);
    const call = (name: string, ...args: number[]) => exports[name]({}, mem, args);
    const rgb = (i: number) => Array.from(mem.subarray(16 + i * 4, 19 + i * 4));

    expect(call("GetPaletteEntries", DEFAULT_PALETTE, 0, 20, 0)).toBe(20);
    expect(call("GetPaletteEntries", DEFAULT_PALETTE, 0, 10, 16)).toBe(10);
    expect(rgb(7)).toEqual([192, 192, 192]);
    expect(call("GetPaletteEntries", DEFAULT_PALETTE, 10, 10, 16)).toBe(10);
    expect(rgb(1)).toEqual([160, 160, 164]);
    expect(rgb(9)).toEqual([255, 255, 255]);
    expect(call("GetNearestPaletteIndex", DEFAULT_PALETTE, 0x0000ff)).toBe(13);
});
