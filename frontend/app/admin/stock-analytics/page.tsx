"use client";
/**
 * Analytics — open to super admin, director and secretary.
 *
 * Money (stock value, prices) is only ever returned by the API for director /
 * super admin, so a secretary sees the same page with quantities only.
 *
 *  • Click "Parts needing attention", or the In stock / Low / Out of stock bars,
 *    to open a photo list of exactly those parts, with Excel / PDF / Print.
 *  • "Export statistics" downloads everything as an Excel sheet with out of
 *    stock rows red, low stock yellow and in stock green.
 *  • Stock movement can be viewed for 24 hours up to a year.
 */
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { Bar, BarChart, Cell, Line, LineChart, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { ArrowUpRight, ChevronDown, Download, FileSpreadsheet, FileText, Loader2, Printer, Search, X } from "lucide-react";
import toast from "react-hot-toast";
import { analyticsApi } from "@/lib/api";
import { downloadBlob, printPdfBlob } from "@/lib/file-export";
import SharePdfButton from "@/components/admin/SharePdfButton";
import { useAdminBranchStore } from "@/stores";
import PartThumb from "@/components/admin/PartThumb";
import DemandAnalytics from "@/components/admin/DemandAnalytics";
import SwipeFigure, { type Slide } from "@/components/admin/SwipeFigure";
import UsdRateControl from "@/components/admin/UsdRateControl";
import { kshFromUsd, useUsdRate } from "@/lib/usdRate";

const INK = "#14151a";
const LAV = "#d8d3f5";
const LAV_MID = "#b8aeee";
const PURPLE = "#8a78d9";
const DONUT = [INK, "#a89be8", "#d8d3f5", "#8a78d9", "#c4c7cd", "#ece9fb"];
// Stock-status colours, used identically on screen, in Excel and in the PDF.
const ST = {
    out_of_stock: { label: "Out of stock", bar: "#e5484d", pill: "bg-[#ffd6d6] text-[#9c0006]" },
    low_stock: { label: "Low stock", bar: "#f5b800", pill: "bg-[#fff1b8] text-[#7f6000]" },
    in_stock: { label: "In stock", bar: "#2fb457", pill: "bg-[#d4f1db] text-[#006100]" },
} as const;
type Status = keyof typeof ST;
type Filter = "all" | "attention" | "low" | "out" | "in";

const FILTER_LABEL: Record<Filter, string> = {
    attention: "Needs attention", low: "Low stock", out: "Out of stock", in: "In stock", all: "All parts",
};
const RANGES = [
    { id: "24h", label: "Last 24 hours" }, { id: "1m", label: "Last month" }, { id: "2m", label: "Last 2 months" },
    { id: "3m", label: "Last 3 months" }, { id: "6m", label: "Last 6 months" }, { id: "1y", label: "Last year" },
    { id: "ytd", label: "This year" },
] as const;
const REASON: Record<string, string> = {
    goods_received: "Received", stock_take: "Adjusted", sale: "Sold", return: "Return", damage: "Written off", opening_balance: "Opening stock",
};

const nf = new Intl.NumberFormat("en-KE");
const compact = new Intl.NumberFormat("en-KE", { notation: "compact", maximumFractionDigits: 1 });
const kes = (n: unknown) => `KSh ${nf.format(Math.round(Number(n ?? 0)))}`;
const usdFull = (n: unknown) => `$${new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(Math.round(Number(n ?? 0)))}`;
// Exact dollar figure with cents - used for the stock total so nothing is rounded away.
const usdExact = (n: unknown) => `$${new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(n ?? 0))}`;
const kesC = (n: unknown) => `KSh ${compact.format(Number(n ?? 0))}`;
const matches = (s: Status, f: Filter) => f === "all" || (f === "attention" && s !== "in_stock") || (f === "low" && s === "low_stock") || (f === "out" && s === "out_of_stock") || (f === "in" && s === "in_stock");

function Card({ children, className = "", style }: { children: React.ReactNode; className?: string; style?: React.CSSProperties }) {
    return <section className={`rounded-[26px] p-5 ${className}`} style={style}>{children}</section>;
}
function Skel({ className = "" }: { className?: string }) {
    return <div className={`animate-pulse rounded-2xl bg-black/5 ${className}`} />;
}
function StatusPill({ s }: { s: Status }) {
    return <span className={`inline-block whitespace-nowrap rounded-full px-2.5 py-1 text-[11px] font-semibold ${ST[s].pill}`}>{ST[s].label}</span>;
}

/** Excel / PDF / Print for one list. Files are built by the server so they match the on-screen list exactly. */
function ExportButtons({ filter, branch }: { filter: Filter; branch?: string }) {
    const [busy, setBusy] = useState<"" | "xlsx" | "pdf" | "print">("");
    const params = { status: filter, branch_id: branch || undefined };
    const stamp = new Date().toISOString().slice(0, 10);
    async function run(kind: "xlsx" | "pdf" | "print") {
        setBusy(kind);
        try {
            if (kind === "xlsx") downloadBlob(await analyticsApi.stockReportExcelBlob(params), `printex-stock-${filter}-${stamp}.xlsx`);
            else if (kind === "pdf") downloadBlob(await analyticsApi.stockReportPdfBlob(params), `printex-stock-${filter}-${stamp}.pdf`);
            else printPdfBlob(await analyticsApi.stockReportPdfBlob(params));
        } catch { toast.error("Couldn't prepare that file. Please try again."); }
        finally { setBusy(""); }
    }
    const btn = "flex items-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-semibold transition disabled:opacity-60";
    const icon = (k: typeof busy, I: any) => (busy === k ? <Loader2 size={13} className="animate-spin" /> : <I size={13} />);
    return (
        <div className="flex flex-wrap items-center gap-2">
            <button onClick={() => run("xlsx")} disabled={!!busy} className={`${btn} bg-[#14151a] text-white`}>{icon("xlsx", FileSpreadsheet)} Excel</button>
            <button onClick={() => run("pdf")} disabled={!!busy} className={`${btn} bg-[#ff3d00] text-white`}>{icon("pdf", FileText)} Save as PDF</button>
            <button onClick={() => run("print")} disabled={!!busy} className={`${btn} bg-[#f1f2f4] text-[#14151a]`}>{icon("print", Printer)} Print</button>
            <SharePdfButton getPdf={() => analyticsApi.stockReportPdfBlob(params)} filename={`printex-stock-${filter}-${stamp}.pdf`}
                title={`Printex - ${FILTER_LABEL[filter]}`} />
        </div>
    );
}

/** Tabs for the five filters, with live counts. */
function FilterTabs({ value, onChange, counts }: { value: Filter; onChange: (f: Filter) => void; counts: Record<Filter, number> }) {
    return (
        <div className="no-scrollbar flex max-w-full flex-wrap gap-1.5 rounded-3xl bg-[#f1f2f4] p-1 text-xs font-medium sm:flex-nowrap sm:overflow-x-auto sm:rounded-full">
            {(["attention", "out", "low", "in", "all"] as Filter[]).map((f) => (
                <button key={f} onClick={() => onChange(f)}
                    className={`shrink-0 whitespace-nowrap rounded-full px-3.5 py-2 ${value === f ? "bg-[#14151a] text-white" : "text-[#4b5058] hover:bg-white"}`}>
                    {FILTER_LABEL[f]} <span className={value === f ? "text-white/70" : "text-[#9ca0a8]"}>({counts[f]})</span>
                </button>
            ))}
        </div>
    );
}

function PartRow({ p, showPrice }: { p: any; showPrice: boolean }) {
    return (
        <li>
            <Link href={`/admin/products?open=${p.product_id}`} className="flex items-center gap-3 rounded-2xl px-2 py-2.5 hover:bg-[#f7f7f9]">
                <PartThumb src={p.thumbnail_url} alt={p.name} className="h-14 w-14 shrink-0 rounded-xl" />
                <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold text-[#14151a]">{p.name}</span>
                    <span className="block truncate font-mono text-[11px] text-[#a0a4ab]">{p.part_number ?? p.sku} · {p.category}</span>
                </span>
                <span className="hidden text-right text-xs text-[#6b7078] sm:block">
                    <span className="block"><b className="text-sm text-[#14151a]">{nf.format(p.quantity_on_hand)}</b> on hand</span>
                    <span className="block text-[#a0a4ab]">reorder at {nf.format(p.reorder_point)}</span>
                </span>
                {showPrice && <span className="hidden w-24 text-right text-xs text-[#6b7078] md:block">{p.price_kes ? kes(p.price_kes) : "—"}</span>}
                <span className="flex shrink-0 flex-col items-end gap-1">
                    <StatusPill s={p.status} />
                    <span className="text-[11px] text-[#6b7078] sm:hidden">{nf.format(p.quantity_on_hand)} / {nf.format(p.reorder_point)}</span>
                </span>
            </Link>
        </li>
    );
}

/** Pop-up list of parts (with photos) for one status, with downloads. */
function StockPanel({ items, counts, initial, branch, showPrice, onClose }: {
    items: any[]; counts: Record<Filter, number>; initial: Filter; branch?: string; showPrice: boolean; onClose: () => void;
}) {
    const [filter, setFilter] = useState<Filter>(initial);
    const [q, setQ] = useState("");
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
        document.addEventListener("keydown", onKey);
        const prev = document.body.style.overflow;
        document.body.style.overflow = "hidden";
        return () => { document.removeEventListener("keydown", onKey); document.body.style.overflow = prev; };
    }, [onClose]);
    const rows = useMemo(() => {
        const n = q.trim().toLowerCase();
        return items.filter((p) => matches(p.status, filter) && (!n || `${p.name} ${p.part_number ?? ""} ${p.sku} ${p.category}`.toLowerCase().includes(n)));
    }, [items, filter, q]);
    return (
        <div className="fixed inset-0 z-[60] flex items-end justify-center bg-black/45 p-0 sm:items-center sm:p-6" onClick={onClose}>
            <div role="dialog" aria-modal="true" aria-label={FILTER_LABEL[filter]} onClick={(e) => e.stopPropagation()}
                className="flex max-h-[94vh] w-full max-w-4xl flex-col overflow-hidden rounded-t-[28px] bg-white shadow-2xl sm:rounded-[28px]">
                <div className="flex items-start justify-between gap-3 border-b border-[#f1f2f4] px-5 pb-4 pt-5">
                    <div className="min-w-0">
                        <h2 className="text-xl font-semibold text-[#14151a]">{FILTER_LABEL[filter]}</h2>
                        <p className="text-xs text-[#8b8f97]">{rows.length} part{rows.length === 1 ? "" : "s"} shown</p>
                    </div>
                    <button onClick={onClose} aria-label="Close" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#f1f2f4] text-[#14151a]"><X size={18} /></button>
                </div>
                <div className="space-y-3 px-5 py-3">
                    <FilterTabs value={filter} onChange={setFilter} counts={counts} />
                    <div className="flex flex-wrap items-center justify-between gap-3">
                        <label className="flex min-w-[200px] flex-1 items-center gap-2 rounded-full bg-[#f1f2f4] px-4 py-2.5 text-sm sm:max-w-xs">
                            <Search size={14} className="text-[#8b8f97]" />
                            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search this list"
                                className="w-full bg-transparent outline-none placeholder:text-[#a0a4ab]" />
                        </label>
                        <ExportButtons filter={filter} branch={branch} />
                    </div>
                </div>
                <ul className="min-h-0 flex-1 divide-y divide-[#f1f2f4] overflow-y-auto px-3 pb-4">
                    {rows.length === 0 && <li className="py-14 text-center text-sm text-[#9ca0a8]">No parts in this list.</li>}
                    {rows.map((p) => <PartRow key={p.product_id} p={p} showPrice={showPrice} />)}
                </ul>
            </div>
        </div>
    );
}

export default function StockAnalyticsPage() {
    const branch = useAdminBranchStore((s) => s.selectedBranchId) || undefined;
    const [range, setRange] = useState<(typeof RANGES)[number]["id"]>("ytd");
    const [panel, setPanel] = useState<Filter | null>(null);
    const [tableFilter, setTableFilter] = useState<Filter>("attention");
    const [q, setQ] = useState("");
    const [exporting, setExporting] = useState(false);

    const report = useQuery({
        queryKey: ["sa-report", branch],
        queryFn: () => analyticsApi.stockReport({ status: "all", branch_id: branch }).then((r) => r.data),
        // Stock totals are re-read every 20s (and when you come back to the tab), so a
        // change made on another phone or laptop shows up here without a refresh.
        refetchInterval: 20_000,
        refetchOnWindowFocus: true,
        staleTime: 5_000,
    });
    const trend = useQuery({
        queryKey: ["sa-trend", range, branch],
        queryFn: () => analyticsApi.movementTrend({ range, branch_id: branch }).then((r) => r.data),
        refetchInterval: 60_000,
    });
    const activity = useQuery({
        queryKey: ["sa-activity", branch],
        queryFn: () => analyticsApi.recentActivity({ limit: 5, branch_id: branch }).then((r) => r.data as any[]),
        refetchInterval: 60_000,
    });

    const items: any[] = report.data?.items ?? [];
    const showPrice: boolean = !!report.data?.show_price;
    const c = report.data?.counts ?? { total: 0, in_stock: 0, low_stock: 0, out_of_stock: 0, units: 0, attention: 0 };
    const filterCounts: Record<Filter, number> = { all: c.total, attention: c.attention, low: c.low_stock, out: c.out_of_stock, in: c.in_stock };
    const loading = report.isLoading;
    const pct = (n: number) => (c.total ? Math.round((n / c.total) * 100) : 0);
    // The server adds the rows up (counts.value_kes / cost_usd); the local sum is only a fallback.
    const valueKes = Number(c.value_kes ?? items.reduce((s, p) => s + Number(p.stock_value_kes ?? 0), 0));
    const costUsd = Number(c.cost_usd ?? items.reduce((s, p) => s + Number(p.stock_cost_usd ?? 0), 0));
    const usdRate = useUsdRate(showPrice);
    const costKsh = usdRate === undefined ? undefined : `≈ ${kshFromUsd(costUsd, usdRate)}`;
    const blackSlides: Slide[] = [
        { label: "Total parts", value: nf.format(c.total), badge: `${nf.format(c.in_stock)} in stock`, sub: `${nf.format(c.units)} units on hand` },
        showPrice
            ? { label: "Stock value at selling price", unit: "KES", value: kes(valueKes), sub: `${nf.format(c.units)} units · what the stock sells for` }
            : { label: "Units on hand", value: nf.format(c.units), sub: `across ${nf.format(c.total)} parts` },
        ...(showPrice ? [{ label: "Stock value at cost", unit: "USD" as const, value: usdExact(costUsd), converted: costKsh, sub: `${nf.format(c.units)} units · what the stock cost to buy` }] : []),
    ];
    const purpleSlides: Slide[] = showPrice
        ? [
            { label: "Total stock value at cost", unit: "USD", value: usdExact(costUsd), converted: costKsh, sub: `${nf.format(c.units)} units · quantity x buying price` },
            { label: "Total stock value at selling price", unit: "KES", value: kes(valueKes), sub: `${nf.format(c.units)} units · quantity x selling price` },
        ]
        : [{ label: "Units on hand", value: nf.format(c.units), sub: `across ${nf.format(c.total)} parts` }];

    const buckets: any[] = trend.data?.buckets ?? [];
    const hasMoves = buckets.some((b) => b.received || b.out);
    const peak = buckets.reduce((b, m) => (m.received + m.out > (b?.received ?? 0) + (b?.out ?? 0) ? m : b), buckets[0]);
    const rangeLabel = RANGES.find((r) => r.id === range)?.label ?? "";

    const donut = useMemo(() => {
        const by = new Map<string, number>();
        for (const p of items) by.set(p.category, (by.get(p.category) ?? 0) + Number(p.quantity_on_hand ?? 0));
        const rows = [...by.entries()].map(([name, value]) => ({ name, value })).filter((r) => r.value > 0);
        const sum = rows.reduce((s, r) => s + r.value, 0) || 1;
        return rows.sort((a, b) => b.value - a.value).map((r) => ({ ...r, pct: Math.round((r.value / sum) * 100) }));
    }, [items]);

    const table = useMemo(() => {
        const n = q.trim().toLowerCase();
        return items.filter((p) => matches(p.status, tableFilter) && (!n || `${p.name} ${p.part_number ?? ""} ${p.sku}`.toLowerCase().includes(n)));
    }, [items, tableFilter, q]);

    async function exportEverything() {
        setExporting(true);
        try { downloadBlob(await analyticsApi.stockReportExcelBlob({ status: "all", branch_id: branch }), `printex-stock-statistics-${new Date().toISOString().slice(0, 10)}.xlsx`); }
        catch { toast.error("Couldn't export right now."); }
        finally { setExporting(false); }
    }

    const statusRows: { key: Status; filter: Filter; n: number }[] = [
        { key: "in_stock", filter: "in", n: c.in_stock },
        { key: "low_stock", filter: "low", n: c.low_stock },
        { key: "out_of_stock", filter: "out", n: c.out_of_stock },
    ];
    const miniBars = (
        <div className="mt-3 flex h-14 items-end gap-1.5">
            {donut.slice(0, 6).map((d) => {
                const max = Math.max(...donut.map((x) => x.value), 1);
                return <div key={d.name} title={`${d.name}: ${nf.format(d.value)} units`} className="flex-1 rounded-md"
                    style={{ height: `${Math.max(14, (d.value / max) * 100)}%`, background: d.value === max ? INK : "rgba(255,255,255,.9)" }} />;
            })}
        </div>
    );

    return (
        <div className="space-y-4 pb-10">
            <div className="flex flex-wrap items-end justify-between gap-3 px-1">
                <div>
                    <h1 className="text-[28px] font-semibold leading-tight text-[#14151a] sm:text-[34px]">Stock analytics</h1>
                    <p className="text-sm text-[#8b8f97]">Detailed information about your parts stock</p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    {showPrice && <UsdRateControl />}
                    {showPrice && (
                        <a href="#customer-demand"
                            className="rounded-2xl bg-[#ff3d00] px-4 py-2.5 text-sm font-semibold text-white hover:opacity-90">
                            Customer demand
                        </a>
                    )}
                    {showPrice && (
                        <Link href="/admin/directors/analytics"
                            className="rounded-2xl bg-white px-4 py-2.5 text-sm font-semibold text-[#14151a] ring-1 ring-[#e6e8eb] hover:ring-[#14151a]/30">
                            Detailed reports &amp; ledger
                        </Link>
                    )}
                    <button onClick={exportEverything} disabled={exporting}
                        className="flex items-center gap-2 rounded-2xl bg-[#14151a] px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-60">
                        {exporting ? <Loader2 size={15} className="animate-spin" /> : <Download size={15} />} Export statistics
                    </button>
                    <SharePdfButton getPdf={() => analyticsApi.stockReportPdfBlob({ status: "all", branch_id: branch })}
                        filename={`printex-stock-statistics-${new Date().toISOString().slice(0, 10)}.pdf`} title="Printex stock statistics" iconSize={15}
                        className="flex items-center gap-2 rounded-2xl bg-[#e7f8ee] px-4 py-2.5 text-sm font-semibold text-[#0b6b3a] hover:bg-[#d5f2e1] disabled:opacity-60" />
                </div>
            </div>

            {report.isError && (
                <Card className="bg-white text-sm text-red-600">
                    Couldn&apos;t load stock data. {String((report.error as any)?.response?.data?.message ?? "Check your connection and try again.")}
                </Card>
            )}

            <div className="grid gap-4 xl:grid-cols-12">
                {/* ── Stock movement ─────────────────────────────────── */}
                <Card className="flex flex-col bg-white xl:col-span-8">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                            <h2 className="text-[15px] font-semibold text-[#14151a]">Stock movement</h2>
                            <div className="mt-1 flex flex-wrap gap-x-4 text-[11px] text-[#8b8f97]">
                                <span className="flex items-center gap-1.5"><i className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: LAV }} /> Out</span>
                                <span className="flex items-center gap-1.5">
                                    <i className="inline-block h-2.5 w-2.5 rounded-sm border" style={{ borderColor: LAV_MID, background: `repeating-linear-gradient(135deg,${LAV_MID} 0 1px,#fff 1px 3px)` }} /> Received
                                </span>
                                {trend.data && <span>· {nf.format(trend.data.received)} in · {nf.format(trend.data.out)} out</span>}
                            </div>
                        </div>
                        <label className="relative">
                            <span className="sr-only">Time range</span>
                            <select value={range} onChange={(e) => setRange(e.target.value as any)}
                                className="appearance-none rounded-full border border-[#e6e8eb] bg-white py-1.5 pl-3.5 pr-8 text-xs font-medium text-[#4b5058] outline-none focus:border-[#ff3d00]">
                                {RANGES.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
                            </select>
                            <ChevronDown size={13} className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[#4b5058]" />
                        </label>
                    </div>
                    <div className="relative mt-3 h-[270px] min-h-[270px] flex-1">
                        {trend.isLoading ? <Skel className="h-full w-full" /> : (
                            <ResponsiveContainer width="100%" height="100%">
                                <BarChart data={buckets} barCategoryGap="20%" margin={{ top: 8, right: 4, left: -24, bottom: 0 }}>
                                    <defs>
                                        <pattern id="sa-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                                            <rect width="6" height="6" fill="#fff" />
                                            <line x1="0" y1="0" x2="0" y2="6" stroke={LAV_MID} strokeWidth="2.2" />
                                        </pattern>
                                    </defs>
                                    <XAxis dataKey="label" tickLine={false} axisLine={false} tick={{ fontSize: 11, fill: "#6b7078" }} interval="preserveStartEnd" minTickGap={14} />
                                    <YAxis tickLine={false} axisLine={false} tick={{ fontSize: 10, fill: "#a0a4ab" }} allowDecimals={false} />
                                    <Tooltip cursor={{ fill: "rgba(138,120,217,.07)" }}
                                        content={({ active, payload }: any) => {
                                            if (!active || !payload?.length) return null;
                                            const r = payload[0].payload;
                                            return (
                                                <div className="rounded-xl bg-[#14151a] px-3 py-2 text-[11px] text-white shadow-lg">
                                                    <p className="font-semibold">{r.long}</p>
                                                    <p className="mt-1">Received {nf.format(r.received)}</p>
                                                    <p>Out {nf.format(r.out)}</p>
                                                </div>
                                            );
                                        }} />
                                    <Bar dataKey="out" stackId="a" radius={[0, 0, 6, 6]}>
                                        {buckets.map((m) => <Cell key={m.key} fill={hasMoves && m.key === peak?.key ? PURPLE : LAV} />)}
                                    </Bar>
                                    <Bar dataKey="received" stackId="a" radius={[6, 6, 0, 0]}>
                                        {buckets.map((m) => <Cell key={m.key} fill={hasMoves && m.key === peak?.key ? PURPLE : "url(#sa-hatch)"} />)}
                                    </Bar>
                                </BarChart>
                            </ResponsiveContainer>
                        )}
                        {!trend.isLoading && !hasMoves && (
                            <p className="pointer-events-none absolute inset-x-0 top-1/3 px-6 text-center text-xs text-[#9ca0a8]">
                                No stock moved in this period ({rangeLabel.toLowerCase()}). Try a longer range.
                            </p>
                        )}
                    </div>
                </Card>

                {/* ── Right column ───────────────────────────────────── */}
                <div className="grid gap-4 lg:grid-cols-3 xl:col-span-4 xl:grid-cols-1">
                    <Card className="bg-[#14151a] text-white">
                        <SwipeFigure testId="sa-black-swipe" loading={loading} slides={blackSlides} onActivate={() => setPanel("all")} />
                        <div className="mt-3 space-y-1">
                            {statusRows.map(({ key, filter, n }) => (
                                <button key={key} onClick={() => setPanel(filter)} disabled={loading}
                                    className="block w-full rounded-xl p-1.5 text-left transition hover:bg-white/10" aria-label={`Show ${ST[key].label.toLowerCase()} parts`}>
                                    <span className="flex items-center justify-between text-xs">
                                        <span className="flex items-center gap-2 text-white/85"><i className="inline-block h-2.5 w-2.5 rounded-full" style={{ background: ST[key].bar }} />{ST[key].label}</span>
                                        <span className="font-semibold">{nf.format(n)} <span className="font-normal text-white/50">· {pct(n)}%</span></span>
                                    </span>
                                    <span className="mt-1.5 block h-2.5 overflow-hidden rounded-full bg-white/10">
                                        <span className="block h-full rounded-full transition-all"
                                            style={{
                                                width: `${n ? Math.max(pct(n), 3) : 0}%`,
                                                background: key === "low_stock"
                                                    ? `repeating-linear-gradient(135deg,${ST[key].bar} 0 3px,#14151a 3px 5px)` : ST[key].bar,
                                            }} />
                                    </span>
                                </button>
                            ))}
                        </div>
                    </Card>

                    <Card className="text-white" style={{ background: "linear-gradient(150deg,#5468bd 0%,#7967bd 55%,#9470ad 100%)" }}>
                        <SwipeFigure testId="sa-purple-swipe" loading={loading} slides={purpleSlides} onActivate={() => setPanel("all")} />
                        {miniBars}
                    </Card>

                    <button onClick={() => setPanel("attention")} disabled={loading}
                        className="attn-card rounded-[26px] p-5 text-left text-[#14151a] transition hover:shadow-lg"
                        style={{ background: "linear-gradient(160deg,#fbe9df 0%,#f6d6c6 100%)" }} aria-label="Show parts needing attention">
                        <span className="flex items-center justify-between">
                            <span className="text-sm text-[#14151a]/70">Parts needing attention</span>
                            <ArrowUpRight size={16} className="text-[#14151a]/60" />
                        </span>
                        <span className="mt-1 block text-[30px] font-semibold leading-none">{nf.format(c.attention)}</span>
                        <span className="mt-1 block text-xs text-[#14151a]/65">
                            <b className="text-[#8a6100]">{c.low_stock} low</b> · <b className="text-[#9c0006]">{c.out_of_stock} out of stock</b> — tap to see them
                        </span>
                        <span className="mt-2 block h-16">
                            <ResponsiveContainer width="100%" height="100%">
                                <LineChart data={buckets} margin={{ top: 6, right: 8, left: 8, bottom: 0 }}>
                                    <Line type="monotone" dataKey="net" stroke={INK} strokeWidth={2} isAnimationActive={false}
                                        dot={(p: any) => (p.index === buckets.length - 1 ? <circle key="d" cx={p.cx} cy={p.cy} r={4} fill={INK} /> : <g key={p.index} />)} />
                                    <XAxis dataKey="label" hide />
                                </LineChart>
                            </ResponsiveContainer>
                        </span>
                        <span className="flex justify-between text-[10px] text-[#14151a]/55"><span>{buckets[0]?.label}</span><span>net stock movement</span><span>{buckets[buckets.length - 1]?.label}</span></span>
                    </button>
                </div>
            </div>

            <div className="grid gap-4 xl:grid-cols-12">
                {/* ── Donut: units by category ───────────────────────── */}
                <Card className="bg-white xl:col-span-5">
                    <h2 className="text-[15px] font-semibold text-[#14151a]">Stock by category</h2>
                    <div className="mt-2 flex flex-wrap items-center justify-center gap-5">
                        <div className="relative h-[200px] w-[200px] shrink-0">
                            {loading ? <Skel className="h-full w-full !rounded-full" /> : (
                                <ResponsiveContainer width="100%" height="100%">
                                    <PieChart>
                                        <Pie data={donut} dataKey="value" innerRadius={58} outerRadius={94} paddingAngle={0} stroke="#fff" strokeWidth={3} labelLine={false}
                                            label={({ cx, cy, midAngle, innerRadius, outerRadius, payload }: any) => {
                                                if (payload.pct < 4) return null;
                                                const R = Math.PI / 180, r = innerRadius + (outerRadius - innerRadius) / 2;
                                                const x = cx + r * Math.cos(-midAngle * R), y = cy + r * Math.sin(-midAngle * R);
                                                return (
                                                    <g>
                                                        <rect x={x - 17} y={y - 10} width={34} height={20} rx={10} fill="#fff" stroke={INK} strokeWidth={0.6} />
                                                        <text x={x} y={y + 4} textAnchor="middle" fontSize={11} fontWeight={600} fill={INK}>{payload.pct}%</text>
                                                    </g>
                                                );
                                            }}>
                                            {donut.map((d, i) => <Cell key={d.name} fill={DONUT[i % DONUT.length]} />)}
                                        </Pie>
                                        <Tooltip contentStyle={{ background: INK, border: 0, borderRadius: 12, fontSize: 12 }} itemStyle={{ color: "#fff" }}
                                            formatter={(v: any, _n: any, p: any) => [`${nf.format(v)} units (${p.payload.pct}%)`, p.payload.name]} />
                                    </PieChart>
                                </ResponsiveContainer>
                            )}
                        </div>
                        <ul className="min-w-[160px] flex-1 space-y-1.5 text-xs">
                            {donut.map((d, i) => (
                                <li key={d.name} className="flex items-center gap-2 text-[#4b5058]">
                                    <i className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: DONUT[i % DONUT.length] }} />
                                    <span className="truncate">{d.name}</span>
                                </li>
                            ))}
                        </ul>
                    </div>
                </Card>

                {/* ── Last activity ──────────────────────────────────── */}
                <Card className="bg-white xl:col-span-7">
                    <div className="flex items-center justify-between">
                        <h2 className="text-[15px] font-semibold text-[#14151a]">Last activity</h2>
                        <Link href="/admin/inventory" className="rounded-xl p-1.5 text-[#8b8f97] hover:bg-[#f1f2f4]" aria-label="Open inventory"><ArrowUpRight size={16} /></Link>
                    </div>
                    <ul className="mt-3 divide-y divide-[#f1f2f4]">
                        {activity.isLoading && [0, 1, 2, 3].map((i) => <li key={i} className="py-3"><Skel className="h-10 w-full" /></li>)}
                        {!activity.isLoading && (activity.data ?? []).length === 0 && <li className="py-8 text-center text-sm text-[#9ca0a8]">No stock activity yet.</li>}
                        {(activity.data ?? []).map((m) => {
                            const out = m.quantity_delta < 0;
                            return (
                                <li key={m.id} className="flex items-center gap-3 py-3">
                                    <PartThumb src={m.thumbnail_url} alt={m.name} className="h-10 w-10 rounded-full" />
                                    <div className="min-w-0 flex-1">
                                        <p className="truncate text-sm font-semibold text-[#14151a]">{m.name}</p>
                                        <p className={`text-[11px] font-medium ${out ? "text-rose-500" : "text-emerald-600"}`}>{REASON[m.reason] ?? String(m.reason).replace(/_/g, " ")}</p>
                                    </div>
                                    <span className="hidden font-mono text-xs text-[#a0a4ab] md:block">#{m.part_number ?? m.sku}</span>
                                    <span className="hidden text-xs text-[#a0a4ab] sm:block">{new Date(m.created_at).toLocaleDateString("en-KE", { day: "numeric", month: "short" })}</span>
                                    <span className="w-14 text-right text-sm font-semibold text-[#14151a]">{m.quantity_delta > 0 ? "+" : ""}{m.quantity_delta}</span>
                                </li>
                            );
                        })}
                    </ul>
                </Card>
            </div>

            {/* ── Customer demand: directors and the administrator only ─────── */}
            {showPrice && (
                <section id="customer-demand" className="scroll-mt-4 rounded-[28px] bg-[#f7f7f8] p-4 ring-1 ring-[#e6e8eb] sm:p-5">
                    <DemandAnalytics />
                </section>
            )}

            {/* ── Part stock table ────────────────────────────────────── */}
            <Card className="bg-white">
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <h2 className="text-[15px] font-semibold text-[#14151a]">Part stock</h2>
                    <ExportButtons filter={tableFilter} branch={branch} />
                </div>
                <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                    <FilterTabs value={tableFilter} onChange={setTableFilter} counts={filterCounts} />
                    <label className="flex items-center gap-2 rounded-full bg-[#f1f2f4] px-3.5 py-2 text-sm">
                        <Search size={14} className="text-[#8b8f97]" />
                        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search part or number"
                            className="w-40 bg-transparent outline-none placeholder:text-[#a0a4ab] sm:w-52" />
                    </label>
                </div>
                <div className="mt-3 overflow-x-auto">
                    <table className="w-full min-w-[640px] text-sm">
                        <thead>
                            <tr className="text-left text-[11px] text-[#8b8f97]">
                                <th className="py-2 font-medium">Item</th>
                                <th className="py-2 text-right font-medium">Stock</th>
                                <th className="py-2 text-right font-medium">Reorder at</th>
                                {showPrice && <th className="py-2 text-right font-medium">Price</th>}
                                {showPrice && <th className="py-2 text-right font-medium">Stock value</th>}
                                <th className="py-2 text-right font-medium">Status</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-[#f1f2f4]">
                            {loading && [0, 1, 2, 3, 4].map((i) => <tr key={i}><td colSpan={6} className="py-2"><Skel className="h-10 w-full" /></td></tr>)}
                            {!loading && table.length === 0 && (
                                <tr><td colSpan={6} className="py-10 text-center text-[#9ca0a8]">{tableFilter === "attention" && !q ? "Nothing needs attention — every part is above its reorder level." : "No parts match."}</td></tr>
                            )}
                            {table.slice(0, 40).map((p) => (
                                <tr key={p.product_id} className="hover:bg-[#fafafb]">
                                    <td className="py-2.5">
                                        <Link href={`/admin/products?open=${p.product_id}`} className="flex items-center gap-3">
                                            <PartThumb src={p.thumbnail_url} alt={p.name} className="h-10 w-10 rounded-full" />
                                            <span className="min-w-0">
                                                <span className="block truncate font-medium text-[#14151a]">{p.name}</span>
                                                <span className="block font-mono text-[11px] text-[#a0a4ab]">{p.part_number ?? p.sku}</span>
                                            </span>
                                        </Link>
                                    </td>
                                    <td className="py-2.5 text-right font-semibold text-[#14151a]">{nf.format(p.quantity_on_hand)}</td>
                                    <td className="py-2.5 text-right text-[#6b7078]">{nf.format(p.reorder_point)}</td>
                                    {showPrice && <td className="py-2.5 text-right text-[#6b7078]">{p.price_kes ? kes(p.price_kes) : "—"}</td>}
                                    {showPrice && <td className="py-2.5 text-right text-[#6b7078]">{p.stock_value_kes ? kes(p.stock_value_kes) : "—"}</td>}
                                    <td className="py-2.5 text-right"><StatusPill s={p.status} /></td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                    {table.length > 40 && (
                        <p className="pt-3 text-center text-xs text-[#9ca0a8]">
                            Showing 40 of {table.length} — {" "}
                            <button onClick={() => setPanel(tableFilter)} className="font-semibold text-[#ff3d00] underline">open the full list</button>.
                        </p>
                    )}
                </div>
            </Card>

            {panel && (
                <StockPanel items={items} counts={filterCounts} initial={panel} branch={branch} showPrice={showPrice} onClose={() => setPanel(null)} />
            )}
        </div>
    );
}
