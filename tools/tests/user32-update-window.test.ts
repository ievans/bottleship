import {expect, spyOn, test} from 'bun:test';
import {clearWindowUpdate, hasPendingUpdate} from '../../src/worker/modules/user32/paint-region';
import {windows, type WindowInfo} from '../../src/worker/modules/user32/shared-state';
import {createWindowExports} from '../../src/worker/modules/user32/window';
import {System} from '../../src/worker/core/system';
import type {X86Context} from '../../src/worker/core/thunking/thunk-dispatcher';

const WM_PAINT = 0x0f;
const hwnd = 0x17360;
const addWindow = () => windows.set(hwnd, {
    handle: hwnd, wndProc: 0x450000, visible: true, x: 0, y: 0, width: 100, height: 100, style: 0, children: [],
} as WindowInfo);
const cleanup = () => {
    windows.delete(hwnd);
    clearWindowUpdate(hwnd);
    System.getInstance().windowManager.clearPaintMessage(hwnd);
};

test('validating the update region retracts the queued WM_PAINT', () => {
    addWindow();
    const api = createWindowExports();
    const queue = System.getInstance().windowManager;
    try {
        api.InvalidateRect!({} as X86Context, new Uint8Array(64), [hwnd, 0, 1]);
        expect(queue.hasMessages(WM_PAINT, WM_PAINT)).toBe(true);
        // BeginPaint and DefWindowProc validate through here.
        clearWindowUpdate(hwnd);
        expect(queue.hasMessages(WM_PAINT, WM_PAINT)).toBe(false);
    } finally {
        cleanup();
    }
});

test('UpdateWindow sends WM_PAINT to the window procedure instead of queueing it', () => {
    addWindow();
    const api = createWindowExports();
    const system = System.getInstance();
    const sent: number[][] = [];
    const originalProcess = system.process;
    system.process = {dispatcher: {callbackManager: {
        saveSuspendedThunkContext: () => 1,
        invokeCallback: (proc: number, args: number[]) => { sent.push([proc, ...args]); return {callbackId: 7}; },
    }}} as never;
    const getWindow = spyOn(system.windowManager, 'getWindow')
        .mockReturnValue({creatorThreadId: system.scheduler.getCurrentThreadId()} as never);
    try {
        api.InvalidateRect!({} as X86Context, new Uint8Array(64), [hwnd, 0, 1]);
        expect(hasPendingUpdate(hwnd)).toBe(true);
        const result = api.UpdateWindow!({esp: 0} as X86Context, new Uint8Array(64), [hwnd]);
        expect(result).toMatchObject({suspendedForCallback: true, stackCleanup: 4});
        expect(sent).toEqual([[0x450000, hwnd, WM_PAINT, 0, 0]]);
        expect(system.windowManager.hasMessages(WM_PAINT, WM_PAINT)).toBe(false);
    } finally {
        getWindow.mockRestore();
        system.process = originalProcess;
        cleanup();
    }
});
