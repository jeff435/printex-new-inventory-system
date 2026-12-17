"use client";
/**
 * Long press on a touch screen (phone or tablet). A finger held for about half
 * a second fires `onLong`; a mouse never does, so on a laptop a click stays a
 * click. After a long press the finger lifting would also "click" the thing
 * under it, so call `consumed()` at the start of the click handler: it returns
 * true once for a click that belongs to a long press, and the click should be
 * ignored.
 */
import { useRef } from "react";

export function useLongPress(ms = 500) {
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const fired = useRef(false);
    const touching = useRef(false);
    const origin = useRef<{ x: number; y: number } | null>(null);

    const clear = () => {
        if (timer.current) clearTimeout(timer.current);
        timer.current = null;
    };

    const bind = (onLong: () => void) => ({
        onPointerDown: (e: React.PointerEvent) => {
            touching.current = e.pointerType === "touch";
            if (!touching.current) return;
            // Holding a finger in a box to type or select text is not a long press.
            if ((e.target as HTMLElement).closest?.("input,select,textarea")) return;
            fired.current = false;
            origin.current = { x: e.clientX, y: e.clientY };
            clear();
            timer.current = setTimeout(() => {
                timer.current = null;
                fired.current = true;
                if (typeof navigator !== "undefined" && "vibrate" in navigator) navigator.vibrate(30);
                onLong();
            }, ms);
        },
        // Scrolling the list is not a press.
        onPointerMove: (e: React.PointerEvent) => {
            const o = origin.current;
            if (o && timer.current && Math.hypot(e.clientX - o.x, e.clientY - o.y) > 10) clear();
        },
        onPointerUp: clear,
        onPointerCancel: clear,
        onPointerLeave: clear,
        // Phones show a copy/share menu on a long press; keep it away.
        onContextMenu: (e: React.MouseEvent) => { if (touching.current) e.preventDefault(); },
    });

    const consumed = () => {
        const was = fired.current;
        fired.current = false;
        return was;
    };

    return { bind, consumed };
}
