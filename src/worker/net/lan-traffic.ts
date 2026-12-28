/** LAN diagnostics for the browser console: silences between packets, and packets dropped.
 *  Counts, sizes, timings and virtual LAN addresses only; never payloads. */
import { isBroadcastNode, nodeToIpv4 } from "./netplay-wire";

/** `sent` and `refused` are outgoing attempts at the relay socket, `received` is what the relay delivered. */
export type LanTrafficEvent = "sent" | "refused" | "received";
type Direction = { last: number; streak: number; longest: number };
type Peer = Record<LanTrafficEvent, number> & { out: Direction; in: Direction };

/** Games treat a few hundred milliseconds of silence as lag. */
const GAP_MS = 300;
/** Longer than this is a new session or an idle menu, not lag. */
const IDLE_MS = 30_000;
/** A silence counts only after this many packets in quick succession, so periodic pings are not gaps. */
const STREAM = 5;
const REPORT_MS = 5000;
const MAX_PEERS = 16;

export class LanTraffic {
    private readonly peers = new Map<string, Peer>();
    private readonly drops = new Map<string, number>();
    private timer: ReturnType<typeof setTimeout> | null = null;

    constructor(
        private readonly print: (line: string) => void = line => console.info(line),
        private readonly now: () => number = () => performance.now(),
    ) {}

    count(node: Uint8Array, event: LanTrafficEvent): void {
        const broadcast = isBroadcastNode(node);
        const key = broadcast ? "broadcast" : nodeToIpv4(node).join(".");
        let peer = this.peers.get(key);
        if (!peer) {
            if (this.peers.size >= MAX_PEERS) return;
            peer = { sent: 0, refused: 0, received: 0,
                out: { last: 0, streak: 0, longest: 0 }, in: { last: 0, streak: 0, longest: 0 } };
            this.peers.set(key, peer);
        }
        peer[event]++;
        // Broadcasts are occasional by nature, so their silences mean nothing.
        if (!broadcast) this.gap(key, peer, event === "received", this.now());
        this.schedule();
    }

    drop(where: string): void {
        this.drops.set(where, (this.drops.get(where) ?? 0) + 1);
        this.schedule();
    }

    /** Totals since the page loaded. */
    report(): void {
        if (this.timer !== null) clearTimeout(this.timer);
        this.timer = null;
        for (const [key, p] of this.peers) {
            this.print(`[LAN] ${key}: sent ${p.sent}, send refused ${p.refused}, received ${p.received}, `
                + `longest gap sending ${p.out.longest} ms, receiving ${p.in.longest} ms`);
        }
        for (const [where, total] of this.drops) this.print(`[LAN] dropped ${total}: ${where}`);
    }

    private gap(key: string, peer: Peer, incoming: boolean, at: number): void {
        const direction = incoming ? peer.in : peer.out;
        const silent = Math.round(at - direction.last);
        const first = !direction.last;
        direction.last = at;
        if (first || silent < GAP_MS) { direction.streak++; return; }
        const streaming = direction.streak >= STREAM;
        direction.streak = 1;
        if (!streaming || silent > IDLE_MS) return;
        direction.longest = Math.max(direction.longest, silent);
        this.print(`[LAN] ${key}: ${incoming ? "nothing received" : "nothing sent"} for ${silent} ms`);
    }

    private schedule(): void {
        if (this.timer !== null) return;
        this.timer = setTimeout(() => this.report(), REPORT_MS);
        // Under Bun and Node a pending report must not hold the process open.
        (this.timer as unknown as { unref?: () => void }).unref?.();
    }
}

// @transient(diagnostic counters for the life of the page)
export const lanTraffic = new LanTraffic();
