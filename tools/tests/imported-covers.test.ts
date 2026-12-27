import { describe, expect, test } from "bun:test";
import path from "node:path";
import { importedCover } from "../../src/wgb-library";

const publicDir = path.join(import.meta.dir, "../../public");

describe("covers for added games", () => {
    test("every listed file exists and keys are normalized names", async () => {
        const covers = (await Bun.file(path.join(publicDir, "covers/imported.json")).json()) as Record<string, string>;
        for (const [key, url] of Object.entries(covers)) {
            expect(key).toMatch(/^[a-z0-9]+$/);
            expect(await Bun.file(path.join(publicDir, url)).exists()).toBe(true);
        }
        // The name the GOG import gives the bundle.
        expect(importedCover(covers, "STAR WARS Battlefront")).toBe("/covers/star-wars-battlefront-box.jpg");
        expect(importedCover(covers, "STAR WARS Battlefront II")).toBeUndefined();
        expect(importedCover(covers, "constructor")).toBeUndefined();
    });
});
