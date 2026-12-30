/**
 * Listbox caret state, pinned to the LB_* documentation, Wine listbox.c and the UE1
 * WListBox call pattern used by Harry Potter COS.
 */
import { beforeEach, describe, expect, test } from "bun:test";
import { handleSystemControlMessage } from "../../src/worker/modules/user32/dialog-control-messages";
import {
    getOrCreateListState,
    listControlStates,
    type WindowInfo,
} from "../../src/worker/modules/user32/shared-state";

const LB_SETCURSEL = 0x0186;
const LB_SETCARETINDEX = 0x019e;
const LB_GETCARETINDEX = 0x019f;
const LB_ERR = 0xffffffff;

const mem = new Uint8Array(64);
const listbox: WindowInfo = {
    handle: 0x10017,
    title: "",
    style: 0,
    x: 0,
    y: 0,
    width: 160,
    height: 100,
    children: [],
    visible: true,
    wndProc: 0,
    isSystemControl: true,
    systemControlClass: "ListBox",
};

const send = (msg: number, wParam = 0, lParam = 0): number =>
    handleSystemControlMessage(listbox, msg, wParam, lParam, mem);

beforeEach(() => {
    listControlStates.clear();
    const state = getOrCreateListState(listbox.handle);
    state.items.push(
        { text: "640x480", data: 0 },
        { text: "800x600", data: 0 },
        { text: "1024x768", data: 0 },
    );
});

describe("ListBox LB_*CARETINDEX", () => {
    test("LB_SETCURSEL moves the caret read by UE1 WListBox::GetCurrent", () => {
        expect(send(LB_SETCURSEL, 1)).toBe(1);
        expect(send(LB_GETCARETINDEX)).toBe(1);
    });

    test("mouse-class state is exposed through LB_GETCARETINDEX", () => {
        const state = getOrCreateListState(listbox.handle);
        state.selectedIndex = 2;
        state.caretIndex = 2;
        expect(send(LB_GETCARETINDEX)).toBe(2);
    });

    test("single-select LB_SETCARETINDEX follows Wine's rejection rules", () => {
        expect(send(LB_SETCARETINDEX, 2)).toBe(0);
        expect(send(LB_GETCARETINDEX)).toBe(2);

        expect(send(LB_SETCURSEL, 1)).toBe(1);
        expect(send(LB_SETCARETINDEX, 2)).toBe(LB_ERR);
        expect(send(LB_GETCARETINDEX)).toBe(1);
    });
});

describe("multiple-selection ListBox", () => {
    const LB_SETSEL = 0x0185;
    const LB_GETSEL = 0x0187;
    const LB_GETSELCOUNT = 0x0190;
    const LB_GETSELITEMS = 0x0191;
    const LB_SELITEMRANGE = 0x019b;
    const multi: WindowInfo = { ...listbox, style: 0x0008 /* LBS_MULTIPLESEL */ };
    const call = (msg: number, wParam = 0, lParam = 0, buffer = mem): number =>
        handleSystemControlMessage(multi, msg, wParam, lParam, buffer);

    test("selects items independently and reports them in order", () => {
        call(LB_SETSEL, 1, 2);
        call(LB_SETSEL, 1, 0);
        expect(call(LB_GETSEL, 0)).toBe(1);
        expect(call(LB_GETSEL, 1)).toBe(0);
        expect(call(LB_GETSELCOUNT)).toBe(2);
        const buffer = new Uint8Array(64);
        expect(call(LB_GETSELITEMS, 8, 16, buffer)).toBe(2);
        expect([...new Int32Array(buffer.buffer, 16, 2)]).toEqual([0, 2]);
    });

    test("-1 applies to every item and a range selects inclusively", () => {
        call(LB_SETSEL, 1, -1 >>> 0);
        expect(call(LB_GETSELCOUNT)).toBe(3);
        call(LB_SETSEL, 0, -1 >>> 0);
        call(LB_SELITEMRANGE, 1, 1 | (2 << 16));
        expect(call(LB_GETSELCOUNT)).toBe(2);
    });

    test("refuses the single-selection setter", () => {
        expect(call(LB_SETCURSEL, 1)).toBe(LB_ERR);
    });

    test("a single-selection list refuses the multiple-selection count", () => {
        expect(send(LB_GETSELCOUNT)).toBe(LB_ERR);
    });
});
