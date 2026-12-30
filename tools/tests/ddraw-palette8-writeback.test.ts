import { expect, test } from "bun:test";
import { convertRGBAToSurface } from "../../src/worker/modules/ddraw/gpu-texture-utils";

const PALETTE8 = { bpp: 8, flags: 0x20, rMask: 0, gMask: 0, bMask: 0, aMask: 0 };

test("an 8bpp write-back keeps untouched indices and maps new colours to the nearest entry", () => {
    const palette = new Uint32Array(256).fill(0xff000000);
    palette[1] = palette[2] = 0xff0000ff; // two entries with the same red
    palette[3] = 0xff00ff00;
    const mem = new Uint8Array(0x2000);
    mem.set([2, 1], 0x1000);
    const rgba = new Uint8ClampedArray([255, 0, 0, 255, 10, 240, 10, 255]);
    convertRGBAToSurface(rgba, mem, 0x1000, 2, 1, 2, PALETTE8 as never, { palette });
    expect([...mem.subarray(0x1000, 0x1002)]).toEqual([2, 3]);
});
