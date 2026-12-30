/**
 * A click on a ListBox row notifies the parent even when the row is already
 * selected (Wine listbox.c LISTBOX_HandleLButtonUp).
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import "../../src/worker/modules/user32/dialog-control-messages";
import {
    handleSystemControlClassMouse,
    resetControlInteractionState,
    setControlNotifyObserver,
} from "../../src/worker/modules/user32/control-interaction";
import {
    getOrCreateListState,
    listControlStates,
    type WindowInfo,
} from "../../src/worker/modules/user32/shared-state";

const WM_MOUSEMOVE = 0x0200;
const WM_LBUTTONDOWN = 0x0201;
const WM_LBUTTONUP = 0x0202;
const MK_LBUTTON = 0x0001;
const LBN_SELCHANGE = 1;

const listbox: WindowInfo = {
    handle: 0x10021,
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
    controlId: 7,
    parent: 0x10020,
};

let notified: number[] = [];

beforeEach(() => {
    resetControlInteractionState();
    listControlStates.clear();
    getOrCreateListState(listbox.handle).items.push({ text: "a", data: 0 }, { text: "b", data: 0 });
    notified = [];
    setControlNotifyObserver(n => notified.push(n.wParam >>> 16));
});

afterEach(() => {
    setControlNotifyObserver(null);
    resetControlInteractionState();
});

describe("ListBox click notification", () => {
    const click = (): void => {
        handleSystemControlClassMouse(listbox, WM_LBUTTONDOWN, MK_LBUTTON, (5 << 16) | 5);
        handleSystemControlClassMouse(listbox, WM_LBUTTONUP, 0, (5 << 16) | 5);
    };

    test("a row selected by the app still reports LBN_SELCHANGE when clicked", () => {
        getOrCreateListState(listbox.handle).selectedIndex = 0;
        click();
        expect(notified).toEqual([LBN_SELCHANGE]);
    });

    test("dragging within the selected row adds no notification", () => {
        handleSystemControlClassMouse(listbox, WM_LBUTTONDOWN, MK_LBUTTON, (5 << 16) | 5);
        handleSystemControlClassMouse(listbox, WM_MOUSEMOVE, MK_LBUTTON, (6 << 16) | 6);
        expect(notified).toEqual([LBN_SELCHANGE]);
    });
});
