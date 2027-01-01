import { afterEach, beforeEach, expect, test } from 'bun:test';
import { System } from '../../src/worker/core/system';
import { Mem } from '../../src/worker/core/memory/mem-accessor';
import { windows } from '../../src/worker/modules/user32/shared-state';
import { clientSizeFromCreateWindow, createWindowExports } from '../../src/worker/modules/user32/window';
import { createClassExports } from '../../src/worker/modules/user32/class';
import { getMenuItems, MENU_BAR_HEIGHT } from '../../src/worker/modules/user32/menu';

const WS_OVERLAPPED_MINIMIZABLE = 0x00CA0000;
const WS_CHILD = 0x40000000;
const WNDPROC = 0x00401000;
const WNDCLASS = 0x11000;
const CLASS_NAME = 0x11100;
const SCRATCH = 0x3000;
const ESP = 0x2000;
const MODULE = 0x14000;
const MENU_ID = 101;

/** A PE image holding one RT_MENU resource: a "Game" popup with one "New" item. */
function writeMenuModule(): void {
    const dv = new DataView(mem.buffer);
    const PE = MODULE + 0x40, RSRC = MODULE + 0x200;
    dv.setUint16(MODULE, 0x5A4D, true);
    dv.setUint32(MODULE + 0x3C, 0x40, true);
    dv.setUint32(PE, 0x4550, true);
    dv.setUint16(PE + 24, 0x10B, true);
    dv.setUint32(PE + 24 + 112, RSRC - MODULE, true);
    dv.setUint32(PE + 24 + 116, 0x100, true);
    // type -> name -> language, one id entry each
    for (const [level, id] of [4, MENU_ID, 0x409].entries()) {
        const dir = RSRC + level * 24;
        dv.setUint16(dir + 14, 1, true);
        dv.setUint32(dir + 16, id, true);
        dv.setUint32(dir + 20, level < 2 ? 0x80000000 + (level + 1) * 24 : 72, true);
    }
    const template = [0, 0, 0x90, ...[...'Game'].map(c => c.charCodeAt(0)), 0,
        0x80, 1, ...[...'New'].map(c => c.charCodeAt(0)), 0];
    template.forEach((word, i) => dv.setUint16(RSRC + 0x80 + i * 2, word, true));
    dv.setUint32(RSRC + 72, RSRC + 0x80 - MODULE, true);
    dv.setUint32(RSRC + 76, template.length * 2, true);
}

interface Invoked { args: number[]; complete?: (ret: number) => unknown }
let invoked: Invoked[] = [];
let mem: Uint8Array;
let saved: Record<string, unknown> = {};
let savedProcess: unknown;
let savedMemGetter: unknown;
const created: number[] = [];

beforeEach(() => {
    invoked = [];
    mem = new Uint8Array(0x20000);
    savedMemGetter = (Mem as unknown as Record<string, unknown>).memoryGetter;
    Mem.bind(() => mem);
    const system = System.getInstance();
    const wm = system.windowManager as unknown as Record<string, unknown>;
    saved = { postMessage: wm.postMessage, setWindowZOrder: wm.setWindowZOrder };
    wm.postMessage = () => {};
    wm.setWindowZOrder = () => {};
    savedProcess = system.process;
    system.process = {
        v86: { mem8: mem },
        dispatcher: {
            callbackManager: {
                saveSuspendedThunkContext: () => 1,
                getStubPoolRange: () => ({ base: 0xf0000000, end: 0xf0001000 }),
                invokeCallback: (_p: number, args: number[], _f: number, complete?: (r: number) => unknown) => {
                    invoked.push({ args, complete });
                    return { callbackId: invoked.length };
                },
            },
        },
        memory: { alloc: () => SCRATCH, free: () => {} },
        getModule: () => undefined,
        getCurrentMemory: () => mem,
    } as never;
    mem.set(new TextEncoder().encode('ClassMenuTest\0'), CLASS_NAME);
    const dv = new DataView(mem.buffer);
    dv.setUint32(WNDCLASS + 4, WNDPROC, true);
    dv.setUint32(WNDCLASS + 16, MODULE, true);
    dv.setUint32(WNDCLASS + 32, MENU_ID, true);
    writeMenuModule();
    dv.setUint32(WNDCLASS + 36, CLASS_NAME, true);
    createClassExports()['RegisterClassA']!({ esp: ESP } as never, mem, [WNDCLASS] as never);
});

afterEach(() => {
    const system = System.getInstance();
    Object.assign(system.windowManager as unknown as Record<string, unknown>, saved);
    system.process = savedProcess as never;
    Mem.bind(savedMemGetter as () => Uint8Array);
    for (const h of created.splice(0)) windows.delete(h);
});

function create(style: number, hMenu = 0): number {
    const r = createWindowExports()['CreateWindowExA']!({ esp: ESP } as never, mem,
        [0, CLASS_NAME, 0, style >>> 0, 10, 20, 400, 300, 0, hMenu, MODULE, 0] as never) as { value: number } | number;
    const hwnd = typeof r === 'number' ? r : r.value;
    created.push(hwnd);
    return hwnd;
}

test('a top-level window created without a menu gets its class menu', () => {
    const win = windows.get(create(WS_OVERLAPPED_MINIMIZABLE))!;
    expect(getMenuItems(win.hMenu!).map(item => item.text)).toEqual(['Game']);
    // The menu bar comes out of the client area.
    expect(win.height).toBe(clientSizeFromCreateWindow(WS_OVERLAPPED_MINIMIZABLE, 0, 0, 400, 300).height - MENU_BAR_HEIGHT);
});

test('a child window does not load the class menu: its hMenu is the control id', () => {
    const win = windows.get(create(WS_CHILD, 7))!;
    expect(win.hMenu).toBeUndefined();
    expect(win.controlId).toBe(7);
    expect(win.height).toBe(300);
});
