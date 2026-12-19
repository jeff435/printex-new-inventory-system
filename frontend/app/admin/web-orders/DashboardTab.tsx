"use client";
import { useMemo, useState } from "react";
import { Bike, Check, ChevronLeft, ChevronRight, Clock, MessageSquare } from "lucide-react";
import { type WebOrder, initials, since, stage, stageLabels } from "./types";

type Go = (tab: "orders" | "riders" | "calendar" | "customers" | "promos" | "analytics") => void;

const dayKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const COLORS = ["bg-orange-200 text-orange-900", "bg-sky-200 text-sky-900", "bg-emerald-200 text-emerald-900", "bg-violet-200 text-violet-900", "bg-rose-200 text-rose-900"];
const tone = (name: string) => COLORS[(name.charCodeAt(0) || 0) % COLORS.length];

function Avatar({ name, size = "h-8 w-8" }: { name: string; size?: string }) {
    return <span className={`inline-flex ${size} shrink-0 items-center justify-center rounded-full border-2 border-white text-[11px] font-bold ${tone(name)}`} aria-hidden>{initials(name)}</span>;
}

function Card({ title, right, children, className = "" }: { title?: string; right?: React.ReactNode; children: React.ReactNode; className?: string }) {
    return (
        <section className={`rounded-3xl bg-white p-5 shadow-sm ${className}`}>
            {title && (
                <div className="mb-3 flex items-center justify-between gap-2">
                    <h2 className="text-sm font-bold text-gray-900">{title}</h2>
                    {right}
                </div>
            )}
            {children}
        </section>
    );
}

function Progress({ done, total }: { done: number; total: number }) {
    const pct = total > 0 ? Math.round((done / total) * 100) : 0;
    return (
        <div>
            <div className="flex items-center justify-between text-xs text-gray-500"><span>Done</span><span className="font-semibold text-gray-800">{done} / {total}</span></div>
            <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-gray-100" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Orders done">
                <div className="h-full rounded-full bg-[#ff3d00]" style={{ width: `${pct}%` }} />
            </div>
        </div>
    );
}

function MiniCalendar({ orders, onOpen }: { orders: WebOrder[]; onOpen: () => void }) {
    const [month, setMonth] = useState(() => { const n = new Date(); return new Date(n.getFullYear(), n.getMonth(), 1); });
    const counts = useMemo(() => {
        const m = new Map<string, number>();
        for (const o of orders) m.set(dayKey(new Date(o.created_at)), (m.get(dayKey(new Date(o.created_at))) ?? 0) + 1);
        return m;
    }, [orders]);
    const todayKey = dayKey(new Date());
    const lead = month.getDay();
    const days = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
    const cells: (number | null)[] = [...Array(lead).fill(null), ...Array.from({ length: days }, (_, i) => i + 1)];
    const label = month.toLocaleDateString("en-KE", { month: "short", year: "numeric" });
    const step = (n: number) => setMonth((m) => new Date(m.getFullYear(), m.getMonth() + n, 1));

    return (
        <Card>
            <div className="mb-3 flex items-center justify-between">
                <h2 className="text-sm font-bold text-gray-900">{label}</h2>
                <div className="flex gap-1.5">
                    <button onClick={() => step(-1)} aria-label="Previous month" className="flex h-7 w-7 items-center justify-center rounded-full bg-orange-100 text-[#ff3d00] hover:bg-orange-200"><ChevronLeft size={15} aria-hidden /></button>
                    <button onClick={() => step(1)} aria-label="Next month" className="flex h-7 w-7 items-center justify-center rounded-full bg-orange-100 text-[#ff3d00] hover:bg-orange-200"><ChevronRight size={15} aria-hidden /></button>
                </div>
            </div>
            <div className="grid grid-cols-7 gap-y-1 text-center text-[11px] font-semibold uppercase text-gray-400">
                {["S", "M", "T", "W", "T", "F", "S"].map((d, i) => <span key={i}>{d}</span>)}
            </div>
            <div className="mt-1 grid grid-cols-7 gap-y-1 text-center text-xs">
                {cells.map((d, i) => {
                    if (d === null) return <span key={`e${i}`} />;
                    const k = dayKey(new Date(month.getFullYear(), month.getMonth(), d));
                    const n = counts.get(k) ?? 0;
                    const today = k === todayKey;
                    return (
                        <button
                            key={k}
                            onClick={onOpen}
                            aria-label={`${d} ${label}${n ? `, ${n} ${n === 1 ? "order" : "orders"}` : ""}`}
                            className={`relative mx-auto flex h-8 w-8 items-center justify-center rounded-full font-medium ${today ? "bg-[#ff3d00] text-white" : "text-gray-700 hover:bg-gray-100"}`}
                        >
                            {d}
                            {n > 0 && <span className={`absolute bottom-0.5 h-1 w-1 rounded-full ${today ? "bg-white" : "bg-[#ff3d00]"}`} aria-hidden />}
                        </button>
                    );
                })}
            </div>
            <button onClick={onOpen} className="mt-3 w-full text-center text-xs font-semibold text-[#ff3d00] hover:underline">Open the full calendar</button>
        </Card>
    );
}

// The overview: how the website orders are going, what is on the road, who is writing to you, and the calendar.
export default function DashboardTab({ orders, go }: { orders: WebOrder[]; go: Go }) {
    const live = orders.filter((o) => stage(o.status) !== -1);
    const done = live.filter((o) => stage(o.status) === 4).length;
    const waiting = live.filter((o) => stage(o.status) === 0);
    const oldest = waiting.length ? waiting[waiting.length - 1] : null;
    const road = orders.filter((o) => o.delivery_method === "bike" && stage(o.status) === 3);
    const bikeAll = orders.filter((o) => o.delivery_method === "bike" && stage(o.status) !== -1);
    const bikeDone = bikeAll.filter((o) => stage(o.status) === 4).length;
    const recent = orders.slice(0, 6);
    const notes = orders.filter((o) => o.notes && o.notes.trim()).slice(0, 4);
    const people = Array.from(new Map<string, string>(orders.map((o): [string, string] => [o.phone.replace(/\D/g, "").slice(-9), o.customer_name])).values());
    const riders = Array.from(new Set(orders.map((o) => o.rider_name).filter((n): n is string => Boolean(n))));

    return (
        <div className="grid gap-4 lg:grid-cols-3">
            <div className="space-y-4">
                <Card title="Website orders" right={waiting.length > 0 ? <span className="rounded-md border border-red-300 px-2 py-0.5 text-[10px] font-bold uppercase text-red-500">{waiting.length} waiting</span> : <span className="rounded-md bg-emerald-50 px-2 py-0.5 text-[10px] font-bold uppercase text-emerald-700">All picked up</span>}>
                    <Progress done={done} total={live.length} />
                    <div className="mt-3 flex items-center">
                        {people.slice(0, 5).map((n, i) => <span key={i} className="-ml-2 first:ml-0"><Avatar name={n} /></span>)}
                        {people.length > 5 && <span className="ml-1 text-xs font-semibold text-gray-500">+{people.length - 5}</span>}
                        {people.length === 0 && <span className="text-xs text-gray-500">No customers yet.</span>}
                    </div>
                    <p className="mt-3 inline-flex items-center gap-1 rounded-md bg-orange-50 px-2 py-1 text-[11px] font-semibold text-orange-700">
                        <Clock size={11} aria-hidden /> {oldest ? `Oldest waiting: ${since(oldest.created_at)}` : "Nothing is waiting"}
                    </p>
                </Card>
                <Card title="Sent by bike" right={<span className="rounded-md bg-emerald-50 px-2 py-0.5 text-[10px] font-bold uppercase text-emerald-700">{road.length} on the road</span>}>
                    <Progress done={bikeDone} total={bikeAll.length} />
                    <div className="mt-3 flex items-center">
                        {riders.slice(0, 5).map((n) => <span key={n} className="-ml-2 first:ml-0"><Avatar name={n} /></span>)}
                        {riders.length === 0 && <span className="text-xs text-gray-500">No rider has been used yet.</span>}
                    </div>
                    <button onClick={() => go("riders")} className="mt-3 text-xs font-semibold text-[#ff3d00] hover:underline">Riders and rider&apos;s notes</button>
                </Card>
            </div>

            <div className="space-y-4">
                <Card title={`Orders (${String(orders.length).padStart(2, "0")})`} right={<button onClick={() => go("orders")} className="text-xs font-semibold text-[#ff3d00] hover:underline">See all</button>}>
                    {recent.length === 0 ? (
                        <p className="py-4 text-sm text-gray-500">No website orders yet. They appear here the moment a customer sends a basket.</p>
                    ) : (
                        <ol className="divide-y divide-gray-100">
                            {recent.map((o, i) => {
                                const s = stage(o.status);
                                const isDone = s === 4;
                                const label = s === -1 ? "Cancelled" : stageLabels(o.delivery_method)[s];
                                return (
                                    <li key={o.id}>
                                        <button onClick={() => go("orders")} className="flex w-full items-center gap-3 py-2.5 text-left">
                                            <span className="w-5 text-xs font-semibold text-gray-400">{String(i + 1).padStart(2, "0")}</span>
                                            <span className="min-w-0 flex-1">
                                                <span className={`block truncate text-sm font-semibold ${isDone || s === -1 ? "text-gray-400 line-through" : "text-gray-900"}`}>{o.customer_name}</span>
                                                <span className="block truncate text-[11px] text-gray-500">{o.reference} · {label}</span>
                                            </span>
                                            {isDone ? <span className="flex h-5 w-5 items-center justify-center rounded-full bg-emerald-500 text-white"><Check size={12} aria-hidden /></span> : s === 0 ? <span className="rounded-full bg-[#ff3d00] px-2 py-0.5 text-[10px] font-bold text-white">NEW</span> : <span className="h-5 w-5 rounded-full border-2 border-gray-200" aria-hidden />}
                                        </button>
                                    </li>
                                );
                            })}
                        </ol>
                    )}
                </Card>
                <Card title="Out on the road" right={<Bike size={15} className="text-gray-400" aria-hidden />}>
                    {road.length === 0 ? (
                        <p className="py-2 text-sm text-gray-500">Nothing on the road right now.</p>
                    ) : (
                        <ul className="divide-y divide-gray-100">
                            {road.map((o) => (
                                <li key={o.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                                    <span className="min-w-0">
                                        <span className="block truncate font-semibold text-gray-900">{o.customer_name}</span>
                                        <span className="block truncate text-[11px] text-gray-500">{o.rider_name || "Rider not named"} · {o.delivery || "no address"}</span>
                                    </span>
                                    <span className="shrink-0 rounded-md bg-orange-50 px-2 py-1 text-xs font-bold text-orange-700">{since(o.dispatched_at) || "just now"}</span>
                                </li>
                            ))}
                        </ul>
                    )}
                </Card>
            </div>

            <div className="space-y-4">
                <MiniCalendar orders={orders} onOpen={() => go("calendar")} />
                <Card title="Customer notes" right={<MessageSquare size={15} className="text-gray-400" aria-hidden />}>
                    {notes.length === 0 ? (
                        <p className="py-2 text-sm text-gray-500">Notes customers write on their orders show up here.</p>
                    ) : (
                        <ul className="space-y-3">
                            {notes.map((o) => (
                                <li key={o.id} className="flex gap-3">
                                    <Avatar name={o.customer_name} size="h-9 w-9" />
                                    <span className="min-w-0">
                                        <span className="block text-sm font-semibold text-gray-900">{o.customer_name}</span>
                                        <span className="block break-words text-xs text-gray-600">{o.notes}</span>
                                    </span>
                                </li>
                            ))}
                        </ul>
                    )}
                </Card>
            </div>
        </div>
    );
}
