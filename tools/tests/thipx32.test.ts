import { expect, test } from "bun:test";
import { thipx32Module } from "../../src/worker/api/thipx32.api";
import { Thipx32 } from "../../src/worker/modules/thipx32";

// RA95.EXE's import list, with the bytes each export of the shipped DLL pops.
const STACK_BYTES: Record<string, number> = {
    _IPX_Initialise: 0,
    _IPX_Open_Socket95: 4,
    _IPX_Close_Socket95: 4,
    _IPX_Get_Connection_Number95: 0,
    _IPX_Send_Packet95: 20,
    _IPX_Broadcast_Packet95: 8,
    _IPX_Get_Local_Target95: 16,
    _IPX_Start_Listening95: 0,
    _IPX_Shut_Down95: 0,
    _IPX_Get_Outstanding_Buffer95: 4,
};

test("every thipx32 import is declared with the shipped DLL's stack cleanup", () => {
    const declared = Object.fromEntries(thipx32Module.functions.map(f => [f.name, f.params.length * 4]));
    expect(declared).toEqual(STACK_BYTES);
});

test("every thipx32 entry point reports that IPX is unavailable", () => {
    const thipx = new Thipx32();
    thipx.initialize({} as never);
    for (const name of Object.keys(STACK_BYTES)) {
        expect(thipx.exports[name]({} as never, new Uint8Array(0), [])).toBe(0);
    }
});
