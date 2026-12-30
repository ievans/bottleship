import { describe, it, expect } from "bun:test";
import { decompressSzdd, findSzddStreams } from "@bottleship/formats/szdd";

/** "abc", then a 6-byte back-reference to it: the window starts writing at 4096 - 16. */
const stream = Uint8Array.from([
    0x53, 0x5a, 0x44, 0x44, 0x88, 0xf0, 0x27, 0x33, 0x41, 0x00, 9, 0, 0, 0,
    0b0111, 0x61, 0x62, 0x63, 0xf0, 0xf3,
]);

describe("SZDD", () => {
    it("decodes literals and overlapping back-references", () => {
        expect(new TextDecoder().decode(decompressSzdd(stream))).toBe("abcabcabc");
    });

    it("finds a stream embedded in other bytes", () => {
        const wrapped = new Uint8Array([0x53, 0x00, ...stream, 0x00]);
        expect(findSzddStreams(wrapped)).toEqual([2]);
        expect(decompressSzdd(wrapped, 2).length).toBe(9);
    });

    it("rejects a truncated stream", () => {
        expect(() => decompressSzdd(stream.subarray(0, stream.length - 1))).toThrow("truncated");
    });
});
