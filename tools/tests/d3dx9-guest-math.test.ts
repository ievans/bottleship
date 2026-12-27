/** The x86 D3DX math bodies, run by the shipped translator, against the trap handlers. */
import { expect, spyOn, test } from "bun:test";
import { GUEST_MATH_BODIES } from "../../src/worker/modules/d3dx9/guest-math";
import { buildHleModuleImage } from "../../src/worker/core/hle-module-image";
import { createMathExports } from "../../src/worker/modules/d3dx9/math";
import { Mem } from "../../src/worker/core/memory/mem-accessor";
import { cpuViews } from "../../src/worker/core/cpu/cpu-views";
import { BottleShipMachine } from "../../src/worker/wwt/machine";
import { WwtCompiler } from "../../src/worker/wwt/translator";
import { WwtCpu } from "../../src/worker/wwt/cpu";
import { installWwtHypercall } from "../../src/worker/wwt/hypercall";

const CODE = 0x20000, DONE = 0x22000, STACK = 0x54000, OUT = 0x30000, A = 0x31000, B = 0x32000;
const ramSize = 4 << 20;

const load = (file: string) => Bun.file(new URL(`../../public/${file}`, import.meta.url)).arrayBuffer();

async function guest() {
    const machine = new BottleShipMachine(await WwtCompiler.fromBytes(await load("wwt-provider/wwt_wasm.wasm")), ramSize);
    await machine.init();
    const state = machine.nativeAlloc(4096, 4096);
    const native = await installWwtHypercall(machine, ramSize, state,
        { hypercall: await load("wwt-hypercall.wasm"), d3d9Arena: await load("wwt-d3d9-arena.wasm") });
    const cpu = new WwtCpu(machine, ramSize, native, state);
    return { cpu, mem: cpu.mem8 as Uint8Array };
}

/** A float generator with a fixed seed, spanning a few orders of magnitude. */
function floats(seed: number) {
    let state = seed >>> 0;
    return () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return Math.fround((state / 2 ** 32 - 0.5) * (state & 1 ? 200 : 2));
    };
}

test("every body matches its trap handler", async () => {
    const { cpu, mem } = await guest();
    const view = new DataView(mem.buffer);
    const handlers = createMathExports();
    const spies = [
        spyOn(Mem, "readFloat32").mockImplementation(a => view.getFloat32(a, true)),
        spyOn(Mem, "readFloat32Into").mockImplementation((a, n, out) => {
            for (let i = 0; i < n; i++) out[i] = view.getFloat32(a + i * 4, true);
            return true;
        }),
        spyOn(Mem, "writeFloat32").mockImplementation((a, v) => { view.setFloat32(a, v, true); return true; }),
    ];
    // mov dx, 0x1234 ; out dx, eax ; hlt
    mem.set([0x66, 0xba, 0x34, 0x12, 0xef, 0xf4], DONE);
    let eax: number | undefined;
    cpu.io.register_write(0x1234, null, undefined, undefined, (value: number) => { eax = value >>> 0; cpu.requestYield(); });
    const views = cpuViews(cpu);

    const run = (code: Uint8Array, args: number[]) => {
        mem.set(code, CODE);
        cpu.invalidateCode(CODE, CODE + code.length);
        view.setUint32(STACK, DONE, true);
        args.forEach((arg, i) => view.setUint32(STACK + 4 + i * 4, arg >>> 0, true));
        views.reg32[4] = STACK;
        views.instructionPointer[0] = CODE;
        eax = undefined;
        cpu.main_loop();
        expect(views.reg32[4]).toBe(STACK + 4 + args.length * 4);
        return eax;
    };

    const next = floats(1);
    const floatArgs = new Set(["D3DXMatrixRotationX", "D3DXMatrixRotationZ"]);
    for (const [name, argBytes, code] of GUEST_MATH_BODIES) {
        for (let round = 0; round < 40; round++) {
            for (let i = 0; i < 16; i++) {
                view.setFloat32(A + i * 4, next(), true);
                view.setFloat32(B + i * 4, next(), true);
            }
            if (round === 0 && name.endsWith("Normalize")) for (let i = 0; i < 4; i++) view.setFloat32(A + i * 4, 0, true);
            const angle = new Uint32Array(new Float32Array([next()]).buffer)[0];
            // Odd rounds write over the first input.
            const out = round & 1 ? A : OUT;
            const args = floatArgs.has(name) ? [OUT, angle] : argBytes === 12 ? [out, A, B]
                : name === "D3DXMatrixRotationQuaternion" ? [OUT, A] : [out, A];
            const before = mem.slice(A, A + 64);
            const target = args[0];
            const size = /Matrix/.test(name) ? 16 : name.startsWith("D3DXQuat") ? 4 : 3;

            expect(run(code, args)).toBe(target);
            const actual = Array.from({ length: size }, (_, i) => view.getFloat32(target + i * 4, true));
            mem.set(before, A);
            expect(handlers[name]({} as never, mem, args)).toBe(target);
            const wanted = Array.from({ length: size }, (_, i) => view.getFloat32(target + i * 4, true));
            mem.set(before, A);

            const scale = Math.max(1, ...wanted.filter(Number.isFinite).map(Math.abs));
            wanted.forEach((value, i) => {
                if (Number.isNaN(value)) expect(actual[i]).toBeNaN();
                else expect(Math.abs(actual[i] - value) / scale).toBeLessThan(1e-5);
            });
        }
    }
    spies.forEach(spy => spy.mockRestore());
});

test("an image slot with a body jumps to it", () => {
    const base = 0x400000, body = Uint8Array.of(0xc2, 0x0c, 0x00);
    const trap = new Uint8Array(16);
    const image = buildHleModuleImage("d3dx9", base, 0x10000,
        [{ name: "Long", code: trap, body }, { name: "Short", code: trap }]);
    const at = image.exportAddresses.get("Long")! - base;
    const view = new DataView(image.bytes.buffer);
    expect(image.bytes[at]).toBe(0xe9);
    const target = at + 5 + view.getInt32(at + 1, true);
    expect(image.bytes.slice(target, target + body.length)).toEqual(body);
});
