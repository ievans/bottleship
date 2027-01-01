/**
 * Two window contracts a multi-threaded toolkit (Java AWT) depends on: a window created
 * while handling a cross-thread SendMessage belongs to the receiving window's thread, and
 * showing a window asks its visible descendants to paint.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { System } from '../../src/worker/core/system';
import { Mem } from '../../src/worker/core/memory/mem-accessor';
import { windows, type WindowInfo } from '../../src/worker/modules/user32/shared-state';
import { createWindowExports } from '../../src/worker/modules/user32/window';
import { WindowManager } from '../../src/worker/runtime/windowing/window-manager';

const WM_PAINT = 0x000F;
const WS_CHILD = 0x40000000;
const WS_VISIBLE = 0x10000000;
const WS_POPUP = 0x80000000;
const SW_SHOWNA = 8;
const PARENT = 0x44440;
const CHILD = 0x44441;
const ESP = 0x2000;

let saved: { process: unknown; scheduler: unknown; memory: unknown; wm: Record<string, unknown> };

beforeEach(() => {
    const system = System.getInstance() as unknown as Record<string, unknown>;
    const wm = system.windowManager as Record<string, unknown>;
    saved = {
        process: system.process,
        scheduler: system.scheduler,
        memory: (Mem as unknown as Record<string, unknown>).memoryGetter,
        wm: {
            getWindow: wm.getWindow, postMessage: wm.postMessage,
            setWindowZOrder: wm.setWindowZOrder, getActiveHwnd: wm.getActiveHwnd,
        },
    };
});

afterEach(() => {
    const system = System.getInstance() as unknown as Record<string, unknown>;
    Object.assign(system.windowManager as Record<string, unknown>, saved.wm);
    system.process = saved.process;
    system.scheduler = saved.scheduler;
    Mem.bind(saved.memory as () => Uint8Array);
    windows.delete(PARENT);
    windows.delete(CHILD);
});

test('a window created during an inline cross-thread send belongs to the receiver', () => {
    const system = System.getInstance() as unknown as Record<string, unknown>;
    let current = 11;
    system.scheduler = { getCurrentThreadId: () => current };
    const wm = new WindowManager();
    const create = (): number => wm.createWindow('STATIC', '', WS_POPUP, 0, 0, 0, 1, 1, 0, 0, 0, 0);

    const target = create();
    current = 1;
    const leave = wm.enterInlineSend(target, 1);
    const during = create();
    leave!();
    const after = create();

    expect(wm.getWindowOwnerThread(during)).toBe(11);
    expect(wm.getWindowOwnerThread(after)).toBe(1);
    current = 11;
    expect(wm.enterInlineSend(target, 11)).toBeUndefined();
});

test('ShowWindow asks an already-visible child of the shown window to paint', () => {
    const mem = new Uint8Array(0x10000);
    Mem.bind(() => mem);
    const posted: Array<{ hwnd: number; msg: number }> = [];
    const completions: Array<((ret: number) => unknown) | undefined> = [];
    const system = System.getInstance() as unknown as Record<string, unknown>;
    const wm = system.windowManager as Record<string, unknown>;
    wm.getWindow = () => null;
    wm.postMessage = (hwnd: number, msg: number) => { posted.push({ hwnd, msg }); };
    wm.setWindowZOrder = () => {};
    wm.getActiveHwnd = () => PARENT;
    system.process = {
        v86: { mem8: mem },
        dispatcher: {
            callbackManager: {
                saveSuspendedThunkContext: () => 1,
                getStubPoolRange: () => ({ base: 0xf0000000, end: 0xf0001000 }),
                invokeCallback: (_p: number, _a: number[], _f: number, complete?: (r: number) => unknown) => {
                    completions.push(complete);
                    return { callbackId: 1 };
                },
            },
        },
        memory: { alloc: () => 0x800, free: () => {} },
        getModule: () => undefined,
    };
    const base = { x: 0, y: 0, width: 100, height: 100, wndProc: 0x00401000, userData: 0 };
    windows.set(PARENT, {
        ...base, handle: PARENT, title: 'p', style: WS_POPUP, visible: false, children: [CHILD],
    } as WindowInfo);
    windows.set(CHILD, {
        ...base, handle: CHILD, title: 'c', style: WS_CHILD | WS_VISIBLE, visible: true,
        parent: PARENT, children: [],
    } as WindowInfo);

    createWindowExports()['ShowWindow']({ esp: ESP } as never, mem, [PARENT, SW_SHOWNA] as never);
    // Return from each sent message the way a guest WndProc would.
    for (let i = 0; i < completions.length; i++) completions[i]?.(0);

    expect(posted).toContainEqual({ hwnd: CHILD, msg: WM_PAINT });
});
