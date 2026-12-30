/**
 * Reader for the "MSFT" binary type library format (what MIDL writes into a .tlb file and
 * into the TYPELIB resource of a COM server): the parts late binding needs, namely each
 * type's identity and its functions with their member ids, vtable slots and parameters.
 */

import { TKIND_COCLASS, type FuncDescriptor, type TypeDesc, type TypeInfoDescriptor, type TypeKind, type TypeLibDescriptor } from "./typelib-types";

const MSFT_MAGIC = 0x5446534d;
const HEADER_BYTES = 0x54;
const VARFLAG_HELPSTRINGDLL = 0x100;
const SEGMENT_BYTES = 16;
const SEG_GUIDS = 5;
const SEG_NAMES = 7;
const SEG_TYPEDESCS = 9;
const TYPEINFO_BYTES = 0x64;
const PARAM_BYTES = 12;
const VT_PTR = 26;
const VT_SAFEARRAY = 27;
const VT_USERDEFINED = 29;
const VT_TYPEMASK = 0x0fff;
const MAX_ENTRIES = 4096;

export function parseMsftTypeLib(data: Uint8Array, path: string): TypeLibDescriptor | null {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    if (data.length < HEADER_BYTES || view.getUint32(0, true) !== MSFT_MAGIC) return null;
    const i32 = (at: number) => view.getInt32(at, true);
    const u16 = (at: number) => view.getUint16(at, true);
    const i16 = (at: number) => view.getInt16(at, true);

    const varFlags = i32(0x14);
    const typeCount = i32(0x20);
    if (typeCount < 0 || typeCount > MAX_ENTRIES) return null;
    const offsetsAt = HEADER_BYTES + (varFlags & VARFLAG_HELPSTRINGDLL ? 4 : 0);
    const segmentsAt = offsetsAt + typeCount * 4;
    const segment = (index: number) => i32(segmentsAt + index * SEGMENT_BYTES);
    const typeInfoSegment = segment(0);
    const guidSegment = segment(SEG_GUIDS);
    const nameSegment = segment(SEG_NAMES);
    const typeDescSegment = segment(SEG_TYPEDESCS);

    const guidAt = (offset: number): string => {
        if (offset < 0) return "00000000-0000-0000-0000-000000000000";
        const at = guidSegment + offset;
        const hex = (value: number, width: number) => value.toString(16).padStart(width, "0");
        const tail = Array.from(data.subarray(at + 8, at + 16), b => hex(b, 2)).join("");
        return `${hex(view.getUint32(at, true), 8)}-${hex(u16(at + 4), 4)}-${hex(u16(at + 6), 4)}-${tail.slice(0, 4)}-${tail.slice(4)}`;
    };
    const nameAt = (offset: number): string => {
        if (offset < 0) return "";
        const at = nameSegment + offset;
        const length = data[at + 8]!;
        return String.fromCharCode(...data.subarray(at + 12, at + 12 + length));
    };
    const typeDesc = (encoded: number, depth = 0): TypeDesc => {
        if (encoded < 0) return { vt: encoded & VT_TYPEMASK };
        const at = typeDescSegment + encoded;
        const vt = u16(at) & VT_TYPEMASK;
        if ((vt === VT_PTR || vt === VT_SAFEARRAY) && depth < 8) return { vt, target: typeDesc(i32(at + 4), depth + 1) };
        if (vt === VT_USERDEFINED) return { vt, href: i32(at + 4) };
        return { vt };
    };

    const types: TypeInfoDescriptor[] = [];
    for (let index = 0; index < typeCount; index++) {
        const base = typeInfoSegment + i32(offsetsAt + index * 4);
        if (base < 0 || base + TYPEINFO_BYTES > data.length) return null;
        const kind = (i32(base) & 0xf) as TypeKind;
        const funcsAt = i32(base + 4);
        const elementCounts = i32(base + 0x18);
        const funcCount = elementCounts & 0xffff;
        const varCount = elementCounts >>> 16;
        const funcs: FuncDescriptor[] = [];
        // A coclass reuses the member fields for its implemented-interface list.
        if (kind !== TKIND_COCLASS && funcCount && funcCount <= MAX_ENTRIES && funcsAt >= 0 && funcsAt + 4 <= data.length) {
            const recordBytes = i32(funcsAt);
            const memberIds = funcsAt + 4 + recordBytes;
            const nameOffsets = memberIds + (funcCount + varCount) * 4;
            let record = funcsAt + 4;
            for (let f = 0; f < funcCount; f++) {
                const size = i32(record) & 0xffff;
                const kinds = i32(record + 0x10);
                const paramCount = i16(record + 0x14);
                const optionalCount = i16(record + 0x16);
                if (size < 0x18 || paramCount < 0 || paramCount > 64) return null;
                const paramsAt = record + size - paramCount * PARAM_BYTES;
                const params = [];
                for (let p = 0; p < paramCount; p++) {
                    const at = paramsAt + p * PARAM_BYTES;
                    params.push({ type: typeDesc(i32(at)), name: nameAt(i32(at + 4)), flags: i32(at + 8) });
                }
                funcs.push({
                    memid: i32(memberIds + f * 4),
                    name: nameAt(i32(nameOffsets + f * 4)),
                    returnType: typeDesc(i32(record + 4)),
                    vtableOffset: i16(record + 0x0c) & ~1,
                    funcKind: kinds & 0x7,
                    invokeKind: (kinds >> 3) & 0xf,
                    optionalCount,
                    params,
                });
                record += size;
            }
        }
        types.push({
            name: nameAt(i32(base + 0x34)),
            guid: guidAt(i32(base + 0x2c)),
            kind,
            typeFlags: i32(base + 0x30),
            implCount: i16(base + 0x4c),
            vtableBytes: i16(base + 0x4e),
            funcs,
        });
    }

    const version = i32(0x18);
    return {
        name: "TypeLib",
        path,
        libid: guidAt(i32(0x08)),
        versionMajor: version & 0xffff,
        versionMinor: version >>> 16,
        lcid: i32(0x10) || i32(0x0c),
        types,
    };
}

/**
 * The TYPELIB resource of a mapped PE image, `index` being the resource id a
 * "server.dll\\2" path selects (default 1: the first one).
 */
export function findTypeLibResource(mem: Uint8Array, base: number, index = 1): Uint8Array | null {
    const view = new DataView(mem.buffer, mem.byteOffset, mem.byteLength);
    const u32 = (at: number) => view.getUint32(at, true);
    const u16 = (at: number) => view.getUint16(at, true);
    const inRange = (at: number, size: number) => at > 0 && at + size <= mem.length;
    if (!inRange(base, 0x40) || u16(base) !== 0x5a4d) return null;
    const pe = base + u32(base + 0x3c);
    if (!inRange(pe, 0x100) || u32(pe) !== 0x4550) return null;
    const resourceRva = u32(pe + 24 + 96 + 2 * 8);
    if (!resourceRva) return null;
    const root = base + resourceRva;

    const entries = (directory: number) => {
        if (!inRange(directory, 16)) return [];
        const count = Math.min(u16(directory + 12) + u16(directory + 14), MAX_ENTRIES);
        return Array.from({ length: count }, (_, i) => ({ name: u32(directory + 16 + i * 8), offset: u32(directory + 20 + i * 8) }));
    };
    const resourceName = (name: number) => {
        if (!(name & 0x80000000)) return "";
        const at = root + (name & 0x7fffffff);
        let text = "";
        for (let i = 0; i < u16(at); i++) text += String.fromCharCode(u16(at + 2 + i * 2));
        return text.toUpperCase();
    };

    const type = entries(root).find(e => resourceName(e.name) === "TYPELIB");
    if (!type) return null;
    const ids = entries(root + (type.offset & 0x7fffffff));
    const id = ids.find(e => e.name === index) ?? (index === 1 ? ids[0] : undefined);
    if (!id) return null;
    const language = entries(root + (id.offset & 0x7fffffff))[0];
    if (!language) return null;
    const leaf = root + language.offset;
    if (!inRange(leaf, 8)) return null;
    const start = base + u32(leaf);
    const size = u32(leaf + 4);
    return inRange(start, size) ? mem.slice(start, start + size) : null;
}
