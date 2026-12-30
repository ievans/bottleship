/**
 * THIPX32 (thipx32.dll) — Westwood's Win32 face of the 16-bit Novell IPX API.
 */

import { ModuleDescriptor, FunctionDescriptor } from "./types";

const fn = (name: string, params: string[], returnType: "u32" | "void" = "u32"): FunctionDescriptor => ({
    name,
    params: params.map(p => ({ name: p, type: "u32" })),
    returnType,
    callingConvention: "stdcall",
});

export const thipx32Module: ModuleDescriptor = {
    name: "thipx32",
    functions: [
        fn("_IPX_Initialise", []),
        fn("_IPX_Open_Socket95", ["socket"]),
        fn("_IPX_Close_Socket95", ["socket"]),
        fn("_IPX_Get_Connection_Number95", []),
        fn("_IPX_Send_Packet95", ["address", "buffer", "length", "net", "node"]),
        fn("_IPX_Broadcast_Packet95", ["buffer", "length"]),
        fn("_IPX_Get_Local_Target95", ["destNetwork", "destNode", "socket", "bridge"]),
        fn("_IPX_Start_Listening95", []),
        fn("_IPX_Shut_Down95", [], "void"),
        fn("_IPX_Get_Outstanding_Buffer95", ["buffer"]),
    ],
};
