"use client";
/**
 * Stock analytics — director + admin only.
 * Layout follows the retail-dashboard reference: hatched bar chart, dark
 * headline card, gradient value card, donut, "last activity" feed and a part
 * table, in the app's ink/orange palette. Every number comes from the live
 * analytics endpoints; nothing is hard-coded.
 */
import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { Bar, BarChart, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { ArrowDownLeft, ArrowUpRight, Download, Loader2, Search } from "lucide-react";
import toast from "react-hot-toast";
import { api, analyticsApi } from "@/lib/api";
import { downloadBlob } from "@/lib/file-export";
import { useAuthStore } from "@/stores";
import PartThumb from "@/components/admin/PartThumb";

const INK = "#14151a";
const ORANGE = "#ff3d00";
const DONUT = [INK, ORANGE, "#8b8f97", "#c4c7cd", "#ffb199", "#e6e8eb"];
const nf = new Intl.NumberFormat("en-KE");
const compact = new Intl.NumberFormat("en-KE", { notation: "compact", maximumFractionDigits: 1 });
const kes = (n: unknown) => `KSh ${nf.format(Math.round(Number(n ?? 0)))}`;
const kesC = (n: unknown) => `KSh ${compact.format(Number(n ?? 0))}`;

const STATUS: Record<string, { label: string; cls: string }> = {
    in_stock: { label: "In stock", cls: "bg-emerald-50 text-emerald-700" },
    low_stock: { label: "Low", cls: "bg-amber-50 text-amber-700" },
    out_of_stock: { label: "Out", cls: "bg-red-50 text-red-600" },
};
const REASON: Record<string, string> = {
    GOODS_RECEIVED: "Goods received", STOCK_TAKE: "Stock adjustment", SALE: "Sold", ORDER: "Order",
    RETURN: "Customer return", DAMAGE: "Written off", TRANSFER: "Transfer",
};

function Card({ children, className = "" }: { children: React.ReactNode; className?: string }) {
    return <section className={`rounded-[28px] p-5 ${className}`}>{children}</section>;
}
function Skel({ className = "" }: { className?: string }) {
    return <div className={`animate-pulse rounded-2xl bg-black/5 ${className}`} />;
}

export default function StockAnalyticsPage() {
    const router = useRouter();
    const { user } = useAuthStore();
    const allowed = user?.role === "super_admin" || user?.role === "director";
    const [range, setRange] = useState<"year" | "six">("year");
    const [q, setQ] = useState("");
    const [filter, setFilter] = useState<"attention" | "all">("attention");
    const [exporting, setExporting] = useState(false);

    // Role guard: this is a director/admin page. (The API enforces it as well.)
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

    const valueKes = (byCat.data ?? []).reduce((s, r) => s + Number(r.potential_sales_kes ?? 0), 0);
    const valueUsd = (byCat.data ?? []).reduce((s, r) => s + Number(r.stock_value_usd ?? 0), 0);

    // Monthly stock in / out from the movement ledger.
    const monthly = useMemo(() => {
        const n = range === "year" ? 12 : 6;
        const now = new Date();
        const rows = Array.from({ length: n }, (_, i) => {
            const d = new Date(now.getFullYear(), now.getMonth() - (n - 1 - i), 1);
            return { key: `${d.getFullYear()}-${d.getMonth()}`, label: d.toLocaleString("en", { month: "short" }), received: 0, out: 0 };
        });
        const map = new Map(rows.map((r) => [r.key, r]));
        for (const m of moves.data ?? []) {
            const d = new Date(m.created_at);
            const r = map.get(`${d.getFullYear()}-${d.getMonth()}`);
            if (!r) continue;
            const delta = Number(m.quantity_delta ?? 0);
            if (delta >= 0) r.received += delta; else r.out += -delta;
        }
        return rows;
    }, [moves.data, range]);
    const hasMoves = monthly.some((m) => m.received || m.out);
    const curKey = `${new Date().getFullYear()}-${new Date().getMonth()}`;
    const curMonthLabel = new Date().toLocaleString("en", { month: "short" });

    const donut = useMemo(() => {
        const rows = (byCat.data ?? []).map((r) => ({ name: r.category_name, value: Number(r.total_qty ?? 0) })).filter((r) => r.value > 0);
        const sum = rows.reduce((s, r) => s + r.value, 0) || 1;
        return rows.map((r) => ({ ...r, pct: Math.round((r.value / sum) * 100) }));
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
    const failed = parts.isError;

    return (
        <div className="space-y-4 pb-10">
            <div className="flex flex-wrap items-end justify-between gap-3 px-1">
                <div>
                    <h1 className="text-[28px] font-semibold leading-tight text-[#14151a] sm:text-[34px]">Stock analytics</h1>
                    <p className="text-sm text-[#8b8f97]">Detailed information about your parts stock</p>
                </div>
                <button onClick={exportStats} disabled={exporting}
                    className="flex items-center gap-2 rounded-2xl bg-[#14151a] px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-60">
                    {exporting ? <Loader2 size={15} className="animate-spin" /> : <Download size={15} />} Export statistics
                </button>
            </div>

            {failed && (
                <Card className="bg-white text-sm text-red-600">
                    Couldn&apos;t load stock data. {String((parts.error as any)?.response?.data?.message ?? "Check your connection and try again.")}
                </Card>
            )}

            <div className="grid gap-4 xl:grid-cols-12">
                {/* ── Stock movement (hatched bars) ───────────────────── */}
                <Card className="bg-white xl:col-span-8">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                            <h2 className="text-[15px] font-semibold text-[#14151a]">Stock movement</h2>
                            <div className="mt-1 flex gap-4 text-[11px] text-[#8b8f97]">
                                <span className="flex items-center gap-1.5">
                                    <i className="inline-block h-2.5 w-2.5 rounded-sm border border-[#14151a]" style={{ background: "repeating-linear-gradient(135deg,#14151a 0 1px,transparent 1px 3px)" }} /> Received
                                </span>
                                <span className="flex items-center gap-1.5"><i className="inline-block h-2.5 w-2.5 rounded-sm bg-[#14151a]" /> Out</span>
                            </div>
                        </div>
                        <div className="flex rounded-xl bg-[#f1f2f4] p-1 text-[11px] font-medium">
                            {([["year", "This year"], ["six", "6 months"]] as const).map(([id, label]) => (
                                <button key={id} onClick={() => setRange(id)}
                                    className={`rounded-lg px-3 py-1.5 ${range === id ? "bg-[#ff3d00] text-white" : "text-[#4b5058]"}`}>{label}</button>
                            ))}
                        </div>
                    </div>
                    <div className="relative mt-3 h-[260px]">
                        {moves.isLoading ? <Skel className="h-full w-full" /> : (
                            <ResponsiveContainer width="100%" height="100%">
                                <BarChart data={monthly} barCategoryGap="22%" margin={{ top: 8, right: 4, left: -22, bottom: 0 }}>
                                    <defs>
                                        <pattern id="sa-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                                            <rect width="6" height="6" fill="#fff" />
                                            <line x1="0" y1="0" x2="0" y2="6" stroke={INK} strokeWidth="2" />
                                        </pattern>
                                    </defs>
                                    <XAxis dataKey="label" tickLine={false} axisLine={false} tick={{ fontSize: 11, fill: "#6b7078" }} />
                                    <YAxis tickLine={false} axisLine={false} tick={{ fontSize: 10, fill: "#a0a4ab" }} allowDecimals={false} />
                                    <Tooltip cursor={{ fill: "rgba(20,21,26,.04)" }}
                                        contentStyle={{ background: INK, border: 0, borderRadius: 12, fontSize: 12, color: "#fff" }}
                                        labelStyle={{ color: "#fff", fontWeight: 600 }} itemStyle={{ color: "#fff" }}
                                        formatter={(v: any, n: any) => [`${v} units`, n === "received" ? "Received" : "Out"]} />
                                    <Bar dataKey="out" stackId="a" radius={[0, 0, 4, 4]}>
                                        {monthly.map((m) => <Cell key={m.key} fill={INK} />)}
                                    </Bar>
                                    <Bar dataKey="received" stackId="a" radius={[4, 4, 0, 0]}>
                                        {monthly.map((m) => <Cell key={m.key} fill={m.key === curKey ? ORANGE : "url(#sa-hatch)"} stroke={m.key === curKey ? ORANGE : INK} strokeWidth={m.key === curKey ? 0 : 0.6} />)}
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

                {/* ── Right column: dark headline + gradient value ────── */}
                <div className="grid gap-4 sm:grid-cols-2 xl:col-span-4 xl:grid-cols-1">
                    <Card className="bg-[#14151a] text-white">
                        <p className="text-sm text-white/70">Total parts</p>
                        {loading ? <Skel className="mt-2 h-10 w-32 !bg-white/10" /> : (
                            <p className="mt-1 text-[34px] font-semibold leading-none">
                                {nf.format(totals.parts)} <span className="ml-1 text-xs font-medium text-emerald-400">{healthyPct}% healthy</span>
                            </p>
                        )}
                        <p className="mt-1 text-xs text-white/50">{nf.format(totals.units)} units on hand</p>
                        <div className="mt-4 flex h-14 gap-2">
                            <div className="flex items-end rounded-xl px-2 pb-1 text-[11px] font-semibold"
                                style={{ width: `${Math.max(healthyPct, 18)}%`, background: "repeating-linear-gradient(135deg,#fff 0 1px,transparent 1px 4px)", border: "1px solid rgba(255,255,255,.5)" }}>
                                <span className="rounded-md bg-[#14151a] px-1.5 py-0.5">{healthyPct}%</span>
                            </div>
                            <div className="flex flex-1 items-end justify-end rounded-xl bg-white px-2 pb-1 text-[11px] font-semibold text-[#14151a]">
                                {100 - healthyPct}%
                            </div>
                        </div>
                        <div className="mt-2 flex justify-between text-[11px] text-white/60">
                            <span>○ In stock ({totals.inStock})</span><span>● Low / out ({totals.low + totals.out})</span>
                        </div>
                    </Card>

                    <Card className="text-white" >
                        <div className="-m-5 rounded-[28px] p-5" style={{ background: "linear-gradient(160deg,#ff7a45 0%,#ff3d00 55%,#c92a00 100%)" }}>
                            <p className="text-sm text-white/80">Stock value (potential sales)</p>
                            {byCat.isLoading ? <Skel className="mt-2 h-10 w-40 !bg-white/20" /> : (
                                <p className="mt-1 text-[30px] font-semibold leading-none">{kesC(valueKes)}</p>
                            )}
                            <p className="mt-1 text-xs text-white/75">{kes(valueKes)} · cost ${nf.format(Math.round(valueUsd))}</p>
                            <div className="mt-4 flex h-16 items-end gap-1.5">
                                {(byCat.data ?? []).map((r, i, arr) => {
                                    const max = Math.max(...arr.map((x) => Number(x.potential_sales_kes ?? 0)), 1);
                                    const h = Math.max(12, (Number(r.potential_sales_kes ?? 0) / max) * 100);
                                    return <div key={r.category_name} title={`${r.category_name}: ${kes(r.potential_sales_kes)}`}
                                        className="flex-1 rounded-md bg-white/85" style={{ height: `${h}%`, opacity: i === 0 ? 1 : 0.75 }} />;
                                })}
                            </div>
                        </div>
                    </Card>
                </div>
            </div>

            <div className="grid gap-4 xl:grid-cols-12">
                {/* ── Donut: stock by category ────────────────────────── */}
                <Card className="bg-white xl:col-span-4">
                    <h2 className="text-[15px] font-semibold text-[#14151a]">Stock by category</h2>
                    <div className="relative mx-auto mt-2 h-[200px] w-[200px]">
                        {byCat.isLoading ? <Skel className="h-full w-full !rounded-full" /> : (
                            <>
                                <ResponsiveContainer width="100%" height="100%">
                                    <PieChart>
                                        <Pie data={donut} dataKey="value" innerRadius={62} outerRadius={92} paddingAngle={2} stroke="none">
                                            {donut.map((d, i) => <Cell key={d.name} fill={DONUT[i % DONUT.length]} />)}
                                        </Pie>
                                        <Tooltip contentStyle={{ background: INK, border: 0, borderRadius: 12, fontSize: 12 }} itemStyle={{ color: "#fff" }}
                                            formatter={(v: any, _n: any, p: any) => [`${nf.format(v)} units (${p.payload.pct}%)`, p.payload.name]} />
                                    </PieChart>
                                </ResponsiveContainer>
                                <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                                    <span className="text-xl font-semibold text-[#14151a]">{compact.format(totals.units)}</span>
                                    <span className="text-[11px] text-[#8b8f97]">units</span>
                                </div>
                            </>
                        )}
                    </div>
                    <ul className="mt-3 space-y-1.5 text-xs">
                        {donut.map((d, i) => (
                            <li key={d.name} className="flex items-center justify-between gap-2">
                                <span className="flex min-w-0 items-center gap-2 text-[#4b5058]">
                                    <i className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: DONUT[i % DONUT.length] }} />
                                    <span className="truncate">{d.name}</span>
                                </span>
                                <span className="font-semibold text-[#14151a]">{d.pct}%</span>
                            </li>
                        ))}
                    </ul>
                </Card>

                {/* ── Last activity ───────────────────────────────────── */}
                <Card className="bg-white xl:col-span-8">
                    <div className="flex items-center justify-between">
                        <h2 className="text-[15px] font-semibold text-[#14151a]">Last activity</h2>
                        <Link href="/admin/inventory" className="rounded-xl p-1.5 text-[#8b8f97] hover:bg-[#f1f2f4]" aria-label="Open inventory"><ArrowUpRight size={16} /></Link>
                    </div>
                    <ul className="mt-3 divide-y divide-[#f1f2f4]">
                        {moves.isLoading && [0, 1, 2, 3].map((i) => <li key={i} className="py-3"><Skel className="h-10 w-full" /></li>)}
                        {!moves.isLoading && activity.length === 0 && (
                            <li className="py-8 text-center text-sm text-[#9ca0a8]">No stock activity yet.</li>
                        )}
                        {activity.map((m) => {
                            const p = idx.get(m.product_id);
                            const delta = Number(m.quantity_delta ?? 0);
                            return (
                                <li key={m.id} className="flex items-center gap-3 py-3">
                                    <PartThumb src={p?.thumbnail_url} alt={p?.name ?? "Part"} className="h-10 w-10 rounded-full" />
                                    <div className="min-w-0 flex-1">
                                        <p className="truncate text-sm font-medium text-[#14151a]">{p?.name ?? "Part"}</p>
                                        <p className="text-[11px] text-[#8b8f97]">{REASON[m.reason] ?? String(m.reason).toLowerCase().replace(/_/g, " ")} · {new Date(m.created_at).toLocaleDateString("en-KE", { day: "numeric", month: "short" })}</p>
                                    </div>
                                    <span className="hidden font-mono text-xs text-[#a0a4ab] sm:block">{p?.part_number ?? p?.sku}</span>
                                    <span className={`flex items-center gap-1 text-sm font-semibold ${delta >= 0 ? "text-emerald-600" : "text-red-500"}`}>
                                        {delta >= 0 ? <ArrowDownLeft size={14} /> : <ArrowUpRight size={14} />}{delta > 0 ? "+" : ""}{delta}
                                    </span>
                                </li>
                            );
                        })}
                    </ul>
                </Card>
            </div>

            {/* ── Part stock table ────────────────────────────────────── */}
            <Card className="bg-white">
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <h2 className="text-[15px] font-semibold text-[#14151a]">Part stock</h2>
                    <div className="flex flex-wrap items-center gap-2">
                        <div className="flex rounded-xl bg-[#f1f2f4] p-1 text-[11px] font-medium">
                            {([["attention", `Needs attention (${totals.low + totals.out})`], ["all", `All parts (${totals.parts})`]] as const).map(([id, label]) => (
                                <button key={id} onClick={() => setFilter(id)}
                                    className={`rounded-lg px-3 py-1.5 ${filter === id ? "bg-[#14151a] text-white" : "text-[#4b5058]"}`}>{label}</button>
                            ))}
                        </div>
                        <label className="flex items-center gap-2 rounded-xl bg-[#f1f2f4] px-3 py-2 text-sm">
                            <Search size={14} className="text-[#8b8f97]" />
                            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search part or number"
                                className="w-40 bg-transparent outline-none placeholder:text-[#a0a4ab] sm:w-52" />
                        </label>
                    </div>
                </div>
                <div className="mt-3 overflow-x-auto">
                    <table className="w-full min-w-[640px] text-sm">
                        <thead>
                            <tr className="text-left text-[11px] uppercase tracking-wide text-[#8b8f97]">
                                <th className="py-2 font-medium">Item</th>
                                <th className="py-2 text-right font-medium">On hand</th>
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
                                                <PartThumb src={p.thumbnail_url} alt={p.name} className="h-10 w-10 rounded-xl" />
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
                                        <td className="py-2.5 text-right"><span className={`rounded-full px-2.5 py-1 text-[11px] font-semibold ${st.cls}`}>{st.label}</span></td>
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
