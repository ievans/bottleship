/**
 * StretchDIBits with a negative source height covers the rows ending at ySrc, flipped, and
 * DIB_PAL_COLORS reads the color table as indices into the DC's palette.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { createPaintingExports } from "../../src/worker/modules/gdi32/painting";
import { System } from "../../src/worker/core/system";

const BMI = 0x100;
const BITS = 0x800;
const HDC = 0x7701;
const realImageData = (globalThis as { ImageData?: unknown }).ImageData;
let drawn: Uint8ClampedArray | null = null;

beforeEach(() => {
    drawn = null;
    (globalThis as { ImageData?: unknown }).ImageData = class {
        constructor(public data: Uint8ClampedArray, public width: number, public height: number) {}
    };
    const gdi = System.getInstance().gdiContext;
    gdi.contexts.set(HDC, {
        canvas: {},
        putImageData: (image: { data: Uint8ClampedArray }) => { drawn = image.data.slice(); },
    } as never);
    gdi.hdcStates.set(HDC, {} as never);
});
afterEach(() => {
    (globalThis as { ImageData?: unknown }).ImageData = realImageData;
    System.getInstance().gdiContext.releaseDC(HDC);
});

/** A bottom-up 4x2 8bpp DIB whose first scan line is index 0 and second is index 1. */
function guestDib(): Uint8Array {
    const mem = new Uint8Array(0x1000);
    const view = new DataView(mem.buffer);
    view.setUint32(BMI, 40, true);
    view.setInt32(BMI + 4, 4, true);
    view.setInt32(BMI + 8, 2, true);
    view.setUint16(BMI + 12, 1, true);
    view.setUint16(BMI + 14, 8, true);
    view.setUint32(BMI + 32, 2, true);
    mem.fill(1, BITS + 4, BITS + 8);
    return mem;
}

function stretch(mem: Uint8Array, ySrc: number, hSrc: number, usage: number): number[] {
    const fn = createPaintingExports()["StretchDIBits"] as (ctx: unknown, mem: Uint8Array, args: number[]) => number;
    expect(fn({}, mem, [HDC, 0, 0, 4, 2, 0, ySrc, 4, hSrc, BITS, BMI, usage, 0xcc0020])).toBe(2);
    return [drawn![0], drawn![16]];
}

test("negative source height flips the rows ending at ySrc", () => {
    const mem = guestDib();
    mem.set([10, 10, 10, 0, 200, 200, 200, 0], BMI + 40);
    expect(stretch(mem, 0, 2, 0)).toEqual([200, 10]);
    expect(stretch(mem, 3, -2, 0)).toEqual([10, 200]);
});

test("DIB_PAL_COLORS indexes the DC palette", () => {
    const mem = guestDib();
    // Stock palette entries 0 and 7 are black and light gray.
    new DataView(mem.buffer).setUint16(BMI + 40, 0, true);
    new DataView(mem.buffer).setUint16(BMI + 42, 7, true);
    expect(stretch(mem, 0, 2, 1)).toEqual([192, 0]);
});

// Java 2D pushes its offscreen images to a 16bpp display this way.
test("SetDIBitsToDevice draws a 16bpp DIB as 555, or by its BI_BITFIELDS masks", () => {
    const mem = new Uint8Array(0x1000);
    const view = new DataView(mem.buffer);
    view.setUint32(BMI, 40, true);
    view.setInt32(BMI + 4, 2, true);
    view.setInt32(BMI + 8, -1, true);
    view.setUint16(BMI + 12, 1, true);
    view.setUint16(BMI + 14, 16, true);
    const fn = createPaintingExports()["SetDIBitsToDevice"] as (ctx: unknown, mem: Uint8Array, args: number[]) => number;
    const draw = () => fn({}, mem, [HDC, 0, 0, 2, 1, 0, 0, 0, 1, BITS, BMI, 0]);

    view.setUint16(BITS, 0x7c00, true);
    view.setUint16(BITS + 2, 0x03e0, true);
    expect(draw()).toBe(1);
    expect([...drawn!]).toEqual([255, 0, 0, 255, 0, 255, 0, 255]);

    view.setUint32(BMI + 16, 3, true);
    [0xf800, 0x07e0, 0x001f].forEach((mask, i) => view.setUint32(BMI + 40 + i * 4, mask, true));
    view.setUint16(BITS, 0xf800, true);
    view.setUint16(BITS + 2, 0x07e0, true);
    expect(draw()).toBe(1);
    expect([...drawn!]).toEqual([255, 0, 0, 255, 0, 255, 0, 255]);
});
