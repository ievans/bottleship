import { harness } from "../harness";

const mathWrappers = (on: boolean) => `
    const { applyPatch } = await import(location.origin + "/src/worker/core/hle-lib/lib-patcher.ts");
    const { writeGuestCode } = await import(location.origin + "/src/worker/core/memory/guest-code.ts");
    const { createMathExports } = await import(location.origin + "/src/worker/modules/d3dx9/math.ts");
    const proc = System.getInstance().process;
    const mem = proc.getCurrentMemory();
    const view = new DataView(mem.buffer);
    const hp = globalThis.preemption.getWasmExports().get_hypercall_page_ptr();
    const math = createMathExports();
    const sites = [
        [0x46d910, "D3DXVec3TransformCoord", 91, true, 2, "558bec51ff750cff7508e8dd0520008b45085dc20800"],
        [0x460470, "D3DXVec3TransformNormal", 92, true, 2, "558bec51ff750cff7508e86bda20008b45085dc20800"],
        [0x466bb0, "D3DXVec3Normalize",        93, false, 2, "558becff750cff7508e8327320008b45085dc3"],
        [0x487a10, "D3DXMatrixMultiply",       94, false, 3, "558becff7510ff750cff7508e8e1641e008b45085dc3"],
    ];
    const table = (id) => hp + (id < 4096 ? 0x100 + id : 0x4000 + id - 4096);
    if (${on}) {
        if (state.bfMathWrappers?.length) throw new Error("Math wrappers are already hooked.");
        const patches = [];
        state.bfMathWrappers = patches;
        for (const [address,,,,,hex] of sites) {
            const old = Array.from(mem.slice(address,address+hex.length/2),b=>b.toString(16).padStart(2,"0")).join("");
            if (old !== hex) throw new Error("Math wrapper mismatch at " + address.toString(16));
        }
        for (const [address,name,handler,thiscall,argc] of sites) {
            const patch = applyPatch({
                dispatcher:proc.dispatcher,thunkGenerator:proc.dispatcher.thunkGenerator,getMemory:()=>proc.getCurrentMemory(),
            }, {
                libId:"battlefront-math-wrapper-probe",functionName:name,targetAddress:address,
                callingConvention:thiscall ? "stdcall" : "cdecl",argCount:argc,overwriteBytes:5,
                handler:(ctx,guest,args)=>{
                    math[name](ctx,guest,thiscall ? [args[0],args[1],ctx.ecx] : args);
                    return args[0]>>>0;
                },
            });
            if (!patch || patch.functionId < 1) throw new Error("Could not install a wrapper.");
            patches.push(patch);
            view.setUint8(table(patch.functionId),handler);
        }
    } else {
        for (const p of state.bfMathWrappers ?? []) {
            view.setUint8(table(p.functionId),0);
            if (!writeGuestCode(mem,p.originalBytes.subarray(0,5),p.targetAddress)) throw new Error("Could not restore a wrapper.");
        }
        state.bfMathWrappers = [];
    }
    return sites.map(([,name,id])=>({name,hits:view.getUint32(hp+0x2000+id*4,true),fallbacks:view.getUint32(hp+0x2400+id*4,true)}));
`;
const mathImports = (enabled: boolean) => `
    const ex = globalThis.preemption.getWasmExports();
    const proc = System.getInstance().process;
    const hp = ex.get_hypercall_page_ptr();
    const view = new DataView(proc.getCurrentMemory().buffer);
    const layout = [
        ["D3DXVec3TransformCoord", 87], ["D3DXVec3TransformNormal", 88],
        ["D3DXVec3Normalize", 89],       ["D3DXMatrixMultiply", 90],
    ];
    const sites = [];
    const enabled = ${enabled};
    if (!view.getUint32(hp + 8, true)) throw new Error("Hypercall dispatch is disabled.");
    if (enabled) {
        if (state.bfHcSites?.length) throw new Error("Math imports are already hooked.");
        for (const [name, handler] of layout) {
            for (const {functionId: id} of proc.dispatcher.findStubsByName("d3dx9", name)) {
                const at = hp + (id < 4096 ? 0x100 + id : 0x4000 + id - 4096);
                if (view.getUint8(at) !== 0) throw new Error("The handler slot is already in use.");
                sites.push([at, handler]);
            }
        }
        if (sites.length < 4) throw new Error("Missing D3DX math stubs.");
        state.bfHcSites = sites;
    }
    for (const [at, handler] of state.bfHcSites ?? []) view.setUint8(at, enabled ? handler : 0);
    if (!enabled) state.bfHcSites = [];
    return layout.map(([name, id]) => ({
        name,
        hits: view.getUint32(hp + 0x2000 + id * 4, true),
        fallbacks: view.getUint32(hp + 0x2400 + id * 4, true),
    }));
`;


const expectedDigest = process.env.BF_LAB_SHA;
const engine = await harness().call("evalWorker", `
    const wasm = globalThis.preemption.getWasmExports();
    return { abi: wasm.battlefront_math_probe_abi?.(), digest: globalThis.__v86EngineLoad?.sha256 };
`).run();
if (!engine.ok) throw new Error(engine.error?.message);
const loaded = engine.named.evalWorker as { abi: number; digest: string };
if (loaded.abi !== 1 || !expectedDigest || loaded.digest !== expectedDigest) {
    throw new Error("Launch the content-addressed engine from prepare-battlefront-math.mjs first.");
}

async function measure(label: string): Promise<void> {
    const result = await harness().sleep(3500)
        .pageShot(`logs/battlefront-math-${label}-start.png`)
        .call("audioSignal", { reset: true })
        .call("threadWork", { ms: 20000 })
        .call("audioSignal")
        .pageShot(`logs/battlefront-math-${label}-end.png`).run();
    if (!result.ok) throw new Error(result.error?.message);
    const audio = result.named.audioSignal as { worklet?: { master?: { peakMilli: number } } };
    console.log(JSON.stringify({ label, frames: result.named.threadWork, peak: audio.worklet?.master?.peakMilli }));
}

await measure("original");
try {
    const patched = await harness().call("evalWorker", mathImports(true)).call("evalWorker", mathWrappers(true)).run();
    if (!patched.ok) throw new Error(patched.error?.message);
    await measure("wasm");
} finally {
    const restored = await harness().call("evalWorker", mathWrappers(false)).call("evalWorker", mathImports(false)).run();
    if (!restored.ok) throw new Error(restored.error?.message);
    console.log(JSON.stringify(restored.steps.map(step => step.result)));
}
await measure("original-repeat");
