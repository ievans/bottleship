// Test the guarded CALL-to-JMP fusion probe on an x86 call/return loop.
import { V86 } from "../../vendor/v86/build/libv86.mjs";

const wasm = process.argv[2];
if (!wasm) throw new Error("Pass the single-jump chaining lab engine.");
const base = 0x100000;
const entry = base + 0x40;
const thunk = base + 0x1000;
const target = base + 0x2000;
const replacement = target + 0x20;
const stack = base + 0x3f00;
const iterations = 350000;

function fixture(rewrite) {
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
    emit(0x31, 0xc0);
    const loop = base + pos;
    emit(0xe8); branch(thunk);
    emit(0x49);
    if (rewrite) {
        // At the midpoint, change the thunk's rel32 in guest code. This goes
        // through normal SMC invalidation and the caller must observe the new body.
        emit(0x81, 0xf9); dword(iterations / 2);
        emit(0x75, 0x0a, 0xc7, 0x05); dword(thunk + 1); dword(replacement - thunk - 5);
        emit(0x85, 0xc9);
    }
    emit(0x0f, 0x85); branch(loop);
    emit(0xf4);
    pos = thunk - base;
    emit(0xe9); branch(target);
    pos = target - base;
    emit(0x40, 0xc3);
    pos = replacement - base;
    emit(0x40, 0x40, 0xc3);
    return bytes.buffer;
}

async function run(enabled, rewrite) {
    const em = new V86({ autostart: false, memory_size: 16 << 20, wasm_path: wasm, log_level: 0 });
    await new Promise(resolve => em.add_listener("emulator-loaded", resolve));
    try {
        const cpu = em.v86.cpu;
        const w = cpu.wm.exports;
        cpu.reboot_internal();
        cpu.reset_memory();
        w.set_jit_config(1, 1);  // Keep the thunk and successor in separate JIT units.
        w.set_jit_config(4, 0);  // Isolate single-jump chaining.
        w.set_dispatch_stats(0);
        w.set_jit_fuse_direct_jump(Number(enabled));
        if (w.get_jit_fuse_direct_jump() !== Number(enabled)) throw new Error("JIT setting failed.");
        cpu.load_multiboot(fixture(rewrite));
        await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error("Guest fixture did not halt.")), 20000);
            em.bus.register("cpu-event-halt", () => { clearTimeout(timer); em.stop(); resolve(); });
            em.run();
        });
        const state = [cpu.reg32[0] >>> 0, cpu.reg32[1] >>> 0, cpu.reg32[4] >>> 0, cpu.instruction_counter[0] >>> 0];
        const folded = w.jit_fused_direct_jumps();
        console.log({ enabled, rewrite, state, folded });
        if (state[0] !== iterations * (rewrite ? 1.5 : 1) || state[1] !== 0 || state[2] !== stack) throw new Error("Unexpected guest result.");
        if (enabled ? folded === 0 : folded !== 0) throw new Error("Fold count disagrees with the setting.");
        if (enabled) {
            const page = w.get_hypercall_page_ptr() >>> 0;
            const memory = new DataView(cpu.wasm_memory.buffer);
            cpu.in_hlt[0] = 0;
            cpu.instruction_pointer[0] = thunk;
            const checkDecline = (reason) => {
                if (w.jit_try_fuse_direct_jump(0) !== 0 || (cpu.instruction_pointer[0] >>> 0) !== thunk) {
                    throw new Error(`Fusion did not decline for ${reason}`);
                }
            };

            memory.setUint32(page + 8, 1, true);
            memory.setUint32(page, 0, true);
            checkDecline("urgent scheduler exit");

            memory.setUint32(page, 0x7fffffff, true);
            w.dbg_enable(1);
            checkDecline("debugger");
            w.dbg_enable(0);
            w.set_park_eip(thunk);
            checkDecline("park address");
            w.set_park_eip(0);
            cpu.full_clear_tlb();
            checkDecline("cold TLB");
        }
        return state;
    } finally {
        em.destroy();
    }
}
for (const rewrite of [false, true]) {
    const before = await run(false, rewrite);
    const after = await run(true, rewrite);
    if (JSON.stringify(before) !== JSON.stringify(after)) throw new Error("Guest state diverged.");
}
