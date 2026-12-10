"use client";
/**
 * Phones can't show a wide table, so below 768px each row is drawn as a card
 * with every value labelled by its column heading (styles in globals.css).
 *
 * This only tags the cells: data-label = the heading, data-title = the first
 * column. Attributes React didn't set are left alone by React, and the observer
 * tags rows that arrive later (loading, paging, searching).
 * A table that must stay a table can opt out with data-nostack.
 */
import { useEffect } from "react";

function tag(root: Element) {
    root.querySelectorAll<HTMLTableElement>("table:not([data-nostack])").forEach((table) => {
        const head = table.tHead?.rows[table.tHead.rows.length - 1];
        if (!head) return;
        const names: string[] = [];
        for (const th of Array.from(head.cells)) {
            const text = (th.textContent ?? "").trim();
            for (let i = 0; i < th.colSpan; i++) names.push(text);
        }
        table.setAttribute("data-stack", "");
        for (const section of [...Array.from(table.tBodies), table.tFoot]) {
            for (const row of Array.from(section?.rows ?? [])) {
                let column = 0;
                for (const cell of Array.from(row.cells)) {
                    // A cell spanning columns is a message or a group heading: no label.
                    const name = cell.colSpan > 1 ? "" : names[column] ?? "";
                    const title = column === 0 && cell.colSpan === 1 && (cell.textContent ?? "").trim().length > 3;
                    if (title) cell.setAttribute("data-title", "");
                    else if (name && cell.getAttribute("data-label") !== name) cell.setAttribute("data-label", name);
                    column += cell.colSpan;
                }
            }
        }
    });
}

export default function FitTables() {
    useEffect(() => {
        const root = document.querySelector(".admin-root");
        if (!root) return;
        let frame = 0;
        const run = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => tag(root)); };
        run();
        const watch = new MutationObserver(run);
        watch.observe(root, { childList: true, subtree: true });
        return () => { watch.disconnect(); cancelAnimationFrame(frame); };
    }, []);
    return null;
}
