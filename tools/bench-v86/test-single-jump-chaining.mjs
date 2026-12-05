// Build a lab engine with experiments/single-jump-chaining.patch, then pass its Wasm path.
import { V86 } from "../../vendor/v86/build/libv86.mjs";

const wasm = process.argv[2];
if (!wasm) throw new Error("Pass the single-jump chaining lab engine.");
const base = 0x100000;
const entry = base + 0x40;
const thunk = base + 0x1000;
const target = base + 0x2000;
const stack = base + 0x3f00;
const iterations = 350000;

function fixture() {
    const bytes = new Uint8Array(0x4000);
    const view = new DataView(bytes.buffer);
    [0x1badb002, 0x10000, (-0x1badb002 - 0x10000) >>> 0, base, base,
        base + bytes.length, base + bytes.length, entry]
        .forEach((word, i) => view.setUint32(i * 4, word, true));
    let pos = entry - base;
    const emit = (...ops) => { bytes.set(ops, pos); pos += ops.length; };
    const dword = (word) => { view.setUint32(pos, word, true); pos += 4; };
    const branch = (address) => dword(address - (base + pos + 4));
    emit(0xbc); dword(stack);
    emit(0xb9); dword(iterations);
    emit(0x31, 0xc0, 0xe9); branch(thunk);
    pos = thunk - base;
    emit(0xe9); branch(target);
    pos = target - base;
    emit(0x40, 0x49, 0x0f, 0x85); branch(thunk);
    emit(0xf4);
    return bytes.buffer;
}

async function run(enabled) {
    const em = new V86({ autostart: false, memory_size: 16 << 20, wasm_path: wasm, log_level: 0 });
    await new Promise(resolve => em.add_listener("emulator-loaded", resolve));
    try {
        const cpu = em.v86.cpu;
        const w = cpu.wm.exports;
        cpu.reboot_internal();
        cpu.reset_memory();
        w.set_jit_config(1, 1);  // Keep the thunk and successor in separate JIT units.
        w.set_jit_config(4, 0);  // Isolate single-jump chaining.
        w.set_dispatch_stats(1);
        w.set_jit_chain_single_jump(Number(enabled));
        if (w.get_jit_chain_single_jump() !== Number(enabled)) throw new Error("JIT setting failed.");
        cpu.load_multiboot(fixture());
        await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error("Guest fixture did not halt.")), 20000);
            em.bus.register("cpu-event-halt", () => { clearTimeout(timer); em.stop(); resolve(); });
            em.run();
        });
        const state = [cpu.reg32[0] >>> 0, cpu.reg32[1] >>> 0, cpu.reg32[4] >>> 0, cpu.instruction_counter[0] >>> 0];
        const edges = w.profiler_dispatch_stat_get(5);
        console.log({ enabled, state, edges });
        if (state[0] !== iterations || state[1] !== 0 || state[2] !== stack) throw new Error("Unexpected guest result.");
        if (enabled ? edges === 0 : edges !== 0) throw new Error("Chained edge count disagrees with the setting.");
        return state;
    } finally {
        em.destroy();
    }
}
const before = await run(false);
const after = await run(true);
if (JSON.stringify(before) !== JSON.stringify(after)) throw new Error("Guest state diverged.");
