"use client";
/**
 * Stock analytics — director + admin only.
 *
 * Built after the retail-dashboard reference: lavender hatched bar chart with a
 * highlighted month, dark headline card with the hatched split bar, blue-purple
 * gradient value card, peach trend card, labelled donut, "last activity" feed
 * and a product table. Every figure comes from the live analytics endpoints.
 */
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { Bar, BarChart, Cell, Line, LineChart, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { ArrowDownRight, ArrowUpRight, ChevronDown, Download, Loader2, Search } from "lucide-react";
import toast from "react-hot-toast";
import { api, analyticsApi } from "@/lib/api";
import { downloadBlob } from "@/lib/file-export";
import { useAuthStore } from "@/stores";
import PartThumb from "@/components/admin/PartThumb";

const INK = "#14151a";
const LAV = "#d8d3f5";       // light lavender bars
const LAV_MID = "#b8aeee";
const PURPLE = "#8a78d9";    // highlighted month
const DONUT = [INK, "#a89be8", "#d8d3f5", "#8a78d9", "#c4c7cd", "#ece9fb"];
const nf = new Intl.NumberFormat("en-KE");
const compact = new Intl.NumberFormat("en-KE", { notation: "compact", maximumFractionDigits: 1 });
const kes = (n: unknown) => `KSh ${nf.format(Math.round(Number(n ?? 0)))}`;
const kesC = (n: unknown) => `KSh ${compact.format(Number(n ?? 0))}`;

const REASON: Record<string, string> = {
    GOODS_RECEIVED: "Received", STOCK_TAKE: "Adjusted", SALE: "Sold", ORDER: "Order",
    RETURN: "Return", DAMAGE: "Written off", TRANSFER: "Transfer", OPENING_BALANCE: "Opening",
};
const STATUS: Record<string, { label: string; cls: string }> = {
    in_stock: { label: "In stock", cls: "text-emerald-600" },
    low_stock: { label: "Low", cls: "text-amber-600" },
    out_of_stock: { label: "Out", cls: "text-red-500" },
};

function Card({ children, className = "", style }: { children: React.ReactNode; className?: string; style?: React.CSSProperties }) {
    return <section className={`rounded-[26px] p-5 ${className}`} style={style}>{children}</section>;
}
function Skel({ className = "" }: { className?: string }) {
    return <div className={`animate-pulse rounded-2xl bg-black/5 ${className}`} />;
}
function Trend({ pct, dark = false }: { pct: number; dark?: boolean }) {
    const up = pct >= 0;
    return (
        <span className={`ml-2 inline-flex items-center gap-0.5 text-[11px] font-semibold ${up ? "text-emerald-400" : dark ? "text-rose-300" : "text-rose-500"}`}>
            {up ? <ArrowUpRight size={12} /> : <ArrowDownRight size={12} />}{Math.abs(pct)}%
        </span>
    );
}

export default function StockAnalyticsPage() {
    const router = useRouter();
    const { user } = useAuthStore();
    const allowed = user?.role === "super_admin" || user?.role === "director";
    const [range, setRange] = useState<"year" | "six">("year");
    const [q, setQ] = useState("");
    const [filter, setFilter] = useState<"attention" | "all">("attention");
    const [exporting, setExporting] = useState(false);

    // Role guard: director / admin page (the API enforces it too).
    useEffect(() => { if (user && !allowed) router.replace("/admin"); }, [user, allowed, router]);

    const parts = useQuery({
        queryKey: ["sa-parts"], enabled: allowed,
        queryFn: () => api.get("/products", { params: { limit: 200 } }).then((r) => r.data.items as any[]),
    });
    const byCat = useQuery({
        queryKey: ["sa-cat"], enabled: allowed,
        queryFn: () => analyticsApi.stockValueByCategory().then((r) => r.data as any[]),
    });
    const moves = useQuery({
        queryKey: ["sa-moves"], enabled: allowed, refetchInterval: 60_000,
        queryFn: () => analyticsApi.stockMovements({ limit: 1000 }).then((r) => r.data as any[]),
    });

    const items = parts.data ?? [];
    const idx = useMemo(() => new Map(items.map((p) => [p.id, p])), [items]);

    const totals = useMemo(() => {
        const t = { parts: items.length, units: 0, inStock: 0, low: 0, out: 0 };
        for (const p of items) {
            t.units += Number(p.quantity_on_hand ?? 0);
            if (p.stock_status === "out_of_stock") t.out++;
            else if (p.stock_status === "low_stock") t.low++;
            else t.inStock++;
        }
        return t;
    }, [items]);
    const healthyPct = totals.parts ? Math.round((totals.inStock / totals.parts) * 100) : 0;
    const attention = totals.low + totals.out;

    const valueKes = (byCat.data ?? []).reduce((s, r) => s + Number(r.potential_sales_kes ?? 0), 0);
    const valueUsd = (byCat.data ?? []).reduce((s, r) => s + Number(r.stock_value_usd ?? 0), 0);

    // Monthly stock in / out from the movement ledger.
    const monthly = useMemo(() => {
        const n = range === "year" ? 12 : 6;
        const now = new Date();
        const rows = Array.from({ length: n }, (_, i) => {
            const d = new Date(now.getFullYear(), now.getMonth() - (n - 1 - i), 1);
            return {
                key: `${d.getFullYear()}-${d.getMonth()}`, label: d.toLocaleString("en", { month: "short" }),
                long: d.toLocaleString("en", { month: "long" }), received: 0, out: 0, net: 0,
            };
        });
        const map = new Map(rows.map((r) => [r.key, r]));
        for (const m of moves.data ?? []) {
            const d = new Date(m.created_at);
            const r = map.get(`${d.getFullYear()}-${d.getMonth()}`);
            if (!r) continue;
            const delta = Number(m.quantity_delta ?? 0);
            if (delta >= 0) r.received += delta; else r.out += -delta;
            r.net += delta;
        }
        return rows;
    }, [moves.data, range]);
    const hasMoves = monthly.some((m) => m.received || m.out);
    const now = new Date();
    const curKey = `${now.getFullYear()}-${now.getMonth()}`;
    const peak = monthly.reduce((b, m) => (m.received + m.out > b.received + b.out ? m : b), monthly[0]);
    const highlightKey = hasMoves ? peak.key : curKey;

    const donut = useMemo(() => {
        const rows = (byCat.data ?? []).map((r) => ({ name: r.category_name, value: Number(r.total_qty ?? 0) })).filter((r) => r.value > 0);
        const sum = rows.reduce((s, r) => s + r.value, 0) || 1;
        return rows.sort((a, b) => b.value - a.value).map((r) => ({ ...r, pct: Math.round((r.value / sum) * 100) }));
    }, [byCat.data]);

    const table = useMemo(() => {
        const needle = q.trim().toLowerCase();
        let rows = items.filter((p) => !needle || `${p.name} ${p.part_number ?? ""} ${p.sku}`.toLowerCase().includes(needle));
        if (filter === "attention") rows = rows.filter((p) => p.stock_status !== "in_stock");
        const rank = (p: any) => (p.stock_status === "out_of_stock" ? 0 : p.stock_status === "low_stock" ? 1 : 2);
        return [...rows].sort((a, b) => rank(a) - rank(b) || a.quantity_on_hand - b.quantity_on_hand || a.name.localeCompare(b.name));
    }, [items, q, filter]);

    const activity = (moves.data ?? []).slice(0, 5);

    async function exportStats() {
        setExporting(true);
        try { downloadBlob(await analyticsApi.stockStatusExcelBlob(), "printex-stock-analytics.xlsx"); }
        catch { toast.error("Couldn't export right now."); }
        finally { setExporting(false); }
    }

    if (user && !allowed) return null;
    const loading = parts.isLoading;

    return (
        <div className="space-y-4 pb-10">
            <div className="flex flex-wrap items-end justify-between gap-3 px-1">
                <div>
                    <h1 className="text-[28px] font-semibold leading-tight text-[#14151a] sm:text-[34px]">Stock analytics</h1>
                    <p className="text-sm text-[#8b8f97]">Detailed information about your parts stock</p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                <Link href="/admin/directors/analytics"
                    className="rounded-2xl bg-white px-4 py-2.5 text-sm font-semibold text-[#14151a] ring-1 ring-[#e6e8eb] hover:ring-[#14151a]/30">
                    Detailed reports &amp; ledger
                </Link>
                <button onClick={exportStats} disabled={exporting}
                    className="flex items-center gap-2 rounded-2xl bg-[#14151a] px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-60">
                    {exporting ? <Loader2 size={15} className="animate-spin" /> : <Download size={15} />} Export statistics
                </button>
                </div>
            </div>

            {parts.isError && (
                <Card className="bg-white text-sm text-red-600">
                    Couldn&apos;t load stock data. {String((parts.error as any)?.response?.data?.message ?? "Check your connection and try again.")}
                </Card>
            )}

            <div className="grid gap-4 xl:grid-cols-12">
                {/* ── Stock movement: lavender hatched bars ───────────── */}
                <Card className="flex flex-col bg-white xl:col-span-8">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                            <h2 className="text-[15px] font-semibold text-[#14151a]">Stock movement</h2>
                            <div className="mt-1 flex gap-4 text-[11px] text-[#8b8f97]">
                                <span className="flex items-center gap-1.5"><i className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: LAV }} /> Out</span>
                                <span className="flex items-center gap-1.5">
                                    <i className="inline-block h-2.5 w-2.5 rounded-sm border" style={{ borderColor: LAV_MID, background: `repeating-linear-gradient(135deg,${LAV_MID} 0 1px,#fff 1px 3px)` }} /> Received
                                </span>
                            </div>
                        </div>
                        <button onClick={() => setRange(range === "year" ? "six" : "year")}
                            className="flex items-center gap-1.5 rounded-full border border-[#e6e8eb] px-3.5 py-1.5 text-xs font-medium text-[#4b5058]">
                            {range === "year" ? "This year" : "Last 6 months"} <ChevronDown size={13} />
                        </button>
                    </div>
                    <div className="relative mt-3 h-[270px] min-h-[270px] flex-1">
                        {moves.isLoading ? <Skel className="h-full w-full" /> : (
                            <ResponsiveContainer width="100%" height="100%">
                                <BarChart data={monthly} barCategoryGap="20%" margin={{ top: 8, right: 4, left: -24, bottom: 0 }}>
                                    <defs>
                                        <pattern id="sa-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                                            <rect width="6" height="6" fill="#fff" />
                                            <line x1="0" y1="0" x2="0" y2="6" stroke={LAV_MID} strokeWidth="2.2" />
                                        </pattern>
                                    </defs>
                                    <XAxis dataKey="label" tickLine={false} axisLine={false} tick={{ fontSize: 11, fill: "#6b7078" }} />
                                    <YAxis tickLine={false} axisLine={false} tick={{ fontSize: 10, fill: "#a0a4ab" }} allowDecimals={false} />
                                    <Tooltip cursor={{ fill: "rgba(138,120,217,.07)" }}
                                        content={({ active, payload }: any) => {
                                            if (!active || !payload?.length) return null;
                                            const r = payload[0].payload;
                                            return (
                                                <div className="rounded-xl bg-[#14151a] px-3 py-2 text-[11px] text-white shadow-lg">
                                                    <p className="font-semibold">{r.long}</p>
                                                    <p className="mt-1 flex items-center gap-1.5"><i className="h-2 w-2 rounded-full border border-white/70" /> Received {nf.format(r.received)}</p>
                                                    <p className="flex items-center gap-1.5"><i className="h-2 w-2 rounded-full" style={{ background: PURPLE }} /> Out {nf.format(r.out)}</p>
                                                </div>
                                            );
                                        }} />
                                    <Bar dataKey="out" stackId="a" radius={[0, 0, 6, 6]}>
                                        {monthly.map((m) => <Cell key={m.key} fill={m.key === highlightKey ? PURPLE : LAV} />)}
                                    </Bar>
                                    <Bar dataKey="received" stackId="a" radius={[6, 6, 0, 0]}>
                                        {monthly.map((m) => <Cell key={m.key} fill={m.key === highlightKey ? PURPLE : "url(#sa-hatch)"} />)}
                                    </Bar>
                                </BarChart>
                            </ResponsiveContainer>
                        )}
                        {!moves.isLoading && !hasMoves && (
                            <p className="pointer-events-none absolute inset-x-0 top-1/3 text-center text-xs text-[#9ca0a8]">
                                No stock movement recorded yet — it appears as goods are received or adjusted.
                            </p>
                        )}
                    </div>
                </Card>

                {/* ── Right column: dark / gradient / peach cards ─────── */}
                <div className="grid gap-4 sm:grid-cols-3 xl:col-span-4 xl:grid-cols-1">
                    <Card className="bg-[#14151a] text-white">
                        <p className="text-sm text-white/70">Total parts</p>
                        {loading ? <Skel className="mt-2 h-10 w-32 !bg-white/10" /> : (
                            <p className="mt-1 text-[32px] font-semibold leading-none">
                                {nf.format(totals.parts)}<Trend pct={healthyPct} dark />
                            </p>
                        )}
                        <p className="mt-1 text-xs text-white/50">{nf.format(totals.units)} units on hand</p>
                        <div className="mt-3 flex h-12 gap-2">
                            <div className="flex items-end rounded-lg px-2 pb-1 text-[11px] font-semibold"
                                style={{ width: `${Math.max(100 - healthyPct, 16)}%`, background: "repeating-linear-gradient(135deg,#fff 0 1px,transparent 1px 4px)", border: "1px solid rgba(255,255,255,.55)" }}>
                                <span className="rounded bg-[#14151a] px-1">{100 - healthyPct}%</span>
                            </div>
                            <div className="flex flex-1 items-end justify-end rounded-lg bg-white px-2 pb-1 text-[11px] font-semibold text-[#14151a]">
                                {healthyPct}%
                            </div>
                        </div>
                        <div className="mt-2 flex justify-between text-[11px] text-white/60">
                            <span>○ Low / out ({attention})</span><span>● In stock ({totals.inStock})</span>
                        </div>
                    </Card>

                    <Card className="text-white" style={{ background: "linear-gradient(150deg,#7287da 0%,#9a8be0 55%,#c0a6e4 100%)" }}>
                        <p className="text-sm text-white/85">Stock value</p>
                        {byCat.isLoading ? <Skel className="mt-2 h-10 w-40 !bg-white/20" /> : (
                            <p className="mt-1 text-[30px] font-semibold leading-none">{kesC(valueKes)}</p>
                        )}
                        <p className="mt-1 text-xs text-white/80">{kes(valueKes)} potential sales · cost ${nf.format(Math.round(valueUsd))}</p>
                        <div className="mt-3 flex h-14 items-end gap-1.5">
                            {(byCat.data ?? []).map((r, i, arr) => {
                                const max = Math.max(...arr.map((x) => Number(x.potential_sales_kes ?? 0)), 1);
                                const v = Number(r.potential_sales_kes ?? 0);
                                const top = v === max;
                                return <div key={r.category_name} title={`${r.category_name}: ${kes(v)}`}
                                    className="flex-1 rounded-md" style={{ height: `${Math.max(14, (v / max) * 100)}%`, background: top ? INK : "rgba(255,255,255,.9)" }} />;
                            })}
                        </div>
                    </Card>

                    <Card style={{ background: "linear-gradient(160deg,#fbe9df 0%,#f6d6c6 100%)" }} className="text-[#14151a]">
                        <p className="text-sm text-[#14151a]/70">Parts needing attention</p>
                        <p className="mt-1 text-[30px] font-semibold leading-none">
                            {nf.format(attention)}<Trend pct={totals.parts ? Math.round((attention / totals.parts) * 100) : 0} />
                        </p>
                        <p className="mt-1 text-xs text-[#14151a]/60">{totals.low} low · {totals.out} out of stock</p>
                        <div className="mt-2 h-16">
                            <ResponsiveContainer width="100%" height="100%">
                                <LineChart data={monthly} margin={{ top: 6, right: 8, left: 8, bottom: 0 }}>
                                    <Line type="monotone" dataKey="net" stroke={INK} strokeWidth={2} dot={(p: any) => (p.index === monthly.length - 1
                                        ? <circle key="d" cx={p.cx} cy={p.cy} r={4} fill={INK} /> : <g key={p.index} />)} />
                                    <XAxis dataKey="label" hide />
                                </LineChart>
                            </ResponsiveContainer>
                        </div>
                        <div className="flex justify-between text-[10px] text-[#14151a]/55"><span>{monthly[0]?.label}</span><span>net stock movement</span><span>{monthly[monthly.length - 1]?.label}</span></div>
                    </Card>
                </div>
            </div>

            <div className="grid gap-4 xl:grid-cols-12">
                {/* ── Donut: stock by category ────────────────────────── */}
                <Card className="bg-white xl:col-span-5">
                    <div className="flex items-center justify-between">
                        <h2 className="text-[15px] font-semibold text-[#14151a]">Stock by category</h2>
                        <i className="h-2 w-2 rounded-full bg-[#d6d8dc]" />
                    </div>
                    <div className="mt-2 flex flex-wrap items-center justify-center gap-5">
                        <div className="relative h-[200px] w-[200px] shrink-0">
                            {byCat.isLoading ? <Skel className="h-full w-full !rounded-full" /> : (
                                <ResponsiveContainer width="100%" height="100%">
                                    <PieChart>
                                        <Pie data={donut} dataKey="value" innerRadius={58} outerRadius={94} paddingAngle={0} stroke="#fff" strokeWidth={3}
                                            labelLine={false}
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

                {/* ── Last activity ───────────────────────────────────── */}
                <Card className="bg-white xl:col-span-7">
                    <div className="flex items-center justify-between">
                        <h2 className="text-[15px] font-semibold text-[#14151a]">Last activity</h2>
                        <Link href="/admin/inventory" className="rounded-xl p-1.5 text-[#8b8f97] hover:bg-[#f1f2f4]" aria-label="Open inventory"><ArrowUpRight size={16} /></Link>
                    </div>
                    <ul className="mt-3 divide-y divide-[#f1f2f4]">
                        {moves.isLoading && [0, 1, 2, 3].map((i) => <li key={i} className="py-3"><Skel className="h-10 w-full" /></li>)}
                        {!moves.isLoading && activity.length === 0 && <li className="py-8 text-center text-sm text-[#9ca0a8]">No stock activity yet.</li>}
                        {activity.map((m) => {
                            const p = idx.get(m.product_id);
                            const delta = Number(m.quantity_delta ?? 0);
                            const out = delta < 0;
                            return (
                                <li key={m.id} className="flex items-center gap-3 py-3">
                                    <PartThumb src={p?.thumbnail_url} alt={p?.name ?? "Part"} className="h-10 w-10 rounded-full" />
                                    <div className="min-w-0 flex-1">
                                        <p className="truncate text-sm font-semibold text-[#14151a]">{p?.name ?? "Part"}</p>
                                        <p className={`text-[11px] font-medium ${out ? "text-rose-500" : "text-emerald-600"}`}>
                                            {REASON[m.reason] ?? String(m.reason).toLowerCase().replace(/_/g, " ")}
                                        </p>
                                    </div>
                                    <span className="hidden font-mono text-xs text-[#a0a4ab] md:block">#{p?.part_number ?? p?.sku}</span>
                                    <span className="hidden text-xs text-[#a0a4ab] sm:block">{new Date(m.created_at).toLocaleDateString("en-KE", { day: "numeric", month: "short" })}</span>
                                    <span className="w-14 text-right text-sm font-semibold text-[#14151a]">{delta > 0 ? "+" : ""}{delta}</span>
                                    <PartThumb src={p?.thumbnail_url} alt="" className="hidden h-8 w-8 rounded-full lg:flex" />
                                </li>
                            );
                        })}
                    </ul>
                </Card>
            </div>

            {/* ── Part stock table (like "Product sales") ─────────────── */}
            <Card className="bg-white">
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <h2 className="text-[15px] font-semibold text-[#14151a]">Part stock</h2>
                    <div className="flex flex-wrap items-center gap-2">
                        <div className="flex rounded-full bg-[#f1f2f4] p-1 text-[11px] font-medium">
                            {([["attention", `Needs attention (${attention})`], ["all", `All parts (${totals.parts})`]] as const).map(([id, label]) => (
                                <button key={id} onClick={() => setFilter(id)}
                                    className={`rounded-full px-3 py-1.5 ${filter === id ? "bg-[#14151a] text-white" : "text-[#4b5058]"}`}>{label}</button>
                            ))}
                        </div>
                        <label className="flex items-center gap-2 rounded-full bg-[#f1f2f4] px-3.5 py-2 text-sm">
                            <Search size={14} className="text-[#8b8f97]" />
                            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search part or number"
                                className="w-40 bg-transparent outline-none placeholder:text-[#a0a4ab] sm:w-52" />
                        </label>
                    </div>
                </div>
                <div className="mt-3 overflow-x-auto">
                    <table className="w-full min-w-[680px] text-sm">
                        <thead>
                            <tr className="text-left text-[11px] text-[#8b8f97]">
                                <th className="py-2 font-medium">Item</th>
                                <th className="py-2 text-right font-medium">Stock</th>
                                <th className="py-2 text-right font-medium">Reorder at</th>
                                <th className="py-2 text-right font-medium">Price</th>
                                <th className="py-2 text-right font-medium">Stock value</th>
                                <th className="py-2 text-right font-medium">Status</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-[#f1f2f4]">
                            {loading && [0, 1, 2, 3, 4].map((i) => <tr key={i}><td colSpan={6} className="py-2"><Skel className="h-10 w-full" /></td></tr>)}
                            {!loading && table.length === 0 && (
                                <tr><td colSpan={6} className="py-10 text-center text-[#9ca0a8]">
                                    {filter === "attention" && !q ? "Nothing needs attention — every part is above its reorder level." : "No parts match."}
                                </td></tr>
                            )}
                            {table.slice(0, 40).map((p) => {
                                const st = STATUS[p.stock_status] ?? STATUS.in_stock;
                                const price = Number(p.price_kes ?? 0);
                                return (
                                    <tr key={p.id} className="hover:bg-[#fafafb]">
                                        <td className="py-2.5">
                                            <Link href={`/admin/products?open=${p.id}`} className="flex items-center gap-3">
                                                <PartThumb src={p.thumbnail_url} alt={p.name} className="h-10 w-10 rounded-full" />
                                                <span className="min-w-0">
                                                    <span className="block truncate font-medium text-[#14151a]">{p.name}</span>
                                                    <span className="block font-mono text-[11px] text-[#a0a4ab]">{p.part_number ?? p.sku}</span>
                                                </span>
                                            </Link>
                                        </td>
                                        <td className="py-2.5 text-right font-semibold text-[#14151a]">{nf.format(p.quantity_on_hand ?? 0)}</td>
                                        <td className="py-2.5 text-right text-[#6b7078]">{nf.format(p.reorder_point ?? 0)}</td>
                                        <td className="py-2.5 text-right text-[#6b7078]">{price ? kes(price) : "—"}</td>
                                        <td className="py-2.5 text-right text-[#6b7078]">{price ? kes(price * Number(p.quantity_on_hand ?? 0)) : "—"}</td>
                                        <td className={`py-2.5 text-right text-xs font-semibold ${st.cls}`}>{st.label}</td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                    {table.length > 40 && <p className="pt-3 text-center text-xs text-[#9ca0a8]">Showing 40 of {table.length} — search to narrow down.</p>}
                </div>
            </Card>
        </div>
    );
}
