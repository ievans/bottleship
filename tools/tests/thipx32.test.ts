import { beforeEach, expect, test } from "bun:test";
import { thipx32Module } from "../../src/worker/api/thipx32.api";
import { Thipx32 } from "../../src/worker/modules/thipx32";
import { Mem } from "../../src/worker/core/memory/mem-accessor";
import { LanNetwork } from "../../src/worker/net/lan-network";
import { decodeDatagram, encodeDatagram } from "../../src/worker/net/netplay-wire";
import { NetworkConsent } from "../../src/worker/net/network-consent";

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

const SOCKET = 0x1388; // wire bytes 88 13: port 0x8813
const DATA = 0x100, NODE = 0x200, NET = 0x210, TARGET = 0x220, PACKET = 0x400;
let mem: Uint8Array;

beforeEach(() => {
    mem = new Uint8Array(0x1000);
    Mem.bind(() => mem);
});

function station(lan: LanNetwork, consent = new NetworkConsent()) {
    const module = new Thipx32(lan, consent);
    module.initialize({} as never);
    return (name: string, ...args: number[]) => module.exports[`_IPX_${name}`]!({} as never, mem, args) as number;
}

/** Two guests on one segment: each network's transport hands frames to the other. */
function segment() {
    const a = new LanNetwork(), b = new LanNetwork();
    for (const [from, to] of [[a, b], [b, a]] as const) {
        // The relay replaces the destination node in a frame with the sender's.
        from.attach({
            send: frame => {
                const d = decodeDatagram(frame)!;
                to.receiveFrame(encodeDatagram(d.proto, from.node, d.dstPort, d.srcPort, d.payload));
                return true;
            },
            close: () => {},
        });
    }
    return { a, b };
}

test("a broadcast reaches the other station as an IPX packet, and the reply comes back", () => {
    const { a, b } = segment();
    const host = station(a), guest = station(b);
    for (const call of [host, guest]) {
        expect(call("Initialise")).toBe(1);
        expect(call("Open_Socket95", SOCKET)).toBe(0);
        expect(call("Open_Socket95", SOCKET)).toBe(0xff);
        expect(call("Start_Listening95")).toBe(1);
    }

    mem.set([1, 2, 3], DATA);
    expect(guest("Broadcast_Packet95", DATA, 3)).toBe(1);
    expect(guest("Get_Outstanding_Buffer95", PACKET)).toBe(0);
    expect(host("Get_Outstanding_Buffer95", PACKET)).toBe(1);
    expect([...mem.subarray(PACKET, PACKET + 6)]).toEqual([0xff, 0xff, 0, 33, 0, 4]);
    expect([...mem.subarray(PACKET + 16, PACKET + 18)]).toEqual([0x88, 0x13]);
    expect([...mem.subarray(PACKET + 22, PACKET + 28)]).toEqual([...b.node]);
    expect([...mem.subarray(PACKET + 30, PACKET + 33)]).toEqual([1, 2, 3]);

    mem.set(mem.subarray(PACKET + 22, PACKET + 28), NODE);
    expect(host("Get_Local_Target95", NET, NODE, SOCKET, TARGET)).toBe(0);
    expect([...mem.subarray(TARGET, TARGET + 6)]).toEqual([...b.node]);
    mem.set([9], DATA);
    expect(host("Send_Packet95", TARGET, DATA, 1, NET, NODE)).toBe(1);
    expect(guest("Get_Outstanding_Buffer95", PACKET)).toBe(1);
    expect([...mem.subarray(PACKET + 22, PACKET + 28)]).toEqual([...a.node]);
    expect(mem[PACKET + 30]).toBe(9);
});

test("closing the socket releases it and drops what was queued", () => {
    const { a, b } = segment();
    const host = station(a), guest = station(b);
    for (const call of [host, guest]) { call("Open_Socket95", SOCKET); call("Start_Listening95"); }
    guest("Broadcast_Packet95", DATA, 4);
    host("Close_Socket95", SOCKET);
    expect(a.isBound(0x8813)).toBe(false);
    expect(host("Get_Outstanding_Buffer95", PACKET)).toBe(0);
    expect(host("Start_Listening95")).toBe(0);
});

test("nothing reaches the relay before the user answers the permission prompt", () => {
    const { a } = segment();
    const consent = new NetworkConsent();
    const asked: string[] = [];
    consent.configure("ask");
    consent.post = request => asked.push(`${request.api} ${request.operation}`);
    const call = station(a, consent);
    call("Open_Socket95", SOCKET);
    expect(call("Start_Listening95")).toBeInstanceOf(Promise);
    expect(asked).toEqual(["ipx listen"]);
    consent.decide("denied");
    expect(call("Start_Listening95")).toBe(0);
    expect(call("Broadcast_Packet95", DATA, 4)).toBe(0);
    expect(a.stats.sent).toBe(0);
});
