"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import {
    Area, AreaChart, Bar, BarChart, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";
import {
    AlertTriangle, ArrowUpRight, ChevronLeft, ChevronRight, Download, FileText, FileSpreadsheet, Loader2, PackageX, SlidersHorizontal,
} from "lucide-react";
import toast from "react-hot-toast";
import { analyticsApi } from "@/lib/api";
import { downloadBlob } from "@/lib/file-export";
import { useAuthStore } from "@/stores";
import PartThumb from "@/components/admin/PartThumb";
import OverviewSections from "@/components/admin/OverviewSections";

// ── formatting ──────────────────────────────────────────────────────────────
// Every money figure from /analytics/dashboard is already whole shillings /
// whole dollars (see the MONEY CONVENTION in backend/app/analytics/router.py),
// so nothing here divides by 100.
const nf = new Intl.NumberFormat("en-KE");
const compact = new Intl.NumberFormat("en-KE", { notation: "compact", maximumFractionDigits: 2 });
const kes = (n: number | undefined | null) => `KSh ${nf.format(Math.round(Number(n ?? 0)))}`;
const kesCompact = (n: number | undefined | null) => `KSh ${compact.format(Number(n ?? 0))}`;
const usd = (n: number | undefined | null) => `$${nf.format(Math.round(Number(n ?? 0)))}`;

const INK = "#14151a";
const ORANGE = "#ff3d00";
const PALETTE = [INK, ORANGE, "#8b8f97", "#c4c7cd", "#e6e8eb", "#ffb199"];

const STOCK_STYLE: Record<string, { label: string; cls: string }> = {
    in_stock: { label: "In stock", cls: "bg-emerald-50 text-emerald-700" },
    low_stock: { label: "Low", cls: "bg-amber-50 text-amber-700" },
    out_of_stock: { label: "Out", cls: "bg-red-50 text-red-600" },
};

// ── small building blocks ───────────────────────────────────────────────────
// ── greeting from the DEVICE clock ──────────────────────────────────────────
// Uses the local time of whatever device has the app open (browser tab or
// installed app). Computed after mount so server-rendering never bakes in the
// server's timezone, and re-checked every 30s so it flips while the app is open.
//   05:00–11:59 morning · 12:00–16:59 afternoon · 17:00–20:59 evening
//   21:00–04:59 night (so just after midnight is "night", never "morning")
function greetingFor(hour: number): string {
    if (hour >= 5 && hour < 12) return "morning";
    if (hour >= 12 && hour < 17) return "afternoon";
    if (hour >= 17 && hour < 21) return "evening";
    return "night";
}
function useGreeting(): string {
    const [g, setG] = useState("day");
    useEffect(() => {
        const tick = () => setG(greetingFor(new Date().getHours()));
        tick();
        const id = window.setInterval(tick, 30_000);
        const onVis = () => { if (document.visibilityState === "visible") tick(); };
        document.addEventListener("visibilitychange", onVis);
        window.addEventListener("focus", tick);
        return () => {
            window.clearInterval(id);
            document.removeEventListener("visibilitychange", onVis);
            window.removeEventListener("focus", tick);
        };
    }, []);
    return g;
}

// ── swipeable headline figure (dark card) ───────────────────────────────────
type Slide = { label: string; value: string; badge?: string; sub: string; trend?: { delta: number; text: string } };
function SwipeFigure({ slides, loading }: { slides: Slide[]; loading: boolean }) {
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
    };
    return (
        <div
            data-testid="swipe-figure"
            className="select-none outline-none"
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
                                <span>{sl.label}</span>
                                <SlidersHorizontal size={14} className="opacity-60" />
                            </div>
                            {loading ? <Skeleton className="mt-3 h-10 w-40 !bg-white/10" /> : (
                                <p className="mt-2 text-[34px] font-semibold leading-none tracking-tight">
                                    {sl.value}
                                    {sl.badge && <span className="ml-2 align-middle text-[11px] font-medium text-emerald-400">{sl.badge}</span>}
                                </p>
                            )}
                            <p className="mt-1.5 text-[11px] text-white/60">{sl.sub}</p>
                            {sl.trend && !loading && (
                                <p className={`mt-1 text-[11px] font-semibold ${sl.trend.delta > 0 ? "text-emerald-400" : sl.trend.delta < 0 ? "text-red-400" : "text-white/50"}`}>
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
                                className={`h-1.5 rounded-full transition-all ${k === i ? "w-5 bg-white" : "w-1.5 bg-white/35"}`} />
                        ))}
                        <span className="ml-2 text-[10px] text-white/45">swipe</span>
                    </div>
                    <div className="flex items-center gap-1">
                        <button type="button" aria-label="Previous" onClick={() => go(i - 1)} className="rounded-full p-1 text-white/60 hover:bg-white/10 hover:text-white"><ChevronLeft size={14} /></button>
                        <button type="button" aria-label="Next" onClick={() => go(i + 1)} className="rounded-full p-1 text-white/60 hover:bg-white/10 hover:text-white"><ChevronRight size={14} /></button>
                    </div>
                </div>
            )}
        </div>
    );
}

function CardShell({ children, className = "" }: { children: React.ReactNode; className?: string }) {
    return <div className={`rounded-[28px] p-5 ${className}`}>{children}</div>;
}

function Skeleton({ className = "" }: { className?: string }) {
    return <div className={`animate-pulse rounded-2xl bg-black/5 ${className}`} />;
}

function SegmentedToggle<T extends string>({
    value, onChange, options, dark = false,
}: { value: T; onChange: (v: T) => void; options: { id: T; label: string }[]; dark?: boolean }) {
    return (
        <div className={`flex rounded-xl p-1 text-[11px] font-medium ${dark ? "bg-white/10" : "bg-[#f1f2f4]"}`}>
            {options.map((o) => (
                <button
                    key={o.id}
                    onClick={() => onChange(o.id)}
                    className={`flex-1 rounded-lg px-3 py-1.5 transition-colors ${value === o.id ? "bg-[#ff3d00] text-white" : dark ? "text-white/70" : "text-[#4b5058]"
                        }`}
                >
                    {o.label}
                </button>
            ))}
        </div>
    );
}

export default function AdminOverviewPage() {
    const { user } = useAuthStore();
    const [catMode, setCatMode] = useState<"units" | "value">("units");
    const [exporting, setExporting] = useState(false);

    const { data, isLoading, isError, error } = useQuery({
        queryKey: ["admin-dashboard"],
        queryFn: () => analyticsApi.dashboard().then((r) => r.data),
        refetchInterval: 60_000,
    });

    const privileged: boolean = !!data?.privileged;
    const parts = data?.parts;
    const proforma = data?.proforma;
    const money = data?.money;
    const monthly: any[] = data?.monthly_movement ?? [];
    const categories: any[] = data?.categories ?? [];

    const greeting = useGreeting();

    const unitsOnHand = parts?.units_on_hand ?? 0;
    const du = Number(parts?.units_change_30d ?? 0);
    const unitsTrend = { delta: du, text: du === 0 ? "No change in stock in the last 30 days" : `${du > 0 ? "+" : "−"}${nf.format(Math.abs(du))} units in the last 30 days` };
    const dv = Number(money?.stock_value_change_30d_kes ?? 0);
    const valueTrend = { delta: dv, text: dv === 0 ? "No change in value in the last 30 days" : `${dv > 0 ? "+" : "−"}${kesCompact(Math.abs(dv))} in the last 30 days` };
    const dashSlides: Slide[] = [
        {
            label: "Total parts",
            value: nf.format(parts?.total ?? 0),
            badge: `${nf.format(parts?.in_stock ?? 0)} in stock`,
            sub: `${nf.format(parts?.low_stock ?? 0)} low · ${nf.format(parts?.out_of_stock ?? 0)} out of stock · ${nf.format(unitsOnHand)} units`,
            trend: unitsTrend,
        },
        privileged
            ? {
                label: "Total stock value",
                value: kesCompact(money?.stock_value_kes),
                sub: `${kes(money?.stock_value_kes)} · ${usd(money?.stock_cost_usd)} at cost`,
                trend: valueTrend,
            }
            : {
                label: "Units on hand",
                value: nf.format(unitsOnHand),
                sub: `across ${nf.format(parts?.total ?? 0)} parts in the catalogue`,
                trend: unitsTrend,
            },
    ];

    const donut = useMemo(() => {
        const key = catMode === "value" && privileged ? "value_kes" : "units";
        const top = categories.slice().sort((a, b) => (b[key] ?? 0) - (a[key] ?? 0));
        const head = top.slice(0, 5);
        const rest = top.slice(5).reduce((s, c) => s + (c[key] ?? 0), 0);
        const rows = [...head.map((c) => ({ name: c.name, value: c[key] ?? 0 })), ...(rest > 0 ? [{ name: "Other", value: rest }] : [])];
        const total = rows.reduce((s, r) => s + r.value, 0) || 1;
        return rows.map((r, i) => ({ ...r, pct: Math.round((r.value / total) * 100), color: PALETTE[i % PALETTE.length] }));
    }, [categories, catMode, privileged]);

    const openPct = proforma?.total ? Math.round((proforma.open_count / proforma.total) * 100) : 0;
    const convertedPct = proforma?.total ? 100 - openPct : 0;
    const weekdays: any[] = proforma?.weekday_last_30d ?? [];
    const maxWeekday = Math.max(1, ...weekdays.map((w) => w.count));
    const attention = (parts?.low_stock ?? 0) + (parts?.out_of_stock ?? 0);
    const currentMonth = monthly[monthly.length - 1]?.month;
    const hasMovement = monthly.some((m) => m.received || m.out);

    const stockHealth = [
        { id: "in_stock", label: "In stock", value: parts?.in_stock ?? 0, color: INK },
        { id: "low_stock", label: "Low", value: parts?.low_stock ?? 0, color: ORANGE },
        { id: "out_of_stock", label: "Out", value: parts?.out_of_stock ?? 0, color: "#8b8f97" },
    ];
    const stockMax = Math.max(1, ...stockHealth.map((s) => s.value));
    const total = parts?.total ?? 0;

    const handleExport = async () => {
        setExporting(true);
        try {
            if (privileged) downloadBlob(await analyticsApi.summaryExcelBlob(), "printex-statistics.xlsx");
            else downloadBlob(await analyticsApi.stockStatusExcelBlob(), "printex-stock-status.xlsx");
            toast.success("Statistics exported");
        } catch {
            toast.error("Couldn't export the statistics");
        } finally {
            setExporting(false);
        }
    };

    if (isError) {
        return (
            <div className="rounded-[28px] bg-white p-10 text-center">
                <AlertTriangle className="mx-auto mb-3 text-red-400" />
                <p className="font-semibold text-[#14151a]">The dashboard couldn't load</p>
                <p className="mt-1 text-sm text-[#6b7078]">
                    {(error as any)?.response?.data?.detail || (error as any)?.message || "Check that the backend is running."}
                </p>
            </div>
        );
    }

    return (
        <div className="mx-auto max-w-[1800px] space-y-5">
            <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                    <h1 className="text-2xl font-bold tracking-tight text-[#14151a]">
                        Good {greeting}, {user?.full_name?.split(" ")[0]}
                    </h1>
                    <p className="mt-0.5 text-sm text-[#6b7078]">
                        {privileged ? "Whole-business view" : "Your stock & quotes at a glance"} · updated live
                    </p>
                </div>
                <Link
                    href="/admin/proforma-invoices"
                    className="inline-flex items-center gap-2 rounded-2xl bg-[#14151a] px-4 py-2.5 text-sm font-semibold text-white shadow-lg shadow-black/10 transition hover:bg-[#2a2c33]"
                >
                    <FileText size={15} /> New proforma invoice
                </Link>
            </div>

            <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_360px]">
                {/* ───────────── left column ───────────── */}
                <div className="space-y-5 min-w-0">
                    {/* stat trio */}
                    <div className="grid gap-4 md:grid-cols-3">
                        {/* dark card */}
                        <CardShell className="bg-[#1b1c20] text-white">
                            <SwipeFigure loading={isLoading} slides={dashSlides} />
                            <div className="mt-4 h-[84px] -mx-2">
                                <ResponsiveContainer width="100%" height="100%">
                                    <AreaChart data={monthly}>
                                        <defs>
                                            <linearGradient id="gArea" x1="0" y1="0" x2="0" y2="1">
                                                <stop offset="0" stopColor="#fff" stopOpacity=".28" />
                                                <stop offset="1" stopColor="#fff" stopOpacity="0" />
                                            </linearGradient>
                                        </defs>
                                        <Tooltip
                                            cursor={{ stroke: "#fff", strokeOpacity: 0.4 }}
                                            contentStyle={{ background: "#fff", border: 0, borderRadius: 10, fontSize: 11, color: INK }}
                                            formatter={(v: any) => [`${v} units`, "Received"]}
                                            labelFormatter={(l: any) => String(l)}
                                        />
                                        <XAxis dataKey="label" hide />
                                        <Area type="monotone" dataKey="received" stroke="#fff" strokeWidth={1.6} fill="url(#gArea)" />
                                    </AreaChart>
                                </ResponsiveContainer>
                            </div>
                            <div className="mt-1 flex justify-between px-1 font-mono text-[10px] text-white/50">
                                <span>{monthly[0]?.label}</span><span>{monthly[Math.floor(monthly.length / 2)]?.label}</span><span>{monthly[monthly.length - 1]?.label}</span>
                            </div>
                        </CardShell>

                        {/* orange card */}
                        <CardShell className="bg-[#ff3d00] text-white">
                            <div className="flex items-start justify-between text-sm text-white/90">
                                <span>Proforma invoices</span>
                                <SlidersHorizontal size={14} className="opacity-70" />
                            </div>
                            {isLoading ? <Skeleton className="mt-3 h-10 w-32 !bg-white/20" /> : (
                                <p className="mt-2 text-[34px] font-semibold leading-none tracking-tight">
                                    {nf.format(proforma?.total ?? 0)}
                                    <span className="ml-2 align-middle text-[11px] font-medium text-white/85">
                                        {proforma?.converted_count ?? 0} converted
                                    </span>
                                </p>
                            )}
                            <p className="mt-1.5 text-[11px] text-white/80">
                                {privileged ? "Raised by every secretary" : "Raised by you"}
                            </p>
                            <div className="mt-5 flex h-[66px] overflow-hidden rounded-xl text-[13px] font-semibold">
                                <div className="flex items-end bg-white px-3 pb-2 text-[#14151a]" style={{ width: `${Math.max(openPct, proforma?.total ? 18 : 50)}%` }}>
                                    {openPct}%
                                </div>
                                <div className="flex flex-1 items-end bg-[#14151a] px-3 pb-2 text-white/90">
                                    {convertedPct}%
                                </div>
                            </div>
                            <div className="mt-2 flex justify-between text-[11px] text-white/85">
                                <span className="flex items-center gap-1.5"><i className="h-1.5 w-1.5 rounded-full bg-white" /> Open</span>
                                <span className="flex items-center gap-1.5"><i className="h-1.5 w-1.5 rounded-full bg-[#14151a]" /> Converted</span>
                            </div>
                        </CardShell>

                        {/* grey card */}
                        <CardShell className="bg-[#dcdde0] text-[#14151a]">
                            <div className="flex items-start justify-between text-sm text-[#4b5058]">
                                <span>{privileged ? "Pending payments" : "Needs attention"}</span>
                                <SlidersHorizontal size={14} className="opacity-60" />
                            </div>
                            {isLoading ? <Skeleton className="mt-3 h-10 w-36" /> : (
                                <p className="mt-2 text-[34px] font-semibold leading-none tracking-tight">
                                    {privileged ? kesCompact(money?.pending_payments_kes) : nf.format(attention)}
                                    <span className="ml-2 align-middle text-[11px] font-medium text-[#ff3d00]">
                                        {privileged ? `${money?.pending_payments_count ?? 0} quotes open` : `${parts?.out_of_stock ?? 0} out`}
                                    </span>
                                </p>
                            )}
                            <p className="mt-1.5 text-[11px] text-[#6b7078]">
                                {privileged ? "Sent / accepted, not yet converted" : "Low or out-of-stock parts"}
                            </p>
                            <div className="mt-4 flex h-[78px] items-end gap-1.5">
                                {weekdays.map((w) => (
                                    <div key={w.label} className="flex flex-1 flex-col items-center gap-1">
                                        <div
                                            className="w-full rounded-md"
                                            style={{
                                                height: `${8 + (w.count / maxWeekday) * 56}px`,
                                                background: w.count ? INK : "repeating-linear-gradient(135deg,#bfc2c8 0 2px,#dcdde0 2px 5px)",
                                            }}
                                            title={`${w.count} quote(s)`}
                                        />
                                    </div>
                                ))}
                            </div>
                            <div className="mt-1 flex justify-between font-mono text-[10px] text-[#6b7078]">
                                {weekdays.map((w) => <span key={w.label} className="flex-1 text-center">{w.label}</span>)}
                            </div>
                        </CardShell>
                    </div>

                    {/* movement chart */}
                    <CardShell className="bg-white shadow-[0_1px_2px_rgba(20,21,26,.04)]">
                        <div className="flex items-center justify-between">
                            <h2 className="text-[15px] font-semibold text-[#14151a]">Stock movement</h2>
                            <div className="flex items-center gap-4 text-[11px] text-[#6b7078]">
                                <span className="flex items-center gap-1.5"><i className="inline-block h-2.5 w-2.5 rounded-sm border border-[#14151a]" style={{ background: "repeating-linear-gradient(135deg,#14151a 0 1px,transparent 1px 3px)" }} /> Received</span>
                                <span className="flex items-center gap-1.5"><i className="inline-block h-2.5 w-2.5 rounded-sm bg-[#14151a]" /> Out</span>
                            </div>
                        </div>
                        <div className="relative mt-3 h-[250px]">
                            {isLoading ? <Skeleton className="h-full w-full" /> : (
                                <ResponsiveContainer width="100%" height="100%">
                                    <BarChart data={monthly} barCategoryGap="22%" margin={{ top: 8, right: 4, left: -22, bottom: 0 }}>
                                        <defs>
                                            <pattern id="hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                                                <rect width="6" height="6" fill="#fff" />
                                                <line x1="0" y1="0" x2="0" y2="6" stroke={INK} strokeWidth="2" />
                                            </pattern>
                                        </defs>
                                        <XAxis dataKey="label" tickLine={false} axisLine={false} tick={{ fontSize: 11, fill: "#6b7078" }} />
                                        <YAxis tickLine={false} axisLine={false} tick={{ fontSize: 10, fill: "#a0a4ab" }} allowDecimals={false} />
                                        <Tooltip
                                            cursor={{ fill: "rgba(20,21,26,.04)" }}
                                            contentStyle={{ background: INK, border: 0, borderRadius: 12, fontSize: 12, color: "#fff" }}
                                            labelStyle={{ color: "#fff", fontWeight: 600 }}
                                            itemStyle={{ color: "#fff" }}
                                            formatter={(v: any, n: any) => [`${v} units`, n === "received" ? "Received" : "Out"]}
                                        />
                                        <Bar dataKey="out" stackId="a" radius={[0, 0, 4, 4]}>
                                            {monthly.map((m) => <Cell key={m.month} fill={INK} />)}
                                        </Bar>
                                        <Bar dataKey="received" stackId="a" radius={[4, 4, 0, 0]}>
                                            {monthly.map((m) => <Cell key={m.month} fill={m.month === currentMonth ? ORANGE : "url(#hatch)"} stroke={m.month === currentMonth ? ORANGE : INK} strokeWidth={m.month === currentMonth ? 0 : 0.6} />)}
                                        </Bar>
                                    </BarChart>
                                </ResponsiveContainer>
                            )}
                            {!isLoading && !hasMovement && (
                                <p className="pointer-events-none absolute inset-x-0 top-1/3 text-center text-xs text-[#9ca0a8]">
                                    No stock movement recorded yet — receipts, sales and adjustments will appear here.
                                </p>
                            )}
                        </div>
                    </CardShell>

                    {/* top parts */}
                    <CardShell className="bg-white shadow-[0_1px_2px_rgba(20,21,26,.04)]">
                        <div className="flex items-center justify-between">
                            <h2 className="text-[15px] font-semibold text-[#14151a]">Top parts by stock</h2>
                            <Link href="/admin/products" className="rounded-lg p-1.5 text-[#6b7078] hover:bg-[#f1f2f4]" title="Open catalogue"><ArrowUpRight size={16} /></Link>
                        </div>
                        <div className="mt-3 overflow-x-auto">
                            <table className="w-full min-w-[520px] text-sm">
                                <thead>
                                    <tr className="text-left text-[11px] text-[#9ca0a8]">
                                        <th className="pb-2 font-medium">Item</th>
                                        <th className="pb-2 text-right font-medium">Stock</th>
                                        {privileged && <th className="pb-2 text-right font-medium">Cost (USD)</th>}
                                        {privileged && <th className="pb-2 text-right font-medium">Price</th>}
                                        <th className="pb-2 text-right font-medium">Status</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {isLoading && [1, 2, 3, 4].map((i) => (
                                        <tr key={i}><td colSpan={5} className="py-1.5"><Skeleton className="h-10" /></td></tr>
                                    ))}
                                    {(data?.top_parts ?? []).map((p: any) => (
                                        <tr key={p.id} className="border-t border-[#f0f1f3]">
                                            <td className="py-2.5">
                                                <Link href={`/admin/products?open=${p.id}`} className="flex items-center gap-3">
                                                    <PartThumb src={p.thumbnail_url} alt={p.name} className="h-10 w-10 rounded-xl" />
                                                    <span className="min-w-0">
                                                        <span className="block truncate font-medium text-[#14151a]">{p.name}</span>
                                                        <span className="block font-mono text-[11px] text-[#9ca0a8]">{p.part_number || p.sku}</span>
                                                    </span>
                                                </Link>
                                            </td>
                                            <td className="py-2.5 text-right font-semibold tabular-nums">{nf.format(p.quantity_on_hand)}</td>
                                            {privileged && <td className="py-2.5 text-right tabular-nums text-[#6b7078]">${p.buying_price_usd?.toFixed(2)}</td>}
                                            {privileged && <td className="py-2.5 text-right tabular-nums">{kes(p.price_kes)}</td>}
                                            <td className="py-2.5 text-right">
                                                <span className={`rounded-full px-2.5 py-1 text-[11px] font-semibold ${STOCK_STYLE[p.stock_status]?.cls}`}>{STOCK_STYLE[p.stock_status]?.label}</span>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </CardShell>
                </div>

                {/* ───────────── right column ───────────── */}
                <div className="space-y-5">
                    <CardShell className="bg-white shadow-[0_1px_2px_rgba(20,21,26,.04)]">
                        <div className="flex items-center justify-between">
                            <h2 className="text-[15px] font-semibold text-[#14151a]">Top categories</h2>
                            <Link href="/admin/categories" className="rounded-lg p-1.5 text-[#6b7078] hover:bg-[#f1f2f4]" title="Manage categories"><ArrowUpRight size={16} /></Link>
                        </div>
                        <div className="relative mx-auto mt-2 h-[200px] w-[200px]">
                            {isLoading ? <Skeleton className="h-full w-full !rounded-full" /> : (
                                <ResponsiveContainer width="100%" height="100%">
                                    <PieChart>
                                        <Pie data={donut} dataKey="value" nameKey="name" innerRadius={52} outerRadius={92} paddingAngle={2} stroke="none" startAngle={90} endAngle={-270}>
                                            {donut.map((d) => <Cell key={d.name} fill={d.color} />)}
                                        </Pie>
                                        <Tooltip
                                            contentStyle={{ background: INK, border: 0, borderRadius: 10, fontSize: 11, color: "#fff" }}
                                            itemStyle={{ color: "#fff" }}
                                            formatter={(v: any, n: any) => [catMode === "value" && privileged ? kes(v) : `${nf.format(v)} units`, n]}
                                        />
                                    </PieChart>
                                </ResponsiveContainer>
                            )}
                            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                                <span className="text-xl font-semibold text-[#14151a]">{donut[0]?.pct ?? 0}%</span>
                                <span className="max-w-[78px] truncate text-[10px] text-[#9ca0a8]">{donut[0]?.name?.split(",")[0]}</span>
                            </div>
                        </div>
                        <ul className="mt-3 space-y-1.5">
                            {donut.map((d) => (
                                <li key={d.name} className="flex items-center gap-2 text-[12px] text-[#4b5058]">
                                    <i className="h-2 w-2 shrink-0 rounded-full" style={{ background: d.color }} />
                                    <span className="min-w-0 flex-1 truncate">{d.name}</span>
                                    <b className="tabular-nums text-[#14151a]">{d.pct}%</b>
                                </li>
                            ))}
                        </ul>
                        {privileged && (
                            <div className="mt-4">
                                <SegmentedToggle value={catMode} onChange={(v) => setCatMode(v === "value" ? "value" : "units")} options={[{ id: "units", label: "By units" }, { id: "value", label: "By value" }]} />
                            </div>
                        )}
                    </CardShell>

                    <CardShell className="bg-white shadow-[0_1px_2px_rgba(20,21,26,.04)]">
                        <div className="flex items-center justify-between">
                            <h2 className="text-[15px] font-semibold text-[#14151a]">Stock health</h2>
                            <Link href="/admin/inventory" className="rounded-lg p-1.5 text-[#6b7078] hover:bg-[#f1f2f4]" title="Open inventory"><ArrowUpRight size={16} /></Link>
                        </div>
                        <div className="mt-4 flex h-[150px] items-end justify-around gap-3">
                            {stockHealth.map((s) => (
                                <div key={s.id} className="flex flex-1 flex-col items-center gap-1.5">
                                    <span className="text-[11px] font-semibold tabular-nums text-[#14151a]">
                                        {total ? Math.round((s.value / total) * 100) : 0}%
                                    </span>
                                    <div className="w-full max-w-[44px] rounded-t-lg" style={{ height: `${Math.max(6, (s.value / stockMax) * 110)}px`, background: s.color }} />
                                </div>
                            ))}
                        </div>
                        <div className="mt-1 flex justify-around border-t border-[#f0f1f3] pt-2 text-[11px] text-[#6b7078]">
                            {stockHealth.map((s) => <span key={s.id} className="flex-1 text-center">{s.label} · {s.value}</span>)}
                        </div>
                        <div className="mt-4 grid grid-cols-3 gap-1 rounded-xl bg-[#f1f2f4] p-1 text-[11px] font-medium">
                            <Link href="/admin/inventory?status=LOW_STOCK" className="rounded-lg bg-[#ff3d00] py-1.5 text-center text-white">Low</Link>
                            <Link href="/admin/inventory?status=OUT_OF_STOCK" className="rounded-lg py-1.5 text-center text-[#4b5058]">Out</Link>
                            <Link href="/admin/inventory" className="rounded-lg py-1.5 text-center text-[#4b5058]">All</Link>
                        </div>
                    </CardShell>

                    {privileged && (proforma?.recent?.length ?? 0) > 0 && (
                        <CardShell className="bg-white shadow-[0_1px_2px_rgba(20,21,26,.04)]">
                            <h2 className="text-[15px] font-semibold text-[#14151a]">Recent proformas</h2>
                            <ul className="mt-2 divide-y divide-[#f0f1f3]">
                                {proforma.recent.map((p: any) => (
                                    <li key={p.id} className="flex items-center justify-between py-2 text-[12px]">
                                        <span className="min-w-0"><b className="block text-[#14151a]">{p.pi_number}</b><span className="block truncate text-[#9ca0a8]">{p.customer_name}</span></span>
                                        <span className="text-right"><b className="block tabular-nums">{kes(p.total_kes)}</b><span className="capitalize text-[#9ca0a8]">{p.status}</span></span>
                                    </li>
                                ))}
                            </ul>
                        </CardShell>
                    )}

                    <button
                        onClick={handleExport}
                        disabled={exporting}
                        className="flex w-full items-center justify-center gap-2 rounded-[22px] bg-[#14151a] py-4 text-sm font-semibold text-white shadow-lg shadow-black/10 transition hover:bg-[#2a2c33] disabled:opacity-60"
                    >
                        {exporting ? <Loader2 size={15} className="animate-spin" /> : privileged ? <FileSpreadsheet size={15} /> : <Download size={15} />}
                        Export statistics
                    </button>
                    {!privileged && (
                        <p className="flex items-center gap-1.5 px-2 text-[11px] text-[#9ca0a8]">
                            <PackageX size={12} /> Prices, costs and business totals are visible to directors and administrators only.
                        </p>
                    )}
                </div>
            </div>

            {/* Orders, stock status, full analytics and customer purchases —
                the original Overview sections, gated by role exactly as before. */}
            <OverviewSections />
        </div>
    );
}
