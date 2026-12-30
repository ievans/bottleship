/**
 * THIPX32 — answers as on a machine with no IPX protocol installed. The shipped DLL reaches
 * the IPX driver through a 16-bit flat thunk (THIPX16.DLL), which cannot run here.
 */

import type { IModule } from "../core/module";
import type { Process } from "../core/process";
import type { ThunkImplementation } from "../core/thunking/thunk-dispatcher";
import { thipx32Module } from "../api/thipx32.api";

export class Thipx32 implements IModule {
    name = "thipx32";
    exports: Record<string, ThunkImplementation> = {};

    initialize(_process: Process): void {
        // FALSE from every entry point; _IPX_Initialise is the one a title gates IPX on.
        for (const { name } of thipx32Module.functions) this.exports[name] = () => 0;
    }
}
