/**
 * A group box must not put the dialog background back over the controls it frames, and
 * enabling an owner-draw button must ask the guest to draw it again.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { handleSystemControlMessage } from "../../src/worker/modules/user32/dialog-control-messages";
import { restoreClientUnderStampedControls } from "../../src/worker/modules/user32/controls";
import { windows, type WindowInfo } from "../../src/worker/modules/user32/shared-state";
import { System } from "../../src/worker/core/system";

const BS_GROUPBOX = 0x07;
const BS_OWNERDRAW = 0x0b;
const WM_ENABLE = 0x000a;
const WM_PAINT = 0x000f;

const made: number[] = [];

const make = (handle: number, extra: Partial<WindowInfo>): WindowInfo => {
    const win: WindowInfo = {
        handle, title: "", style: 0, x: 0, y: 0, width: 10, height: 10,
        children: [], visible: true, wndProc: 0, ...extra,
    };
    windows.set(handle, win);
    made.push(handle);
    return win;
};

let posted: [number, number][] = [];
let saved: { wm: unknown; scheduler: unknown };

beforeEach(() => {
    const system = System.getInstance() as any;
    saved = { wm: system.windowManager, scheduler: system.scheduler };
    posted = [];
    system.windowManager = {
        getWindow: () => undefined,
        postMessage: (hwnd: number, msg: number) => { posted.push([hwnd, msg]); },
    };
    system.scheduler = { wakeMessageWaiters: () => {} };
});

afterEach(() => {
    for (const handle of made.splice(0)) windows.delete(handle);
    const system = System.getInstance() as any;
    system.windowManager = saved.wm;
    system.scheduler = saved.scheduler;
});

describe("group box background restore", () => {
    test("leaves a framed control's rect alone", () => {
        const radio = { x: 20, y: 30, width: 50, height: 16 };
        const parent = make(0x20100, { width: 200, height: 200, children: [0x20101, 0x20102] });
        make(0x20101, {
            parent: parent.handle, isSystemControl: true, systemControlClass: "Button",
            style: BS_GROUPBOX, x: 10, y: 10, width: 100, height: 100,
        });
        // Guest-drawn: the restore pass never repaints it, so it must not wipe it either.
        make(0x20102, { parent: parent.handle, ...radio });

        const restored: { x: number; y: number; w: number; h: number }[] = [];
        restoreClientUnderStampedControls(parent, {
            restoreWindowClientRect: (_h: number, x: number, y: number, w: number, h: number) => {
                restored.push({ x, y, w, h });
                return true;
            },
        } as any);

        expect(restored.length).toBeGreaterThan(0);
        for (const r of restored) {
            const overlaps = r.x < radio.x + radio.width && radio.x < r.x + r.w
                && r.y < radio.y + radio.height && radio.y < r.y + r.h;
            expect(overlaps).toBe(false);
        }
    });
});

describe("WM_ENABLE on an owner-draw button", () => {
    test("posts WM_PAINT so the guest redraws the face", () => {
        const button = make(0x20201, {
            isSystemControl: true, systemControlClass: "Button", style: BS_OWNERDRAW,
        });
        handleSystemControlMessage(button, WM_ENABLE, 1, 0, new Uint8Array(16));
        expect(posted).toContainEqual([button.handle, WM_PAINT]);
    });
});
