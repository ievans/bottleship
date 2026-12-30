import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { System } from '../../src/worker/core/system';
import { getCaptionLayer, getCaptionMouseWindow, handleCaptionMessage, hasOwnedCaption, CAPTION_BAR_HEIGHT } from '../../src/worker/modules/user32/caption-bar';
import { collectWindowsAbove } from '../../src/worker/modules/user32/dialog-paint';
import { windows, type WindowInfo } from '../../src/worker/modules/user32/shared-state';

const WS_POPUP = 0x80000000;
const WS_VISIBLE = 0x10000000;
const BOOK_STYLE = WS_POPUP | WS_VISIBLE | 0x00c80000; // WS_CAPTION | WS_SYSMENU
const WM_LBUTTONDOWN = 0x0201;
const WM_LBUTTONUP = 0x0202;
const WM_CLOSE = 0x0010;

const context = new Proxy({}, { get: () => () => {}, set: () => true });
const previousCanvas = globalThis.OffscreenCanvas;
beforeAll(() => {
    globalThis.OffscreenCanvas = class {
        constructor(public width: number, public height: number) {}
        getContext() { return context; }
    } as unknown as typeof OffscreenCanvas;
});
afterAll(() => { globalThis.OffscreenCanvas = previousCanvas; });

const created: number[] = [];
function open(style: number, x: number, y: number, w: number, h: number, parent = 0): number {
    const wm = System.getInstance().windowManager;
    const hwnd = wm.createWindow('Book', 'Book', style, 0, x, y, w, h, parent, 0, 0, 0);
    windows.set(hwnd, {
        handle: hwnd, nativeClassName: 'Book', title: 'Book', style, x, y, width: w, height: h,
        parent: parent || undefined, visible: true, children: [], guestCustomPaint: true,
    } as unknown as WindowInfo);
    wm.bringWindowToTop(hwnd);
    created.push(hwnd);
    return hwnd;
}
afterEach(() => {
    for (const hwnd of created.splice(0)) {
        windows.delete(hwnd);
        System.getInstance().windowManager.destroyWindow(hwnd);
    }
    getCaptionLayer(640, 480);
});

describe('owned captioned popups', () => {
    test('get a title bar whose close box sends WM_CLOSE', () => {
        const main = open(WS_VISIBLE | 0x00c00000, 0, 40, 640, 440);
        const book = open(BOOK_STYLE, 85, 87, 471, 329, main);
        expect(hasOwnedCaption(windows.get(main)!)).toBe(false);
        expect(hasOwnedCaption(windows.get(book)!)).toBe(true);
        expect(getCaptionLayer(640, 480).canvas).not.toBeNull();

        const x = 85 + 471 - 10;
        const y = 87 - CAPTION_BAR_HEIGHT + 8;
        expect(getCaptionMouseWindow(x, y)).toBe(book);
        const wm = System.getInstance().windowManager;
        const posted: Array<[number, number]> = [];
        const post = wm.postMessage;
        wm.postMessage = ((hwnd: number, msg: number) => { posted.push([hwnd, msg]); return true; }) as typeof wm.postMessage;
        try {
            expect(handleCaptionMessage(WM_LBUTTONDOWN, x, y)).toBe(true);
            expect(handleCaptionMessage(WM_LBUTTONUP, x, y)).toBe(true);
            // A press on the bar that is released on the close box closes nothing.
            expect(handleCaptionMessage(WM_LBUTTONDOWN, 100, y)).toBe(true);
            expect(handleCaptionMessage(WM_LBUTTONUP, x, y)).toBe(true);
        } finally {
            wm.postMessage = post;
        }
        expect(posted).toEqual([[book, WM_CLOSE]]);
        expect(handleCaptionMessage(WM_LBUTTONDOWN, 100, 200)).toBe(false);
    });

    test('a window repainting under a sibling popup re-stamps the one above', () => {
        const main = open(WS_VISIBLE | 0x00c00000, 0, 40, 640, 440);
        const diary = open(BOOK_STYLE, 86, 77, 469, 348, main);
        const guide = open(BOOK_STYLE, 85, 87, 471, 329, main);
        expect(collectWindowsAbove(diary)).toEqual([guide]);
        expect(collectWindowsAbove(guide)).toEqual([]);
    });
});
