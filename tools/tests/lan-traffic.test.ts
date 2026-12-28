import { describe, expect, test } from "bun:test";
import { LanTraffic } from "../../src/worker/net/lan-traffic";
import { BROADCAST_NODE } from "../../src/worker/net/netplay-wire";

const peer = Uint8Array.of(2, 0, 0, 1, 7, 9);

describe("LAN traffic diagnostics", () => {
    test("names silences between packets, then totals them", () => {
        const lines: string[] = [];
        let at = 1000;
        const traffic = new LanTraffic(line => lines.push(line), () => at);
        traffic.count(peer, "sent");
        traffic.count(peer, "received");
        for (let i = 0; i < 4; i++) { at += 100; traffic.count(peer, "received"); }
        at += 700; traffic.count(peer, "received");
        at += 2000; traffic.count(peer, "received"); // a lone ping, not a stream
        at += 60_000; traffic.count(peer, "refused");
        expect(lines).toEqual(["[LAN] 10.1.7.9: nothing received for 700 ms"]);
        traffic.drop("game socket queue was full");
        lines.length = 0;
        traffic.report();
        expect(lines).toEqual([
            "[LAN] 10.1.7.9: sent 1, send refused 1, received 7, longest gap sending 0 ms, receiving 700 ms",
            "[LAN] dropped 1: game socket queue was full",
        ]);
    });
    test("ignores silences between broadcasts", () => {
        const lines: string[] = [];
        let at = 1000;
        const traffic = new LanTraffic(line => lines.push(line), () => at);
        traffic.count(BROADCAST_NODE, "received");
        at += 1000; traffic.count(BROADCAST_NODE, "received");
        expect(lines).toEqual([]);
    });
});
