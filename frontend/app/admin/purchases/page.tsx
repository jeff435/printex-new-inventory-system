"use client";
import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { purchasesApi, suppliersApi, expensesApi, productsApi, analyticsApi, api } from "@/lib/api";
import SharePdfButton from "@/components/admin/SharePdfButton";
import { useAuthStore } from "@/stores";
import toast from "react-hot-toast";
import { Plus, X, Truck, Receipt, Building2, CheckCircle, XCircle, Search, ChevronUp, ChevronDown, Printer, FileSpreadsheet, Download, Loader2, Pencil, Trash2, TrendingUp } from "lucide-react";
import Link from "next/link";
import {
    ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip, CartesianGrid,
} from "recharts";

const inp = "w-full px-3 py-2 text-sm bg-white border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-400 text-gray-800 placeholder:text-gray-400";

function money(v: number | string) {
    return `KES ${Number(v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

const EXPENSE_CATEGORIES = ["rent", "utilities", "transport", "salaries", "office_supplies", "maintenance", "other"];

type Tab = "purchases" | "expenses" | "suppliers";

const TAB_HELP: Record<Tab, string> = {
    purchases: "Record what you're buying from a supplier. It is saved as a Draft first and does not touch stock until you click the tick on delivery — that is what adds the quantity to Inventory.",
    expenses: "Running costs that aren't stock — rent, transport, salaries, utilities. These don't touch inventory; they only feed the cost totals in Director Analytics.",
    suppliers: "The companies you buy parts from — add one here first, then pick it when creating a purchase.",
};

const CAT_COLORS = ["#2563eb", "#7c3aed", "#f59e0b", "#10b981", "#ec4899", "#06b6d4", "#94a3b8"];

function short(v: number) {
    if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
    if (v >= 1_000) return `${(v / 1_000).toFixed(v >= 10_000 ? 0 : 1)}k`;
    return String(Math.round(v));
}

function Overview({ tab, setTab }: { tab: Tab; setTab: (t: Tab) => void }) {
    const { data: purchases } = useQuery({ queryKey: ["purchases"], queryFn: () => purchasesApi.list().then((r) => r.data) });
    const { data: expenses } = useQuery({ queryKey: ["expenses"], queryFn: () => expensesApi.list().then((r) => r.data) });
    const { data: report } = useQuery({
        queryKey: ["po-count"],
        queryFn: () => analyticsApi.stockReport({ status: "all" }).then((r) => r.data),
        staleTime: 60_000,
    });

    const buys: any[] = (purchases ?? []).filter((p: any) => p.status !== "cancelled");
    const exps: any[] = expenses ?? [];
    const sum = (a: any[], f: (x: any) => number) => a.reduce((t, x) => t + f(x), 0);
    const buyTotal = sum(buys, (p) => Number(p.total_amount) || 0);
    const expTotal = sum(exps, (e) => Number(e.amount) || 0);

    // Last six months, purchases vs expenses.
    const now = new Date();
    const months = Array.from({ length: 6 }, (_, i) => {
        const d = new Date(now.getFullYear(), now.getMonth() - (5 - i), 1);
        return { key: `${d.getFullYear()}-${d.getMonth()}`, label: d.toLocaleString(undefined, { month: "short" }), purchases: 0, expenses: 0 };
    });
    const bucket = (iso: string) => { const d = new Date(iso); return months.find((m) => m.key === `${d.getFullYear()}-${d.getMonth()}`); };
    buys.forEach((p) => { const b = bucket(p.created_at); if (b) b.purchases += Number(p.total_amount) || 0; });
    exps.forEach((e) => { const b = bucket(e.created_at); if (b) b.expenses += Number(e.amount) || 0; });

    const byStatus = ["received", "draft", "cancelled"].map((st) => {
        const rows = (purchases ?? []).filter((p: any) => p.status === st);
        return { st, count: rows.length, total: sum(rows, (p) => Number(p.total_amount) || 0) };
    });

    const byCat: Record<string, number> = {};
    exps.forEach((e) => { byCat[e.category] = (byCat[e.category] || 0) + (Number(e.amount) || 0); });
    const cats = Object.entries(byCat).sort((a, b) => b[1] - a[1]);
    const catMax = Math.max(1, ...cats.map((c) => c[1]));

    const need = (report?.items ?? report?.rows ?? []).filter((r: any) => r.status && r.status !== "in_stock");
    const totalParts = (report?.items ?? report?.rows ?? []).length;
    const needPct = totalParts ? Math.round((need.length / totalParts) * 100) : 0;

    const spend = [
        { label: "Received purchases", value: byStatus[0].total, color: "#2563eb" },
        { label: "Draft purchases", value: byStatus[1].total, color: "#f59e0b" },
        { label: "Expenses", value: expTotal, color: "#10b981" },
    ];
    const spendTotal = Math.max(1, sum(spend, (x) => x.value));

    return (
        <div className="space-y-4">
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                <div className="admin-card p-5 lg:col-span-2">
                    <div className="flex items-start justify-between gap-3 flex-wrap">
                        <h2 className="text-lg font-bold text-gray-900">Financial analytics</h2>
                        <div className="flex gap-1 rounded-full bg-gray-100 p-1">
                            {([["purchases", "Purchases"], ["expenses", "Expenses"], ["suppliers", "Suppliers"]] as [Tab, string][]).map(([k, l]) => (
                                <button key={k} onClick={() => setTab(k)}
                                    className={`px-3.5 py-1 rounded-full text-xs font-semibold transition ${tab === k ? "bg-gray-900 text-white shadow" : "text-gray-500 hover:text-gray-800"}`}>
                                    {l}
                                </button>
                            ))}
                        </div>
                    </div>
                    <div className="flex items-end gap-8 mt-4 flex-wrap">
                        <div>
                            <p className="text-xs text-gray-500">Purchases</p>
                            <p className="text-2xl font-bold text-gray-900">{money(buyTotal)}</p>
                        </div>
                        <div>
                            <p className="text-xs text-gray-500">Expenses</p>
                            <p className="text-2xl font-bold text-gray-900">{money(expTotal)}</p>
                        </div>
                        <div className="ml-auto flex items-center gap-3 text-xs text-gray-500">
                            <span className="flex items-center gap-1.5"><i className="w-2.5 h-2.5 rounded-full bg-blue-600" />Purchases</span>
                            <span className="flex items-center gap-1.5"><i className="w-2.5 h-2.5 rounded-full bg-emerald-400" />Expenses</span>
                        </div>
                    </div>
                    <div className="h-48 mt-2">
                        <ResponsiveContainer width="100%" height="100%">
                            <BarChart data={months} barGap={4} margin={{ top: 10, right: 0, left: 0, bottom: 0 }}>
                                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#eef0f4" />
                                <XAxis dataKey="label" stroke="#94a3b8" fontSize={11} tickLine={false} axisLine={false} />
                                <YAxis stroke="#94a3b8" fontSize={11} tickLine={false} axisLine={false} tickFormatter={short} width={40} />
                                <Tooltip cursor={{ fill: "#f4f6fb" }} formatter={(v: any, n: any) => [money(v), n === "purchases" ? "Purchases" : "Expenses"]}
                                    contentStyle={{ background: "#0f172a", color: "#fff", borderRadius: 12, border: "none", fontSize: 12 }} />
                                <Bar dataKey="purchases" fill="#2563eb" radius={[8, 8, 8, 8]} maxBarSize={22} />
                                <Bar dataKey="expenses" fill="#34d399" radius={[8, 8, 8, 8]} maxBarSize={22} />
                            </BarChart>
                        </ResponsiveContainer>
                    </div>
                </div>

                <div className="rounded-[20px] bg-gray-900 text-white p-5 flex flex-col">
                    <p className="text-xs text-gray-400">Parts to purchase</p>
                    <p className="text-4xl font-bold mt-1">{need.length}</p>
                    <p className="text-xs text-gray-400 mt-1">out of stock or low on stock</p>
                    <div className="mt-5">
                        <div className="flex justify-between text-xs text-gray-400 mb-1.5"><span>Share of parts</span><span>{needPct}%</span></div>
                        <div className="h-2 rounded-full bg-white/10 overflow-hidden"><div className="h-full rounded-full bg-lime-300" style={{ width: `${needPct}%` }} /></div>
                    </div>
                    <div className="mt-5 space-y-2 text-xs">
                        {need.slice(0, 3).map((r: any) => (
                            <div key={r.product_id ?? r.id} className="flex items-center justify-between gap-2 rounded-xl bg-white/5 px-3 py-2">
                                <span className="truncate">{r.name}</span>
                                <span className={`font-semibold ${r.status === "out_of_stock" ? "text-red-300" : "text-amber-300"}`}>{r.status === "out_of_stock" ? "Out" : "Low"}</span>
                            </div>
                        ))}
                        {need.length === 0 && <p className="text-gray-400">Everything is in stock.</p>}
                    </div>
                    <Link href="/admin/purchase-orders" className="mt-auto pt-5">
                        <span className="block text-center rounded-full bg-lime-300 text-gray-900 text-sm font-semibold py-2.5 hover:bg-lime-200 transition">View purchase order</span>
                    </Link>
                </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                <div className="admin-card p-5">
                    <h3 className="text-sm font-bold text-gray-900 mb-3">Accounts</h3>
                    <div className="space-y-2.5">
                        {byStatus.map((b) => (
                            <div key={b.st} className="flex items-center gap-3">
                                <span className={`w-9 h-9 rounded-xl flex items-center justify-center ${b.st === "received" ? "bg-emerald-50 text-emerald-600" : b.st === "cancelled" ? "bg-red-50 text-red-500" : "bg-amber-50 text-amber-600"}`}>
                                    {b.st === "received" ? <CheckCircle size={16} /> : b.st === "cancelled" ? <XCircle size={16} /> : <Truck size={16} />}
                                </span>
                                <div className="flex-1 min-w-0">
                                    <p className="text-sm font-semibold text-gray-900 capitalize">{b.st}</p>
                                    <p className="text-xs text-gray-500">{b.count} purchase{b.count === 1 ? "" : "s"}</p>
                                </div>
                                <p className="text-sm font-semibold text-gray-900">{money(b.total)}</p>
                            </div>
                        ))}
                    </div>
                </div>

                <div className="admin-card p-5">
                    <h3 className="text-sm font-bold text-gray-900 mb-3">Expenses</h3>
                    {cats.length === 0 ? <p className="text-xs text-gray-400">No expenses logged yet.</p> : (
                        <div className="space-y-3">
                            {cats.slice(0, 4).map(([c, v], i) => (
                                <div key={c}>
                                    <div className="flex justify-between text-xs mb-1">
                                        <span className="capitalize text-gray-700 font-medium">{c.replace("_", " ")}</span>
                                        <span className="text-gray-500">{money(v)}</span>
                                    </div>
                                    <div className="h-1.5 rounded-full bg-gray-100 overflow-hidden">
                                        <div className="h-full rounded-full" style={{ width: `${(v / catMax) * 100}%`, background: CAT_COLORS[i % CAT_COLORS.length] }} />
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}
                </div>

                <div className="admin-card p-5">
                    <h3 className="text-sm font-bold text-gray-900 mb-3">Spending</h3>
                    <div className="flex h-3 rounded-full overflow-hidden bg-gray-100 gap-0.5">
                        {spend.map((x) => x.value > 0 && <div key={x.label} style={{ width: `${(x.value / spendTotal) * 100}%`, background: x.color }} />)}
                    </div>
                    <div className="mt-4 space-y-2">
                        {spend.map((x) => (
                            <div key={x.label} className="flex items-center justify-between text-xs">
                                <span className="flex items-center gap-2 text-gray-600"><i className="w-2.5 h-2.5 rounded-full" style={{ background: x.color }} />{x.label}</span>
                                <span className="font-semibold text-gray-900">{Math.round((x.value / spendTotal) * 100)}%</span>
                            </div>
                        ))}
                    </div>
                </div>
            </div>
        </div>
    );
}

export default function PurchasesPage() {
    const [tab, setTab] = useState<Tab>("purchases");

    return (
        <div className="theme-bright space-y-4 max-w-[1500px]">
            <div>
                <h1 className="text-xl font-bold text-gray-900">Purchases &amp; Expenses</h1>
                <p className="text-sm text-gray-500 mt-0.5">
                    This is where new stock actually enters the system, and where day-to-day operating costs get logged.
                </p>
            </div>

            <Overview tab={tab} setTab={setTab} />

            <p className="text-xs text-gray-500 px-1">{TAB_HELP[tab]}</p>

            {tab === "purchases" && <PurchasesTab />}
            {tab === "expenses" && <ExpensesTab />}
            {tab === "suppliers" && <SuppliersTab />}
        </div>
    );
}

// ── Purchases ────────────────────────────────────────────────────────────────

function PurchasesTab() {
    const queryClient = useQueryClient();
    const [showForm, setShowForm] = useState(false);
    const [supplierId, setSupplierId] = useState("");
    const [branchId, setBranchId] = useState("");
    const [notes, setNotes] = useState("");
    const [items, setItems] = useState([{ product_id: "", quantity: "1", unit_cost: "" }]);
    // Parallel to `items` — what's typed in each row's search box, and which
    // row (if any) currently has its results dropdown open.
    const [partQueries, setPartQueries] = useState([""]);
    const [openRow, setOpenRow] = useState<number | null>(null);
    // Which row triggered "+ Add New Part" — that row gets the newly
    // created product once the modal succeeds.
    const [newPartForRow, setNewPartForRow] = useState<number | null>(null);
    const [newPart, setNewPart] = useState({ name: "", sku: "", part_number: "", price_kes: "" });
    const [busyExport, setBusyExport] = useState<{ id: string; type: "pdf" | "excel" } | null>(null);

    const { data: purchases, isLoading } = useQuery({
        queryKey: ["purchases"],
        queryFn: () => purchasesApi.list().then((r) => r.data),
    });
    const { data: suppliers } = useQuery({
        queryKey: ["suppliers"],
        queryFn: () => suppliersApi.list().then((r) => r.data),
    });
    const { data: branches } = useQuery({
        queryKey: ["branches-for-purchases"],
        queryFn: () => api.get("/branches").then((r) => r.data),
    });
    const { data: products } = useQuery({
        queryKey: ["products-for-purchases"],
        queryFn: () => productsApi.list({ limit: 200 }).then((r) => r.data),
    });

    const createMutation = useMutation({
        mutationFn: (payload: Record<string, unknown>) => purchasesApi.create(payload),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ["purchases"] });
            toast.success("Purchase order created (draft)");
            setShowForm(false);
            setSupplierId(""); setBranchId(""); setNotes("");
            setItems([{ product_id: "", quantity: "1", unit_cost: "" }]);
            setPartQueries([""]);
        },
        onError: (err: any) => toast.error(err.response?.data?.message || "Failed to create purchase"),
    });

    const receiveMutation = useMutation({
        mutationFn: (id: string) => purchasesApi.receive(id),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ["purchases"] });
            queryClient.invalidateQueries({ queryKey: ["admin-analytics-summary"] });
            toast.success("Stock received and added to inventory");
        },
        onError: (err: any) => toast.error(err.response?.data?.message || "Failed to receive purchase"),
    });

    const cancelMutation = useMutation({
        mutationFn: (id: string) => purchasesApi.cancel(id),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ["purchases"] });
            toast.success("Purchase cancelled");
        },
        onError: (err: any) => toast.error(err.response?.data?.message || "Failed to cancel"),
    });

    // "Add New Part" — a purchase order can only reference a real catalogue
    // product (unlike a proforma invoice, which can bill for something not
    // yet in stock), so "adding manually" here means genuinely creating the
    // product first via the same endpoint the Products page uses, THEN
    // using it as this row's line item. This is what makes it show up on
    // the Products page automatically — it's not a separate, disconnected
    // "manual" entry the way proforma's is.
    const createProductMutation = useMutation({
        mutationFn: (payload: Record<string, unknown>) => api.post("/products", payload),
        onSuccess: (res: any) => {
            const product = res.data;
            queryClient.invalidateQueries({ queryKey: ["products-for-purchases"] });
            queryClient.invalidateQueries({ queryKey: ["admin-products"] });
            if (newPartForRow !== null) {
                setItems((prev) => prev.map((it, i) => i === newPartForRow ? { ...it, product_id: product.id } : it));
            }
            toast.success(`"${product.name}" added to the catalogue`);
            setNewPartForRow(null);
            setNewPart({ name: "", sku: "", part_number: "", price_kes: "" });
        },
        onError: (err: any) => toast.error(err.response?.data?.detail || err.response?.data?.message || "Failed to create part"),
    });

    const handleCreateNewPart = () => {
        if (!newPart.name.trim() || !newPart.sku.trim()) { toast.error("Name and SKU are required"); return; }
        const price = parseFloat(newPart.price_kes);
        if (isNaN(price) || price < 0) { toast.error("Enter a valid price"); return; }
        const slug = newPart.name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "") + "-" + Date.now().toString(36);
        createProductMutation.mutate({
            name: newPart.name.trim(), sku: newPart.sku.trim(), slug,
            part_number: newPart.part_number.trim() || null,
            price_kes: Math.round(price * 100),
        });
    };

    const handleDownload = async (id: string, type: "pdf" | "excel", purchaseNumber: string) => {
        setBusyExport({ id, type });
        try {
            const res = type === "pdf" ? await purchasesApi.pdfBlob(id) : await purchasesApi.excelBlob(id);
            const url = window.URL.createObjectURL(new Blob([res.data]));
            const a = document.createElement("a");
            a.href = url;
            a.download = `${purchaseNumber}.${type === "pdf" ? "pdf" : "xlsx"}`;
            a.click();
            window.URL.revokeObjectURL(url);
        } catch {
            toast.error(`Failed to ${type === "pdf" ? "download PDF" : "export Excel"}`);
        } finally {
            setBusyExport(null);
        }
    };

    const handlePrint = async (id: string) => {
        try {
            const res = await purchasesApi.pdfBlob(id);
            const url = window.URL.createObjectURL(new Blob([res.data], { type: "application/pdf" }));
            const win = window.open(url, "_blank");
            win?.addEventListener("load", () => win.print());
        } catch {
            toast.error("Failed to open for printing");
        }
    };

    const productList = products?.items ?? [];

    // Filters the already-fetched product list client-side by name, SKU, or
    // part number — the same three fields the register/product catalog is
    // organised around, so a search here always reflects the live catalog,
    // not a separate hand-kept list.
    const matchesForQuery = (q: string) => {
        const term = q.trim().toLowerCase();
        if (!term) return productList.slice(0, 8);
        return productList
            .filter((p: any) =>
                p.name?.toLowerCase().includes(term) ||
                p.sku?.toLowerCase().includes(term) ||
                p.part_number?.toLowerCase().includes(term)
            )
            .slice(0, 8);
    };
    const supplierList = suppliers ?? [];
    const branchList = branches?.items ?? branches ?? [];

    const handleCreate = () => {
        if (!supplierId || !branchId) { toast.error("Choose a supplier and a branch"); return; }
        const cleanItems = items
            .filter((it) => it.product_id && it.quantity && it.unit_cost)
            .map((it) => ({ product_id: it.product_id, quantity: parseInt(it.quantity), unit_cost: parseFloat(it.unit_cost) }));
        if (cleanItems.length === 0) { toast.error("Add at least one line item"); return; }
        createMutation.mutate({ supplier_id: supplierId, branch_id: branchId, notes: notes || null, items: cleanItems });
    };

    return (
        <div className="space-y-4">
            <div className="flex justify-end">
                <button onClick={() => setShowForm(!showForm)} className="glass-btn text-sm">
                    {showForm ? <X size={15} /> : <Plus size={15} />}
                    {showForm ? "Cancel" : "New Purchase Order"}
                </button>
            </div>

            {showForm && (
                <div className="admin-card p-4 space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <select value={supplierId} onChange={(e) => setSupplierId(e.target.value)} className={inp}>
                            <option value="">Select supplier *</option>
                            {supplierList.map((s: any) => <option key={s.id} value={s.id}>{s.name}</option>)}
                        </select>
                        <select value={branchId} onChange={(e) => setBranchId(e.target.value)} className={inp}>
                            <option value="">Select branch *</option>
                            {branchList.map((b: any) => <option key={b.id} value={b.id}>{b.name}</option>)}
                        </select>
                    </div>

                    <div className="space-y-2">
                        {items.map((it, idx) => {
                            const selected = productList.find((p: any) => p.id === it.product_id);
                            const query = partQueries[idx] ?? "";
                            const showDropdown = openRow === idx && !selected;
                            return (
                                <div key={idx} className="space-y-1">
                                    <div className="flex gap-2">
                                        <div className="relative flex-1">
                                            <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400" />
                                            <input
                                                type="text"
                                                placeholder="Search part by name, SKU, or part number…"
                                                value={selected ? `${selected.name}${selected.part_number ? ` · ${selected.part_number}` : ""}` : query}
                                                onFocus={() => setOpenRow(idx)}
                                                onChange={(e) => {
                                                    const val = e.target.value;
                                                    setPartQueries((prev) => prev.map((q, i) => i === idx ? val : q));
                                                    // typing again after a part was picked clears the pick, so
                                                    // the field goes back to being a live search box
                                                    setItems((prev) => prev.map((p, i) => i === idx ? { ...p, product_id: "" } : p));
                                                    setOpenRow(idx);
                                                }}
                                                onBlur={() => setTimeout(() => setOpenRow((r) => (r === idx ? null : r)), 150)}
                                                className={`${inp} pl-8`}
                                            />
                                            {showDropdown && (
                                                <div className="absolute z-10 mt-1 w-full bg-white border border-gray-200 rounded-xl shadow-lg max-h-56 overflow-y-auto">
                                                    {matchesForQuery(query).length === 0 ? (
                                                        <p className="px-3 py-2 text-xs text-gray-400">No matching parts</p>
                                                    ) : (
                                                        matchesForQuery(query).map((p: any) => (
                                                            <button
                                                                key={p.id}
                                                                type="button"
                                                                onMouseDown={(e) => e.preventDefault()}
                                                                onClick={() => {
                                                                    setItems((prev) => prev.map((it2, i) => i === idx ? { ...it2, product_id: p.id } : it2));
                                                                    setPartQueries((prev) => prev.map((q, i) => i === idx ? "" : q));
                                                                    setOpenRow(null);
                                                                }}
                                                                className="w-full text-left px-3 py-2 text-xs hover:bg-gray-50 flex flex-col gap-0.5"
                                                            >
                                                                <span className="text-gray-800 font-medium">{p.name}</span>
                                                                <span className="text-gray-400">
                                                                    {p.part_number && <span className="font-mono text-blue-600">{p.part_number}</span>}
                                                                    {p.part_number && p.sku ? " · " : ""}
                                                                    {p.sku}
                                                                </span>
                                                            </button>
                                                        ))
                                                    )}
                                                </div>
                                            )}
                                        </div>
                                        <input type="number" min="1" placeholder="Qty" value={it.quantity}
                                            onChange={(e) => setItems((prev) => prev.map((p, i) => i === idx ? { ...p, quantity: e.target.value } : p))}
                                            className={`${inp} w-20`} />
                                        <input type="number" min="0" step="0.01" placeholder="Unit cost (KES)" value={it.unit_cost}
                                            onChange={(e) => setItems((prev) => prev.map((p, i) => i === idx ? { ...p, unit_cost: e.target.value } : p))}
                                            className={`${inp} w-36`} />
                                        <button onClick={() => {
                                            setItems((prev) => prev.filter((_, i) => i !== idx));
                                            setPartQueries((prev) => prev.filter((_, i) => i !== idx));
                                        }} disabled={items.length === 1}
                                            className="p-2 text-gray-400 hover:text-red-500 disabled:opacity-30"><X size={15} /></button>
                                    </div>
                                </div>
                            );
                        })}
                        <div className="flex items-center gap-3">
                            <button onClick={() => {
                                setItems((prev) => [...prev, { product_id: "", quantity: "1", unit_cost: "" }]);
                                setPartQueries((prev) => [...prev, ""]);
                            }}
                                className="text-xs text-blue-600 hover:underline">+ Add line item</button>
                            <button
                                onClick={() => {
                                    // Opens the modal targeting a fresh new row, so picking/creating
                                    // a part doesn't overwrite whatever's already in the last row.
                                    setItems((prev) => [...prev, { product_id: "", quantity: "1", unit_cost: "" }]);
                                    setPartQueries((prev) => [...prev, ""]);
                                    setNewPartForRow(items.length);
                                }}
                                className="flex items-center gap-1 text-xs text-gray-600 hover:text-gray-900 border border-gray-200 rounded-lg px-2 py-1"
                            >
                                <Plus size={11} /> Add New Part
                            </button>
                        </div>
                    </div>

                    <textarea placeholder="Notes" value={notes} onChange={(e) => setNotes(e.target.value)} className={`${inp} h-16`} />
                    <p className="text-xs text-gray-400 -mt-2">
                        Can't find a part above? Use "+ Add New Part" — it's added to the Products catalogue right away and to this order.
                    </p>

                    <button onClick={handleCreate} disabled={createMutation.isPending} className="glass-btn text-sm disabled:opacity-50">
                        {createMutation.isPending ? "Creating..." : "Create Purchase Order"}
                    </button>
                </div>
            )}

            {isLoading ? (
                <p className="text-sm text-gray-400">Loading...</p>
            ) : (purchases ?? []).length === 0 ? (
                <div className="admin-card p-8 text-center text-gray-400 text-sm">No purchase orders yet.</div>
            ) : (
                <div className="space-y-2">
                    <p className="text-xs text-gray-400 px-1">
                        <span className="font-medium text-gray-500">Draft</span> = created, stock not added yet ·{" "}
                        <span className="font-medium text-green-600">Received</span> = ✓ clicked, stock added ·{" "}
                        <span className="font-medium text-red-500">Cancelled</span> = won't be received
                    </p>
                    {(purchases ?? []).map((p: any) => (
                        <div key={p.id} className="admin-card p-4 flex items-center justify-between gap-3 flex-wrap">
                            <div>
                                <p className="font-semibold text-sm text-gray-900">{p.purchase_number}</p>
                                <p className="text-xs text-gray-500">{money(p.total_amount)} · {p.items?.length ?? 0} line items</p>
                            </div>
                            <div className="flex items-center gap-1.5 flex-wrap">
                                <span className={`text-xs px-2 py-0.5 rounded-full font-medium capitalize ${p.status === "received" ? "bg-green-100 text-green-700" : p.status === "cancelled" ? "bg-red-100 text-red-700" : "bg-gray-100 text-gray-600"
                                    }`}>{p.status}</span>
                                <button onClick={() => handlePrint(p.id)} title="Print"
                                    className="flex items-center gap-1 bg-white hover:bg-gray-50 text-gray-700 border border-gray-200 px-2 py-1 rounded-lg text-xs font-medium">
                                    <Printer size={12} /> Print
                                </button>
                                <button onClick={() => handleDownload(p.id, "excel", p.purchase_number)} disabled={busyExport?.id === p.id && busyExport.type === "excel"}
                                    className="flex items-center gap-1 bg-white hover:bg-gray-50 text-gray-700 border border-gray-200 px-2 py-1 rounded-lg text-xs font-medium disabled:opacity-50">
                                    {busyExport?.id === p.id && busyExport.type === "excel" ? <Loader2 size={12} className="animate-spin" /> : <FileSpreadsheet size={12} />} Excel
                                </button>
                                <button onClick={() => handleDownload(p.id, "pdf", p.purchase_number)} disabled={busyExport?.id === p.id && busyExport.type === "pdf"}
                                    className="flex items-center gap-1 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white px-2 py-1 rounded-lg text-xs font-medium">
                                    {busyExport?.id === p.id && busyExport.type === "pdf" ? <Loader2 size={12} className="animate-spin" /> : <Download size={12} />} PDF
                                </button>
                                <SharePdfButton getPdf={() => purchasesApi.pdfBlob(p.id)} filename={`${p.purchase_number}.pdf`}
                                    title={`Purchase order ${p.purchase_number} - Printex Engineers`} iconSize={12}
                                    className="flex items-center gap-1.5 bg-[#e7f8ee] hover:bg-[#d5f2e1] text-[#0b6b3a] px-2.5 py-1 rounded-lg text-xs font-semibold disabled:opacity-60" />
                                {p.status === "draft" && (
                                    <>
                                        <button onClick={() => receiveMutation.mutate(p.id)} title="Mark received — adds stock"
                                            className="p-2 text-gray-400 hover:text-green-600 hover:bg-green-50 rounded-lg">
                                            <CheckCircle size={15} />
                                        </button>
                                        <button onClick={() => cancelMutation.mutate(p.id)} title="Cancel"
                                            className="p-2 text-gray-400 hover:text-red-500 hover:bg-red-50 rounded-lg">
                                            <XCircle size={15} />
                                        </button>
                                    </>
                                )}
                            </div>
                        </div>
                    ))}
                </div>
            )}

            {newPartForRow !== null && (
                <div className="fixed inset-0 z-[999] flex items-start sm:items-center justify-center bg-black/40 p-3 sm:p-6">
                    <div className="w-full max-w-md bg-white rounded-2xl shadow-2xl mt-10 sm:mt-0">
                        <div className="flex items-center justify-between px-5 py-4 border-b border-gray-100">
                            <h3 className="font-semibold text-gray-900">Add a new part</h3>
                            <button onClick={() => setNewPartForRow(null)} className="p-1.5 text-gray-400 hover:text-gray-700 rounded-lg hover:bg-gray-100"><X size={18} /></button>
                        </div>
                        <div className="p-5 space-y-3">
                            <p className="text-xs text-gray-400 -mt-1">This creates a real product in your catalogue — it'll show up on the Products page too, not just this order.</p>
                            <input autoFocus placeholder="Part name *" value={newPart.name} onChange={(e) => setNewPart({ ...newPart, name: e.target.value })} className={inp} />
                            <div className="grid grid-cols-2 gap-3">
                                <input placeholder="SKU *" value={newPart.sku} onChange={(e) => setNewPart({ ...newPart, sku: e.target.value })} className={inp} />
                                <input placeholder="Part number" value={newPart.part_number} onChange={(e) => setNewPart({ ...newPart, part_number: e.target.value })} className={inp} />
                            </div>
                            <input type="number" min="0" step="0.01" placeholder="Selling price (KES) *" value={newPart.price_kes} onChange={(e) => setNewPart({ ...newPart, price_kes: e.target.value })} className={inp} />
                        </div>
                        <div className="px-5 py-3 border-t border-gray-100 flex items-center justify-end gap-2">
                            <button onClick={() => setNewPartForRow(null)} className="text-sm text-gray-500 hover:text-gray-700 px-3 py-2">Cancel</button>
                            <button onClick={handleCreateNewPart} disabled={createProductMutation.isPending} className="glass-btn text-sm px-4 py-2 disabled:opacity-50">
                                {createProductMutation.isPending ? "Adding..." : "Add & Use in this Order"}
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}

// ── Expenses ─────────────────────────────────────────────────────────────────

function ExpensesTab() {
    const queryClient = useQueryClient();
    const [showForm, setShowForm] = useState(false);
    const [form, setForm] = useState({ category: "other", description: "", amount: "" });

    const { data: expenses, isLoading } = useQuery({
        queryKey: ["expenses"],
        queryFn: () => expensesApi.list().then((r) => r.data),
    });

    const createMutation = useMutation({
        mutationFn: (payload: Record<string, unknown>) => expensesApi.create(payload),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ["expenses"] });
            queryClient.invalidateQueries({ queryKey: ["admin-analytics-summary"] });
            toast.success("Expense logged");
            setShowForm(false);
            setForm({ category: "other", description: "", amount: "" });
        },
        onError: (err: any) => toast.error(err.response?.data?.message || "Failed to log expense"),
    });

    // Restocking statement: orders whose goods have come back and been cleared
    // into stock. Shown for information only — their cost is already counted
    // under Purchases, so it is NOT added to the expense totals a second time.
    const { data: allPurchases } = useQuery({
        queryKey: ["purchases"],
        queryFn: () => purchasesApi.list().then((r) => r.data),
    });
    const restocked = (allPurchases ?? []).filter((p: any) => p.status === "received").slice(0, 8);

    const handleCreate = () => {
        if (!form.description.trim() || !form.amount) { toast.error("Description and amount are required"); return; }
        createMutation.mutate({ category: form.category, description: form.description, amount: parseFloat(form.amount) });
    };

    return (
        <div className="space-y-4">
            {restocked.length > 0 && (
                <div className="admin-card p-4">
                    <p className="text-sm font-semibold text-gray-900">Restocking — goods received &amp; cleared</p>
                    <p className="text-xs text-gray-500 mt-0.5">The system knows these orders arrived and were added to stock. Their cost is already counted under Purchases.</p>
                    <ul className="mt-2 divide-y divide-gray-100">
                        {restocked.map((p: any) => (
                            <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                                <span className="text-gray-700">
                                    <b className="text-gray-900">{p.purchase_number}</b> from {p.supplier_name ?? "supplier"} — {p.items?.length ?? 0} part{(p.items?.length ?? 0) === 1 ? "" : "s"} received &amp; cleared
                                </span>
                                <span className="text-xs text-gray-500">
                                    {p.received_at ? new Date(p.received_at).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric" }) : ""}
                                    {Number(p.total_amount) > 0 ? ` · ${money(p.total_amount)}` : ""}
                                </span>
                            </li>
                        ))}
                    </ul>
                </div>
            )}
            <div className="flex justify-end">
                <button onClick={() => setShowForm(!showForm)} className="glass-btn text-sm">
                    {showForm ? <X size={15} /> : <Plus size={15} />}
                    {showForm ? "Cancel" : "Log Expense"}
                </button>
            </div>

            {showForm && (
                <div className="admin-card p-4 space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} className={inp}>
                            {EXPENSE_CATEGORIES.map((c) => <option key={c} value={c}>{c.replace("_", " ")}</option>)}
                        </select>
                        <div className="relative">
                            <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-gray-400">KES</span>
                            <input type="number" min="0" step="0.01" placeholder="Amount" value={form.amount}
                                onChange={(e) => setForm({ ...form, amount: e.target.value })} className={`${inp} pl-11`} />
                        </div>
                    </div>
                    <input placeholder="Description *" value={form.description}
                        onChange={(e) => setForm({ ...form, description: e.target.value })} className={inp} />
                    <button onClick={handleCreate} disabled={createMutation.isPending} className="glass-btn text-sm disabled:opacity-50">
                        {createMutation.isPending ? "Saving..." : "Log Expense"}
                    </button>
                </div>
            )}

            {isLoading ? (
                <p className="text-sm text-gray-400">Loading...</p>
            ) : (expenses ?? []).length === 0 ? (
                <div className="admin-card p-8 text-center text-gray-400 text-sm">No expenses logged yet.</div>
            ) : (
                <div className="space-y-2">
                    {(expenses ?? []).map((e: any) => (
                        <div key={e.id} className="admin-card p-4 flex items-center justify-between">
                            <div>
                                <p className="text-sm font-medium text-gray-900">{e.description}</p>
                                <p className="text-xs text-gray-500 capitalize">{e.category.replace("_", " ")}</p>
                            </div>
                            <p className="text-sm font-semibold text-gray-900">{money(e.amount)}</p>
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
}

// ── Suppliers ────────────────────────────────────────────────────────────────

function SupplierTaggedParts({ supplierId, supplierName, branchList }: { supplierId: string; supplierName: string; branchList: any[] }) {
    const queryClient = useQueryClient();
    const [checked, setChecked] = useState<Record<string, boolean>>({});
    const [createdPurchase, setCreatedPurchase] = useState<any | null>(null);
    const [busy, setBusy] = useState<"" | "print" | "excel" | "pdf" | "list-excel" | "list-pdf">("");

    const { data: parts, isLoading } = useQuery({
        queryKey: ["supplier-tagged-parts", supplierId],
        queryFn: () => suppliersApi.taggedParts(supplierId).then((r) => r.data),
    });

    // Downloads/prints the tagged-parts list itself — every part ever tagged
    // to this supplier — independent of creating a purchase order below.
    const handleListPrint = () => window.print();

    const handleListExportExcel = async () => {
        setBusy("list-excel");
        try {
            const res = await suppliersApi.taggedPartsExcelBlob(supplierId);
            const url = window.URL.createObjectURL(new Blob([res.data]));
            const a = document.createElement("a");
            a.href = url; a.download = `${supplierName.replace(/\s+/g, "_")}_tagged_parts.xlsx`;
            a.click(); window.URL.revokeObjectURL(url);
        } catch {
            toast.error("Failed to export Excel");
        } finally {
            setBusy("");
        }
    };

    const handleListDownloadPdf = async () => {
        setBusy("list-pdf");
        try {
            const res = await suppliersApi.taggedPartsPdfBlob(supplierId);
            const url = window.URL.createObjectURL(new Blob([res.data]));
            const a = document.createElement("a");
            a.href = url; a.download = `${supplierName.replace(/\s+/g, "_")}_tagged_parts.pdf`;
            a.click(); window.URL.revokeObjectURL(url);
        } catch {
            toast.error("Failed to download PDF");
        } finally {
            setBusy("");
        }
    };

    const createPO = useMutation({
        mutationFn: (payload: Record<string, unknown>) => purchasesApi.create(payload),
        onSuccess: (res) => {
            queryClient.invalidateQueries({ queryKey: ["purchases"] });
            toast.success(`Draft purchase order ${res.data.purchase_number} created`);
            setCreatedPurchase(res.data);
        },
        onError: (err: any) => toast.error(err.response?.data?.message || "Failed to create purchase order"),
    });

    const checkedIds = Object.keys(checked).filter((id) => checked[id]);

    const handleCreatePO = () => {
        if (checkedIds.length === 0) { toast.error("Tick at least one part first"); return; }
        const branchId = branchList[0]?.id;
        if (!branchId) { toast.error("No branch found — add a branch first"); return; }
        createPO.mutate({
            supplier_id: supplierId,
            branch_id: branchId,
            notes: "Draft order — created from Suppliers page tagged parts",
            items: checkedIds.map((id) => ({ product_id: id, quantity: 1, unit_cost: 0 })),
        });
    };

    const handlePrint = () => window.print();

    const handleExportExcel = async () => {
        if (!createdPurchase) return;
        setBusy("excel");
        try {
            const res = await purchasesApi.excelBlob(createdPurchase.id);
            const url = window.URL.createObjectURL(new Blob([res.data]));
            const a = document.createElement("a");
            a.href = url; a.download = `${createdPurchase.purchase_number}.xlsx`;
            a.click(); window.URL.revokeObjectURL(url);
        } catch {
            toast.error("Failed to export Excel");
        } finally {
            setBusy("");
        }
    };

    const handleDownloadPdf = async () => {
        if (!createdPurchase) return;
        setBusy("pdf");
        try {
            const res = await purchasesApi.pdfBlob(createdPurchase.id);
            const url = window.URL.createObjectURL(new Blob([res.data]));
            const a = document.createElement("a");
            a.href = url; a.download = `${createdPurchase.purchase_number}.pdf`;
            a.click(); window.URL.revokeObjectURL(url);
        } catch {
            toast.error("Failed to download PDF");
        } finally {
            setBusy("");
        }
    };

    if (isLoading) return <p className="text-xs text-gray-400 px-4 pb-3">Loading tagged parts…</p>;
    if (!parts || parts.length === 0) {
        return <p className="text-xs text-gray-400 px-4 pb-3">No parts tagged with this supplier yet — tag one from the product's Suppliers section when adding or editing it.</p>;
    }

    return (
        <div className="px-4 pb-4 space-y-2 border-t border-gray-100 pt-3 mt-1">
            <div className="flex items-center justify-between flex-wrap gap-2">
                <p className="text-xs text-gray-500">
                    Every part ever tagged to this supplier ({parts.length}). Click a part to open it in the catalogue.
                </p>
                <div className="flex items-center gap-2 flex-wrap print:hidden">
                    <button onClick={handleListPrint} className="flex items-center gap-1.5 bg-white hover:bg-gray-50 text-gray-700 border border-gray-200 px-2.5 py-1 rounded-lg text-xs font-semibold shadow-sm">
                        <Printer size={12} /> Print
                    </button>
                    <button onClick={handleListExportExcel} disabled={busy === "list-excel"} className="flex items-center gap-1.5 bg-white hover:bg-gray-50 text-gray-700 border border-gray-200 px-2.5 py-1 rounded-lg text-xs font-semibold shadow-sm disabled:opacity-50">
                        {busy === "list-excel" ? <Loader2 size={12} className="animate-spin" /> : <FileSpreadsheet size={12} />} Excel
                    </button>
                    <button onClick={handleListDownloadPdf} disabled={busy === "list-pdf"} className="flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white px-2.5 py-1 rounded-lg text-xs font-semibold shadow-sm">
                        {busy === "list-pdf" ? <Loader2 size={12} className="animate-spin" /> : <Download size={12} />} PDF
                    </button>
                    <SharePdfButton getPdf={() => suppliersApi.taggedPartsPdfBlob(supplierId)} filename={`${supplierName.replace(/[^\w-]+/g, "_")}_tagged_parts.pdf`}
                        title={`Parts list - ${supplierName}`} iconSize={12}
                        className="flex items-center gap-1.5 bg-[#e7f8ee] hover:bg-[#d5f2e1] text-[#0b6b3a] px-2.5 py-1 rounded-lg text-xs font-semibold disabled:opacity-60" />
                </div>
            </div>
            <div className="max-h-52 overflow-y-auto space-y-1">
                {parts.map((p: any) => (
                    <div key={p.product_id} className="flex items-center justify-between gap-2 text-xs py-1">
                        <div className="flex items-center gap-2 min-w-0">
                            <input
                                type="checkbox"
                                checked={!!checked[p.product_id]}
                                onChange={(e) => setChecked((prev) => ({ ...prev, [p.product_id]: e.target.checked }))}
                            />
                            <span className="font-mono text-blue-600 flex-shrink-0">{p.part_number || "—"}</span>
                            <span className="text-gray-700 truncate">{p.name}</span>
                            {p.price_usd != null && <span className="text-gray-400 flex-shrink-0">· ${(p.price_usd / 100).toLocaleString()}</span>}
                        </div>
                        <Link
                            href={`/admin/products/new?edit=${p.product_id}`}
                            className="flex items-center gap-1 text-blue-600 hover:underline flex-shrink-0"
                            title="Edit this part"
                        >
                            <Pencil size={11} /> Edit
                        </Link>
                    </div>
                ))}
            </div>
            <p className="text-xs text-gray-500 pt-1">Tick parts below to create a draft purchase order for this supplier.</p>
            <button onClick={handleCreatePO} disabled={createPO.isPending} className="glass-btn text-xs disabled:opacity-50">
                {createPO.isPending ? "Creating…" : `Create Purchase Order (${checkedIds.length} selected)`}
            </button>

            {createdPurchase && (
                <div className="admin-card p-3 bg-green-50 border-green-100 flex flex-col gap-2">
                    <p className="text-xs text-green-800">
                        Draft <b>{createdPurchase.purchase_number}</b> created — visible in the Purchases tab, still needs Receive once the order actually arrives.
                    </p>
                    <div className="flex items-center gap-2 flex-wrap print:hidden">
                        <button onClick={handlePrint} className="flex items-center gap-1.5 bg-white hover:bg-gray-50 text-gray-700 border border-gray-200 px-3 py-1.5 rounded-xl text-xs font-semibold shadow-sm">
                            <Printer size={13} /> Print
                        </button>
                        <button onClick={handleExportExcel} disabled={busy === "excel"} className="flex items-center gap-1.5 bg-white hover:bg-gray-50 text-gray-700 border border-gray-200 px-3 py-1.5 rounded-xl text-xs font-semibold shadow-sm disabled:opacity-50">
                            {busy === "excel" ? <Loader2 size={13} className="animate-spin" /> : <FileSpreadsheet size={13} />} Export to Excel
                        </button>
                        <button onClick={handleDownloadPdf} disabled={busy === "pdf"} className="flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white px-3 py-1.5 rounded-xl text-xs font-semibold shadow-sm">
                            {busy === "pdf" ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />} Download PDF
                        </button>
                        <SharePdfButton getPdf={() => purchasesApi.pdfBlob(createdPurchase.id)} filename={`${createdPurchase.purchase_number}.pdf`}
                            title={`Purchase order ${createdPurchase.purchase_number} - Printex Engineers`} />
                    </div>
                </div>
            )}
        </div>
    );
}

// ── Purchase history for one supplier — the parts actually bought from
// them (RECEIVED purchase orders only), with Print / Excel / PDF buttons.
// Sits alongside SupplierTaggedParts (which shows what COULD be bought,
// whether or not it ever was) inside each expanded supplier row.
function SupplierPurchaseHistory({ supplierId, supplierName }: { supplierId: string; supplierName: string }) {
    const [busy, setBusy] = useState<"" | "excel" | "pdf">("");

    const { data: rows, isLoading } = useQuery({
        queryKey: ["supplier-purchase-history", supplierId],
        queryFn: () => suppliersApi.purchaseHistory(supplierId).then((r) => r.data),
    });

    const handlePrint = () => window.print();

    const handleExportExcel = async () => {
        setBusy("excel");
        try {
            const res = await suppliersApi.purchaseHistoryExcelBlob(supplierId);
            const url = window.URL.createObjectURL(new Blob([res.data]));
            const a = document.createElement("a");
            a.href = url; a.download = `${supplierName.replace(/\s+/g, "_")}_purchase_history.xlsx`;
            a.click(); window.URL.revokeObjectURL(url);
        } catch {
            toast.error("Failed to export Excel");
        } finally {
            setBusy("");
        }
    };

    const handleDownloadPdf = async () => {
        setBusy("pdf");
        try {
            const res = await suppliersApi.purchaseHistoryPdfBlob(supplierId);
            const url = window.URL.createObjectURL(new Blob([res.data]));
            const a = document.createElement("a");
            a.href = url; a.download = `${supplierName.replace(/\s+/g, "_")}_purchase_history.pdf`;
            a.click(); window.URL.revokeObjectURL(url);
        } catch {
            toast.error("Failed to download PDF");
        } finally {
            setBusy("");
        }
    };

    const totalSpent = (rows ?? []).reduce((sum: number, r: any) => sum + (r.total_spent_kes || 0), 0);

    return (
        <div className="border-t border-gray-100 p-4 space-y-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
                <p className="text-xs font-semibold text-gray-500">
                    Purchase history — parts actually bought from this supplier (received orders only)
                </p>
                {(rows ?? []).length > 0 && (
                    <div className="flex items-center gap-2 print:hidden">
                        <button onClick={handlePrint} className="flex items-center gap-1.5 bg-white hover:bg-gray-50 text-gray-700 border border-gray-200 px-2.5 py-1 rounded-lg text-xs font-semibold shadow-sm">
                            <Printer size={12} /> Print
                        </button>
                        <button onClick={handleExportExcel} disabled={busy === "excel"} className="flex items-center gap-1.5 bg-white hover:bg-gray-50 text-gray-700 border border-gray-200 px-2.5 py-1 rounded-lg text-xs font-semibold shadow-sm disabled:opacity-50">
                            {busy === "excel" ? <Loader2 size={12} className="animate-spin" /> : <FileSpreadsheet size={12} />} Excel
                        </button>
                        <button onClick={handleDownloadPdf} disabled={busy === "pdf"} className="flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white px-2.5 py-1 rounded-lg text-xs font-semibold shadow-sm">
                            {busy === "pdf" ? <Loader2 size={12} className="animate-spin" /> : <Download size={12} />} PDF
                        </button>
                        <SharePdfButton getPdf={() => suppliersApi.purchaseHistoryPdfBlob(supplierId)} filename={`${supplierName.replace(/[^\w-]+/g, "_")}_purchase_history.pdf`}
                            title={`Purchase history - ${supplierName}`} iconSize={12}
                            className="flex items-center gap-1.5 bg-[#e7f8ee] hover:bg-[#d5f2e1] text-[#0b6b3a] px-2.5 py-1 rounded-lg text-xs font-semibold disabled:opacity-60" />
                    </div>
                )}
            </div>

            {isLoading ? (
                <p className="text-xs text-gray-400">Loading...</p>
            ) : (rows ?? []).length === 0 ? (
                <p className="text-xs text-gray-400">No purchases received from this supplier yet.</p>
            ) : (
                <>
                    <div className="max-h-56 overflow-y-auto">
                        <table className="w-full text-xs">
                            <thead className="text-gray-400 sticky top-0 bg-white">
                                <tr className="text-left">
                                    <th className="pb-1.5 font-medium">Part No.</th>
                                    <th className="pb-1.5 font-medium">Name</th>
                                    <th className="pb-1.5 font-medium text-right">Qty Bought</th>
                                    <th className="pb-1.5 font-medium text-right">Total Spent</th>
                                    <th className="pb-1.5 font-medium text-right">Last Bought</th>
                                </tr>
                            </thead>
                            <tbody>
                                {(rows ?? []).map((r: any) => (
                                    <tr key={r.product_id} className="border-t border-gray-50">
                                        <td className="py-1.5 font-mono text-blue-600">{r.part_number || "—"}</td>
                                        <td className="py-1.5 text-gray-700 truncate max-w-[160px]">{r.name}</td>
                                        <td className="py-1.5 text-right text-gray-700">{r.total_quantity}</td>
                                        <td className="py-1.5 text-right font-semibold text-gray-800">{money(r.total_spent_kes / 100)}</td>
                                        <td className="py-1.5 text-right text-gray-400">{r.last_purchased_at ? r.last_purchased_at.slice(0, 10) : "—"}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                    <div className="flex justify-end pt-1 border-t border-gray-100">
                        <p className="text-xs font-semibold text-gray-800">Total spent: {money(totalSpent / 100)}</p>
                    </div>
                </>
            )}
        </div>
    );
}

// ── "Which supplier do we buy the most from" — small analytics panel at
// the top of the Suppliers tab. Bar chart + ranked table, same visual
// language as Director Analytics' Top Moving Parts chart.
function SupplierSpendChart() {
    const { data: summary, isLoading } = useQuery({
        queryKey: ["supplier-spend-summary"],
        queryFn: () => suppliersApi.spendSummary().then((r) => r.data),
    });

    const rows = summary ?? [];
    const chartData = rows.slice(0, 8).map((r: any) => ({
        name: r.supplier_name.length > 14 ? r.supplier_name.slice(0, 14) + "…" : r.supplier_name,
        spent: r.total_spent_kes / 100,
    }));

    if (isLoading) {
        return <div className="admin-card p-4"><p className="text-xs text-gray-400">Loading supplier analytics...</p></div>;
    }
    if (rows.length === 0) {
        return null; // Nothing bought yet from anyone — no analytics worth showing.
    }

    return (
        <div className="admin-card p-4 space-y-3">
            <div className="flex items-center gap-2">
                <TrendingUp size={16} className="text-teal-600" />
                <div>
                    <p className="text-sm font-semibold text-gray-800">Where we buy the most from</p>
                    <p className="text-xs text-gray-500">Total spent per supplier, received purchase orders only</p>
                </div>
            </div>
            <div className="h-56 w-full">
                <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={chartData} margin={{ top: 10, right: 10, left: 0, bottom: 30 }}>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f1f5f9" />
                        <XAxis dataKey="name" stroke="#94a3b8" fontSize={10} angle={-25} textAnchor="end" interval={0} height={50} />
                        <YAxis stroke="#94a3b8" fontSize={11} />
                        <Tooltip
                            formatter={(value: any) => [money(value), "Spent"]}
                            contentStyle={{ background: "#1e1b4b", color: "#fff", borderRadius: "12px", border: "none", fontSize: "12px" }}
                        />
                        <Bar dataKey="spent" fill="#0d9488" radius={[6, 6, 0, 0]} />
                    </BarChart>
                </ResponsiveContainer>
            </div>
            <div className="space-y-1 pt-1 border-t border-gray-100">
                {rows.slice(0, 5).map((r: any, i: number) => (
                    <div key={r.supplier_id} className="flex items-center justify-between text-xs">
                        <span className="text-gray-600">{i + 1}. {r.supplier_name} <span className="text-gray-400">· {r.total_orders} order{r.total_orders === 1 ? "" : "s"}</span></span>
                        <span className="font-semibold text-gray-800">{money(r.total_spent_kes / 100)}</span>
                    </div>
                ))}
            </div>
        </div>
    );
}

function SuppliersTab() {
    const { user } = useAuthStore();
    const isAdmin = user?.role === "super_admin";
    const queryClient = useQueryClient();
    const [showForm, setShowForm] = useState(false);
    const [form, setForm] = useState({ name: "", contact_person: "", phone: "", email: "" });
    const [expanded, setExpanded] = useState<string | null>(null);
    const [editingId, setEditingId] = useState<string | null>(null);
    const [editForm, setEditForm] = useState({ name: "", contact_person: "", phone: "", email: "" });

    const { data: suppliers, isLoading } = useQuery({
        queryKey: ["suppliers"],
        queryFn: () => suppliersApi.list().then((r) => r.data),
    });
    const { data: branches } = useQuery({
        queryKey: ["branches-for-suppliers"],
        queryFn: () => api.get("/branches").then((r) => r.data),
    });
    const branchList = branches?.items ?? branches ?? [];

    const createMutation = useMutation({
        mutationFn: (payload: Record<string, unknown>) => suppliersApi.create(payload),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ["suppliers"] });
            toast.success("Supplier added");
            setShowForm(false);
            setForm({ name: "", contact_person: "", phone: "", email: "" });
        },
        onError: (err: any) => toast.error(err.response?.data?.message || "Failed to add supplier"),
    });

    const updateMutation = useMutation({
        mutationFn: ({ id, payload }: { id: string; payload: Record<string, unknown> }) => suppliersApi.update(id, payload),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ["suppliers"] });
            toast.success("Supplier updated");
            setEditingId(null);
        },
        onError: (err: any) => toast.error(err.response?.data?.message || "Failed to update supplier"),
    });

    // Delete is intentionally restricted server-side to super_admin, and the
    // backend also refuses to delete a supplier with purchase order history
    // — the toast below surfaces that message verbatim rather than a
    // generic failure, since it explains exactly what to do instead
    // (deactivate via Edit).
    const deleteMutation = useMutation({
        mutationFn: (id: string) => suppliersApi.remove(id),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ["suppliers"] });
            toast.success("Supplier deleted");
        },
        onError: (err: any) => toast.error(err.response?.data?.detail || err.response?.data?.message || "Failed to delete supplier"),
    });

    const startEdit = (s: any) => {
        setEditingId(s.id);
        setEditForm({
            name: s.name || "", contact_person: s.contact_person || "",
            phone: s.phone || "", email: s.email || "",
        });
        setExpanded(s.id);
    };

    const handleDelete = (s: any) => {
        if (!window.confirm(`Permanently delete "${s.name}"? This can't be undone. Suppliers with purchase history can't be deleted — deactivate them instead.`)) return;
        deleteMutation.mutate(s.id);
    };

    return (
        <div className="space-y-4">
            <SupplierSpendChart />

            <div className="flex justify-end">
                <button onClick={() => setShowForm(!showForm)} className="glass-btn text-sm">
                    {showForm ? <X size={15} /> : <Plus size={15} />}
                    {showForm ? "Cancel" : "Add Supplier"}
                </button>
            </div>

            {showForm && (
                <div className="admin-card p-4 space-y-3">
                    <input placeholder="Supplier name *" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className={inp} />
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <input placeholder="Contact person" value={form.contact_person} onChange={(e) => setForm({ ...form, contact_person: e.target.value })} className={inp} />
                        <input placeholder="Phone" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} className={inp} />
                        <input placeholder="Email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} className={inp} />
                    </div>
                    <button onClick={() => { if (!form.name.trim()) { toast.error("Name is required"); return; } createMutation.mutate(form); }}
                        disabled={createMutation.isPending} className="glass-btn text-sm disabled:opacity-50">
                        {createMutation.isPending ? "Saving..." : "Add Supplier"}
                    </button>
                </div>
            )}

            {isLoading ? (
                <p className="text-sm text-gray-400">Loading...</p>
            ) : (suppliers ?? []).length === 0 ? (
                <div className="admin-card p-8 text-center text-gray-400 text-sm">No suppliers yet.</div>
            ) : (
                <div className="space-y-2">
                    {(suppliers ?? []).map((s: any) => {
                        const isOpen = expanded === s.id;
                        const isEditing = editingId === s.id;
                        return (
                            <div key={s.id} className="admin-card overflow-hidden">
                                <div className="w-full p-4 flex items-center justify-between gap-2">
                                    <button
                                        onClick={() => setExpanded(isOpen ? null : s.id)}
                                        className="flex-1 text-left min-w-0"
                                    >
                                        <p className="text-sm font-medium text-gray-900 truncate">
                                            {s.name}
                                            {!s.is_active && <span className="ml-2 text-[10px] font-semibold text-gray-400 border border-gray-200 rounded px-1.5 py-0.5">Inactive</span>}
                                        </p>
                                        <p className="text-xs text-gray-500 truncate">{[s.contact_person, s.phone, s.email].filter(Boolean).join(" · ") || "No contact details"}</p>
                                    </button>
                                    <div className="flex items-center gap-1 flex-shrink-0">
                                        <button
                                            onClick={() => (isEditing ? setEditingId(null) : startEdit(s))}
                                            title="Edit supplier"
                                            className="p-1.5 text-gray-400 hover:text-blue-600 rounded-lg hover:bg-blue-50"
                                        >
                                            <Pencil size={14} />
                                        </button>
                                        {isAdmin && (
                                            <button
                                                onClick={() => handleDelete(s)}
                                                disabled={deleteMutation.isPending}
                                                title="Delete supplier (admin only)"
                                                className="p-1.5 text-gray-400 hover:text-red-600 rounded-lg hover:bg-red-50 disabled:opacity-40"
                                            >
                                                <Trash2 size={14} />
                                            </button>
                                        )}
                                        <button onClick={() => setExpanded(isOpen ? null : s.id)} className="p-1.5 text-gray-400">
                                            {isOpen ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                                        </button>
                                    </div>
                                </div>

                                {isEditing && (
                                    <div className="border-t border-gray-100 p-4 space-y-3 bg-gray-50">
                                        <input placeholder="Supplier name *" value={editForm.name} onChange={(e) => setEditForm({ ...editForm, name: e.target.value })} className={inp} />
                                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                                            <input placeholder="Contact person" value={editForm.contact_person} onChange={(e) => setEditForm({ ...editForm, contact_person: e.target.value })} className={inp} />
                                            <input placeholder="Phone" value={editForm.phone} onChange={(e) => setEditForm({ ...editForm, phone: e.target.value })} className={inp} />
                                            <input placeholder="Email" value={editForm.email} onChange={(e) => setEditForm({ ...editForm, email: e.target.value })} className={inp} />
                                        </div>
                                        <div className="flex items-center gap-2">
                                            <button
                                                onClick={() => {
                                                    if (!editForm.name.trim()) { toast.error("Name is required"); return; }
                                                    updateMutation.mutate({ id: s.id, payload: editForm });
                                                }}
                                                disabled={updateMutation.isPending}
                                                className="glass-btn text-sm disabled:opacity-50"
                                            >
                                                {updateMutation.isPending ? "Saving..." : "Save Changes"}
                                            </button>
                                            <button
                                                onClick={() => updateMutation.mutate({ id: s.id, payload: { is_active: !s.is_active } })}
                                                className="flex items-center gap-1.5 bg-white hover:bg-gray-50 text-gray-700 border border-gray-200 px-3 py-1.5 rounded-xl text-xs font-semibold shadow-sm"
                                            >
                                                {s.is_active ? <XCircle size={13} /> : <CheckCircle size={13} />}
                                                {s.is_active ? "Deactivate" : "Activate"}
                                            </button>
                                            <button onClick={() => setEditingId(null)} className="text-xs text-gray-400 hover:text-gray-600 px-2">Cancel</button>
                                        </div>
                                    </div>
                                )}

                                {isOpen && (
                                    <>
                                        <SupplierTaggedParts supplierId={s.id} supplierName={s.name} branchList={branchList} />
                                        <SupplierPurchaseHistory supplierId={s.id} supplierName={s.name} />
                                    </>
                                )}
                            </div>
                        );
                    })}
                </div>
            )}
        </div>
    );
}
