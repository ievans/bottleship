import { expect, test } from 'bun:test';
import { LiveShadowView } from '../../src/worker/core/hle-lib/shadow-validator';
import { decodeBattlefrontAdpcmMono } from '../../src/worker/core/hle-lib/libs/battlefront-adpcm/descriptor';

const src = 16;
const dst = 96;

test('decodes a mono Xbox block and ignores its unused header bit and final high nibble', () => {
    const memory = new Uint8Array(256);
    const view = new DataView(memory.buffer);
    view.setInt16(src, -1000, true);
    memory[src + 2] = 0x80;
    memory[src + 3] = 0xff;
    memory.fill(0x11, src + 4, src + 36);
    memory[src + 35] = 0xf7;
    memory.fill(0xa5, dst, dst + 129);

    expect(decodeBattlefrontAdpcmMono(new LiveShadowView(memory), src, dst)).toBe(8);
    const output = Array.from({ length: 64 }, (_, i) => view.getInt16(dst + i * 2, true));
    expect(output).toEqual([...Array.from({ length: 63 }, (_, i) => -1000 + i), -927]);
    expect(memory[dst + 128]).toBe(0xa5);
    expect(memory[src + 2]).toBe(0x80);
});

test('matches the guest zero-fill for an out-of-range step index', () => {
    const memory = new Uint8Array(256).fill(0xa5);
    memory[src + 2] = 89;
    expect(decodeBattlefrontAdpcmMono(new LiveShadowView(memory), src, dst)).toBe(dst);
    expect(memory.slice(dst, dst + 128)).toEqual(new Uint8Array(128));
    expect(memory[dst + 128]).toBe(0xa5);
});

test('preserves the guest return register when the last index update underflows', () => {
    const memory = new Uint8Array(256);
    expect(decodeBattlefrontAdpcmMono(new LiveShadowView(memory), src, dst)).toBe(0xff00);
    expect(memory.slice(dst, dst + 128)).toEqual(new Uint8Array(128));
});
