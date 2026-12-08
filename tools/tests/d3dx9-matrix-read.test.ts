import { afterEach, expect, test } from "bun:test";
import { Mem } from "../../src/worker/core/memory/mem-accessor";
import type { X86Context } from "../../src/worker/core/thunking/thunk-dispatcher";
import { createMathExports } from "../../src/worker/modules/d3dx9/math";

const PAGE_SIZE = 0x1000;
const source = PAGE_SIZE - 32;
const right = 0x2100;
const output = 0x2200;
const context = {} as X86Context;
const math = createMathExports();

function fixture(denySecondPage = false) {
    const memory = new Uint8Array(3 * PAGE_SIZE);
    const view = new DataView(memory.buffer);
    const write = (address: number, values: number[]) => {
        values.forEach((value, index) => view.setFloat32(address + index * 4, value, true));
    };
    const read = (address: number) => Array.from({ length: 16 }, (_, index) =>
        view.getFloat32(address + index * 4, true));
    Mem.bind(() => memory, (address, size) => !denySecondPage ||
        address + size <= PAGE_SIZE || address >= 2 * PAGE_SIZE);
    write(source, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
    write(right, [2, 0, 0, 0, 0, 3, 0, 0, 0, 0, 4, 0, 0, 0, 0, 5]);
    return { memory, read, write };
}

afterEach(() => Mem.bind(() => new Uint8Array()));

test("matrix multiply reads across a page boundary before writing an aliased output", () => {
    const { memory, read } = fixture();
    expect(math.D3DXMatrixMultiply(context, memory, [source, source, right])).toBe(source);
    expect(read(source)).toEqual([2, 6, 12, 20, 10, 18, 28, 40, 18, 30, 44, 60, 26, 42, 60, 80]);
});

test("matrix multiply preserves its output when the source crosses into an unreadable page", () => {
    const { memory, read, write } = fixture(true);
    const sentinel = Array(16).fill(17);
    write(output, sentinel);

    expect(math.D3DXMatrixMultiply(context, memory, [output, source, right])).toBe(0);
    expect(read(output)).toEqual(sentinel);
});
