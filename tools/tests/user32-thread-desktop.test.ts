import { describe, expect, spyOn, test } from "bun:test";
import { createSystemExports } from "../../src/worker/modules/user32/system";
import { System } from "../../src/worker/core/system";

const exports = createSystemExports();
const call = (name: string, arg: number): number =>
    exports[name]!(null as never, null as never, [arg] as never) as number;

describe("GetThreadDesktop", () => {
    test("answers a desktop the caller cannot close, and NULL for an unknown thread", () => {
        const scheduler = System.getInstance().scheduler;
        const lookup = spyOn(scheduler, "getThreadStateById")
            .mockImplementation((tid) => (tid === 1 ? { state: 0, stateName: "" } as never : null));
        const setLastError = spyOn(scheduler, "setLastError").mockImplementation(() => {});
        try {
            const desktop = call("GetThreadDesktop", 1);
            expect(desktop).not.toBe(0);
            expect(call("CloseDesktop", desktop)).toBe(0);
            expect(call("GetThreadDesktop", 99)).toBe(0);
            expect(setLastError).toHaveBeenCalledWith(87);
        } finally {
            lookup.mockRestore();
            setLastError.mockRestore();
        }
    });
});
