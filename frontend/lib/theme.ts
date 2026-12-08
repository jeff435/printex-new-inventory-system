"use client";
import { useEffect, useState, useCallback } from "react";

export type ThemeChoice = "light" | "dark" | "system";

const KEY = "printex-theme";

export function readTheme(): ThemeChoice {
    if (typeof window === "undefined") return "light";
    const v = window.localStorage.getItem(KEY);
    return v === "dark" || v === "system" ? v : "light";
}

export function resolveTheme(choice: ThemeChoice): "light" | "dark" {
    if (choice === "system") {
        return typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    }
    return choice;
}

/** Puts (or removes) the `dark` class on <html>. The CSS in globals.css keys
 *  off that class, scoped to the admin area. */
export function applyTheme(choice: ThemeChoice) {
    if (typeof document === "undefined") return;
    document.documentElement.classList.toggle("dark", resolveTheme(choice) === "dark");
}

/** Runs before first paint (inlined in the root layout) so a dark choice
 *  never flashes white while the app loads. */
export const THEME_BOOT_SCRIPT = `(function(){try{var c=localStorage.getItem("${KEY}");var d=c==="dark"||(c==="system"&&window.matchMedia("(prefers-color-scheme: dark)").matches);if(d)document.documentElement.classList.add("dark")}catch(e){}})();`;

/** Current choice + the theme actually showing (a "system" choice resolves to
 *  light or dark from the device). Updates live when the device flips. */
export function useTheme() {
    const [choice, setChoiceState] = useState<ThemeChoice>("light");
    const [resolved, setResolved] = useState<"light" | "dark">("light");

    useEffect(() => {
        const c = readTheme();
        setChoiceState(c);
        setResolved(resolveTheme(c));
        applyTheme(c);
        const mq = window.matchMedia("(prefers-color-scheme: dark)");
        const onSystem = () => {
            const cur = readTheme();
            if (cur === "system") { applyTheme(cur); setResolved(resolveTheme(cur)); }
        };
        const onStorage = (e: StorageEvent) => {
            if (e.key === KEY) { const n = readTheme(); setChoiceState(n); setResolved(resolveTheme(n)); applyTheme(n); }
        };
        const onLocal = () => { const n = readTheme(); setChoiceState(n); setResolved(resolveTheme(n)); };
        mq.addEventListener("change", onSystem);
        window.addEventListener("storage", onStorage);
        window.addEventListener("printex-theme", onLocal);
        return () => {
            mq.removeEventListener("change", onSystem);
            window.removeEventListener("storage", onStorage);
            window.removeEventListener("printex-theme", onLocal);
        };
    }, []);

    const setChoice = useCallback((c: ThemeChoice) => {
        window.localStorage.setItem(KEY, c);
        applyTheme(c);
        setChoiceState(c);
        setResolved(resolveTheme(c));
        window.dispatchEvent(new Event("printex-theme"));
    }, []);

    return { choice, resolved, setChoice };
}
