/**
 * SensAPI (sensapi.dll) — System Event Notification Service connectivity queries.
 */

import { ModuleDescriptor } from "./types";

export const sensapiModule: ModuleDescriptor = {
    name: "sensapi",
    functions: [
        // BOOL IsNetworkAlive(LPDWORD lpdwFlags)
        { name: "IsNetworkAlive", params: [{ name: "lpdwFlags", type: "u32" }], returnType: "u32", callingConvention: "stdcall" },
    ],
};
