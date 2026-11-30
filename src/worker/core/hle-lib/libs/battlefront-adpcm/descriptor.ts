/**
 * Battlefront's bundled Xbox IMA ADPCM decoder handles music refills on the
 * guest's high-priority mixer thread. Decode its 36-byte mono blocks with the
 * existing IMA kernel and verify the output against the guest before using it.
 */
import { Mem } from '../../../memory/mem-accessor';
import { System } from '../../../system';
import { decodeImaAdpcmBlock, IMA_INDEX_TABLE, IMA_STEP_TABLE } from '../../../../modules/msacm32';
import type { LibDescriptor, ResolverModuleView, ShadowView } from '../../types';

const FN = 'decode_mono_block';
const IMAGE_BASE = 0x400000;
const DECODER = 0x732380;
const INDEX_TABLE = 0x84e800;
const STEP_TABLE = INDEX_TABLE + 16;
const INPUT_BYTES = 36;
const SAMPLES = 64;
const OUTPUT_BYTES = SAMPLES * 2;

function hexPattern(hex: string): Uint8Array {
    return Uint8Array.from(hex.match(/../g) ?? [], byte => Number.parseInt(byte, 16));
}

const decoder = hexPattern('558bec83ec1453568b7508894decc745f83f0000008b1e83c6040fb7c3c1fb1080e37f89');
const helpers = [
    [0x732640, hexPattern('558bec0fbf4d108bc1c1f803538a5d08f6c3048d14080f44d0f6c30274068bc1d1f803d0')],
    [0x732720, hexPattern('558becff750ce8954fceff83c40484c075045dc208000fb64508668b4d0c660fbe8000e8')],
    [0x732b80, hexPattern('558bec807d08590f92c05dc3')],
] as const;

function resolveDecoder(view: ResolverModuleView) {
    const { module, signatureHits } = view;
    if ((globalThis as { __noBattlefrontAdpcm?: boolean }).__noBattlefrontAdpcm ||
        !module.isExecutable || module.name.toLowerCase() !== 'battlefront.exe' || module.baseAddress !== IMAGE_BASE ||
        !signatureHits.some(hit => hit.signatureId === FN && hit.address === DECODER)) return [];
    for (const [address, pattern] of helpers) {
        const bytes = Mem.readBytes(address, pattern.length);
        if (!bytes || !pattern.every((byte, i) => bytes[i] === byte)) return [];
    }
    for (let i = 0; i < IMA_INDEX_TABLE.length; i++) {
        if (Mem.readUint8(INDEX_TABLE + i) !== (IMA_INDEX_TABLE[i]! & 0xff)) return [];
    }
    for (let i = 0; i < IMA_STEP_TABLE.length; i++) {
        if (Mem.readUint16(STEP_TABLE + i * 2) !== IMA_STEP_TABLE[i]) return [];
    }
    return [{ name: FN, address: DECODER }];
}

// @transient(per-call decode scratch, fully overwritten before each read)
const compressed = new Uint8Array(INPUT_BYTES);
// @transient(per-call decode scratch, fully overwritten before each read)
const pcm = new Int16Array(SAMPLES);
// @transient(per-call decode scratch, fully overwritten before each read)
const finalIndex = new Int16Array(1);
// @transient(per-call decode scratch, fully overwritten before each read)
const pcmBytes = new Uint8Array(OUTPUT_BYTES);
// @transient(per-call decode scratch, fully overwritten before each read)
const pcmView = new DataView(pcmBytes.buffer);

// The fourth header byte is reserved and the original masks bit 7 of the index.
// A block includes its initial sample and discards the last, high nibble.
export function decodeBattlefrontAdpcmMono(view: ShadowView, source: number, dest: number): number {
    compressed.set(view.readBytes(source, INPUT_BYTES));
    compressed[2] &= 0x7f;
    if (decodeImaAdpcmBlock(compressed, 0, INPUT_BYTES, 1, SAMPLES, pcm, 0, finalIndex) !== SAMPLES) {
        pcmBytes.fill(0);
        view.writeBytes(dest, pcmBytes);
        return dest;
    }
    for (let i = 0; i < SAMPLES; i++) pcmView.setInt16(i * 2, pcm[i]!, true);
    view.writeBytes(dest, pcmBytes);
    const index = finalIndex[0]!;
    // The guest clamps underflow by clearing AL, leaving the sign byte in AH.
    return index < 0 ? 0xff00 : Math.min(index, 88);
}

function validBuffers(source: number, dest: number): boolean {
    if (!source || !dest || source < dest + OUTPUT_BYTES && dest < source + INPUT_BYTES) return false;
    const memory = Mem.getView();
    const space = System.getInstance().process?.addressSpace;
    return !!memory && !!space &&
        source + INPUT_BYTES <= memory.length && dest + OUTPUT_BYTES <= memory.length &&
        space.validateRange(source, INPUT_BYTES, 'r') && space.validateRange(dest, OUTPUT_BYTES, 'w');
}

export const battlefrontAdpcmDescriptor: LibDescriptor = {
    id: 'battlefront-adpcm',
    displayName: 'Battlefront Xbox IMA ADPCM decoder',
    minConfidence: 12,
    signatures: {
        [FN]: { kind: 'bytes', pattern: decoder, mask: 'x'.repeat(decoder.length), section: '.text', weight: 12 },
    },
    functions: {
        [FN]: {
            name: FN,
            entryProbe: { kind: 'prologue', pattern: decoder, mask: 'x'.repeat(decoder.length) },
            externallyResolved: true,
            callingConvention: 'stdcall',
            argCount: 2,
            required: false,
            prologueLen: 6,
            shadow: {
                validateInGame: true,
                n: 128,
                ranges: ([, dest]) => [{ addr: dest >>> 0, len: OUTPUT_BYTES }],
                kernel(view, [source, dest]) {
                    // After shadow validation, a rejected buffer must still go through the
                    // guest. Throwing here restores the original through the hook manager.
                    if (!validBuffers(source >>> 0, dest >>> 0)) throw new Error('Unsupported ADPCM buffers');
                    return decodeBattlefrontAdpcmMono(view, source >>> 0, dest >>> 0);
                },
            },
        },
    },
    handlers: {},
    resolveAdditionalFunctions: resolveDecoder,
};
