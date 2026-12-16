"use client";
/**
 * Items to order — the parts that need buying.
 *
 * Connected straight to the inventory system: it lists ONLY parts that are out
 * of stock or low on stock (same rule as the catalogue badges). Open to admin,
 * director and secretary; prices are never shown here. Anyone can also log an
 * expense at the bottom.
 */
import { useMemo, useState } from "react";
import OrderBuilder from "./OrderBuilder";
import Orders from "./Orders";
import GoodsReceived from "./GoodsReceived";
import SupplierCodes from "./SupplierCodes";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowRight, FileSpreadsheet, FileText, Loader2, Plus, Printer, Search, Download } from "lucide-react";
import toast from "react-hot-toast";
import { analyticsApi, expensesApi } from "@/lib/api";
import { downloadBlob, printPdfBlob } from "@/lib/file-export";
import SharePdfButton from "@/components/admin/SharePdfButton";
import { useAdminBranchStore } from "@/stores";
import PartThumb from "@/components/admin/PartThumb";

const NAVY = "#1e1b4b";
const BLUE = "#3b5bdb";
type Tab = "attention" | "out" | "low";
const TAB_LABEL: Record<Tab, string> = { attention: "All items to order", out: "Out of stock", low: "Low stock" };
const nf = new Intl.NumberFormat("en-KE");
const EXPENSE_CATEGORIES = ["rent", "utilities", "transport", "salaries", "office_supplies", "maintenance", "other"];

function Card({ children, className = "" }: { children: React.ReactNode; className?: string }) {
    return <section className={`rounded-[24px] bg-white p-5 shadow-[0_1px_2px_rgba(20,21,26,.05)] ${className}`}>{children}</section>;
}
function Tag({ out }: { out: boolean }) {
    return (
        <span className={`inline-block whitespace-nowrap rounded-full px-2.5 py-1 text-[11px] font-semibold ${out ? "bg-[#ffe1e1] text-[#b42318]" : "bg-[#fff3c4] text-[#8a6100]"}`}>
            {out ? "Out of stock" : "Low stock"}
        </span>
    );
}
function Ring({ pct, color, label }: { pct: number; color: string; label: string }) {
    const r = 34, c = 2 * Math.PI * r;
    return (
        <div className="flex flex-col items-center gap-2">
            <svg width="92" height="92" viewBox="0 0 92 92" role="img" aria-label={`${label} ${pct}%`}>
                <circle cx="46" cy="46" r={r} fill="none" stroke="#eceefa" strokeWidth="7" />
                <circle cx="46" cy="46" r={r} fill="none" stroke={color} strokeWidth="7" strokeLinecap="round"
                    strokeDasharray={`${(pct / 100) * c} ${c}`} transform="rotate(-90 46 46)" />
                <text x="46" y="51" textAnchor="middle" fontSize="16" fontWeight="700" fill="#14151a">{pct}%</text>
            </svg>
            <span className="text-center text-[11px] text-[#6b7078]">{label}</span>
        </div>
    );
}

export default function ItemsToOrderPage() {
    const branch = useAdminBranchStore((s) => s.selectedBranchId) || undefined;
    const queryClient = useQueryClient();
    const [tab, setTab] = useState<Tab>("attention");
    const [q, setQ] = useState("");
    const [limit, setLimit] = useState(15);
    const [busy, setBusy] = useState<"" | "xlsx" | "pdf" | "print">("");
    const [menu, setMenu] = useState(false);
    const [form, setForm] = useState({ category: "other", description: "", amount: "" });
    const [supplierId, setSupplierId] = useState("");
    const [branchId, setBranchId] = useState(branch ?? "");

    const report = useQuery({
        queryKey: ["po-report", branch],
        queryFn: () => analyticsApi.stockReport({ status: "all", branch_id: branch }).then((r) => r.data),
        refetchInterval: 60_000,
    });
    const expenses = useQuery({ queryKey: ["expenses"], queryFn: () => expensesApi.list().then((r) => r.data as any[]) });

    const addExpense = useMutation({
        mutationFn: (payload: Record<string, unknown>) => expensesApi.create(payload),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ["expenses"] });
            queryClient.invalidateQueries({ queryKey: ["admin-analytics-summary"] });
            toast.success("Expense added");
            setForm({ category: "other", description: "", amount: "" });
        },
        onError: (e: any) => toast.error(e?.response?.data?.message || "Couldn't add the expense"),
    });

    const all: any[] = report.data?.items ?? [];
    const need = useMemo(() => all.filter((p) => p.status !== "in_stock"), [all]);
    const c = report.data?.counts ?? { total: 0, in_stock: 0, low_stock: 0, out_of_stock: 0, attention: 0 };
    const unitsShort = need.reduce((s, p) => s + Math.max(p.reorder_point - p.quantity_on_hand, 0), 0);
    const healthy = c.total ? Math.round((c.in_stock / c.total) * 100) : 0;
    const loading = report.isLoading;

    const rows = useMemo(() => {
        const n = q.trim().toLowerCase();
        return need.filter((p) => (tab === "attention" || (tab === "out" ? p.status === "out_of_stock" : p.status === "low_stock"))
            && (!n || `${p.name} ${p.part_number ?? ""} ${p.sku} ${p.category}`.toLowerCase().includes(n)));
    }, [need, tab, q]);
    const urgent = need.slice(0, 4);

    async function run(kind: "xlsx" | "pdf" | "print") {
        setMenu(false); setBusy(kind);
        const params = { status: tab, branch_id: branch };
        const stamp = new Date().toISOString().slice(0, 10);
        try {
            if (kind === "xlsx") downloadBlob(await analyticsApi.stockReportExcelBlob(params), `printex-purchase-order-${stamp}.xlsx`);
            else if (kind === "pdf") downloadBlob(await analyticsApi.stockReportPdfBlob(params), `printex-purchase-order-${stamp}.pdf`);
            else printPdfBlob(await analyticsApi.stockReportPdfBlob(params));
        } catch { toast.error("Couldn't prepare that file. Please try again."); }
        finally { setBusy(""); }
    }

    function submitExpense() {
        if (!form.description.trim() || !form.amount) { toast.error("Add a description and an amount"); return; }
        addExpense.mutate({ category: form.category, description: form.description.trim(), amount: parseFloat(form.amount) });
    }

    const kpis = [
        { label: "Items to order", value: c.attention, note: `${c.total ? Math.round((c.attention / c.total) * 100) : 0}% of all parts`, tone: "text-[#14151a]" },
        { label: "Out of stock", value: c.out_of_stock, note: "none left on the shelf", tone: "text-[#b42318]" },
        { label: "Low stock", value: c.low_stock, note: "at or below reorder level", tone: "text-[#8a6100]" },
        { label: "Units short", value: unitsShort, note: "to get back to reorder level", tone: "text-[#14151a]" },
    ];

    return (
        <div className="mx-auto max-w-[1400px] space-y-4 pb-10">
            {/* Title + description */}
            <div className="flex flex-wrap items-start justify-between gap-4 px-1">
                <div className="max-w-2xl">
                    <h1 className="text-[30px] font-semibold leading-tight text-[#14151a] sm:text-[38px]">Items to order</h1>
                    <p className="mt-1.5 text-sm leading-relaxed text-[#6b7078]">
                        This is the page listing the items we need to order from suppliers. It is connected directly to the inventory system and
                        shows only the parts that are <b className="text-[#b42318]">out of stock</b> or <b className="text-[#8a6100]">low on stock</b>,
                        so you can build an item order, send it to the supplier and tick the goods in when they arrive.
                    </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    <a href="#build-order" className="flex items-center gap-1.5 rounded-full bg-white px-4 py-2.5 text-sm font-semibold text-[#14151a] ring-1 ring-[#e6e8eb] hover:ring-[#14151a]/30">
                        Raise an item order <ArrowRight size={14} />
                    </a>
                    <SharePdfButton getPdf={() => analyticsApi.stockReportPdfBlob({ status: tab, branch_id: branch })}
                        filename={`printex-purchase-order-${new Date().toISOString().slice(0, 10)}.pdf`} title="Printex items to order" disabled={loading} iconSize={15}
                        className="flex items-center gap-2 rounded-full bg-[#e7f8ee] px-4 py-2.5 text-sm font-semibold text-[#0b6b3a] hover:bg-[#d5f2e1] disabled:opacity-60" />
                    <div className="relative">
                        <button onClick={() => setMenu((v) => !v)} disabled={!!busy || loading}
                            className="flex items-center gap-2 rounded-full bg-white px-4 py-2.5 text-sm font-semibold text-[#14151a] shadow-[0_1px_2px_rgba(20,21,26,.08)] disabled:opacity-60">
                            {busy ? <Loader2 size={15} className="animate-spin" /> : <Download size={15} />} Export report
                        </button>
                        {menu && (
                            <>
                                <button aria-label="Close menu" className="fixed inset-0 z-10 cursor-default" onClick={() => setMenu(false)} />
                                <div className="absolute right-0 z-20 mt-2 w-48 overflow-hidden rounded-2xl bg-white py-1 shadow-xl ring-1 ring-black/5">
                                    <button onClick={() => run("xlsx")} className="flex w-full items-center gap-2.5 px-4 py-2.5 text-left text-sm hover:bg-[#f5f6f8]"><FileSpreadsheet size={15} /> Excel</button>
                                    <button onClick={() => run("pdf")} className="flex w-full items-center gap-2.5 px-4 py-2.5 text-left text-sm hover:bg-[#f5f6f8]"><FileText size={15} /> Save as PDF</button>
                                    <button onClick={() => run("print")} className="flex w-full items-center gap-2.5 px-4 py-2.5 text-left text-sm hover:bg-[#f5f6f8]"><Printer size={15} /> Print</button>
                                </div>
                            </>
                        )}
                    </div>
                </div>
            </div>

            {/* How it works */}
            <ol className="grid gap-2 px-1 text-sm sm:grid-cols-3">
                {[
                    ["1", "Build the order", "Pick a supplier, then tick the low / out-of-stock parts (or search any part)."],
                    ["2", "Download & send", "Save it as PDF or Excel, or print it, and send it to the supplier."],
                    ["3", "Tick goods back", "When parts arrive, tick them and press Receive. Stock updates by itself."],
                ].map(([n, t, d]) => (
                    <li key={n} className="flex gap-3 rounded-2xl bg-white p-3.5 shadow-[0_1px_2px_rgba(20,21,26,.05)]">
                        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#ff3d00] text-xs font-bold text-white">{n}</span>
                        <span><span className="block font-semibold text-[#14151a]">{t}</span><span className="block text-xs leading-relaxed text-[#6b7078]">{d}</span></span>
                    </li>
                ))}
            </ol>

            {report.isError && <Card className="text-sm text-red-600">Couldn&apos;t load the stock list. Check your connection and try again.</Card>}

            {/* Tabs */}
            <div className="flex flex-wrap gap-2 px-1">
                {(["attention", "out", "low"] as Tab[]).map((t) => (
                    <button key={t} onClick={() => { setTab(t); setLimit(15); }}
                        className={`shrink-0 whitespace-nowrap rounded-full px-5 py-2.5 text-sm font-semibold transition ${tab === t ? "text-white shadow-md" : "bg-white text-[#4b5058] hover:text-[#14151a]"}`}
                        style={tab === t ? { background: NAVY } : undefined}>
                        {TAB_LABEL[t]} <span className={tab === t ? "text-white/60" : "text-[#9ca0a8]"}>({t === "attention" ? c.attention : t === "out" ? c.out_of_stock : c.low_stock})</span>
                    </button>
                ))}
            </div>

            {/* KPI cards */}
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                {kpis.map((k) => (
                    <Card key={k.label} className="!p-4">
                        <p className="text-xs font-medium text-[#8b8f97]">{k.label}</p>
                        {loading ? <div className="mt-2 h-9 w-20 animate-pulse rounded-xl bg-black/5" /> : (
                            <p className={`mt-1 text-[30px] font-semibold leading-none ${k.tone}`}>{nf.format(k.value)}</p>
                        )}
                        <p className="mt-2 text-[11px] text-[#9ca0a8]">{k.note}</p>
                    </Card>
                ))}
            </div>

            <div className="grid gap-4 xl:grid-cols-12">
                {/* Table */}
                <Card className="xl:col-span-8">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                        <h2 className="text-[17px] font-semibold text-[#14151a]">Items to order</h2>
                        <label className="flex items-center gap-2 rounded-full bg-[#f1f2f6] px-3.5 py-2 text-sm">
                            <Search size={14} className="text-[#8b8f97]" />
                            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search part or number"
                                className="w-40 bg-transparent outline-none placeholder:text-[#a0a4ab] sm:w-56" />
                        </label>
                    </div>
                    <div className="mt-3 overflow-x-auto">
                        <table className="w-full min-w-[620px] text-sm">
                            <thead>
                                <tr className="text-left text-[11px] text-[#8b8f97]">
                                    <th className="py-2 font-medium">Part</th>
                                    <th className="py-2 text-right font-medium">On hand</th>
                                    <th className="py-2 text-right font-medium">Reorder at</th>
                                    <th className="py-2 text-right font-medium">Short by</th>
                                    <th className="py-2 text-right font-medium">Status</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-[#f1f2f6]">
                                {loading && [0, 1, 2, 3].map((i) => <tr key={i}><td colSpan={5} className="py-2"><div className="h-12 animate-pulse rounded-2xl bg-black/5" /></td></tr>)}
                                {!loading && rows.length === 0 && (
                                    <tr><td colSpan={5} className="py-12 text-center text-[#9ca0a8]">
                                        {need.length === 0 ? "Nothing needs purchasing — every part is above its reorder level." : "No parts match."}
                                    </td></tr>
                                )}
                                {rows.slice(0, limit).map((p) => (
                                    <tr key={p.product_id} className="hover:bg-[#fafafc]">
                                        <td className="py-2.5">
                                            <Link href={`/admin/products?open=${p.product_id}`} className="flex items-center gap-3">
                                                <PartThumb src={p.thumbnail_url} alt={p.name} className="h-12 w-12 rounded-xl" />
                                                <span className="min-w-0">
                                                    <span className="block truncate font-medium text-[#14151a]">{p.name}</span>
                                                    <span className="block truncate font-mono text-[11px] text-[#a0a4ab]">{p.part_number ?? p.sku} · {p.category}</span>
                                                </span>
                                            </Link>
                                        </td>
                                        <td className="py-2.5 text-right font-semibold text-[#14151a]">{nf.format(p.quantity_on_hand)}</td>
                                        <td className="py-2.5 text-right text-[#6b7078]">{nf.format(p.reorder_point)}</td>
                                        <td className="py-2.5 text-right font-semibold text-[#3b5bdb]">{nf.format(Math.max(p.reorder_point - p.quantity_on_hand, 0))}</td>
                                        <td className="py-2.5 text-right"><Tag out={p.status === "out_of_stock"} /></td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                    {rows.length > limit && (
                        <div className="pt-3 text-center">
                            <button onClick={() => setLimit(limit + 20)} className="rounded-full bg-[#f1f2f6] px-5 py-2 text-xs font-semibold text-[#14151a] hover:bg-[#e6e8f0]">
                                Show more ({rows.length - limit} left)
                            </button>
                        </div>
                    )}
                </Card>

                {/* Right column */}
                <div className="space-y-4 xl:col-span-4">
                    <Card>
                        <div className="flex items-center justify-between">
                            <h2 className="text-[17px] font-semibold text-[#14151a]">Urgent</h2>
                            <span className="text-xs text-[#8b8f97]">{c.attention} to buy</span>
                        </div>
                        <ul className="mt-3 space-y-2.5">
                            {urgent.length === 0 && !loading && <li className="py-6 text-center text-sm text-[#9ca0a8]">Nothing urgent.</li>}
                            {urgent.map((p) => (
                                <li key={p.product_id} className="rounded-2xl border border-[#eceef4] p-3">
                                    <div className="flex items-center justify-between gap-2">
                                        <Tag out={p.status === "out_of_stock"} />
                                        <AlertTriangle size={14} className={p.status === "out_of_stock" ? "text-[#b42318]" : "text-[#8a6100]"} />
                                    </div>
                                    <p className="mt-2 truncate text-sm font-medium text-[#14151a]">{p.name}</p>
                                    <p className="text-[11px] text-[#8b8f97]">
                                        {p.quantity_on_hand === 0 ? "None left" : `${p.quantity_on_hand} left`} · reorder level {p.reorder_point}
                                    </p>
                                </li>
                            ))}
                        </ul>
                        {c.attention > urgent.length && (
                            <button onClick={() => setTab("attention")} className="mt-3 flex items-center gap-1 text-xs font-semibold text-[#3b5bdb]">
                                View all <ArrowRight size={12} />
                            </button>
                        )}
                    </Card>

                    <Card>
                        <h2 className="text-[17px] font-semibold text-[#14151a]">Stock health</h2>
                        <div className="mt-4 flex items-start justify-around">
                            <Ring pct={healthy} color={BLUE} label="Parts in good stock" />
                            <Ring pct={100 - healthy} color="#e5484d" label="Items to order" />
                        </div>
                    </Card>
                </div>
            </div>

            <div id="build-order" className="scroll-mt-4 space-y-4">
                <OrderBuilder supplierId={supplierId} setSupplierId={setSupplierId} branchId={branchId} setBranchId={setBranchId} need={need} />
                <Orders />
                <GoodsReceived branchId={branchId} supplierId={supplierId} />
                <SupplierCodes supplierId={supplierId} setSupplierId={setSupplierId} />
            </div>

            {/* Simple expense entry */}
            <Card>
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <h2 className="text-[17px] font-semibold text-[#14151a]">Add an expense</h2>
                    <p className="text-xs text-[#8b8f97]">Rent, transport, supplies — anything you spent that isn&apos;t stock.</p>
                </div>
                <div className="mt-3 grid gap-3 md:grid-cols-[160px_1fr_160px_auto]">
                    <select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}
                        className="rounded-2xl border border-[#e6e8eb] bg-white px-3.5 py-2.5 text-sm capitalize outline-none focus:border-[#14151a]">
                        {EXPENSE_CATEGORIES.map((x) => <option key={x} value={x}>{x.replace("_", " ")}</option>)}
                    </select>
                    <input value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="What was it for?"
                        className="rounded-2xl border border-[#e6e8eb] bg-white px-3.5 py-2.5 text-sm outline-none placeholder:text-[#a0a4ab] focus:border-[#14151a]"
                        onKeyDown={(e) => e.key === "Enter" && submitExpense()} />
                    <div className="relative">
                        <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-xs text-[#a0a4ab]">KES</span>
                        <input type="number" min="0" step="0.01" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} placeholder="Amount"
                            className="w-full rounded-2xl border border-[#e6e8eb] bg-white py-2.5 pl-11 pr-3 text-sm outline-none placeholder:text-[#a0a4ab] focus:border-[#14151a]"
                            onKeyDown={(e) => e.key === "Enter" && submitExpense()} />
                    </div>
                    <button onClick={submitExpense} disabled={addExpense.isPending}
                        className="flex items-center justify-center gap-1.5 rounded-2xl px-5 py-2.5 text-sm font-semibold text-white disabled:opacity-60" style={{ background: NAVY }}>
                        {addExpense.isPending ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />} Add
                    </button>
                </div>
                {(expenses.data ?? []).length > 0 && (
                    <ul className="mt-4 divide-y divide-[#f1f2f6]">
                        {(expenses.data ?? []).slice(0, 4).map((e: any) => (
                            <li key={e.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
                                <span className="min-w-0">
                                    <span className="block truncate font-medium text-[#14151a]">{e.description}</span>
                                    <span className="block text-[11px] capitalize text-[#9ca0a8]">{String(e.category).replace("_", " ")}</span>
                                </span>
                                <span className="shrink-0 font-semibold text-[#14151a]">KES {nf.format(Number(e.amount))}</span>
                            </li>
                        ))}
                    </ul>
                )}
            </Card>
        </div>
    );
}
