/**
 * Exercise the lab engine's real OUT dispatch with identical guest calls.
 * Usage: bun tools/bench-v86/test-d3dx-wasm-imports.ts <lab-engine.wasm> [--benchmark]
 * The fixture is synthetic and never attaches to a running game or rewrites guest code.
 */
import { V86 } from "../../vendor/v86/build/libv86.mjs";
import { Mem } from "../../src/worker/core/memory/mem-accessor";
import { createMathExports } from "../../src/worker/modules/d3dx9/math";
import type { X86Context } from "../../src/worker/core/thunking/thunk-dispatcher";

const wasmPath = process.argv[2];
if (!wasmPath) throw new Error("Pass the lab engine from prepare-d3dx-wasm-imports.mjs.");

const base = 0x100000;
const lhs = base + 0x1000;
const rhs = base + 0x2000;
const destination = base + 0x3000;
const stackEnd = base + 0x4f00;
const port = 0xb077;
const functionId = 101;
const names = [
    "D3DXVec3TransformCoord", "D3DXVec3TransformNormal",
    "D3DXVec3Normalize", "D3DXMatrixMultiply",
    "D3DXQuaternionNormalize", "D3DXMatrixRotationQuaternion",
] as const;
const matrix = [1, 0, 2, 0, 0, 2, 0, 0, 0, 0, 3, 0, 4, -3, 2, 2];
const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const math = createMathExports();
const handlers = [87, 88, 89, 90, 95, 96];
const benchmark = process.argv.includes("--benchmark");
const repeat = benchmark ? 150_000 : 1;

type Case = "separate" | "alias" | "cold" | "zero" | "inf" | "nan" | "mixed" | "signed-zero";
type Mode = "js" | "wasm";
function equal(actual: unknown, expected: unknown, context: string): void {
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        throw new Error(`${context}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`);
    }
}

function fixture(args: number[], warm: number[]): ArrayBuffer {
    const bytes = new Uint8Array(0x5000);
    const view = new DataView(bytes.buffer);
    [0x1badb002, 0x10000, (-0x1badb002 - 0x10000) >>> 0, base, base,
        base + bytes.length, base + bytes.length, base + 0x40]
        .forEach((word, i) => view.setUint32(i * 4, word, true));
    let offset = 0x40;
    const emit = (...opcodes: number[]) => { bytes.set(opcodes, offset); offset += opcodes.length; };
    const dword = (word: number) => { view.setUint32(offset, word, true); offset += 4; };

    // Prime only the requested data pages. The call itself primes the stack.
    for (const address of warm) { emit(0xa1); dword(address); }
    emit(0xa1); dword(args[0]!);
    emit(0xa3); dword(args[0]!);
    emit(0xbc); dword(stackEnd);
    emit(0xbb); dword(repeat);
    const loop = offset;
    for (const arg of args.toReversed()) { emit(0x68); dword(arg); }
    emit(0xe8); dword(0x200 - offset - 4);
    emit(0x4b, 0x0f, 0x85); dword(loop - offset - 4);
    emit(0xf4);

    offset = 0x200;
    emit(0xba); dword(port);
    emit(0xb8); dword(functionId);
    emit(0xef);
    emit(0xc2, args.length * 4, 0);
    return bytes.buffer;
}

async function run(id: number, variant: Case, mode: Mode) {
    const op = handlers.indexOf(id);
    const out = variant === "alias" ? lhs : destination;
    const args = op === 2 || op >= 4 ? [out, lhs] : [out, lhs, rhs];
    const outputLength = op === 3 || op === 5 ? 16 : op === 4 ? 4 : 3;

    const em = new V86({ autostart: false, memory_size: 16 << 20, wasm_path: wasmPath, log_level: 0 });
    await new Promise<void>(resolve => em.add_listener("emulator-loaded", resolve));
    try {
        const cpu = em.v86.cpu;
        const wasm = cpu.wm.exports;
        if (wasm.d3dx_math_probe_abi?.() !== 2) throw new Error("Unexpected lab engine ABI.");
        cpu.reboot_internal();
        cpu.reset_memory();
        cpu.load_multiboot(fixture(args, variant === "cold" ? [out] : [out, lhs, rhs]));
        const { SHIPPING_JIT, applyCodegenSwitches } = await import("../jit-config/shipping.mjs");
        for (const [index, value] of SHIPPING_JIT) {
            if (wasm.set_jit_config(index, value) !== 0 || (wasm.get_jit_config(index) >>> 0) !== value) {
                throw new Error(`Shipping JIT configuration mismatch at index ${index}.`);
            }
        }
        applyCodegenSwitches(wasm);
        const mem = cpu.mem8 as Uint8Array;
        const view = new DataView(mem.buffer, mem.byteOffset, mem.byteLength);
        const normal = op === 3 ? identity : op >= 4 ? [3,4,-1,6] : [3,4,0];
        const operands = variant === "zero" && (op === 2 || op === 4) ? normal.map(()=>0)
            : variant === "mixed" ? normal.map((n,i)=>n*(i % 2 ? 1e29 : 1e-35))
            : variant === "nan" ? normal.with(0,NaN)
            : variant === "inf" ? normal.with(0,Infinity)
            : variant === "signed-zero" ? normal.map(()=>-0) : normal;
        operands.forEach((n, i) => view.setFloat32(lhs + i * 4, n, true));
        const right = variant === "zero" && op === 0 ? matrix.with(15, 0) : matrix;
        right.forEach((n, i) => view.setFloat32(rhs + i * 4, n, true));
        if (out !== lhs) mem.fill(0xa5, out, out + outputLength * 4);

        wasm.set_bulk_memory_enabled(1);
        const page = wasm.get_hypercall_page_ptr() >>> 0;
        const control = new DataView(cpu.wasm_memory.buffer);
        control.setUint32(page, 100003, true);
        control.setUint32(page + 8, 1, true);
        control.setUint8(page + 0x100 + functionId, mode === "wasm" ? id : 0);
        let jsCalls = 0;
        Mem.bind(() => mem);
        cpu.io.register_write(port, cpu, undefined, undefined, (actual: number) => {
            jsCalls++;
            const esp = cpu.reg32[4] >>> 0;
            const stackArgs = args.map((_, i) => view.getUint32(esp + 4 + 4 * i, true));
            if (!benchmark) {
                equal(actual, functionId, "OUT function ID");
                equal(stackArgs, args, "stack arguments");
            }
            cpu.reg32[0] = math[names[op]!]({} as X86Context, mem, stackArgs);
        });
        const started = performance.now();
        await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error("Guest fixture did not halt.")), 5000);
            em.bus.register("cpu-event-halt", () => { clearTimeout(timer); em.stop(); resolve(); });
            em.run();
        });
        const elapsed = performance.now() - started;
        const hit = mode === "wasm" && !["cold", "nan", "inf"].includes(variant);
        equal(jsCalls, repeat * Number(!hit), `handler ${id} JS transcript`);
        equal(control.getUint32(page + 0x2000 + 4 * id, true), repeat * Number(hit), `handler ${id} Wasm executions`);
        equal(control.getUint32(page + 0x2400 + 4 * id, true), repeat * Number(mode === "wasm" && !hit), `handler ${id} declines`);
        equal(cpu.reg32[4] >>> 0, stackEnd, `handler ${id} stack cleanup`);
        return {
            elapsed,
            state: {
                eax: cpu.reg32[0] >>> 0,
                bytes: Array.from(mem.subarray(out, out + outputLength * 4)),
                retired: cpu.instruction_counter[0] >>> 0,
            },
        };
    } finally {
        em.destroy();
    }
}

if (benchmark) {
    for (const id of handlers) {
        for (let round = 0; round < 8; round++) {
            const order = round % 2 ? ["wasm", "js"] as const : ["js", "wasm"] as const;
            const values = {} as Record<Mode, Awaited<ReturnType<typeof run>>>;
            for (const mode of order) values[mode] = await run(id, "separate", mode);
            equal(values.js.state, values.wasm.state, `handler ${id} fixed work`);
            console.log(JSON.stringify({
                id, round, calls: repeat, retired: values.js.state.retired,
                js: values.js.elapsed, wasm: values.wasm.elapsed,
            }));
        }
    }
} else {
    const cases = ["separate", "alias", "cold", "zero", "inf", "nan", "mixed", "signed-zero"] as const;
    for (const id of handlers) {
        for (const variant of cases) {
            const js = await run(id, variant, "js");
            const wasm = await run(id, variant, "wasm");
            equal(js.state, wasm.state, `handler ${id} ${variant}`);
        }
    }
    console.log(`Passed ${handlers.length * cases.length} JS/Wasm comparisons.`);
}
