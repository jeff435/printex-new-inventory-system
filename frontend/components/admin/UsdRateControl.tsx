"use client";
// "$1 = KSh 130.20" with a Change button. Directors and the administrator only
// (the server refuses anyone else). Changing it re-converts the figures on
// screen; no stored price changes.
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Check, Loader2, Pencil, X } from "lucide-react";
import toast from "react-hot-toast";
import { analyticsApi } from "@/lib/api";
import { USD_RATE_KEY, useUsdRate } from "@/lib/usdRate";

export default function UsdRateControl() {
    const rate = useUsdRate();
    const queryClient = useQueryClient();
    const [draft, setDraft] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);

    if (rate === undefined) return null;

    async function save(e: React.FormEvent) {
        e.preventDefault();
        const value = Number(draft);
        if (!Number.isFinite(value) || value <= 0 || value > 10000) {
            toast.error("Enter how many shillings one dollar is, e.g. 130.20");
            return;
        }
        setSaving(true);
        try {
            const r = await analyticsApi.setExchangeRate(value);
            queryClient.setQueryData(USD_RATE_KEY, Number(r.data.usd_to_kes));
            setDraft(null);
            toast.success("Exchange rate saved");
        } catch {
            toast.error("Couldn't save the rate. Please try again.");
        } finally {
            setSaving(false);
        }
    }

    const box = "flex items-center gap-2 rounded-2xl bg-white px-4 py-2.5 text-sm font-semibold text-[#14151a] ring-1 ring-[#e6e8eb] print:hidden";

    if (draft === null) {
        return (
            <button type="button" data-testid="usd-rate" onClick={() => setDraft(rate.toFixed(2))} className={`${box} hover:ring-[#14151a]/30`}
                title="Used only to show dollar buying prices in shillings. Click to change.">
                $1 = KSh {rate.toFixed(2)} <Pencil size={13} className="text-[#8b8f97]" />
            </button>
        );
    }
    return (
        <form onSubmit={save} className={box}>
            <label className="flex items-center gap-1.5">
                $1 = KSh
                <input autoFocus type="number" step="0.01" min="0.01" max="10000" value={draft} aria-label="Shillings for one US dollar"
                    onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") setDraft(null); }}
                    className="w-24 rounded-lg border border-[#e6e8eb] px-2 py-0.5 text-sm outline-none focus:border-[#ff3d00]" />
            </label>
            <button type="submit" disabled={saving} aria-label="Save rate" className="text-emerald-600">
                {saving ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} />}
            </button>
            <button type="button" aria-label="Cancel" onClick={() => setDraft(null)} className="text-[#8b8f97]"><X size={15} /></button>
        </form>
    );
}
