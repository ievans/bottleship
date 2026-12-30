/**
 * CS_OWNDC: the window's private DC survives ReleaseDC/EndPaint with its clip intact, and
 * DefWindowProc leaves a window the guest already painted alone.
 */
import { afterEach, expect, test } from "bun:test";
import { GDIContext } from "../../src/worker/modules/gdi32/context";
import { System } from "../../src/worker/core/system";
import { windows } from "../../src/worker/modules/user32/shared-state";
import { invalidateWindow } from "../../src/worker/modules/user32/paint-region";
import { runDefaultWindowPaint } from "../../src/worker/modules/user32/window";

const HWND = 0x10077;
const system = System.getInstance() as unknown as { process: unknown };
const realProcess = system.process;

afterEach(() => {
    windows.delete(HWND);
    system.process = realProcess;
});

function dc(gdi: GDIContext) {
    gdi.contexts.set(1, {} as never);
    gdi.hdcStates.set(1, { hwnd: HWND, windowBlit: { absX: 0, absY: 0, width: 8, height: 8 } } as never);
}

test("releaseDC keeps a private DC and drops the paint clip", () => {
    const gdi = new GDIContext();
    dc(gdi);
    gdi.markOwnDC(1);
    const appClip = gdi.clipRegionFromRect(0, 0, 4, 4);
    gdi.setClipRegion(1, appClip);
    gdi.markPaintDC(1);
    gdi.setClipRegion(1, gdi.clipRegionFromRect(1, 1, 2, 2));
    expect(gdi.releaseDC(1)).toBe(true);
    expect(gdi.ownDCFor(HWND)).toBe(1);
    expect(gdi.getClip(1)).toBe(appClip);
    expect(gdi.hdcStates.get(1)!.paintDc).toBe(false);
    gdi.destroyOwnDC(HWND);
    expect(gdi.contexts.has(1)).toBe(false);
});

test("an ordinary window DC is destroyed on release", () => {
    const gdi = new GDIContext();
    dc(gdi);
    gdi.releaseDC(1);
    expect(gdi.contexts.has(1)).toBe(false);
});

test("forwarding WM_PAINT after the guest painted draws nothing", () => {
    system.process = { dispatcher: { callbackManager: {} } };
    windows.set(HWND, { handle: HWND, width: 8, height: 8, children: [], paintValidated: true } as never);
    expect(runDefaultWindowPaint({ esp: 0 }, new Uint8Array(16), HWND, "test", 16))
        .toEqual({ value: 0, stackCleanup: 16 });
    invalidateWindow(HWND, null, true);
    expect(windows.get(HWND)!.paintValidated).toBe(false);
});
