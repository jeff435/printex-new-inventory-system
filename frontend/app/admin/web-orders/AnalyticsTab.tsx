"use client";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { ArrowDownRight, ArrowUpRight, BarChart3, Eye, QrCode, Search, ShoppingBasket, ShoppingBag, SearchX } from "lucide-react";

type Analytics = {
    days: number;
    totals: { views: number; views_before: number; part_views: number; searches: number; scans: number; adds: number; orders: number };
    daily: { date: string; views: number; searches: number; orders: number }[];
    top_parts: { slug: string; name: string; views: number }[];
    top_searches: { term: string; count: number; results: number }[];
    no_results: { term: string; count: number }[];
    by_status: Record<string, number>;
};

const n = (x: number) => x.toLocaleString("en-KE");

function Stat({ icon: Icon, label, value, extra }: { icon: React.ElementType; label: string; value: number; extra?: React.ReactNode }) {
    return (
        <div className="rounded-3xl bg-white p-4 shadow-sm">
            <div className="flex items-center gap-2 text-xs font-semibold text-gray-500"><Icon size={14} aria-hidden /> {label}</div>
            <p className="mt-2 text-2xl font-extrabold text-gray-900">{n(value)}</p>
            {extra}
        </div>
    );
}

function Bars({ rows, label }: { rows: { name: string; value: number; sub?: string }[]; label: string }) {
    const max = Math.max(1, ...rows.map((r) => r.value));
    return (
        <ul className="space-y-2.5" aria-label={label}>
            {rows.map((r) => (
                <li key={r.name} className="text-sm">
                    <div className="flex items-baseline justify-between gap-3">
                        <span className="min-w-0 truncate font-medium text-gray-800">{r.name}</span>
                        <span className="shrink-0 text-xs font-semibold text-gray-600">{n(r.value)}{r.sub ? <span className="font-normal text-gray-400"> · {r.sub}</span> : null}</span>
                    </div>
                    <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-gray-100"><div className="h-full rounded-full bg-[#ff3d00]" style={{ width: `${(r.value / max) * 100}%` }} /></div>
                </li>
            ))}
        </ul>
    );
}

// How the public website is doing: visits, what people look at and search for, and what they could not find.
export default function AnalyticsTab() {
    const [days, setDays] = useState(14);
    const { data, isLoading, isError, refetch } = useQuery<Analytics>({
        queryKey: ["web-analytics", days],
        queryFn: () => api.get("/web-orders/analytics", { params: { days } }).then((r) => r.data),
        refetchInterval: 60_000,
    });

    if (isLoading) return <div className="rounded-3xl bg-white p-6 text-sm text-gray-500 shadow-sm">Loading the numbers…</div>;
    if (isError || !data) {
        return (
            <div className="rounded-3xl bg-white p-6 shadow-sm">
                <p className="font-semibold text-gray-800">The analytics could not be loaded.</p>
                <p className="mt-1 text-sm text-gray-500">The server may be waking up, or it is still being updated. Wait a moment and try again.</p>
                <button onClick={() => refetch()} className="glass-btn mt-3 text-sm">Try again</button>
            </div>
        );
    }

    const t = data.totals;
    const change = t.views_before > 0 ? Math.round(((t.views - t.views_before) / t.views_before) * 100) : null;
    const peak = Math.max(1, ...data.daily.map((d) => d.views));
    const empty = t.views + t.searches + t.adds + t.scans + t.orders === 0;

    return (
        <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm text-gray-600">What happened on the website in the last {data.days} days.</p>
                <div className="flex gap-1 rounded-xl bg-white p-1 shadow-sm" role="group" aria-label="Period">
                    {[7, 14, 30, 90].map((d) => (
                        <button key={d} onClick={() => setDays(d)} aria-pressed={days === d} className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${days === d ? "bg-gray-900 text-white" : "text-gray-600 hover:bg-gray-100"}`}>{d} days</button>
                    ))}
                </div>
            </div>

            {empty && (
                <div className="rounded-3xl bg-orange-50 p-5 text-sm text-orange-900">
                    <p className="font-bold">No visits recorded yet.</p>
                    <p className="mt-1">Counting starts when the updated website is live. Open the website, search for a part and add one to the basket, then come back: you will see it here.</p>
                </div>
            )}

            <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6">
                <Stat icon={Eye} label="Page views" value={t.views} extra={
                    change === null ? <p className="mt-1 text-[11px] text-gray-400">No earlier period to compare</p> : (
                        <p className={`mt-1 inline-flex items-center gap-0.5 text-[11px] font-semibold ${change >= 0 ? "text-emerald-600" : "text-red-500"}`}>
                            {change >= 0 ? <ArrowUpRight size={12} aria-hidden /> : <ArrowDownRight size={12} aria-hidden />}{Math.abs(change)}% vs the {data.days} days before
                        </p>
                    )} />
                <Stat icon={BarChart3} label="Parts opened" value={t.part_views} />
                <Stat icon={Search} label="Searches" value={t.searches} />
                <Stat icon={QrCode} label="QR scans" value={t.scans} />
                <Stat icon={ShoppingBasket} label="Added to basket" value={t.adds} />
                <Stat icon={ShoppingBag} label="Orders" value={t.orders} />
            </div>

            <section className="rounded-3xl bg-white p-5 shadow-sm" aria-labelledby="daily-h">
                <h2 id="daily-h" className="text-sm font-bold text-gray-900">Page views each day</h2>
                <div className="mt-4 flex h-40 items-end gap-1" role="img" aria-label={`Page views per day, highest ${peak}`}>
                    {data.daily.map((d) => (
                        <div key={d.date} className="group relative flex h-full flex-1 flex-col justify-end" title={`${new Date(d.date).toLocaleDateString("en-KE", { day: "numeric", month: "short" })}: ${d.views} views, ${d.orders} orders`}>
                            {d.orders > 0 && <span className="mb-0.5 text-center text-[10px] font-bold text-[#ff3d00]">{d.orders}</span>}
                            <div className="w-full rounded-t bg-orange-200 group-hover:bg-[#ff3d00]" style={{ height: `${Math.max(d.views > 0 ? 3 : 0, (d.views / peak) * 100)}%` }} />
                        </div>
                    ))}
                </div>
                <div className="mt-1 flex justify-between text-[11px] text-gray-400">
                    <span>{new Date(data.daily[0].date).toLocaleDateString("en-KE", { day: "numeric", month: "short" })}</span>
                    <span>Orange numbers above a bar are orders that day</span>
                    <span>{new Date(data.daily[data.daily.length - 1].date).toLocaleDateString("en-KE", { day: "numeric", month: "short" })}</span>
                </div>
            </section>

            <div className="grid gap-4 lg:grid-cols-3">
                <section className="rounded-3xl bg-white p-5 shadow-sm" aria-labelledby="tp-h">
                    <h2 id="tp-h" className="mb-3 text-sm font-bold text-gray-900">Most viewed parts</h2>
                    {data.top_parts.length === 0 ? <p className="text-sm text-gray-500">No parts opened yet.</p> : <Bars label="Most viewed parts" rows={data.top_parts.map((p) => ({ name: p.name, value: p.views }))} />}
                </section>
                <section className="rounded-3xl bg-white p-5 shadow-sm" aria-labelledby="ts-h">
                    <h2 id="ts-h" className="mb-3 text-sm font-bold text-gray-900">What people search for</h2>
                    {data.top_searches.length === 0 ? <p className="text-sm text-gray-500">No searches yet.</p> : <Bars label="Top searches" rows={data.top_searches.map((s) => ({ name: s.term, value: s.count, sub: `${n(s.results)} found` }))} />}
                </section>
                <section className="rounded-3xl bg-white p-5 shadow-sm" aria-labelledby="nr-h">
                    <h2 id="nr-h" className="mb-1 flex items-center gap-1.5 text-sm font-bold text-gray-900"><SearchX size={14} aria-hidden /> Searches that found nothing</h2>
                    <p className="mb-3 text-xs text-gray-500">Parts customers want that the website could not show. Worth adding or renaming.</p>
                    {data.no_results.length === 0 ? <p className="text-sm text-gray-500">Every search so far found something.</p> : <Bars label="Searches with no results" rows={data.no_results.map((s) => ({ name: s.term, value: s.count }))} />}
                </section>
            </div>
        </div>
    );
}
