import { expect, test } from "bun:test";
import { parseSetupTable } from "../make-cfs-wgb";

const dll = (...records: string[][]) => Buffer.from("junk" + records.map(r => "\0" + r.join("\0")).join("") + "\0", "latin1");

test("replays the setup table: renames disc files and skips the Japanese overrides", () => {
    const disc = new Set(["modules/sym_ma_1.dll", "english.fll", "japanese.106"]);
    const table = parseSetupTable(dll(
        ["MODULES\\SYM_MA_1.DLL", "modules\\SYM_MAPPER.DLL", "1", "0"],
        ["ENGLISH.FLL", "ENGLISH.FLL", "1000000000000000", "0"],
        ["japanese.106", "ENGLISH.FLL", "2000000000000000", "0"],
        ["NOT.ON.DISC", "other", "1", "0"],
    ), p => disc.has(p));
    expect([...table]).toEqual([["modules/SYM_MAPPER.DLL", "modules/sym_ma_1.dll"], ["ENGLISH.FLL", "english.fll"]]);
});

test("refuses a destination that leaves the install folder", () => {
    for (const bad of ["..\\evil.dll", "C:\\evil.dll", "\\evil.dll"]) {
        expect(() => parseSetupTable(dll(["a.dll", bad, "1", "0"]), () => true)).toThrow("unsafe destination");
    }
});
