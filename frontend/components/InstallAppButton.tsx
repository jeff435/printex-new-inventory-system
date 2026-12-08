"use client";
import { useEffect, useState } from "react";
import { Download, Share, X } from "lucide-react";

type BIPEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: "accepted" | "dismissed" }> };

/**
 * Registers the service worker and offers "Install app".
 *  - Chrome / Edge / Android: uses the browser's native install prompt.
 *  - iPhone / iPad Safari has no prompt API, so we show the Share → Add to Home
 *    Screen steps instead.
 * Hidden once the app is already running installed (standalone).
 */
export default function InstallAppButton() {
    const [deferred, setDeferred] = useState<BIPEvent | null>(null);
    const [installed, setInstalled] = useState(false);
    const [iosHelp, setIosHelp] = useState(false);
    const [isIos, setIsIos] = useState(false);

    useEffect(() => {
        if ("serviceWorker" in navigator) {
            navigator.serviceWorker.register("/sw.js").catch(() => { /* non-fatal: the app works without it */ });
        }
        const standalone =
            window.matchMedia("(display-mode: standalone)").matches || (navigator as any).standalone === true;
        setInstalled(standalone);
        setIsIos(/iphone|ipad|ipod/i.test(navigator.userAgent) && !(window as any).MSStream);

        const onPrompt = (e: Event) => { e.preventDefault(); setDeferred(e as BIPEvent); };
        const onInstalled = () => { setInstalled(true); setDeferred(null); };
        window.addEventListener("beforeinstallprompt", onPrompt);
        window.addEventListener("appinstalled", onInstalled);
        return () => {
            window.removeEventListener("beforeinstallprompt", onPrompt);
            window.removeEventListener("appinstalled", onInstalled);
        };
    }, []);

    if (installed) return null;
    if (!deferred && !isIos) return null;

    const onClick = async () => {
        if (deferred) {
            await deferred.prompt();
            await deferred.userChoice;
            setDeferred(null);
        } else {
            setIosHelp(true);
        }
    };

    return (
        <>
            <button
                onClick={onClick}
                className="inline-flex items-center gap-2 rounded-2xl bg-[#ff3d00] px-3.5 py-2.5 text-[13px] font-semibold text-white shadow-lg shadow-[#ff3d00]/25 transition hover:brightness-95"
            >
                <Download size={15} />
                <span className="hidden sm:inline">Install app</span>
            </button>
            {iosHelp && (
                <div className="fixed inset-0 z-[70] flex items-end justify-center bg-black/40 p-4 sm:items-center" onClick={() => setIosHelp(false)}>
                    <div className="w-full max-w-sm rounded-3xl bg-white p-6 shadow-2xl" onClick={(e) => e.stopPropagation()}>
                        <div className="mb-3 flex items-center justify-between">
                            <h3 className="text-base font-bold text-[#14151a]">Install Printex on your iPhone</h3>
                            <button onClick={() => setIosHelp(false)} aria-label="Close"><X size={18} /></button>
                        </div>
                        <ol className="space-y-3 text-sm text-[#4b5058]">
                            <li className="flex items-center gap-2">1. Tap the <Share size={16} className="inline text-[#0a84ff]" /> <b>Share</b> button in Safari.</li>
                            <li>2. Scroll and choose <b>Add to Home Screen</b>.</li>
                            <li>3. Tap <b>Add</b> — Printex now opens like a normal app.</li>
                        </ol>
                    </div>
                </div>
            )}
        </>
    );
}
