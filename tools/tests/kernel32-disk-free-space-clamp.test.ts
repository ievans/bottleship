import { expect, test } from "bun:test";
import { legacyDiskGeometry } from "../../src/worker/modules/kernel32/file-io-volume";

test("legacy free space stays positive when a caller multiplies it out in a signed 32-bit int", () => {
    const g = legacyDiskGeometry();
    const bytes = Math.imul(Math.imul(g.freeClusters, g.sectorsPerCluster), g.bytesPerSector);
    expect(bytes).toBeGreaterThan(1024 * 1024 * 1024);
});
