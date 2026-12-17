"use client";
/**
 * The notice at the top of a parts list while parts are being picked for a
 * proforma invoice: it says what is going on, how many parts are chosen, and
 * offers Review / Done. Shared by the Parts catalogue and the Inventory page.
 */
import { CheckSquare } from "lucide-react";

export default function SelectionBanner({ count, onReview, onDone, touch }: {
    count: number; onReview: () => void; onDone: () => void; touch?: boolean;
}) {
    return (
        <div className="sticky top-2 z-[60] flex flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl border border-green-300 bg-green-50 px-3.5 py-2.5 text-green-900 shadow-lg print:hidden" role="status" aria-live="polite" data-testid="selection-banner">
            <CheckSquare size={18} className="shrink-0" aria-hidden />
            <div className="min-w-0 flex-1 basis-56">
                <p className="text-sm font-bold">You are now selecting parts for a proforma invoice</p>
                <p className="text-xs text-green-800">
                    {count === 0 ? "Nothing chosen yet. " : `${count} chosen. `}
                    {touch ? "Tap a part to add or remove it." : "Click parts to add or remove them - you can pick as many as you like."}
                </p>
            </div>
            <div className="flex gap-2">
                <button type="button" onClick={onDone} className="min-h-[40px] rounded-xl border border-green-300 bg-white px-3.5 text-xs font-semibold text-green-900 hover:bg-green-100">Done</button>
                <button type="button" onClick={onReview} disabled={count === 0} title={count === 0 ? "Choose at least one part first" : undefined}
                    className="min-h-[40px] rounded-xl bg-green-700 px-3.5 text-xs font-semibold text-white hover:bg-green-800 disabled:opacity-40">
                    Review &amp; create{count > 0 ? ` (${count})` : ""}
                </button>
            </div>
        </div>
    );
}
