/**
 * Compare D3DX dispatch in a live match after booting the matching lab engine.
 * BF_D3DX_ARMS defaults to 0,4,6,0. The harness restores the original slots.
 */
import { harness } from '../harness';

const start = `
    const process=System.getInstance().process;
    const w=globalThis.preemption.getWasmExports();
    if (w.d3dx_math_probe_abi?.()!==2) throw new Error("Expected the six-handler math engine.");
    const expectedDigest=${JSON.stringify(process.env.BF_LAB_SHA ?? '')};
    if(!expectedDigest || globalThis.__v86EngineLoad?.sha256!==expectedDigest){
        throw new Error("Set BF_LAB_SHA to the SHA-256 from prepare-d3dx-wasm-imports.mjs and boot that engine.");
    }
    const hp=w.get_hypercall_page_ptr()>>>0;
    if(!new DataView(process.getCurrentMemory().buffer).getUint32(hp+8,true)){
        throw new Error("Wasm dispatch is disabled.");
    }
    const names=[["D3DXVec3TransformCoord",87],["D3DXVec3TransformNormal",88],
        ["D3DXVec3Normalize",89],["D3DXMatrixMultiply",90],["D3DXQuaternionNormalize",95],
        ["D3DXMatrixRotationQuaternion",96]];
    const cells=[];
    const view=new DataView(process.getCurrentMemory().buffer);
    for(const [name,handler] of names){
        const stubs=process.dispatcher.findStubsByName("d3dx9",name);
        if(!stubs.length) throw new Error("No stubs for "+name);
        for(const {functionId} of stubs){
            if(functionId<=0 || functionId>=0x10000) throw new Error("Unexpected stub ID.");
            const off=hp+(functionId<4096?0x100+functionId:0x4000+functionId-4096);
            if(view.getUint8(off)!==0) throw new Error("Unexpected existing handler for "+name);
            cells.push({name,handler,off});
        }
    }
    state.mathSix={hp,cells,names};
    return {cells};
`;
const assign = (count:number) => `
    const m=state.mathSix;
    const view=new DataView(System.getInstance().process.getCurrentMemory().buffer);
    const selected=m.names.slice(0,${count}).map(x=>x[1]);
    for(const cell of m.cells){
        view.setUint8(cell.off,selected.includes(cell.handler)?cell.handler:0);
    }
    return {selected};
`;
const snapshot = `
    const sys=System.getInstance(), render=sys.services.render;
    const m=state.mathSix;
    const view=new DataView(sys.process.getCurrentMemory().buffer);
    const hits=m.names.map(([,id])=>view.getUint32(m.hp+0x2000+4*id,true));
    const fallbacks=m.names.map(([,id])=>view.getUint32(m.hp+0x2400+4*id,true));
    return {time:performance.now(),serial:render.getGuestPresentSerial(),
       cpu:sys.scheduler.getThreadCpuMs(),insns:sys.scheduler.getThreadRetiredInsns(),
       hits,fallbacks,cadence:render.getFlipCadence()};
`;

const check=await harness().call('evalWorker',start).evalPage('document.hasFocus()').run();
if(!check.ok) throw new Error(check.error?.message);
console.log(JSON.stringify({init:check.named.evalWorker,focused:check.named.evalPage}));
try {
    const arms=(process.env.BF_D3DX_ARMS??'0,4,6,0').split(',').map(Number);
    for(const [index,count] of arms.entries()){
        const label=`math-${count}-${index}`;
        const r=await harness().call('evalWorker',assign(count)).tickFrames(22)
            .shot({source:'layer',save:`bf-${label}-start.png`})
            .call('audioSignal',{reset:true})
            .call('evalWorker',`
                System.getInstance().services.render.resetFlipCadence();
                state.mathSix.before=(()=>{${snapshot}})();
            `).tickFrames(150)
            .call('evalWorker',`return {before:state.mathSix.before,after:(()=>{${snapshot}})()};`)
            .call('audioSignal')
            .shot({source:'layer',save:`bf-${label}-end.png`})
            .evalPage('document.hasFocus()').run();
        if(!r.ok) throw new Error(r.error?.message);
        const audio=r.named.audioSignal as {worklet?:{master?:{peakMilli?:number}}};
        console.log(JSON.stringify({label,count,window:r.named.evalWorker,
          peak:audio.worklet?.master?.peakMilli,focused:r.named.evalPage}));
    }
} finally {
    const r=await harness().call('evalWorker',assign(0)).run();
    if(!r.ok) throw new Error(r.error?.message);
}
