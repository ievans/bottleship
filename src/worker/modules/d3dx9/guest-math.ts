/**
 * x86 bodies for the D3DX math exports a game calls thousands of times per frame. They run
 * inside the translated guest, so a call costs no trap. x87, like the FPU state the caller
 * set; stdcall, and safe when the output aliases an input. math.ts holds the same contracts
 * for calls that still arrive through a trap stub.
 */

const EAX = 0, ECX = 1, EDX = 2;

/** Just the encodings the bodies need; every displacement is a disp8. */
class X87Asm {
    readonly code: number[] = [];
    private emit(...bytes: number[]): void { this.code.push(...bytes); }
    private mem(reg: number, base: number, disp: number): void {
        if (disp < 0 || disp > 127) throw new Error(`disp8 out of range: ${disp}`);
        this.emit(0x40 | (reg << 3) | base, disp);
    }
    private esp(reg: number, disp: number): void {
        if (disp < 0 || disp > 127) throw new Error(`disp8 out of range: ${disp}`);
        this.emit(0x44 | (reg << 3), 0x24, disp);
    }
    load(reg: number, offset: number): void { this.emit(0x8b); this.esp(reg, offset); }
    store(base: number, disp: number, reg: number): void { this.emit(0x89); this.mem(reg, base, disp); }
    storeImm(base: number, disp: number, bits: number): void {
        this.emit(0xc7); this.mem(0, base, disp);
        this.emit(bits & 0xff, (bits >>> 8) & 0xff, (bits >>> 16) & 0xff, (bits >>> 24) & 0xff);
    }
    fld(base: number, disp: number): void { this.emit(0xd9); this.mem(0, base, disp); }
    fmul(base: number, disp: number): void { this.emit(0xd8); this.mem(1, base, disp); }
    fstp(base: number, disp: number): void { this.emit(0xd9); this.mem(3, base, disp); }
    fldS(disp: number): void { this.emit(0xd9); this.esp(0, disp); }
    fstpS(disp: number): void { this.emit(0xd9); this.esp(3, disp); }
    fdivS(disp: number): void { this.emit(0xd8); this.esp(6, disp); }
    faddp(): void { this.emit(0xde, 0xc1); }
    fsubp(): void { this.emit(0xde, 0xe9); }
    fdouble(): void { this.emit(0xd8, 0xc0); }
    fchs(): void { this.emit(0xd9, 0xe0); }
    fld1(): void { this.emit(0xd9, 0xe8); }
    fsqrt(): void { this.emit(0xd9, 0xfa); }
    fsin(): void { this.emit(0xd9, 0xfe); }
    fcos(): void { this.emit(0xd9, 0xff); }
    subEsp(n: number): void { this.emit(0x83, 0xec, n); }
    addEsp(n: number): void { this.emit(0x83, 0xc4, n); }
    /** cmp dword [esp], 0 */
    testSlot0(): void { this.emit(0x83, 0x3c, 0x24, 0x00); }
    /** jne over `skipped`, then `skipped` */
    unlessNonZero(skipped: () => void): void { this.branch(0x75, skipped); }
    private branch(opcode: number, skipped: () => void): void {
        this.emit(opcode, 0);
        const from = this.code.length;
        skipped();
        const distance = this.code.length - from;
        if (distance > 127) throw new Error("rel8 out of range");
        this.code[from - 1] = distance;
    }
    ret(popBytes: number): Uint8Array {
        this.emit(0xc2, popBytes, 0);
        return Uint8Array.from(this.code);
    }
}

const ONE = 0x3f800000;

/** Copy `count` dwords from [esp] to the buffer in EAX, via ECX. */
function publish(a: X87Asm, count: number): void {
    for (let i = 0; i < count; i++) {
        a.load(ECX, i * 4);
        a.store(EAX, i * 4, ECX);
    }
}

function matrixMultiply(): Uint8Array {
    const a = new X87Asm();
    a.subEsp(64);
    a.load(ECX, 64 + 8);
    a.load(EDX, 64 + 12);
    for (let row = 0; row < 4; row++) {
        for (let col = 0; col < 4; col++) {
            for (let k = 0; k < 4; k++) {
                a.fld(ECX, row * 16 + k * 4);
                a.fmul(EDX, k * 16 + col * 4);
                if (k) a.faddp();
            }
            a.fstpS((row * 4 + col) * 4);
        }
    }
    a.load(EAX, 64 + 4);
    publish(a, 16);
    a.addEsp(64);
    return a.ret(12);
}

/** v.x*m[0][col] + v.y*m[1][col] + v.z*m[2][col], with ECX = v and EDX = m. */
function dotColumn(a: X87Asm, col: number, translate: boolean): void {
    for (let k = 0; k < 3; k++) {
        a.fld(ECX, k * 4);
        a.fmul(EDX, k * 16 + col * 4);
        if (k) a.faddp();
    }
    if (translate) {
        a.fld(EDX, 48 + col * 4);
        a.faddp();
    }
}

function vec3Transform(coord: boolean): Uint8Array {
    const a = new X87Asm();
    a.subEsp(16);
    a.load(ECX, 16 + 8);
    a.load(EDX, 16 + 12);
    if (coord) {
        dotColumn(a, 3, true);
        a.fstpS(12);
    }
    for (let col = 0; col < 3; col++) {
        dotColumn(a, col, coord);
        if (coord) a.fdivS(12);
        a.fstpS(col * 4);
    }
    a.load(EAX, 16 + 4);
    publish(a, 3);
    a.addEsp(16);
    return a.ret(12);
}

/** out = v / |v| over `n` components; with `zeroGuard` a zero-length input yields zero. */
function normalize(n: 3 | 4, zeroGuard: boolean): Uint8Array {
    const a = new X87Asm();
    a.subEsp(20);
    a.load(ECX, 20 + 8);
    for (let i = 0; i < n; i++) {
        a.fld(ECX, i * 4);
        a.fmul(ECX, i * 4);
        if (i) a.faddp();
    }
    a.fsqrt();
    a.fstpS(0);
    a.load(EAX, 20 + 4);
    const divide = () => {
        for (let i = 0; i < n; i++) {
            a.fld(ECX, i * 4);
            a.fdivS(0);
            a.fstpS(4 + i * 4);
        }
        for (let i = 0; i < n; i++) {
            a.load(EDX, 4 + i * 4);
            a.store(EAX, i * 4, EDX);
        }
    };
    if (zeroGuard) {
        a.testSlot0();
        // Zero length falls through to a block that clears the output and returns.
        a.unlessNonZero(() => {
            for (let i = 0; i < n; i++) a.storeImm(EAX, i * 4, 0);
            a.addEsp(20);
            a.ret(8);
        });
    }
    divide();
    a.addEsp(20);
    return a.ret(8);
}

function matrixRotationQuaternion(): Uint8Array {
    const a = new X87Asm();
    a.load(EAX, 4);
    a.load(ECX, 8);
    const x = 0, y = 4, z = 8, w = 12;
    /** 1 - 2*(q[p]^2 + q[q]^2) */
    const diagonal = (at: number, p: number, q: number) => {
        a.fld1();
        a.fld(ECX, p); a.fmul(ECX, p);
        a.fld(ECX, q); a.fmul(ECX, q);
        a.faddp(); a.fdouble(); a.fsubp();
        a.fstp(EAX, at);
    };
    /** 2*(q[p]*q[q] +/- q[r]*q[s]) */
    const cross = (at: number, p: number, q: number, sign: 1 | -1, r: number, s: number) => {
        a.fld(ECX, p); a.fmul(ECX, q);
        a.fld(ECX, r); a.fmul(ECX, s);
        if (sign > 0) a.faddp(); else a.fsubp();
        a.fdouble();
        a.fstp(EAX, at);
    };
    diagonal(0, y, z); cross(4, x, y, 1, z, w); cross(8, x, z, -1, y, w);
    cross(16, x, y, -1, z, w); diagonal(20, x, z); cross(24, y, z, 1, x, w);
    cross(32, x, z, 1, y, w); cross(36, y, z, -1, x, w); diagonal(40, x, y);
    for (const at of [12, 28, 44, 48, 52, 56]) a.storeImm(EAX, at, 0);
    a.storeImm(EAX, 60, ONE);
    return a.ret(8);
}

/** Rotation about X or Z: cos on the two diagonal slots, +sin and -sin across them. */
function matrixRotation(cos: number[], sin: number, minusSin: number, one: number): Uint8Array {
    const a = new X87Asm();
    a.load(EAX, 4);
    for (let at = 0; at < 64; at += 4) a.storeImm(EAX, at, at === one || at === 60 ? ONE : 0);
    a.fldS(8); a.fcos();
    a.fstp(EAX, cos[0]);
    a.fldS(8); a.fcos();
    a.fstp(EAX, cos[1]);
    a.fldS(8); a.fsin();
    a.fstp(EAX, sin);
    a.fldS(8); a.fsin(); a.fchs();
    a.fstp(EAX, minusSin);
    return a.ret(8);
}

export const GUEST_MATH_BODIES: ReadonlyArray<readonly [name: string, argBytes: number, code: Uint8Array]> = [
    ["D3DXMatrixMultiply", 12, matrixMultiply()],
    ["D3DXVec3TransformCoord", 12, vec3Transform(true)],
    ["D3DXVec3TransformNormal", 12, vec3Transform(false)],
    ["D3DXVec3Normalize", 8, normalize(3, true)],
    ["D3DXQuaternionNormalize", 8, normalize(4, false)],
    ["D3DXMatrixRotationQuaternion", 8, matrixRotationQuaternion()],
    ["D3DXMatrixRotationX", 8, matrixRotation([20, 40], 24, 36, 0)],
    ["D3DXMatrixRotationZ", 8, matrixRotation([0, 20], 4, 16, 40)],
];
