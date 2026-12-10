"use client";
import { useRef, useState } from "react";
import { ChevronLeft, ChevronRight, SlidersHorizontal } from "lucide-react";

// A headline figure that can be swiped (touch or mouse drag), stepped with the
// arrows or dots, or moved with the keyboard arrow keys. Built for coloured
// cards with white text. Used on the Overview and Statistics pages.
export type Slide = {
    label: string;
    value: string;
    badge?: string;
    // Which currency the headline figure is in - shown as a coloured chip.
    unit?: "USD" | "KES";
    // The same money in the other currency, shown right under the figure.
    converted?: string;
    sub: string;
    trend?: { delta: number; text: string };
};

export default function SwipeFigure({ slides, loading, onActivate, testId = "swipe-figure" }: {
    slides: Slide[];
    loading: boolean;
    onActivate?: () => void; // a plain tap/click (not a swipe)
    testId?: string;
}) {
    const [i, setI] = useState(0);
    const start = useRef<{ x: number; y: number } | null>(null);
    const n = slides.length;
    const go = (k: number) => setI(((k % n) + n) % n);
    const onDown = (e: React.PointerEvent) => { start.current = { x: e.clientX, y: e.clientY }; };
    const onUp = (e: React.PointerEvent) => {
        const s = start.current; start.current = null;
        if (!s) return;
        const dx = e.clientX - s.x, dy = e.clientY - s.y;
        if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy)) go(i + (dx < 0 ? 1 : -1));
        else if (Math.abs(dx) < 8 && Math.abs(dy) < 8 && onActivate && !(e.target as HTMLElement).closest("button")) onActivate();
    };
    return (
        <div
            data-testid={testId}
            className={`select-none outline-none ${onActivate ? "cursor-pointer" : ""}`}
            style={{ touchAction: "pan-y" }}
            tabIndex={0}
            onPointerDown={onDown}
            onPointerUp={onUp}
            onPointerCancel={() => { start.current = null; }}
            onKeyDown={(e) => { if (e.key === "ArrowLeft") go(i - 1); if (e.key === "ArrowRight") go(i + 1); }}
        >
            <div className="overflow-hidden">
                <div className="flex transition-transform duration-300 ease-out" style={{ transform: `translateX(-${i * 100}%)` }}>
                    {slides.map((sl, k) => (
                        <div key={k} className="w-full shrink-0" aria-hidden={k !== i}>
                            <div className="flex items-start justify-between text-sm text-white/80">
                                <span className="flex items-center gap-2">
                                    {sl.label}
                                    {sl.unit && (
                                        <span className={`shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-bold tracking-wide ${sl.unit === "USD" ? "bg-sky-300 text-sky-950" : "bg-lime-300 text-lime-950"}`}>
                                            {sl.unit === "USD" ? "USD" : "KES"}
                                        </span>
                                    )}
                                </span>
                                <SlidersHorizontal size={14} className="opacity-60" />
                            </div>
                            {loading ? <div className="mt-3 h-10 w-40 animate-pulse rounded-lg bg-white/15" /> : (
                                <p className={`mt-2 font-semibold leading-none tracking-tight ${sl.value.length > 13 ? "text-[24px]" : sl.value.length > 11 ? "text-[27px]" : "text-[34px]"}`}>
                                    {sl.value}
                                    {sl.badge && <span className="ml-2 align-middle text-[11px] font-medium text-emerald-400">{sl.badge}</span>}
                                </p>
                            )}
                            {sl.converted && !loading && (
                                <p className="mt-1.5 text-[19px] font-semibold leading-tight text-lime-200">{sl.converted}</p>
                            )}
                            <p className="mt-1.5 text-[11px] text-white/70">{sl.sub}</p>
                            {sl.trend && !loading && (
                                <p className={`mt-1 text-[11px] font-semibold ${sl.trend.delta > 0 ? "text-emerald-300" : sl.trend.delta < 0 ? "text-red-300" : "text-white/60"}`}>
                                    {sl.trend.delta > 0 ? "▲" : sl.trend.delta < 0 ? "▼" : "–"} {sl.trend.text}
                                </p>
                            )}
                        </div>
                    ))}
                </div>
            </div>
            {n > 1 && (
                <div className="mt-2 flex items-center justify-between">
                    <div className="flex items-center gap-1.5">
                        {slides.map((_, k) => (
                            <button key={k} type="button" aria-label={`Show ${slides[k].label}`} onClick={() => go(k)}
                                className={`h-1.5 rounded-full transition-all ${k === i ? "w-5 bg-white" : "w-1.5 bg-white/40"}`} />
                        ))}
                        <span className="ml-2 text-[10px] text-white/55">swipe</span>
                    </div>
                    <div className="flex items-center gap-1">
                        <button type="button" aria-label="Previous" onClick={() => go(i - 1)} className="rounded-full p-1 text-white/70 hover:bg-white/10 hover:text-white"><ChevronLeft size={14} /></button>
                        <button type="button" aria-label="Next" onClick={() => go(i + 1)} className="rounded-full p-1 text-white/70 hover:bg-white/10 hover:text-white"><ChevronRight size={14} /></button>
                    </div>
                </div>
            )}
        </div>
    );
}
