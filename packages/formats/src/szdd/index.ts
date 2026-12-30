/**
 * SZDD: the single-file LZSS format of Microsoft COMPRESS.EXE / LZEXPAND, also
 * found embedded as resources in Win32 setup programs.
 */

const MAGIC = [0x53, 0x5a, 0x44, 0x44, 0x88, 0xf0, 0x27, 0x33]; // "SZDD" 88 F0 '3
const HEADER_SIZE = 14;
const WINDOW_SIZE = 4096;
const MAX_UNPACKED = 64 * 1024 * 1024;

/** Offsets of every SZDD stream header inside `data`. */
export function findSzddStreams(data: Uint8Array): number[] {
    const offsets: number[] = [];
    for (let i = data.indexOf(MAGIC[0]!); i >= 0; i = data.indexOf(MAGIC[0]!, i + 1)) {
        if (i + HEADER_SIZE <= data.length && MAGIC.every((byte, k) => data[i + k] === byte)) offsets.push(i);
    }
    return offsets;
}

/** Decompress the stream whose header starts at `offset`. Throws if it is truncated. */
export function decompressSzdd(data: Uint8Array, offset = 0): Uint8Array {
    if (!MAGIC.every((byte, k) => data[offset + k] === byte) || data[offset + 8] !== 0x41) {
        throw new Error(`SZDD: no mode-A header at offset ${offset}`);
    }
    const size = new DataView(data.buffer, data.byteOffset + offset + 10, 4).getUint32(0, true);
    if (size > MAX_UNPACKED) throw new Error(`SZDD: unreasonable unpacked size ${size}`);

    const out = new Uint8Array(size);
    const window = new Uint8Array(WINDOW_SIZE).fill(0x20);
    let windowPos = WINDOW_SIZE - 16;
    let read = offset + HEADER_SIZE;
    let written = 0;
    const next = (): number => {
        if (read >= data.length) throw new Error("SZDD: truncated stream");
        return data[read++]!;
    };
    const emit = (byte: number): void => {
        out[written++] = byte;
        window[windowPos] = byte;
        windowPos = (windowPos + 1) % WINDOW_SIZE;
    };

    while (written < size) {
        const flags = next();
        for (let bit = 0; bit < 8 && written < size; bit++) {
            if (flags & (1 << bit)) {
                emit(next());
                continue;
            }
            const low = next();
            const high = next();
            const from = low | ((high & 0xf0) << 4);
            const length = (high & 0x0f) + 3;
            for (let i = 0; i < length && written < size; i++) emit(window[(from + i) % WINDOW_SIZE]!);
        }
    }
    return out;
}
