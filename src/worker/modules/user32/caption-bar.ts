/**
 * Title bars for owned, captioned top-level windows. A window's stored rect is its client
 * rect, so the bar is drawn above it, on a plane composited over the GDI overlay like the
 * menu bar. Dialogs (#32770) draw their own frame elsewhere and are not covered here.
 */
import { System } from '../../core/system';
import { COLOR_ACTIVECAPTION } from './classic-theme';
import { getWindowVisualBounds, isGameContentOnScreen } from './dialog-overlay';
import { isEffectivelyVisible, windows, type WindowInfo } from './shared-state';

export const CAPTION_BAR_HEIGHT = 19;
const CLOSE_W = 16;
const CLOSE_H = 14;
const WM_CLOSE = 0x0010;
const WM_LBUTTONDOWN = 0x0201;
const WM_LBUTTONUP = 0x0202;
const WS_CHILD = 0x40000000;
const WS_CAPTION = 0x00c00000;
const WS_SYSMENU = 0x00080000;

interface Box {
    x: number;
    y: number;
    w: number;
    h: number;
}
interface Caption {
    hwnd: number;
    bar: Box;
    close: Box | null;
    title: string;
}

// @transient(the caption surface is redrawn from the live window tree)
let plane: OffscreenCanvas | null = null;
// @transient(cache key for the displayed caption pixels)
let lastKey = '';
// @transient(the current set of drawn caption hit targets, front-most first)
let captions: Caption[] = [];
// @transient(a close-box press is dismissed across restore)
let pressed = 0;

function contains(box: Box, x: number, y: number): boolean {
    return x >= box.x && x < box.x + box.w && y >= box.y && y < box.y + box.h;
}

export function hasOwnedCaption(win: WindowInfo): boolean {
    return !!win.parent
        && (win.style & WS_CHILD) === 0
        && (win.style & WS_CAPTION) === WS_CAPTION
        && win.nativeClassName !== '#32770';
}

function captionOf(win: WindowInfo, bounds: Box): Caption {
    const bar = { x: bounds.x, y: bounds.y - CAPTION_BAR_HEIGHT, w: bounds.w, h: CAPTION_BAR_HEIGHT };
    const close = (win.style & WS_SYSMENU) !== 0
        ? { x: bar.x + bar.w - CLOSE_W - 2, y: bar.y + 2, w: CLOSE_W, h: CLOSE_H }
        : null;
    return { hwnd: win.handle, bar, close, title: win.title ?? '' };
}

export function getCaptionLayer(width: number, height: number): { canvas: OffscreenCanvas | null; changed: boolean } {
    const system = System.getInstance();
    const zOrder = system.windowManager.getZOrder();
    // Bottom→top, with every visible window above the lowest captioned one: each occludes.
    const stack: Array<{ win: WindowInfo; bounds: Box }> = [];
    let any = false;
    if (!isGameContentOnScreen()) {
        for (let i = zOrder.length - 1; i >= 0; i--) {
            const win = windows.get(zOrder[i]);
            if (!win || !isEffectivelyVisible(win) || win.pendingDestroy) continue;
            const captioned = hasOwnedCaption(win);
            if (!captioned && !any) continue;
            const bounds = getWindowVisualBounds(win.handle);
            if (!bounds) continue;
            any ||= captioned;
            stack.push({ win, bounds });
        }
    }
    if (!any) {
        const changed = captions.length > 0;
        captions = [];
        pressed = 0;
        lastKey = '';
        return { canvas: null, changed };
    }

    if (!plane || plane.width !== width || plane.height !== height) {
        plane = new OffscreenCanvas(width, height);
        lastKey = '';
    }
    const active = system.windowManager.getActiveHwnd();
    const key = stack.map(({ win, bounds }) =>
        `${win.handle}:${bounds.x}:${bounds.y}:${bounds.w}:${bounds.h}:${win.handle === active}:${win.title}`).join('|');
    if (key === lastKey) return { canvas: plane, changed: false };
    lastKey = key;

    const ctx = plane.getContext('2d')!;
    ctx.clearRect(0, 0, width, height);
    ctx.font = 'bold 12px Tahoma, sans-serif';
    ctx.textBaseline = 'middle';
    const next: Caption[] = [];
    for (const { win, bounds } of stack) {
        ctx.clearRect(bounds.x, bounds.y, bounds.w, bounds.h);
        if (!hasOwnedCaption(win)) continue;
        const caption = captionOf(win, bounds);
        const { bar, close } = caption;
        next.unshift(caption);
        ctx.fillStyle = win.handle === active ? COLOR_ACTIVECAPTION : '#808080';
        ctx.fillRect(bar.x, bar.y, bar.w, bar.h);
        ctx.fillStyle = '#ffffff';
        ctx.fillText(caption.title, bar.x + 4, bar.y + bar.h / 2, Math.max(1, bar.w - CLOSE_W - 10));
        if (!close) continue;
        ctx.fillStyle = '#d4d0c8';
        ctx.fillRect(close.x, close.y, close.w, close.h);
        ctx.strokeStyle = '#000000';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(close.x + 4, close.y + 3);
        ctx.lineTo(close.x + close.w - 4, close.y + close.h - 3);
        ctx.moveTo(close.x + close.w - 4, close.y + 3);
        ctx.lineTo(close.x + 4, close.y + close.h - 3);
        ctx.stroke();
    }
    captions = next;
    return { canvas: plane, changed: true };
}

/** The front-most drawn title bar under a screen point, unless a higher window covers it. */
function captionAt(x: number, y: number): Caption | undefined {
    const zOrder = System.getInstance().windowManager.getZOrder();
    for (const caption of captions) {
        if (!contains(caption.bar, x, y)) continue;
        for (const hwnd of zOrder) {
            if (hwnd === caption.hwnd) return caption;
            const higher = windows.get(hwnd);
            if (!higher || !isEffectivelyVisible(higher)) continue;
            const bounds = getWindowVisualBounds(hwnd);
            if (bounds && contains(bounds, x, y)) break;
        }
    }
    return undefined;
}

export function getCaptionMouseWindow(x: number, y: number): number {
    return isGameContentOnScreen() ? 0 : captionAt(x, y)?.hwnd ?? 0;
}

/** Consumes clicks on a drawn title bar; releasing on the close box asks the window to close. */
export function handleCaptionMessage(message: number, x: number, y: number): boolean {
    if (message !== WM_LBUTTONDOWN && message !== WM_LBUTTONUP) return false;
    const hit = isGameContentOnScreen() ? undefined : captionAt(x, y);
    const onClose = !!hit?.close && contains(hit.close, x, y);
    if (message === WM_LBUTTONDOWN) {
        pressed = onClose ? hit!.hwnd : 0;
        return !!hit;
    }
    const close = onClose && pressed === hit!.hwnd;
    pressed = 0;
    if (close) System.getInstance().windowManager.postMessage(hit!.hwnd, WM_CLOSE, 0, 0);
    return !!hit;
}
