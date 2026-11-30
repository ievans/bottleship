import { beforeEach, expect, test } from "bun:test";
import { Mem } from "../../src/worker/core/memory/mem-accessor";
import { createMathExports } from "../../src/worker/modules/d3dx9/math";
import type { X86Context } from "../../src/worker/core/thunking/thunk-dispatcher";

const memory = new Uint8Array(256);
const view = new DataView(memory.buffer);
const math = createMathExports();
const context = {} as X86Context;
const source = 32;
const output = 112;
const determinant = 200;

beforeEach(() => {
    memory.fill(0);
    Mem.bind(() => memory);
});

function writeMatrix(addr: number, values: number[]): void {
    values.forEach((value, i) => view.setFloat32(addr + i * 4, value, true));
}

function readMatrix(addr: number): number[] {
    return Array.from({ length: 16 }, (_, i) => view.getFloat32(addr + i * 4, true));
}

test("D3DXMatrixScaling writes the diagonal and returns its destination", () => {
    const values = new Float32Array([2, -3, 4]);
    const argumentsAsDwords = Array.from(new Uint32Array(values.buffer));
    expect(math.D3DXMatrixScaling(context, memory, [output, ...argumentsAsDwords])).toBe(output);
    expect(readMatrix(output)).toEqual([
        2, 0, 0, 0,
        0, -3, 0, 0,
        0, 0, 4, 0,
        0, 0, 0, 1,
    ]);
});

test("D3DXMatrixInverse supports an aliased input, pivoting and an optional determinant", () => {
    writeMatrix(source, [
        0, 2, 0, 0,
        1, 0, 0, 0,
        0, 0, 4, 0,
        3, 8, 4, 1,
    ]);
    expect(math.D3DXMatrixInverse(context, memory, [source, determinant, source])).toBe(source);
    expect(view.getFloat32(determinant, true)).toBe(-8);
    expect(readMatrix(source)).toEqual([
        0, 1, 0, 0,
        0.5, 0, 0, 0,
        0, 0, 0.25, 0,
        -4, -3, -1, 1,
    ]);
    expect(math.D3DXMatrixInverse(context, memory, [output, 0, source])).toBe(output);
});

test("D3DXMatrixInverse rejects a singular matrix without overwriting the output", () => {
    const previous = Array(16).fill(7);
    writeMatrix(output, previous);
    expect(math.D3DXMatrixInverse(context, memory, [output, 0, source])).toBe(0);
    expect(readMatrix(output)).toEqual(previous);
});
