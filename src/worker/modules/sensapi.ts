import type { IModule } from "../core/module";
import type { Process } from "../core/process";
import type { ThunkImplementation } from "../core/thunking/thunk-dispatcher";
import { Mem } from "../core/memory/mem-accessor";
import { System } from "../core/system";
import { getVirtualNetworkTopology } from "../net/virtual-topology";

const NETWORK_ALIVE_LAN = 0x1;
const ERROR_INVALID_PARAMETER = 87;

export class Sensapi implements IModule {
    name = "sensapi";
    exports: Record<string, ThunkImplementation> = {};

    initialize(_process: Process): void {
        // BOOL IsNetworkAlive(LPDWORD lpdwFlags). Answers for the adapter, as Windows does:
        // the one iphlpapi reports is up whether or not a relay room is joined, and a title
        // that reads FALSE never opens the socket that would offer the room.
        this.exports["IsNetworkAlive"] = (_ctx, _mem, args) => {
            const flags = args[0] >>> 0;
            const alive = getVirtualNetworkTopology().interfaces.some(a => !a.loopback && a.up);
            if (flags && !Mem.writeUint32(flags, alive ? NETWORK_ALIVE_LAN : 0)) {
                System.getInstance().scheduler.setLastError(ERROR_INVALID_PARAMETER);
                return 0;
            }
            System.getInstance().scheduler.setLastError(0);
            return alive ? 1 : 0;
        };
    }
}
