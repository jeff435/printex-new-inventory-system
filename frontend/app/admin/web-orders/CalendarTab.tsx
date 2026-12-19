"use client";
import { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { type WebOrder, when } from "./types";

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const dayKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

// A month at a glance: how many website orders came in each day. Tap a day to see who ordered.
export default function CalendarTab({ orders }: { orders: WebOrder[] }) {
    const [month, setMonth] = useState(() => { const n = new Date(); return new Date(n.getFullYear(), n.getMonth(), 1); });
    const [picked, setPicked] = useState<string | null>(dayKey(new Date()));

    const byDay = useMemo(() => {
        const map = new Map<string, WebOrder[]>();
        for (const o of orders) {
            const k = dayKey(new Date(o.created_at));
            map.set(k, [...(map.get(k) ?? []), o]);
        }
        return map;
    }, [orders]);

    const first = (month.getDay() + 6) % 7; // Monday first
    const total = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
    const cells: (number | null)[] = [...Array(first).fill(null), ...Array.from({ length: total }, (_, i) => i + 1)];
    const monthCount = Array.from(byDay.entries()).filter(([k]) => k.startsWith(`${month.getFullYear()}-${String(month.getMonth() + 1).padStart(2, "0")}`)).reduce((n, [, v]) => n + v.length, 0);
    const list = picked ? byDay.get(picked) ?? [] : [];
    const today = dayKey(new Date());

    return (
        <div className="grid gap-4 lg:grid-cols-[1.2fr_1fr]">
            <div className="admin-card p-5">
                <div className="flex items-center justify-between">
                    <div>
                        <h2 className="text-lg font-bold text-gray-900">{month.toLocaleString("en-KE", { month: "long", year: "numeric" })}</h2>
                        <p className="text-sm text-gray-500">{monthCount} {monthCount === 1 ? "order" : "orders"} this month</p>
                    </div>
                    <div className="flex gap-2">
                        <button onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))} aria-label="Previous month" className="glass-btn p-2"><ChevronLeft size={16} /></button>
                        <button onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))} aria-label="Next month" className="glass-btn p-2"><ChevronRight size={16} /></button>
                    </div>
                </div>
                <div className="mt-4 grid grid-cols-7 gap-1 text-center text-xs font-semibold text-gray-500">
                    {DAYS.map((d) => <span key={d}>{d}</span>)}
                </div>
                <div className="mt-1 grid grid-cols-7 gap-1">
                    {cells.map((day, i) => {
                        if (day === null) return <span key={`e${i}`} />;
                        const k = dayKey(new Date(month.getFullYear(), month.getMonth(), day));
                        const n = byDay.get(k)?.length ?? 0;
                        const active = picked === k;
                        return (
                            <button
                                key={k}
                                onClick={() => setPicked(k)}
                                aria-pressed={active}
                                aria-label={`${day} ${month.toLocaleString("en-KE", { month: "long" })}, ${n} ${n === 1 ? "order" : "orders"}`}
                                className={`flex aspect-square flex-col items-center justify-center rounded-xl border text-sm ${active ? "border-gray-900 bg-gray-900 text-white" : n > 0 ? "border-orange-200 bg-orange-50 text-gray-900" : "border-transparent text-gray-600 hover:bg-gray-50"} ${k === today && !active ? "ring-1 ring-[#ff3d00]" : ""}`}
                            >
                                <span className="font-semibold">{day}</span>
                                {n > 0 && <span className={`text-[11px] font-bold ${active ? "text-orange-200" : "text-[#ff3d00]"}`}>{n}</span>}
                            </button>
                        );
                    })}
                </div>
            </div>

            <div className="admin-card p-5">
                <h3 className="font-bold text-gray-900">{picked ? new Date(`${picked}T12:00:00`).toLocaleDateString("en-KE", { dateStyle: "full" }) : "Pick a day"}</h3>
                {list.length === 0 ? (
                    <p className="mt-3 text-sm text-gray-500">No orders on this day. Days with orders are shaded and show a number.</p>
                ) : (
                    <ul className="mt-3 space-y-3">
                        {list.map((o) => (
                            <li key={o.id} className="rounded-xl bg-gray-50 p-3 text-sm">
                                <p className="font-semibold text-gray-900">{o.customer_name}</p>
                                <p className="text-gray-600">{o.reference} · {when(o.created_at)}</p>
                                <p className="mt-1 text-gray-600">{o.items.reduce((n, i) => n + i.quantity, 0)} items · {o.delivery_method === "bike" ? "by bike" : "collection"}</p>
                            </li>
                        ))}
                    </ul>
                )}
            </div>
        </div>
    );
}
