import { beforeEach, describe, expect, test } from 'bun:test';
import { getSiblingClipRects, windows, type WindowInfo } from '../../src/worker/modules/user32/shared-state';

const WS_CHILD = 0x40000000;
const WS_CLIPSIBLINGS = 0x04000000;
const PARENT = 0x10001;
const FRONT = 0x10002;
const BACK = 0x10003;
const LABEL = 0x10004;

function win(handle: number, over: Partial<WindowInfo> = {}): WindowInfo {
    return {
        handle, title: '', style: WS_CHILD | WS_CLIPSIBLINGS, x: 0, y: 0, width: 40, height: 20,
        children: [], visible: true, wndProc: 0x401000, ...over,
    };
}

describe('getSiblingClipRects', () => {
    beforeEach(() => {
        windows.clear();
        windows.set(PARENT, win(PARENT, { style: 0, children: [FRONT, BACK] }));
        windows.set(FRONT, win(FRONT, { parent: PARENT }));
        windows.set(BACK, win(BACK, { parent: PARENT, x: 2, y: 2 }));
    });

    test('a lower sibling is clipped by the ones in front, never the reverse', () => {
        expect(getSiblingClipRects(windows.get(BACK)!)).toEqual([{ x: 0, y: 0, w: 40, h: 20 }]);
        expect(getSiblingClipRects(windows.get(FRONT)!)).toEqual([]);
    });

    test('a descendant inherits the clip of its ancestor', () => {
        windows.get(BACK)!.children.push(LABEL);
        windows.set(LABEL, win(LABEL, { parent: BACK }));

        expect(getSiblingClipRects(windows.get(LABEL)!)).toEqual([{ x: 0, y: 0, w: 40, h: 20 }]);
    });

    test('no clip without WS_CLIPSIBLINGS', () => {
        windows.get(BACK)!.style = WS_CHILD;

        expect(getSiblingClipRects(windows.get(BACK)!)).toEqual([]);
    });
});
