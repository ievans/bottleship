/**
 * ITypeInfo::Invoke: turn a DISPPARAMS call into a stdcall vtable call described by the
 * type library (oleaut32's DispCallFunc path), including [retval] and EXCEPINFO.
 */

import type { Process } from "../../process";
import type { GuestRoutine } from "../../thunking/guest-routine";
import { Mem } from "../../memory/mem-accessor";
import { isValidAddress } from "../../memory/address-guard";
import type { FuncDescriptor, TypeDesc } from "./typelib-types";

const S_OK = 0;
const E_OUTOFMEMORY = 0x8007000e;
const E_INVALIDARG = 0x80070057;
const DISP_E_MEMBERNOTFOUND = 0x80020003;
const DISP_E_TYPEMISMATCH = 0x80020005;
const DISP_E_EXCEPTION = 0x80020009;
const DISP_E_BADPARAMCOUNT = 0x8002000e;
const DISP_E_PARAMNOTFOUND = 0x80020004;
const DISPID_PROPERTYPUT = -3;

const VT_EMPTY = 0;
const VT_I2 = 2;
const VT_I4 = 3;
const VT_R4 = 4;
const VT_R8 = 5;
const VT_CY = 6;
const VT_DATE = 7;
const VT_BSTR = 8;
const VT_DISPATCH = 9;
const VT_ERROR = 10;
const VT_BOOL = 11;
const VT_VARIANT = 12;
const VT_UNKNOWN = 13;
const VT_UI1 = 17;
const VT_UI2 = 18;
const VT_UI4 = 19;
const VT_INT = 22;
const VT_UINT = 23;
const VT_HRESULT = 25;
const VT_PTR = 26;
const VT_USERDEFINED = 29;
const VT_BYREF = 0x4000;

const PARAMFLAG_FOUT = 0x2;
const PARAMFLAG_FRETVAL = 0x8;
const VARIANT_BYTES = 16;

export interface InvokeRequest {
    instance: number;
    memid: number;
    flags: number;
    dispParams: number;
    result: number;
    excepInfo: number;
    argErr: number;
}

export function findMember(funcs: readonly FuncDescriptor[], memid: number, flags: number): FuncDescriptor | null {
    return funcs.find(f => f.memid === memid && (f.invokeKind & flags) !== 0) ?? null;
}

interface Source { vt: number; data: number }

function readWide(address: number): string {
    let text = "";
    for (let at = address; address && text.length < 0x10000; at += 2) {
        const ch = Mem.readUint16(at);
        if (!ch) break;
        text += String.fromCharCode(ch);
    }
    return text;
}

function numberOf(source: Source): number | null {
    const at = source.data;
    switch (source.vt) {
        case VT_EMPTY: return 0;
        case VT_I2: case VT_BOOL: return ((Mem.readUint16(at) ?? 0) << 16) >> 16;
        case VT_UI1: return (Mem.readUint16(at) ?? 0) & 0xff;
        case VT_UI2: return Mem.readUint16(at) ?? 0;
        case VT_I4: case VT_INT: case VT_ERROR: return (Mem.readUint32(at) ?? 0) | 0;
        case VT_UI4: case VT_UINT: return Mem.readUint32(at) ?? 0;
        case VT_R4: return new Float32Array(new Uint32Array([Mem.readUint32(at) ?? 0]).buffer)[0]!;
        case VT_R8: case VT_DATE:
            return new Float64Array(new Uint32Array([Mem.readUint32(at) ?? 0, Mem.readUint32(at + 4) ?? 0]).buffer)[0]!;
        case VT_BSTR: {
            const text = readWide(Mem.readUint32(at) ?? 0).trim();
            const value = Number(text);
            return text && Number.isFinite(value) ? value : null;
        }
        default: return null;
    }
}

/** A BSTR is a byte-length prefix, the UTF-16 text and a terminator; returns the text pointer. */
function allocBstr(process: Process, text: string): number {
    const block = process.memory.alloc(4 + text.length * 2 + 2);
    if (!block) return 0;
    Mem.writeUint32(block, text.length * 2);
    for (let i = 0; i <= text.length; i++) Mem.writeUint16(block + 4 + i * 2, i < text.length ? text.charCodeAt(i) : 0);
    return block + 4;
}

/** The effective scalar type of a parameter: enums and aliases travel as their integer. */
function scalarType(type: TypeDesc): number {
    return type.vt === VT_USERDEFINED ? VT_I4 : type.vt;
}

/** Stack dwords for one by-value parameter, or null when the argument cannot be converted. */
function marshal(process: Process, type: TypeDesc, variant: number, temporaries: number[]): number[] | null {
    const vt = scalarType(type);
    let sourceVt = Mem.readUint16(variant) ?? 0;
    let data = variant + 8;
    if (sourceVt === (VT_BYREF | VT_VARIANT)) return marshal(process, type, Mem.readUint32(data) ?? 0, temporaries);
    if (vt === VT_VARIANT) return [0, 4, 8, 12].map(o => Mem.readUint32(variant + o) ?? 0);
    if (vt === VT_PTR) {
        if (sourceVt & VT_BYREF) return [Mem.readUint32(data) ?? 0];
        if (type.target?.vt === VT_VARIANT) return [variant];
        if (sourceVt === VT_DISPATCH || sourceVt === VT_UNKNOWN) return [Mem.readUint32(data) ?? 0];
        return null;
    }
    if (sourceVt & VT_BYREF) {
        data = Mem.readUint32(data) ?? 0;
        sourceVt &= ~VT_BYREF;
    }
    const source = { vt: sourceVt, data };
    if (vt === VT_BSTR) {
        if (sourceVt === VT_BSTR) return [Mem.readUint32(data) ?? 0];
        const value = sourceVt === VT_EMPTY ? "" : numberOf(source);
        if (value === null) return null;
        const bstr = allocBstr(process, String(value));
        if (bstr) temporaries.push(bstr - 4);
        return [bstr];
    }
    if (vt === VT_DISPATCH || vt === VT_UNKNOWN) {
        return sourceVt === VT_DISPATCH || sourceVt === VT_UNKNOWN || sourceVt === VT_EMPTY
            ? [sourceVt === VT_EMPTY ? 0 : Mem.readUint32(data) ?? 0] : null;
    }
    const value = numberOf(source);
    if (value === null) return null;
    switch (vt) {
        case VT_BOOL: return [value ? 0xffff : 0];
        case VT_I2: case VT_UI2: return [Math.round(value) & 0xffff];
        case VT_UI1: return [Math.round(value) & 0xff];
        case VT_I4: case VT_INT: case VT_UI4: case VT_UINT: case VT_ERROR: return [Math.round(value) >>> 0];
        case VT_R4: return [new Uint32Array(new Float32Array([value]).buffer)[0]!];
        case VT_R8: case VT_DATE: return Array.from(new Uint32Array(new Float64Array([value]).buffer));
        case VT_CY: {
            const scaled = BigInt(Math.round(value * 10000));
            return [Number(scaled & 0xffffffffn), Number((scaled >> 32n) & 0xffffffffn)];
        }
        default: return null;
    }
}

export function* invokeMember(
    process: Process, func: FuncDescriptor, request: InvokeRequest,
): GuestRoutine {
    const rgvarg = Mem.readUint32(request.dispParams) ?? 0;
    const named = Mem.readUint32(request.dispParams + 4) ?? 0;
    const argCount = Mem.readUint32(request.dispParams + 8) ?? 0;
    const namedCount = Mem.readUint32(request.dispParams + 12) ?? 0;
    const retvalIndex = func.params.findIndex(p => p.flags & PARAMFLAG_FRETVAL);
    const inputCount = retvalIndex < 0 ? func.params.length : retvalIndex;
    if (argCount > inputCount || namedCount > argCount) return DISP_E_BADPARAMCOUNT;
    if (argCount && !isValidAddress(process.getCurrentMemory(), rgvarg, argCount * VARIANT_BYTES, "r")) return E_INVALIDARG;

    // rgvarg holds named arguments first, then positional ones in reverse order.
    const bound = new Array<number>(inputCount).fill(-1);
    for (let i = 0; i < argCount - namedCount; i++) bound[i] = argCount - 1 - i;
    for (let i = 0; i < namedCount; i++) {
        const id = (Mem.readUint32(named + i * 4) ?? 0) | 0;
        const target = id === DISPID_PROPERTYPUT ? inputCount - 1 : id;
        if (target < 0 || target >= inputCount || bound[target] !== -1) return DISP_E_PARAMNOTFOUND;
        bound[target] = i;
    }

    const temporaries: number[] = [];
    try {
        const retval = process.memory.alloc(VARIANT_BYTES * 2, "THUNK_DATA");
        if (!retval) return E_OUTOFMEMORY;
        temporaries.push(retval);
        for (let o = 0; o < VARIANT_BYTES * 2; o += 4) Mem.writeUint32(retval + o, 0);

        const stack: number[] = [request.instance];
        for (let i = 0; i < func.params.length; i++) {
            if (i === retvalIndex) {
                stack.push(retval);
                continue;
            }
            const param = func.params[i]!;
            let variant = bound[i]! >= 0 ? rgvarg + bound[i]! * VARIANT_BYTES : 0;
            if (!variant) {
                if (i < inputCount - func.optionalCount && !(param.flags & PARAMFLAG_FOUT)) return DISP_E_BADPARAMCOUNT;
                variant = retval + VARIANT_BYTES;
                const isVariant = scalarType(param.type) === VT_VARIANT;
                Mem.writeUint16(variant, isVariant ? VT_ERROR : VT_EMPTY);
                Mem.writeUint32(variant + 8, isVariant ? DISP_E_PARAMNOTFOUND : 0);
            }
            const words = marshal(process, param.type, variant, temporaries);
            if (!words) {
                if (request.argErr) Mem.writeUint32(request.argErr, Math.max(bound[i]!, 0));
                return DISP_E_TYPEMISMATCH;
            }
            stack.push(...words);
        }

        const vtable = Mem.readUint32(request.instance) ?? 0;
        const fn = vtable ? Mem.readUint32(vtable + func.vtableOffset) ?? 0 : 0;
        if (!fn) return DISP_E_MEMBERNOTFOUND;
        const eax = yield { fn, args: stack, tag: `Invoke.${func.name}` };

        const hresultStyle = func.returnType.vt === VT_HRESULT;
        if (hresultStyle && (eax | 0) < 0) {
            if (request.excepInfo && isValidAddress(process.getCurrentMemory(), request.excepInfo, 32, "rw")) {
                for (let o = 0; o < 32; o += 4) Mem.writeUint32(request.excepInfo + o, 0);
                Mem.writeUint32(request.excepInfo + 28, eax);
            }
            return DISP_E_EXCEPTION;
        }
        if (request.result && isValidAddress(process.getCurrentMemory(), request.result, VARIANT_BYTES, "rw")) {
            for (let o = 0; o < VARIANT_BYTES; o += 4) Mem.writeUint32(request.result + o, 0);
            if (retvalIndex >= 0) {
                const pointee = func.params[retvalIndex]!.type.target;
                const vt = pointee ? scalarType(pointee) : VT_EMPTY;
                if (vt === VT_VARIANT) {
                    for (let o = 0; o < VARIANT_BYTES; o += 4) Mem.writeUint32(request.result + o, Mem.readUint32(retval + o) ?? 0);
                } else {
                    Mem.writeUint16(request.result, vt === VT_PTR ? VT_DISPATCH : vt);
                    Mem.writeUint32(request.result + 8, Mem.readUint32(retval) ?? 0);
                    Mem.writeUint32(request.result + 12, Mem.readUint32(retval + 4) ?? 0);
                }
            } else if (!hresultStyle && func.returnType.vt !== 24 /* VT_VOID */) {
                Mem.writeUint16(request.result, scalarType(func.returnType));
                Mem.writeUint32(request.result + 8, eax);
            }
        }
        return S_OK;
    } finally {
        for (const block of temporaries) process.memory.free(block);
    }
}
