"use client";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { Phone } from "lucide-react";
import type { Rider } from "./types";

export type RiderValue = { name: string; phone: string; note: string };

export function useRiders() {
    return useQuery<Rider[]>({ queryKey: ["web-riders"], queryFn: () => api.get("/web-orders/riders").then((r) => r.data), staleTime: 30_000 });
}

const input = "mt-1 w-full rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm font-normal text-gray-900";

// Choose who delivers. With riders saved (Riders tab) you pick one from the list and their phone is filled in;
// with none saved yet you can still type a name and phone.
export default function RiderFields({ value, onChange }: { value: RiderValue; onChange: (patch: Partial<RiderValue>) => void }) {
    const { data: riders = [], isLoading } = useRiders();
    const selected = riders.find((r) => r.name === value.name && r.phone === value.phone);
    const custom = value.name.trim() !== "" && !selected;

    return (
        <div className="grid gap-3 rounded-xl bg-gray-50 p-3 sm:grid-cols-3">
            {riders.length > 0 ? (
                <div className="sm:col-span-2">
                    <label className="text-xs font-semibold text-gray-600">
                        Rider
                        <select
                            value={selected?.id ?? ""}
                            onChange={(e) => {
                                const r = riders.find((x) => x.id === e.target.value);
                                onChange(r ? { name: r.name, phone: r.phone } : { name: "", phone: "" });
                            }}
                            className={input}
                        >
                            <option value="">{custom ? `${value.name} (not in the list)` : "Choose a rider…"}</option>
                            {riders.map((r) => <option key={r.id} value={r.id}>{r.name} · {r.phone}</option>)}
                        </select>
                    </label>
                    {selected && <p className="mt-1.5 inline-flex items-center gap-1 text-xs text-gray-600"><Phone size={12} aria-hidden /> {selected.phone}</p>}
                </div>
            ) : (
                <>
                    <label className="text-xs font-semibold text-gray-600">Rider name
                        <input value={value.name} onChange={(e) => onChange({ name: e.target.value })} maxLength={120} className={input} />
                    </label>
                    <label className="text-xs font-semibold text-gray-600">Rider phone
                        <input value={value.phone} onChange={(e) => onChange({ phone: e.target.value })} maxLength={30} inputMode="tel" className={input} />
                    </label>
                </>
            )}
            <label className={`text-xs font-semibold text-gray-600 ${riders.length > 0 ? "" : "sm:col-span-3"}`}>Note for the rider
                <input value={value.note} onChange={(e) => onChange({ note: e.target.value })} maxLength={500} placeholder="Gate, floor, who to ask for…" className={input} />
            </label>
            {!isLoading && riders.length === 0 && <p className="text-xs text-gray-500 sm:col-span-3">Tip: save your riders once in the Riders tab, then pick them here.</p>}
        </div>
    );
}