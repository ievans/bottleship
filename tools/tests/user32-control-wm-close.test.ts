/**
 * No built-in class handles WM_CLOSE, so it reaches DefWindowProc and destroys the window.
 * MCIWndDestroy is exactly that message.
 */
import { afterEach, expect, spyOn, test } from "bun:test";
import "../../src/worker/modules/user32/index";
import * as windowModule from "../../src/worker/modules/user32/window";
import { createMessageExports } from "../../src/worker/modules/user32/message";
import { windows, type WindowInfo } from "../../src/worker/modules/user32/shared-state";
import type { X86Context } from "../../src/worker/core/thunking/thunk-dispatcher";

const HWND = 0x17430;
const WM_CLOSE = 0x0010;
const destroy = spyOn(windowModule, "destroyWindowFromThunk").mockImplementation(() => 1);

afterEach(() => {
    windows.delete(HWND);
    destroy.mockClear();
});

test("WM_CLOSE sent to a built-in control destroys it", () => {
    windows.set(HWND, {
        handle: HWND, title: "", style: 0x50000000, x: 0, y: 0, width: 10, height: 10,
        children: [], visible: true, wndProc: 0, isSystemControl: true, systemControlClass: "MCIWndClass",
    } as WindowInfo);
    const result = createMessageExports().SendMessageA!({} as X86Context, new Uint8Array(64), [HWND, WM_CLOSE, 0, 0]);
    expect(result).toBe(0);
    expect(destroy.mock.calls.map(c => [c[2], c[3]])).toEqual([[HWND, 16]]);
});
