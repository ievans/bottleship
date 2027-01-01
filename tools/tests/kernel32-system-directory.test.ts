/**
 * C:\WINDOWS and its system folders exist on every Windows install. A program that creates
 * a log file there at startup fails when they are missing.
 */
import { expect, test } from "bun:test";
import { ensureSystemDirectories } from "../../src/worker/modules/kernel32/file-io-path";

test("the Windows directories are created", () => {
    const made: string[] = [];
    ensureSystemDirectories({ ensureDirTreeSync: (dir: string) => { made.push(dir); } });
    expect(made).toEqual(["C:\\WINDOWS\\SYSTEM", "C:\\WINDOWS\\SYSTEM32"]);
});
