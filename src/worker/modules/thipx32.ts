/**
 * THIPX32 — Westwood's Win32 face of the Novell IPX API, over the virtual LAN. The shipped
 * DLL reaches the IPX driver through a 16-bit flat thunk (THIPX16.DLL), which cannot run
 * here; the semantics below are that 16-bit side's: one socket, packet type 4, payloads
 * clamped to 546 bytes, and received packets (IPX header included) queued until polled.
 *
 * Socket numbers and the lengths in the header are big-endian, as on the wire.
 */

import type { IModule } from "../core/module";
import type { Process } from "../core/process";
import type { ThunkImplementation } from "../core/thunking/thunk-dispatcher";
import { Mem } from "../core/memory/mem-accessor";
import { lanNetwork, IPX_NETNUM, type LanDatagram, type LanEndpoint, type LanNetwork } from "../net/lan-network";
import { BROADCAST_NODE, PROTO_IPX } from "../net/netplay-wire";
import { gateNetworkThunk, networkConsent, type NetworkConsent, type NetworkConsentReason } from "../net/network-consent";

const HEADER_BYTES = 30;
const MAX_DATA = 546;
/** THIPX16's 32-slot receive ring holds one less than its size. */
const QUEUE_LIMIT = 31;
const PACKET_TYPE = 4;
const BROADCAST_FLAG = 1;

const SOCKET_OPEN = 0;
const SOCKET_ALREADY_OPEN = 0xff;
const SOCKET_TABLE_FULL = 0xfe;
const NO_LOCAL_TARGET = 0xffff;

const socketPort = (socket: number): number => ((socket & 0xff) << 8) | ((socket >>> 8) & 0xff);

export class Thipx32 implements IModule {
    name = "thipx32";
    exports: Record<string, ThunkImplementation> = {};

    /** The open IPX socket (wire value), or 0. */
    private port = 0;
    private listening = false;
    private readonly received: Uint8Array[] = [];
    private readonly endpoint: LanEndpoint = { deliver: datagram => this.receive(datagram) };

    constructor(
        private readonly network: LanNetwork = lanNetwork,
        private readonly consent: NetworkConsent = networkConsent,
    ) {}

    reset(): void {
        this.close();
    }

    initialize(_process: Process): void {
        this.exports["_IPX_Initialise"] = () => 1;
        this.exports["_IPX_Open_Socket95"] = (_ctx, _mem, args) => this.open(socketPort(args[0]));
        this.exports["_IPX_Close_Socket95"] = (_ctx, _mem, args) => {
            if (socketPort(args[0]) === this.port) this.close();
            return 0;
        };
        // No NetWare server on the segment, so no connection was ever assigned.
        this.exports["_IPX_Get_Connection_Number95"] = () => 0;
        this.exports["_IPX_Shut_Down95"] = () => {
            this.listening = false;
            this.received.length = 0;
            return 0;
        };
        this.exports["_IPX_Get_Local_Target95"] = (_ctx, _mem, args) => {
            // One segment and no routers: the immediate address is the destination node.
            const node = Mem.readBytes(args[1] >>> 0, 6);
            return node && Mem.writeBytes(args[3] >>> 0, node.slice()) ? 0 : NO_LOCAL_TARGET;
        };
        this.exports["_IPX_Get_Outstanding_Buffer95"] = (_ctx, _mem, args) => {
            const packet = this.received[0];
            if (!packet || !Mem.writeBytes(args[0] >>> 0, packet)) return 0;
            this.received.shift();
            return 1;
        };

        this.exports["_IPX_Start_Listening95"] = this.gated(() => {
            if (!this.port) return 0;
            this.listening = true;
            return 1;
        }, () => ({ api: "ipx", operation: "listen", target: `socket ${this.port.toString(16)}` }));
        this.exports["_IPX_Broadcast_Packet95"] = this.gated(
            (_ctx, _mem, args) => this.send(BROADCAST_NODE, args[0] >>> 0, args[1] | 0),
            () => ({ api: "ipx", operation: "broadcast" }));
        this.exports["_IPX_Send_Packet95"] = this.gated((_ctx, _mem, args) => {
            const node = Mem.readBytes(args[4] >>> 0, 6);
            return node ? this.send(node.slice(), args[1] >>> 0, args[2] | 0) : 0;
        }, args => {
            const node = Mem.readBytes(args[4] >>> 0, 6);
            return node && !this.network.isSelf(node) ? { api: "ipx", operation: "send" } : null;
        });
    }

    /** A refused permission answers as a dead network: FALSE. */
    private gated(impl: ThunkImplementation,
        classify: (args: number[]) => NetworkConsentReason | null): ThunkImplementation {
        return gateNetworkThunk(impl, classify, () => 0, this.consent);
    }

    private open(port: number): number {
        if (this.port) return SOCKET_ALREADY_OPEN;
        if (!port) return SOCKET_TABLE_FULL;
        if (!this.network.bind(port, this.endpoint, PROTO_IPX)) return SOCKET_ALREADY_OPEN;
        this.port = port;
        return SOCKET_OPEN;
    }

    private close(): void {
        if (this.port) this.network.unbind(this.port, this.endpoint, PROTO_IPX);
        this.port = 0;
        this.listening = false;
        this.received.length = 0;
    }

    private send(node: Uint8Array, buffer: number, length: number): number {
        if (!this.port || length < 0) return 0;
        const count = Math.min(length, MAX_DATA);
        const data = count ? Mem.readBytes(buffer, count) : new Uint8Array(0);
        if (!data) return 0;
        const payload = new Uint8Array(2 + count);
        payload[0] = PACKET_TYPE;
        payload[1] = node.every(b => b === 0xff) ? BROADCAST_FLAG : 0;
        payload.set(data, 2);
        return this.network.send(this.port, node, this.port, payload, PROTO_IPX) ? 1 : 0;
    }

    private receive(datagram: LanDatagram): void {
        if (!this.listening || this.received.length >= QUEUE_LIMIT) return;
        const length = datagram.data.length - 2;
        if (length < 0 || length > MAX_DATA) return;
        const broadcast = !!(datagram.data[1] & BROADCAST_FLAG);
        // A network card does not hear its own broadcasts.
        if (broadcast && this.network.isSelf(datagram.srcNode)) return;

        const packet = new Uint8Array(HEADER_BYTES + length);
        const view = new DataView(packet.buffer);
        view.setUint16(0, 0xffff);
        view.setUint16(2, packet.length);
        packet[5] = datagram.data[0];
        packet.set(IPX_NETNUM, 6);
        packet.set(broadcast ? BROADCAST_NODE : this.network.node, 10);
        view.setUint16(16, this.port);
        packet.set(IPX_NETNUM, 18);
        packet.set(datagram.srcNode, 22);
        view.setUint16(28, datagram.srcPort);
        packet.set(datagram.data.subarray(2), HEADER_BYTES);
        this.received.push(packet);
    }
}
