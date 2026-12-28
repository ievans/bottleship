import { describe, expect, test } from "bun:test";
import { openBundleWritable } from "../../src/worker/runtime/filesystem/wgb-build";

const failing = (name: string) => ({
    createWritable: async () => { throw new DOMException("browser text", name); },
}) as unknown as FileSystemFileHandle;

describe("saving a bundle over one that is in use", () => {
    test("says which action unblocks it", async () => {
        await expect(openBundleWritable(failing("NoModificationAllowedError"))).rejects.toThrow("open in another BottleShip tab");
    });
    test("passes other failures through", async () => {
        await expect(openBundleWritable(failing("NotFoundError"))).rejects.toThrow("browser text");
    });
});
