/**
 * GetCharWidth{A,W,32A,32W} share one implementation and must reject a reversed or oversized
 * range instead of walking guest memory.
 */
import { afterEach, expect, test } from "bun:test";
import { System } from "../../src/worker/core/system";
import { GDIContext } from "../../src/worker/modules/gdi32/context";
import { createPaintingExports } from "../../src/worker/modules/gdi32/painting";

type Thunk = (c: unknown, m: Uint8Array, a: number[]) => number;

const savedInstance = (System as unknown as { instance: unknown }).instance;
afterEach(() => { (System as unknown as { instance: unknown }).instance = savedInstance; });

function setup() {
    const mem = new Uint8Array(0x1000);
    (System as unknown as { instance: unknown }).instance = { gdiContext: new GDIContext(), process: { getCurrentMemory: () => mem } };
    return { mem, exports: createPaintingExports() as Record<string, Thunk> };
}

test("a reversed range, a null buffer and an oversized range fail", () => {
    const { mem, exports } = setup();
    const f = exports["GetCharWidth32W"]!;
    expect(f({}, mem, [0, 0x43, 0x41, 0x100])).toBe(0);
    expect(f({}, mem, [0, 0x41, 0x43, 0])).toBe(0);
    expect(f({}, mem, [0, 0, 0x10000, 0x100])).toBe(0);
});
