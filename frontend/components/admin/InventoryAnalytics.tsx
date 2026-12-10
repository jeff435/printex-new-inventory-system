"use client";
/**
 * Analytics dashboard at the top of the Inventory page.
 *
 *  - Missing selling price / buying price / part number: charts, the parts
 *    themselves, and selling value against cost by category (MissingDetails.tsx)
 *  - Stock health donut (in / low / out) — status colours always travel with an icon + label
 *  - Stock movement, last 8 weeks (received vs moved out)
 *  - Stock by category
 *  - Fast movers (4 weeks) with sparklines
 *  - Replenishment radar: what to re-order first, with demand sparkline, stock vs reorder
 *    level, sell-through, days of cover and a suggested quantity
 *
 * Everything comes from GET /analytics/inventory-insights (one call). Prices, value and
 * cost are only present for directors / the administrator — a secretary's response
 * simply doesn't contain them, so nothing here can leak them.
 *
 * Colours: categorical slots 1 (blue = received) and 2 (orange = moved out) of the
 * validated reference palette; status colours are the reserved status palette.
 */
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
    Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";
import { AlertTriangle, CheckCircle2, ChevronDown, PackageX, Table2, BarChart3, TrendingUp, Boxes, Gauge } from "lucide-react";
import { api } from "@/lib/api";
import PartThumb from "@/components/admin/PartThumb";
import MissingDetails from "@/components/admin/MissingDetails";
import { kshFromUsd, useUsdRate } from "@/lib/usdRate";

const C = {
    received: "#257de0",   // categorical slot 1
    out: "#f47230",        // categorical slot 2
    good: "#0aac23",       // status palette
    warning: "#fbb315",
    critical: "#dc3c3d",
    ink: "#191919",
    ink2: "#666666",
    grid: "#e7e7e7",
};

type Status = "in_stock" | "low_stock" | "out_of_stock";
const STATUS_META: Record<Status, { label: string; color: string; pill: string; icon: React.ElementType }> = {
    out_of_stock: { label: "Out of stock", color: C.critical, pill: "bg-red-50 text-red-700 ring-red-200", icon: PackageX },
    low_stock: { label: "Low stock", color: C.warning, pill: "bg-amber-50 text-amber-800 ring-amber-200", icon: AlertTriangle },
    in_stock: { label: "In stock", color: C.good, pill: "bg-green-50 text-green-700 ring-green-200", icon: CheckCircle2 },
};

const nf = (n: number) => n.toLocaleString("en-KE");
const kes = (n: number) => `KSh ${Math.round(n).toLocaleString("en-KE")}`;
const usd = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;

/** Tiny line of the last 8 weeks. Flat dashed line when nothing moved. */
function Spark({ data, color = C.ink2 }: { data: number[]; color?: string }) {
    const w = 92, h = 28, pad = 3;
    const max = Math.max(...data, 0);
    if (max === 0) {
        return (
            <svg width={w} height={h} aria-label="No movement in 8 weeks" role="img">
                <line x1={pad} x2={w - pad} y1={h - pad - 1} y2={h - pad - 1} stroke={C.grid} strokeWidth={2} strokeDasharray="3 3" strokeLinecap="round" />
            </svg>
        );
    }
    const step = (w - pad * 2) / Math.max(data.length - 1, 1);
    const pts = data.map((v, i) => [pad + i * step, h - pad - (v / max) * (h - pad * 2)] as const);
    const last = pts[pts.length - 1];
    return (
        <svg width={w} height={h} role="img" aria-label={`Moved out per week: ${data.join(", ")}`}>
            <polyline points={pts.map((p) => p.join(",")).join(" ")} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
            <circle cx={last[0]} cy={last[1]} r={4} fill={C.out} stroke="#fff" strokeWidth={2} />
        </svg>
    );
}

function Card({ title, sub, right, children, className = "" }: { title: string; sub?: string; right?: React.ReactNode; children: React.ReactNode; className?: string }) {
    return (
        <section className={`admin-card min-w-0 p-4 sm:p-5 ${className}`}>
            <header className="mb-3 flex items-start justify-between gap-3">
                <div>
                    <h3 className="text-sm font-bold text-[#14151a]">{title}</h3>
                    {sub && <p className="mt-0.5 text-xs text-[#666]">{sub}</p>}
                </div>
                {right}
            </header>
            {children}
        </section>
    );
}

function Tile({ icon: Icon, label, value, note, extra, accent }: { icon: React.ElementType; label: string; value: string; note?: string; extra?: string; accent?: string }) {
    return (
        <div className="admin-card flex min-w-0 flex-col items-start gap-2 p-3 sm:flex-row sm:items-center sm:gap-3 sm:p-4">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl" style={{ background: `${accent ?? "#14151a"}14`, color: accent ?? "#14151a" }}>
                <Icon size={18} />
            </span>
            <div className="min-w-0">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-[#666] sm:truncate">{label}</p>
                <p className="break-words text-lg font-extrabold leading-tight text-[#14151a] sm:truncate sm:text-xl">{value}</p>
                {note && <p className="text-[11px] text-[#666] sm:truncate">{note}</p>}
                {extra && <p className="text-[11px] font-semibold text-emerald-700 sm:truncate">{extra}</p>}
            </div>
        </div>
    );
}

function MoveTooltip({ active, payload, label }: any) {
    if (!active || !payload?.length) return null;
    return (
        <div className="rounded-xl border border-gray-200 bg-white px-3 py-2 text-xs shadow-lg">
            <p className="mb-1 font-semibold text-[#14151a]">Week of {label}</p>
            {payload.map((p: any) => (
                <p key={p.dataKey} className="flex items-center gap-2 text-[#14151a]">
                    <i className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: p.color }} />
                    {p.dataKey === "received" ? "Received" : "Moved out"}: <b>{nf(p.value)}</b> units
                </p>
            ))}
        </div>
    );
}

export default function InventoryAnalytics({
    branchId, onPickPart,
}: { branchId?: string | null; onPickPart?: (sku: string) => void }) {
    const [open, setOpen] = useState(() => {
        if (typeof window === "undefined") return true;
        return window.localStorage.getItem("printex-inv-analytics") !== "closed";
    });
    const [tableView, setTableView] = useState(false);

    const { data, isLoading, isError } = useQuery({
        queryKey: ["admin-inventory", "insights", branchId || "all"],
        queryFn: () => api.get("/analytics/inventory-insights", { params: { branch_id: branchId || undefined } }).then((r) => r.data),
        staleTime: 30_000,
        refetchInterval: 60_000,
        refetchOnWindowFocus: true,
    });

    const toggle = () => {
        const next = !open;
        setOpen(next);
        try { window.localStorage.setItem("printex-inv-analytics", next ? "open" : "closed"); } catch { /* private mode */ }
    };

    const k = data?.kpis;
    // Only those who are sent a cost figure get a rate (the server refuses others).
    const usdRate = useUsdRate(k?.cost_usd !== undefined);
    const donut = useMemo(() => k ? ([
        { key: "in_stock" as Status, value: k.in_stock },
        { key: "low_stock" as Status, value: k.low_stock },
        { key: "out_of_stock" as Status, value: k.out_of_stock },
    ]) : [], [k]);
    const moved = data ? data.weekly.reduce((s: number, w: any) => s + w.out + w.received, 0) : 0;
    const catMax = data ? Math.max(1, ...data.categories.map((c: any) => c.units)) : 1;

    return (
        <div className="w-full min-w-0 max-w-full space-y-3 print:hidden" data-testid="inventory-analytics">
            <div className="flex items-center justify-between">
                <div>
                    <h2 className="text-base font-extrabold text-[#14151a]">Inventory analytics</h2>
                    <p className="text-xs text-[#666]">Live from your stock ledger · refreshes every minute</p>
                </div>
                <button onClick={toggle} aria-expanded={open}
                    className="flex items-center gap-1.5 rounded-full border border-gray-200 bg-white px-3 py-1.5 text-xs font-semibold text-[#14151a] hover:bg-gray-50">
                    {open ? "Hide" : "Show"} analytics
                    <ChevronDown size={14} className={`transition-transform ${open ? "rotate-180" : ""}`} />
                </button>
            </div>

            {open && (isLoading ? (
                <div className="grid gap-3 lg:grid-cols-3 [&>*]:min-w-0">
                    {[0, 1, 2].map((i) => <div key={i} className="h-64 animate-pulse rounded-xl bg-gray-100" />)}
                </div>
            ) : isError || !data ? (
                <div className="admin-card p-6 text-center text-sm text-[#666]">Couldn&apos;t load the analytics just now — the table below still works.</div>
            ) : (
                <>
                    {/* KPI tiles */}
                    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 [&>*]:min-w-0">
                        <Tile icon={Boxes} label="Parts tracked" value={nf(k.parts)} note={`${nf(k.units)} units on hand`} />
                        <Tile icon={AlertTriangle} label="Needs attention" value={nf(k.attention)} note={`${k.low_stock} low · ${k.out_of_stock} out`} accent={C.critical} />
                        <Tile icon={TrendingUp} label="Moved out · 4 weeks" value={`${nf(k.moved_out_4w)} units`} note={`${nf(k.received_4w)} received`} accent={C.out} />
                        {k.value_kes !== undefined ? (
                            <Tile icon={Gauge} label="Stock value" value={kes(k.value_kes)} note={`${usd(k.cost_usd)} cost (USD)`} extra={usdRate === undefined ? undefined : `≈ ${kshFromUsd(k.cost_usd, usdRate)} cost`} accent={C.received} />
                        ) : (
                            <Tile icon={Gauge} label="Stock health" value={`${k.health_pct}%`} note="of parts are in stock" accent={C.good} />
                        )}
                    </div>

                    {/* Missing prices and part numbers. (An older cached reply has no
                        such fields, so wait for the fresh one.) */}
                    {data.completeness && data.gaps && (
                        <MissingDetails completeness={data.completeness} categories={data.by_category}
                            gaps={data.gaps} usdRate={usdRate} onPickPart={onPickPart} branchId={branchId || undefined} />
                    )}

                    <div className="grid gap-3 lg:grid-cols-3 [&>*]:min-w-0">
                        {/* Stock health (dark hero) */}
                        <section className="relative overflow-hidden rounded-xl bg-[#14151a] p-4 text-white sm:p-5">
                            <div className="pointer-events-none absolute -right-16 -top-16 h-48 w-48 rounded-full bg-[#f47230]/20 blur-3xl" />
                            <h3 className="text-sm font-bold">Stock health</h3>
                            <p className="text-xs text-white/60">Share of parts by status</p>
                            <div className="mt-2 flex items-center gap-4">
                                <div className="relative h-40 w-40 shrink-0">
                                    <ResponsiveContainer width="100%" height="100%">
                                        <PieChart>
                                            <Pie data={donut} dataKey="value" innerRadius={52} outerRadius={74} paddingAngle={2} stroke="#14151a" strokeWidth={2} startAngle={90} endAngle={-270}>
                                                {donut.map((d) => <Cell key={d.key} fill={STATUS_META[d.key].color} />)}
                                            </Pie>
                                            <Tooltip formatter={(v: any, _n: any, p: any) => [`${v} parts`, STATUS_META[p.payload.key as Status].label]} />
                                        </PieChart>
                                    </ResponsiveContainer>
                                    <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                                        <span className="text-3xl font-extrabold leading-none">{k.health_pct}%</span>
                                        <span className="mt-1 text-[10px] uppercase tracking-wide text-white/60">healthy</span>
                                    </div>
                                </div>
                                <ul className="min-w-0 flex-1 space-y-2.5 text-sm">
                                    {donut.map((d) => {
                                        const m = STATUS_META[d.key];
                                        const Icon = m.icon;
                                        return (
                                            <li key={d.key} className="flex items-center gap-2">
                                                <Icon size={15} style={{ color: m.color }} aria-hidden />
                                                <span className="flex-1 truncate text-white/80">{m.label}</span>
                                                <b className="tabular-nums">{nf(d.value)}</b>
                                            </li>
                                        );
                                    })}
                                </ul>
                            </div>
                        </section>

                        {/* Weekly movement */}
                        <Card
                            className="lg:col-span-2"
                            title="Stock movement"
                            sub="Units received vs moved out, per week · last 8 weeks"
                            right={
                                <button onClick={() => setTableView((v) => !v)}
                                    className="flex items-center gap-1 rounded-full border border-gray-200 px-2.5 py-1 text-[11px] font-semibold text-[#14151a] hover:bg-gray-50"
                                    aria-pressed={tableView}>
                                    {tableView ? <BarChart3 size={12} /> : <Table2 size={12} />}{tableView ? "Chart" : "Table"}
                                </button>
                            }
                        >
                            <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[#14151a]">
                                <span className="flex items-center gap-1.5"><i className="h-2.5 w-2.5 rounded-sm" style={{ background: C.received }} />Received</span>
                                <span className="flex items-center gap-1.5"><i className="h-2.5 w-2.5 rounded-sm" style={{ background: C.out }} />Moved out</span>
                            </div>
                            {moved === 0 ? (
                                <div className="flex h-48 flex-col items-center justify-center rounded-xl bg-gray-50 px-4 text-center">
                                    <TrendingUp size={22} className="mb-2 text-gray-400" />
                                    <p className="text-sm font-semibold text-[#14151a]">No stock movement in the last 8 weeks</p>
                                    <p className="mt-1 max-w-sm text-xs text-[#666]">When you add or remove units, receive goods or raise proforma invoices, the weekly bars appear here.</p>
                                </div>
                            ) : tableView ? (
                                <div className="max-h-48 overflow-auto">
                                    <table className="w-full text-xs">
                                        <thead><tr className="text-left text-[#666]"><th className="py-1 font-semibold">Week of</th><th className="py-1 text-right font-semibold">Received</th><th className="py-1 text-right font-semibold">Moved out</th></tr></thead>
                                        <tbody>{data.weekly.map((w: any) => (
                                            <tr key={w.label} className="border-t border-gray-100"><td className="py-1">{w.label}</td><td className="py-1 text-right tabular-nums">{nf(w.received)}</td><td className="py-1 text-right tabular-nums">{nf(w.out)}</td></tr>
                                        ))}</tbody>
                                    </table>
                                </div>
                            ) : (
                                <div className="h-48">
                                    <ResponsiveContainer width="100%" height="100%">
                                        <BarChart data={data.weekly} barGap={2} margin={{ top: 6, right: 4, left: -18, bottom: 0 }}>
                                            <CartesianGrid vertical={false} stroke={C.grid} />
                                            <XAxis dataKey="label" tickLine={false} axisLine={false} tick={{ fill: C.ink2, fontSize: 11 }} />
                                            <YAxis allowDecimals={false} tickLine={false} axisLine={false} tick={{ fill: C.ink2, fontSize: 11 }} />
                                            <Tooltip content={<MoveTooltip />} cursor={{ fill: "rgba(20,21,26,0.05)" }} />
                                            <Bar dataKey="received" fill={C.received} radius={[4, 4, 0, 0]} maxBarSize={18} />
                                            <Bar dataKey="out" fill={C.out} radius={[4, 4, 0, 0]} maxBarSize={18} />
                                        </BarChart>
                                    </ResponsiveContainer>
                                </div>
                            )}
                        </Card>
                    </div>

                    <div className="grid gap-3 lg:grid-cols-3 [&>*]:min-w-0">
                        {/* Category stock */}
                        <Card title="Stock by category" sub="Units on hand · red number = parts needing attention">
                            <ul className="space-y-2.5">
                                {data.categories.map((c: any) => (
                                    <li key={c.name}>
                                        <div className="mb-1 flex items-baseline justify-between gap-2 text-xs">
                                            <span className="truncate font-semibold text-[#14151a]" title={c.name}>{c.name}</span>
                                            <span className="shrink-0 tabular-nums text-[#666]">
                                                {nf(c.units)} units{c.attention > 0 && <b className="ml-1.5 text-[#dc3c3d]">{c.attention}!</b>}
                                            </span>
                                        </div>
                                        <div className="h-2 overflow-hidden rounded-full bg-gray-100">
                                            <div className="h-full rounded-full" style={{ width: `${Math.max(2, (c.units / catMax) * 100)}%`, background: C.received }} />
                                        </div>
                                    </li>
                                ))}
                            </ul>
                        </Card>

                        {/* Fast movers */}
                        <Card className="lg:col-span-2" title="Fast movers" sub="Most units moved out in the last 4 weeks">
                            {data.movers.length === 0 ? (
                                <p className="rounded-xl bg-gray-50 p-4 text-center text-xs text-[#666]">No parts have moved yet. Fast movers appear once stock goes out.</p>
                            ) : (
                                <ul className="divide-y divide-gray-100">
                                    {data.movers.map((m: any) => (
                                        <li key={m.product_id} className="flex items-center gap-3 py-2">
                                            <PartThumb src={m.thumbnail_url} alt={m.name} className="h-10 w-10 shrink-0 rounded-lg" />
                                            <div className="min-w-0 flex-1">
                                                <p className="truncate text-sm font-semibold text-[#14151a]">{m.name}</p>
                                                <p className="truncate font-mono text-[11px] text-[#666]">{m.part_number ? `${m.part_number} · ` : ""}{m.sku}</p>
                                            </div>
                                            <Spark data={m.series} />
                                            <div className="w-20 text-right">
                                                <p className="text-sm font-extrabold tabular-nums text-[#14151a]">{nf(m.out_4w)}</p>
                                                <p className="text-[11px] text-[#666]">{nf(m.on_hand)} left</p>
                                            </div>
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </Card>
                    </div>

                    {/* Replenishment radar */}
                    <section className="admin-card min-w-0 max-w-full overflow-hidden">
                        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 px-4 py-3 sm:px-5">
                            <div>
                                <h3 className="text-sm font-bold text-[#14151a]">Replenishment radar</h3>
                                <p className="text-xs text-[#666]">What to re-order first — parts people are buying come first, then the rest that are out or low</p>
                            </div>
                            <span className="rounded-full bg-[#14151a] px-2.5 py-1 text-[11px] font-semibold text-white">{data.radar.length} to act on</span>
                        </header>
                        {data.radar.length === 0 ? (
                            <p className="p-8 text-center text-sm text-[#666]">Nothing needs re-ordering right now. 🎉</p>
                        ) : (
                            <div className="overflow-x-auto">
                                <table className="w-full min-w-[860px] text-sm">
                                    <thead>
                                        <tr className="bg-gray-50/80 text-left text-[11px] font-semibold uppercase tracking-wide text-[#666]">
                                            <th className="px-4 py-2.5">Part</th>
                                            <th className="px-3 py-2.5">Moved out (8 wks)</th>
                                            <th className="px-3 py-2.5">Stock vs reorder level</th>
                                            <th className="px-3 py-2.5">Sell-through</th>
                                            <th className="px-3 py-2.5 text-center">Days of cover</th>
                                            <th className="px-3 py-2.5 text-center">Suggested order</th>
                                            <th className="px-3 py-2.5 text-center">Status</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-gray-100">
                                        {data.radar.map((r: any) => {
                                            const m = STATUS_META[r.status as Status];
                                            const Icon = m.icon;
                                            const full = Math.max(r.reorder_point * 2, 1);
                                            const fill = Math.min(100, (r.on_hand / full) * 100);
                                            const cover = r.cover_days;
                                            return (
                                                <tr key={r.product_id} className="cursor-pointer transition-colors hover:bg-blue-50/40"
                                                    onClick={() => onPickPart?.(r.sku)} title="Show this part in the table below">
                                                    <td className="px-4 py-2.5">
                                                        <div className="flex items-center gap-3">
                                                            <PartThumb src={r.thumbnail_url} alt={r.name} className="h-10 w-10 shrink-0 rounded-lg" />
                                                            <div className="min-w-0">
                                                                <p className="line-clamp-1 font-semibold text-[#14151a]">{r.name}</p>
                                                                <p className="truncate font-mono text-[11px] text-[#666]">{r.part_number ? `${r.part_number} · ` : ""}{r.sku}</p>
                                                            </div>
                                                        </div>
                                                    </td>
                                                    <td className="px-3 py-2.5">
                                                        <div className="flex items-center gap-2">
                                                            <Spark data={r.series} />
                                                            <span className="w-8 text-xs font-bold tabular-nums text-[#14151a]">{r.out_4w}</span>
                                                        </div>
                                                    </td>
                                                    <td className="px-3 py-2.5">
                                                        <div className="relative h-2.5 w-36 rounded-full bg-gray-100" role="img"
                                                            aria-label={`${r.on_hand} on hand, reorder level ${r.reorder_point}`}>
                                                            <div className="h-full rounded-full" style={{ width: `${fill}%`, background: m.color }} />
                                                            <span className="absolute -top-1 w-0.5 bg-[#14151a]" style={{ left: "50%", height: 18 }} title={`Reorder level ${r.reorder_point}`} />
                                                        </div>
                                                        <p className="mt-1 text-[11px] tabular-nums text-[#666]"><b className="text-[#14151a]">{nf(r.on_hand)}</b> on hand · reorder at {r.reorder_point}</p>
                                                    </td>
                                                    <td className="px-3 py-2.5">
                                                        <div className="flex items-center gap-2">
                                                            <div className="h-2 w-20 overflow-hidden rounded-full bg-gray-100">
                                                                <div className="h-full rounded-full" style={{ width: `${r.sell_through_pct}%`, background: C.received }} />
                                                            </div>
                                                            <span className="w-9 text-xs font-bold tabular-nums text-[#14151a]">{r.sell_through_pct}%</span>
                                                        </div>
                                                    </td>
                                                    <td className="px-3 py-2.5 text-center">
                                                        {cover === null ? <span className="text-[#999]" title="No recent movement to measure against">—</span>
                                                            : <span className={`font-bold tabular-nums ${cover <= 7 ? "text-[#dc3c3d]" : "text-[#14151a]"}`}>{cover} d</span>}
                                                    </td>
                                                    <td className="px-3 py-2.5 text-center">
                                                        {r.suggested_qty > 0
                                                            ? <span className="rounded-lg bg-[#14151a] px-2 py-1 text-xs font-bold text-white">+{nf(r.suggested_qty)}</span>
                                                            : <span className="text-[#999]">—</span>}
                                                    </td>
                                                    <td className="px-3 py-2.5 text-center">
                                                        <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-1 text-[11px] font-semibold ring-1 ${m.pill}`}>
                                                            <Icon size={12} aria-hidden />{m.label}
                                                        </span>
                                                    </td>
                                                </tr>
                                            );
                                        })}
                                    </tbody>
                                </table>
                            </div>
                        )}
                        <p className="border-t border-gray-100 bg-gray-50/60 px-4 py-2 text-[11px] text-[#666] sm:px-5">
                            Sell-through = units moved out ÷ (moved out + on hand), last 4 weeks. Days of cover = stock ÷ average daily movement. Suggested order brings stock up to twice the reorder level or a month of demand, whichever is higher.
                        </p>
                    </section>
                </>
            ))}
        </div>
    );
}
