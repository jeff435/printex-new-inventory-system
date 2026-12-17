"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { proformaApi, productsApi } from "@/lib/api";
import { downloadBlob, openPdfBlob, printPdfBlob } from "@/lib/file-export";
import SharePdfButton from "@/components/admin/SharePdfButton";
import { useAuthStore, usePendingPiStore, useAdminBranchStore } from "@/stores";
import toast from "react-hot-toast";
import PartThumb from "@/components/admin/PartThumb";
import { kshFromUsd, useUsdRate } from "@/lib/usdRate";
import { useTheme } from "@/lib/theme";
import {
    Plus, X, FileText, Wrench, Package, BadgeCheck, Trash2, ChevronDown, ChevronUp,
    Search, Download, Printer, FileSpreadsheet, Pencil, CalendarDays, Archive, ChevronLeft, ChevronRight, Wallet, Check, RotateCcw,
} from "lucide-react";
import ConfirmDialog from "@/components/admin/ConfirmDialog";
import { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip, Cell, PieChart, Pie } from "recharts";

const inp = "w-full px-3 py-2 text-sm bg-white border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-400 text-gray-800 placeholder:text-gray-400";

// Kenya's standard VAT rate. This mirrors VAT_RATE in the backend
// (app/proforma/router.py) purely so the form can show a live preview as
// someone types — the number that actually gets saved is always computed
// server-side, never trusted from here.
const VAT_RATE = 0.16;

type Item = {
    product_id: string | null;
    // Carried as its own field rather than being glued onto the front of the
    // description. The backend snapshots it onto the invoice line so it can
    // be printed in its own "Part No." column, and a number embedded in prose
    // can't be put in a column.
    part_number: string | null;
    description: string;
    quantity: string;
    unit_price_kes: string; // KSh, not cents
    // PART or SERVICE. An invoice can hold only parts, only services, or both;
    // each kind is quoted (and printed) under its own heading.
    kind: "PART" | "SERVICE";
};

const emptyItem = (kind: "PART" | "SERVICE" = "PART"): Item => ({ product_id: null, part_number: null, description: "", quantity: "1", unit_price_kes: "", kind });

// One colour per status — the same set the Excel / PDF registers use:
// grey draft, blue sent, teal accepted, green paid, amber expired, red void.
const STATUS_COLORS: Record<string, string> = {
    draft: "bg-gray-100 text-gray-600",
    sent: "bg-blue-100 text-blue-700",
    accepted: "bg-teal-100 text-teal-700",
    paid: "bg-green-100 text-green-700",
    expired: "bg-amber-100 text-amber-700",
    void: "bg-red-100 text-red-700",
};
// "Accepted" and "Converted" are retired: a sent invoice goes straight to Paid.
const STATUS_OPTIONS = ["draft", "sent", "paid", "expired", "void"];

const STATUS_HEX: Record<string, string> = {
    draft: "#94a3b8", sent: "#3b82f6", accepted: "#14b8a6", paid: "#16a34a", expired: "#f59e0b", void: "#ef4444",
};
const PAY_METHODS = [["MPESA", "M-Pesa"], ["BANK", "Bank transfer"], ["CASH", "Cash"], ["CHEQUE", "Cheque"], ["OTHER", "Other"]];

function shortKes(v: number) {
    if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
    if (v >= 1_000) return `${(v / 1_000).toFixed(v >= 10_000 ? 0 : 1)}k`;
    return String(Math.round(v));
}

// Top-of-page summary: quoted value per month this year, how many invoices
// are in each status, and the headline totals. Everything is derived from
// the invoices that already exist — nothing new is stored.
function ProformaOverview({ invoices }: { invoices: any[] }) {
    const dark = useTheme().resolved === "dark";
    const year = new Date().getFullYear();
    const live = invoices.filter((i) => i.status !== "void");
    const months = Array.from({ length: 12 }, (_, m) => ({
        label: new Date(year, m, 1).toLocaleString(undefined, { month: "short" }),
        value: 0,
    }));
    live.forEach((i) => {
        const d = new Date(i.invoice_date ? `${i.invoice_date}T00:00:00` : i.created_at);
        if (!isNaN(d.getTime()) && d.getFullYear() === year) months[d.getMonth()].value += (Number(i.total_kes) || 0) / 100;
    });
    const maxVal = Math.max(...months.map((m) => m.value), 0);
    const yearTotal = months.reduce((t, m) => t + m.value, 0);

    const counts = STATUS_OPTIONS.map((st) => ({ name: st, value: invoices.filter((i) => i.status === st).length })).filter((c) => c.value > 0);
    const paidCents = invoices.filter((i) => i.status === "paid").reduce((t, i) => t + (Number(i.total_kes) || 0), 0);
    const awaitingCents = invoices.filter((i) => i.status === "sent" || i.status === "accepted").reduce((t, i) => t + (Number(i.total_kes) || 0), 0);
    const awaitingCount = invoices.filter((i) => i.status === "sent" || i.status === "accepted").length;

    return (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <div className="admin-card p-5 lg:col-span-2">
                <div className="flex items-start justify-between gap-3">
                    <div>
                        <p className="text-sm font-semibold text-gray-900">Quoted value</p>
                        <p className="text-xs text-gray-500">Proforma invoices raised each month in {year}</p>
                    </div>
                    <div className="text-right">
                        <p className="text-xl font-bold text-gray-900">{kes(Math.round(yearTotal * 100))}</p>
                        <p className="text-xs text-gray-500">{live.length} invoice{live.length === 1 ? "" : "s"}</p>
                    </div>
                </div>
                <div className="h-44 mt-3">
                    <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={months} margin={{ top: 8, right: 0, left: 0, bottom: 0 }}>
                            <XAxis dataKey="label" stroke="#8b90a0" fontSize={11} tickLine={false} axisLine={false} />
                            <YAxis stroke="#8b90a0" fontSize={11} tickLine={false} axisLine={false} tickFormatter={shortKes} width={38} />
                            <Tooltip cursor={{ fill: "rgba(255,255,255,0.05)" }} formatter={(v: any) => [kes(Math.round(Number(v) * 100)), "Quoted"]}
                                contentStyle={{ background: "#0b0c10", color: "#fff", borderRadius: 12, border: "none", fontSize: 12 }} />
                            <Bar dataKey="value" radius={[8, 8, 8, 8]} maxBarSize={26}>
                                {months.map((m, i) => <Cell key={i} fill={m.value > 0 && m.value === maxVal ? "#c4f24b" : dark ? "#3a3e4c" : "#dfe3ec"} />)}
                            </Bar>
                        </BarChart>
                    </ResponsiveContainer>
                </div>
            </div>

            <div className="admin-card p-5">
                <p className="text-sm font-semibold text-gray-900">Invoices by status</p>
                <div className="flex items-center gap-4 mt-3">
                    <div className="w-28 h-28 relative flex-shrink-0">
                        {counts.length > 0 ? (
                            <ResponsiveContainer width="100%" height="100%">
                                <PieChart>
                                    <Pie data={counts} dataKey="value" innerRadius={34} outerRadius={52} paddingAngle={3} stroke="none">
                                        {counts.map((c) => <Cell key={c.name} fill={STATUS_HEX[c.name]} />)}
                                    </Pie>
                                </PieChart>
                            </ResponsiveContainer>
                        ) : <div className="w-full h-full rounded-full border-[10px] border-gray-200 dark:border-[#2a2d38]" />}
                        <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
                            <span className="text-lg font-bold text-gray-900 leading-none">{invoices.length}</span>
                            <span className="text-[10px] text-gray-500">total</span>
                        </div>
                    </div>
                    <div className="flex-1 space-y-1.5 text-xs">
                        {counts.length === 0 && <p className="text-gray-500">No invoices yet.</p>}
                        {counts.map((c) => (
                            <div key={c.name} className="flex items-center justify-between">
                                <span className="flex items-center gap-2 text-gray-600 capitalize"><i className="w-2 h-2 rounded-full" style={{ background: STATUS_HEX[c.name] }} />{c.name}</span>
                                <span className="font-semibold text-gray-900">{c.value}</span>
                            </div>
                        ))}
                    </div>
                </div>
                <div className="mt-4 pt-3 border-t border-gray-100 text-xs space-y-1.5">
                    <div className="flex justify-between">
                        <span className="text-gray-500">Paid</span>
                        <span className="font-semibold text-emerald-600">{kes(paidCents)}</span>
                    </div>
                    <div className="flex justify-between">
                        <span className="text-gray-500">Awaiting payment ({awaitingCount})</span>
                        <span className="font-semibold text-blue-600">{kes(awaitingCents)}</span>
                    </div>
                </div>
            </div>
        </div>
    );
}

const todayISO = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/** "Thu, 1 Oct 2026" — weekday included so the date reads at a glance. */
function niceDate(iso?: string | null) {
    if (!iso) return "";
    const d = new Date(iso.length <= 10 ? `${iso}T00:00:00` : iso);
    if (isNaN(d.getTime())) return "";
    return d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric" });
}

function kes(cents: number) {
    return `KSh ${(cents / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
function kshInput(value: number) {
    // Feeds an <input type="number">, which cannot render a
    // thousands-separated string (e.g. "15,200.00") — must stay a
    // plain decimal.
    return (value / 100).toFixed(2);
}

// ── Product search box for a single line item ──────────────────────────────

function ProductSearchBox({
    item, onSelectProduct, onDescriptionChange,
}: {
    item: Item;
    onSelectProduct: (p: { id: string; name: string; part_number?: string | null; price_kes: number }) => void;
    onDescriptionChange: (value: string) => void;
}) {
    const [query, setQuery] = useState(item.description);
    const [open, setOpen] = useState(false);
    const boxRef = useRef<HTMLDivElement>(null);

    useEffect(() => setQuery(item.description), [item.description]);

    useEffect(() => {
        function onClickOutside(e: MouseEvent) {
            if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
        }
        document.addEventListener("mousedown", onClickOutside);
        return () => document.removeEventListener("mousedown", onClickOutside);
    }, []);

    const { data } = useQuery({
        queryKey: ["pi-product-search", query],
        queryFn: () => productsApi.list({ search: query, limit: 8 }).then((r) => r.data),
        enabled: open && query.trim().length >= 2,
    });
    const results = data?.items ?? [];
    const usdRate = useUsdRate(open && results.length > 0);

    return (
        <div ref={boxRef} className="relative flex-1">
            <div className="relative">
                <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-350 text-gray-400" />
                <input
                    placeholder="Search by part number or name"
                    value={query}
                    onChange={(e) => { setQuery(e.target.value); onDescriptionChange(e.target.value); setOpen(true); }}
                    onFocus={() => setOpen(true)}
                    className={`${inp} pl-7`}
                />
            </div>
            {open && query.trim().length >= 2 && results.length > 0 && (
                <div className="absolute z-20 mt-1 w-full bg-white border border-gray-200 rounded-xl shadow-lg max-h-56 overflow-y-auto">
                    {results.map((p: any) => (
                        <button
                            key={p.id}
                            type="button"
                            onClick={() => {
                                onSelectProduct({ id: p.id, name: p.name, part_number: p.part_number, price_kes: p.price_kes });
                                setQuery(p.name);
                                setOpen(false);
                            }}
                            className="w-full flex items-center gap-2.5 text-left px-3 py-2 text-xs hover:bg-blue-50 border-b border-gray-50 last:border-0"
                        >
                            <PartThumb src={p.thumbnail_url} alt={p.name} className="h-9 w-9 rounded-lg" />
                            <div className="min-w-0">
                                <p className="font-medium text-gray-800 truncate">
                                    {p.part_number && <span className="text-blue-600 font-mono">{p.part_number}</span>}
                                    {p.part_number && " — "}
                                    {p.name}
                                </p>
                                <p className="text-gray-400">
                                    {p.sku} · {p.needs_pricing ? "Not yet priced" : kes(p.price_kes)}
                                </p>
                                {p.buying_price_usd != null && p.buying_price_usd > 0 && (
                                    <p className="text-orange-500 font-semibold">
                                        Buying ${(p.buying_price_usd / 100).toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}
                                        {usdRate !== undefined && <span className="font-normal text-gray-400"> ≈ {kshFromUsd(p.buying_price_usd / 100, usdRate)}</span>}
                                    </p>
                                )}
                            </div>
                        </button>
                    ))}
                </div>
            )}
        </div>
    );
}

// ── Full-screen "Add Part" search window ────────────────────────────────────
// A separate, guaranteed-visible way to add a part to the invoice — a fixed
// full-screen overlay, not a dropdown positioned under a small input. It
// can't end up clipped, hidden behind another element, or squeezed to
// nothing the way a small inline dropdown can, so this is the reliable path
// even if the inline search box in a line item ever misbehaves.
function AddPartModal({
    open, onClose, onAdd,
}: {
    open: boolean;
    onClose: () => void;
    onAdd: (p: { id: string; name: string; part_number?: string | null; price_kes: number }) => void;
}) {
    const [query, setQuery] = useState("");
    const [addedIds, setAddedIds] = useState<string[]>([]);

    const { data, isFetching } = useQuery({
        queryKey: ["add-part-modal-search", query],
        queryFn: () => productsApi.list({ search: query, limit: 30 }).then((r) => r.data),
        enabled: open && query.trim().length >= 1,
    });
    const results = data?.items ?? [];
    const usdRate = useUsdRate(open && results.length > 0);

    useEffect(() => {
        if (open) { setQuery(""); setAddedIds([]); }
    }, [open]);

    if (!open) return null;

    return (
        <div className="fixed inset-0 z-[999] flex items-start sm:items-center justify-center bg-black/40 p-3 sm:p-6">
            <div className="w-full max-w-lg bg-white rounded-2xl shadow-2xl flex flex-col max-h-[calc(100dvh-4rem)] mt-10 sm:mt-0">
                <div className="flex items-center justify-between px-5 py-4 border-b border-gray-100 flex-shrink-0">
                    <h3 className="font-semibold text-gray-900">Add a part to this invoice</h3>
                    <button onClick={onClose} className="p-1.5 text-gray-400 hover:text-gray-700 rounded-lg hover:bg-gray-100">
                        <X size={18} />
                    </button>
                </div>
                <div className="p-4 flex-shrink-0">
                    <div className="relative">
                        <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                        {/* eslint-disable-next-line jsx-a11y/no-autofocus */}
                        <input
                            autoFocus
                            value={query}
                            onChange={(e) => setQuery(e.target.value)}
                            placeholder="Type a part number or part name..."
                            className="w-full pl-9 pr-3 py-2.5 text-sm bg-gray-50 border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-400"
                        />
                    </div>
                </div>
                <div className="flex-1 overflow-y-auto px-2 pb-4">
                    {query.trim().length === 0 ? (
                        <p className="text-center text-sm text-gray-400 py-10">Start typing to search your parts.</p>
                    ) : isFetching ? (
                        <p className="text-center text-sm text-gray-400 py-10">Searching…</p>
                    ) : results.length === 0 ? (
                        <p className="text-center text-sm text-gray-400 py-10">No parts match "{query}".</p>
                    ) : (
                        <div className="space-y-1">
                            {results.map((p: any) => {
                                const added = addedIds.includes(p.id);
                                return (
                                    <button
                                        key={p.id}
                                        type="button"
                                        onClick={() => {
                                            onAdd({ id: p.id, name: p.name, part_number: p.part_number, price_kes: p.price_kes });
                                            setAddedIds((prev) => [...prev, p.id]);
                                        }}
                                        className={`w-full flex items-center justify-between gap-3 text-left px-3 py-2.5 rounded-xl transition-colors ${added ? "bg-green-50" : "hover:bg-gray-50"
                                            }`}
                                    >
                                        <PartThumb src={p.thumbnail_url} alt={p.name} className="h-11 w-11 rounded-xl" />
                                        <div className="min-w-0 flex-1">
                                            <p className="text-sm font-medium text-gray-900 truncate">
                                                {p.part_number && (
                                                    <span className="text-blue-600 font-mono mr-1">{p.part_number}</span>
                                                )}
                                                {p.name}
                                            </p>
                                            <p className="text-xs text-gray-400">
                                                {p.sku} · {p.needs_pricing ? "Not yet priced" : kes(p.price_kes)}
                                            </p>
                                            {p.buying_price_usd != null && p.buying_price_usd > 0 && (
                                                <p className="text-xs text-orange-500 font-semibold">
                                                    Buying ${(p.buying_price_usd / 100).toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}
                                                    {usdRate !== undefined && <span className="font-normal text-gray-400"> ≈ {kshFromUsd(p.buying_price_usd / 100, usdRate)}</span>}
                                                </p>
                                            )}
                                        </div>
                                        <span className={`flex-shrink-0 text-xs font-semibold px-2.5 py-1 rounded-full ${added ? "bg-green-100 text-green-700" : "bg-blue-50 text-blue-700"
                                            }`}>
                                            {added ? "Added ✓" : "Add"}
                                        </span>
                                    </button>
                                );
                            })}
                        </div>
                    )}
                </div>
                <div className="px-5 py-3 border-t border-gray-100 flex items-center justify-between flex-shrink-0">
                    <p className="text-xs text-gray-400">
                        {addedIds.length > 0 ? `${addedIds.length} part${addedIds.length > 1 ? "s" : ""} added` : "Pick as many as you need"}
                    </p>
                    <button onClick={onClose} className="glass-btn text-sm px-4 py-2">Done</button>
                </div>
            </div>
        </div>
    );
}

// ── Full-screen "Add Manually" window ───────────────────────────────────────
// Before this, "Add Manually" just dropped a blank row into the line-items
// list, mixed in among the search boxes — someone typing only a Part No.
// there (a very natural thing to do first) got no feedback, and if they
// hit Create without ever touching the actual name/description field, the
// row was silently dropped and Create failed with "Add at least one line
// item" — a genuinely confusing error, since a row was visibly sitting
// there with a quantity and price on it.
//
// This mirrors AddPartModal above: a dedicated, guaranteed-visible
// full-screen window with its own explicit Part Name and Part No. fields,
// so entering a manual part is unambiguous and validated on the spot
// instead of silently at save time.
function AddManualPartModal({
    open, onClose, onAdd,
}: {
    open: boolean;
    onClose: () => void;
    onAdd: (p: { name: string; part_number: string; quantity: string; unit_price_kes: string }) => void;
}) {
    const [name, setName] = useState("");
    const [partNumber, setPartNumber] = useState("");
    const [quantity, setQuantity] = useState("1");
    const [unitPrice, setUnitPrice] = useState("");

    useEffect(() => {
        if (open) { setName(""); setPartNumber(""); setQuantity("1"); setUnitPrice(""); }
    }, [open]);

    if (!open) return null;

    const canAdd = name.trim().length > 0 || partNumber.trim().length > 0;

    const handleAdd = () => {
        if (!canAdd) {
            toast.error("Enter a part name or a part number first");
            return;
        }
        onAdd({ name: name.trim(), part_number: partNumber.trim(), quantity, unit_price_kes: unitPrice });
        onClose();
    };

    return (
        <div className="fixed inset-0 z-[999] flex items-start sm:items-center justify-center bg-black/40 p-3 sm:p-6">
            <div className="w-full max-w-md bg-white rounded-2xl shadow-2xl flex flex-col max-h-[calc(100dvh-4rem)] overflow-y-auto mt-10 sm:mt-0">
                <div className="flex items-center justify-between px-5 py-4 border-b border-gray-100">
                    <h3 className="font-semibold text-gray-900">Add a part manually</h3>
                    <button onClick={onClose} className="p-1.5 text-gray-400 hover:text-gray-700 rounded-lg hover:bg-gray-100">
                        <X size={18} />
                    </button>
                </div>
                <div className="p-5 space-y-4">
                    <p className="text-xs text-gray-400 -mt-1">
                        For a part that isn't in the catalogue yet. Fill in a name, a part number, or both.
                    </p>
                    <div>
                        <label className="text-xs font-medium text-gray-500 mb-1 block">Part name</label>
                        {/* eslint-disable-next-line jsx-a11y/no-autofocus */}
                        <input
                            autoFocus
                            value={name}
                            onChange={(e) => setName(e.target.value)}
                            placeholder="e.g. Toner cartridge 305A"
                            className="w-full px-3 py-2.5 text-sm bg-gray-50 border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-400"
                        />
                    </div>
                    <div>
                        <label className="text-xs font-medium text-gray-500 mb-1 block">Part number</label>
                        <input
                            value={partNumber}
                            onChange={(e) => setPartNumber(e.target.value)}
                            placeholder="e.g. CE305A"
                            className="w-full px-3 py-2.5 text-sm bg-gray-50 border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-400"
                        />
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                        <div>
                            <label className="text-xs font-medium text-gray-500 mb-1 block">Quantity</label>
                            <input
                                type="number" min="1" step="1"
                                value={quantity}
                                onChange={(e) => setQuantity(e.target.value)}
                                className="w-full px-3 py-2.5 text-sm bg-gray-50 border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-400"
                            />
                        </div>
                        <div>
                            <label className="text-xs font-medium text-gray-500 mb-1 block">Unit price (KSh)</label>
                            <input
                                type="number" min="0" step="0.01"
                                value={unitPrice}
                                onChange={(e) => setUnitPrice(e.target.value)}
                                placeholder="0.00"
                                className="w-full px-3 py-2.5 text-sm bg-gray-50 border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-400"
                            />
                        </div>
                    </div>
                </div>
                <div className="px-5 py-3 border-t border-gray-100 flex items-center justify-end gap-2">
                    <button onClick={onClose} className="text-sm text-gray-500 hover:text-gray-700 px-3 py-2">Cancel</button>
                    <button onClick={handleAdd} disabled={!canAdd} className="glass-btn text-sm px-4 py-2 disabled:opacity-40">
                        Add to invoice
                    </button>
                </div>
            </div>
        </div>
    );
}

// ── Add a service line ──────────────────────────────────────────────────────
// Services (labour hours, repairs, servicing) have no catalogue entry, part
// number or stock — just a description, a quantity (hours, jobs) and a price.
function AddServiceModal({
    open, onClose, onAdd,
}: {
    open: boolean;
    onClose: () => void;
    onAdd: (s: { description: string; quantity: string; unit_price_kes: string }) => void;
}) {
    const [description, setDescription] = useState("");
    const [quantity, setQuantity] = useState("1");
    const [unitPrice, setUnitPrice] = useState("");

    useEffect(() => {
        if (open) { setDescription(""); setQuantity("1"); setUnitPrice(""); }
    }, [open]);

    if (!open) return null;
    const field = "w-full px-3 py-2.5 text-sm bg-gray-50 border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-400";

    return (
        <div className="fixed inset-0 z-[999] flex items-start sm:items-center justify-center bg-black/40 p-3 sm:p-6">
            <div className="w-full max-w-md bg-white rounded-2xl shadow-2xl flex flex-col max-h-[calc(100dvh-4rem)] overflow-y-auto mt-10 sm:mt-0">
                <div className="flex items-center justify-between px-5 py-4 border-b border-gray-100">
                    <h3 className="font-semibold text-gray-900">Add a service</h3>
                    <button onClick={onClose} className="p-1.5 text-gray-400 hover:text-gray-700 rounded-lg hover:bg-gray-100"><X size={18} /></button>
                </div>
                <div className="p-5 space-y-4">
                    <p className="text-xs text-gray-400 -mt-1">Labour, repairs, servicing or any other work. It is quoted under its own “Services” heading and never touches stock.</p>
                    <div>
                        <label className="text-xs font-medium text-gray-500 mb-1 block">What is the service?</label>
                        {/* eslint-disable-next-line jsx-a11y/no-autofocus */}
                        <input autoFocus value={description} onChange={(e) => setDescription(e.target.value)}
                            placeholder="e.g. SM74 repairs, S/R number 0782 (hrs)" className={field} />
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                        <div>
                            <label className="text-xs font-medium text-gray-500 mb-1 block">Quantity (hours / jobs)</label>
                            <input type="number" min="0" step="0.5" value={quantity} onChange={(e) => setQuantity(e.target.value)} className={field} />
                        </div>
                        <div>
                            <label className="text-xs font-medium text-gray-500 mb-1 block">Price each (KSh)</label>
                            <input type="number" min="0" step="0.01" value={unitPrice} onChange={(e) => setUnitPrice(e.target.value)} placeholder="0.00" className={field} />
                        </div>
                    </div>
                </div>
                <div className="px-5 py-3 border-t border-gray-100 flex items-center justify-end gap-2">
                    <button onClick={onClose} className="text-sm text-gray-500 hover:text-gray-700 px-3 py-2">Cancel</button>
                    <button
                        disabled={!description.trim()}
                        onClick={() => { onAdd({ description: description.trim(), quantity, unit_price_kes: unitPrice }); onClose(); }}
                        className="glass-btn text-sm px-4 py-2 disabled:opacity-40">
                        Add service
                    </button>
                </div>
            </div>
        </div>
    );
}

// ── Mark a proforma invoice as paid ─────────────────────────────────────────
// The customer has paid, so the employee records how and when. Confirming
// sets the invoice to PAID and the server takes its catalogue parts off the
// shelf at that moment (services never touch stock).
function MarkPaidModal({
    inv, busy, onClose, onConfirm,
}: {
    inv: any | null;
    busy: boolean;
    onClose: () => void;
    onConfirm: (p: { paid_on: string; payment_method: string | null; payment_reference: string | null }) => void;
}) {
    const [paidOn, setPaidOn] = useState(todayISO());
    const [method, setMethod] = useState("MPESA");
    const [reference, setReference] = useState("");

    useEffect(() => {
        if (inv) { setPaidOn(todayISO()); setMethod("MPESA"); setReference(""); }
    }, [inv]);

    if (!inv) return null;
    const stockParts = (inv.items ?? []).filter((it: any) => it.product_id && (it.kind ?? "PART") === "PART");
    const field = "w-full px-3 py-2.5 text-sm bg-gray-50 border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-400";

    return (
        <div className="fixed inset-0 z-[999] flex items-start sm:items-center justify-center bg-black/40 p-3 sm:p-6">
            <div className="w-full max-w-md bg-white rounded-2xl shadow-2xl flex flex-col max-h-[calc(100dvh-4rem)] overflow-y-auto mt-10 sm:mt-0">
                <div className="flex items-center justify-between px-5 py-4 border-b border-gray-100">
                    <h3 className="font-semibold text-gray-900">Mark {inv.pi_number} as paid</h3>
                    <button onClick={onClose} className="p-1.5 text-gray-400 hover:text-gray-700 rounded-lg hover:bg-gray-100"><X size={18} /></button>
                </div>
                <div className="p-5 space-y-4">
                    <div className="rounded-xl bg-green-50 border border-green-100 px-3 py-2.5 text-sm">
                        <p className="font-semibold text-green-800">{inv.customer_name}</p>
                        <p className="text-green-700">{kes(inv.total_kes)} incl. VAT</p>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                        <div>
                            <label className="text-xs font-medium text-gray-500 mb-1 block">Date paid</label>
                            <input type="date" value={paidOn} max={todayISO()} onChange={(e) => setPaidOn(e.target.value)} className={field} />
                        </div>
                        <div>
                            <label className="text-xs font-medium text-gray-500 mb-1 block">Paid by</label>
                            <select value={method} onChange={(e) => setMethod(e.target.value)} className={field}>
                                {PAY_METHODS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                            </select>
                        </div>
                    </div>
                    <div>
                        <label className="text-xs font-medium text-gray-500 mb-1 block">Reference (M-Pesa code, cheque no., bank ref) — optional</label>
                        <input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="e.g. SJK4X9Q2LM" className={field} />
                    </div>
                    <div className="rounded-xl border border-green-200 bg-green-50 px-3 py-2.5 text-xs text-green-900 max-w-prose">
                        <p className="font-semibold">What marking as paid does</p>
                        <ul className="mt-1 list-disc space-y-0.5 pl-4">
                            <li>The customer has paid the invoice in full.</li>
                            <li>{stockParts.length > 0
                                ? `The ${stockParts.length} catalogue part line${stockParts.length === 1 ? "" : "s"} come off the shelf (any already taken for a pending payment are not taken twice).`
                                : "No catalogue parts are on this invoice, so stock is not affected."}</li>
                            <li>Nothing is left owing, so it leaves the Debts page and shows under fully paid.</li>
                        </ul>
                    </div>
                </div>
                <div className="px-5 py-3 border-t border-gray-100 flex flex-wrap items-center justify-end gap-2">
                    {!busy && !paidOn && <p className="mr-auto text-xs text-gray-500" role="status">Choose the date the customer paid to continue.</p>}
                    <button onClick={onClose} className="text-sm text-gray-500 hover:text-gray-700 px-3 py-2">Cancel</button>
                    <button disabled={busy || !paidOn}
                        onClick={() => onConfirm({ paid_on: paidOn, payment_method: method, payment_reference: reference.trim() || null })}
                        className="glass-btn text-sm px-4 py-2 disabled:opacity-40 flex items-center gap-1.5">
                        <BadgeCheck size={14} /> {busy ? "Saving…" : "Confirm paid"}
                    </button>
                </div>
            </div>
        </div>
    );
}

// ── Pending payment ─────────────────────────────────────────────────────────
// A customer pays part of the invoice (a deposit). The system records it,
// shows what is still owed, and lists it on the Debts page. The catalogue parts
// come off the shelf at once (the balance is a debt). When the payments reach
// the invoice total it becomes PAID.
function PendingPaymentModal({
    inv, busy, onClose, onConfirm, onRelease,
}: {
    inv: any | null;
    busy: boolean;
    onClose: () => void;
    onRelease: () => void;
    onConfirm: (p: { amount_kes: number; paid_on: string; method: string; reference: string | null; note: string | null }) => void;
}) {
    const [amount, setAmount] = useState("");
    const [paidOn, setPaidOn] = useState(todayISO());
    const [method, setMethod] = useState("MPESA");
    const [reference, setReference] = useState("");
    const [note, setNote] = useState("");

    useEffect(() => {
        if (inv) { setAmount(""); setPaidOn(todayISO()); setMethod("MPESA"); setReference(""); setNote(""); }
    }, [inv?.id]); // eslint-disable-line react-hooks/exhaustive-deps

    if (!inv) return null;
    const balance: number = inv.balance_kes ?? inv.total_kes;
    const paidSoFar: number = inv.paid_total_kes ?? 0;
    const cents = Math.round((parseFloat(amount) || 0) * 100);
    const over = cents > balance;
    const left = Math.max(balance - cents, 0);
    const stockParts = (inv.items ?? []).filter((it: any) => it.product_id && (it.kind ?? "PART") === "PART");
    const field = "w-full px-3 py-2.5 text-sm bg-gray-50 border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-400";

    return (
        <div className="fixed inset-0 z-[999] flex items-start sm:items-center justify-center bg-black/40 p-3 sm:p-6">
            <div className="w-full max-w-md bg-white rounded-2xl shadow-2xl flex flex-col max-h-[calc(100dvh-4rem)] mt-10 sm:mt-0">
                <div className="flex items-center justify-between px-5 py-4 border-b border-gray-100 flex-shrink-0">
                    <h3 className="font-semibold text-gray-900">Pending payment — {inv.pi_number}</h3>
                    <button onClick={onClose} className="p-1.5 text-gray-400 hover:text-gray-700 rounded-lg hover:bg-gray-100"><X size={18} /></button>
                </div>
                <div className="p-5 space-y-4 overflow-y-auto">
                    <div className="rounded-xl bg-amber-50 border border-amber-100 px-3 py-2.5 text-sm">
                        <p className="font-semibold text-amber-900">{inv.customer_name}</p>
                        <div className="mt-1.5 grid grid-cols-3 gap-2 text-xs text-amber-800">
                            <div><p className="opacity-70">Invoice total</p><p className="font-semibold">{kes(inv.total_kes)}</p></div>
                            <div><p className="opacity-70">Paid so far</p><p className="font-semibold">{kes(paidSoFar)}</p></div>
                            <div><p className="opacity-70">Still to pay</p><p className="font-bold text-red-700">{kes(balance)}</p></div>
                        </div>
                    </div>
                    {(inv.payments ?? []).length > 0 && (
                        <ul className="text-xs text-gray-600 space-y-1">
                            {inv.payments.map((p: any) => (
                                <li key={p.id} className="flex justify-between gap-2">
                                    <span>{niceDate(p.paid_on)}{p.method ? ` · ${PAY_METHODS.find(([v]) => v === p.method)?.[1] ?? p.method}` : ""}{p.reference ? ` · ${p.reference}` : ""}</span>
                                    <b>{kes(p.amount_kes)}</b>
                                </li>
                            ))}
                        </ul>
                    )}
                    <div>
                        <label className="text-xs font-medium text-gray-500 mb-1 flex items-center justify-between">
                            <span>Amount the customer is paying now (KSh)</span>
                            <button type="button" onClick={() => setAmount(kshInput(balance))} className="text-blue-600 font-semibold hover:underline">Pay full balance</button>
                        </label>
                        {/* eslint-disable-next-line jsx-a11y/no-autofocus */}
                        <input autoFocus type="number" min="0" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)}
                            placeholder="e.g. 50000" className={field} />
                        {cents > 0 && !over && (
                            <p className="mt-1.5 text-xs text-gray-600">
                                {left === 0 ? <b className="text-green-700">This clears the invoice — it will be marked paid.</b>
                                    : <>Balance left after this payment: <b className="text-red-700">{kes(left)}</b></>}
                            </p>
                        )}
                        {over && <p className="mt-1.5 text-xs text-red-600">That is more than the balance of {kes(balance)}.</p>}
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                        <div>
                            <label className="text-xs font-medium text-gray-500 mb-1 block">Date paid</label>
                            <input type="date" value={paidOn} max={todayISO()} onChange={(e) => setPaidOn(e.target.value)} className={field} />
                        </div>
                        <div>
                            <label className="text-xs font-medium text-gray-500 mb-1 block">Paid by</label>
                            <select value={method} onChange={(e) => setMethod(e.target.value)} className={field}>
                                {PAY_METHODS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                            </select>
                        </div>
                    </div>
                    <div>
                        <label className="text-xs font-medium text-gray-500 mb-1 block">Reference (M-Pesa code, cheque no., bank ref) — optional</label>
                        <input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="e.g. SJK4X9Q2LM" className={field} />
                    </div>
                    <div>
                        <label className="text-xs font-medium text-gray-500 mb-1 block">Note — optional</label>
                        <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. 50% deposit" className={field} />
                    </div>
                    <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs text-amber-900 max-w-prose">
                        <p className="font-semibold">What a pending payment does</p>
                        <ul className="mt-1 list-disc space-y-0.5 pl-4">
                            <li>The customer takes the parts now and pays slowly.</li>
                            <li>The parts on this invoice{stockParts.length > 0 ? ` (${stockParts.length} catalogue line${stockParts.length === 1 ? "" : "s"})` : ""} come off the shelf straight away.</li>
                            <li>What is not yet paid is counted as a debt. {inv.customer_name} appears on the Debts page until it is cleared.</li>
                        </ul>
                    </div>
                </div>
                <div className="px-5 py-3 border-t border-gray-100 flex flex-wrap items-center justify-end gap-2 flex-shrink-0">
                    {!busy && (cents <= 0 || over || !paidOn) && (
                        <p className="mr-auto text-xs text-gray-500" role="status">
                            {!paidOn ? "Choose the date the money was paid to continue."
                                : over ? "Lower the amount to the balance still owed, or less, to continue."
                                : "Type the amount received to continue."}
                        </p>
                    )}
                    <button onClick={onClose} className="text-sm text-gray-500 hover:text-gray-700 px-3 py-2">Cancel</button>
                    <button type="button" disabled={busy} onClick={onRelease} title="Nothing paid yet: parts leave the shelf and the whole total is a debt"
                        className="text-sm px-3 py-2 rounded-xl border border-amber-300 text-amber-800 hover:bg-amber-50 disabled:opacity-40">
                        No payment yet — release parts
                    </button>
                    <button disabled={busy || cents <= 0 || over || !paidOn}
                        onClick={() => onConfirm({ amount_kes: cents, paid_on: paidOn, method, reference: reference.trim() || null, note: note.trim() || null })}
                        className="glass-btn text-sm px-4 py-2 disabled:opacity-40 flex items-center gap-1.5">
                        <BadgeCheck size={14} /> {busy ? "Saving…" : "Record payment"}
                    </button>
                </div>
            </div>
        </div>
    );
}

// ── Calendar of invoices ────────────────────────────────────────────────────
// Every invoice sits on the day printed on it (invoice date, falling back to
// the day it was created). Pick any month/year — including past ones — to see
// which days had invoices, then click a day to list exactly what was raised.
const pad2 = (n: number) => String(n).padStart(2, "0");
function invoiceDay(inv: any): string {
    if (inv.invoice_date) return String(inv.invoice_date).slice(0, 10);
    const d = new Date(inv.created_at);
    return isNaN(d.getTime()) ? "" : `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}
const WEEK = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const MONTHS_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function ProformaCalendar({ invoices, selected, onSelect, onOpen }: {
    invoices: any[]; selected: string | null; onSelect: (day: string | null) => void; onOpen: (id: string) => void;
}) {
    const now = new Date();
    const [year, setYear] = useState(now.getFullYear());
    const [month, setMonth] = useState(now.getMonth());

    const byDay = useMemo(() => {
        const m = new Map<string, any[]>();
        invoices.forEach((inv) => {
            const k = invoiceDay(inv);
            if (!k) return;
            if (!m.has(k)) m.set(k, []);
            m.get(k)!.push(inv);
        });
        return m;
    }, [invoices]);

    const first = new Date(year, month, 1);
    const lead = (first.getDay() + 6) % 7; // Monday-first
    const daysIn = new Date(year, month + 1, 0).getDate();
    const cells: (number | null)[] = [...Array(lead).fill(null), ...Array.from({ length: daysIn }, (_, i) => i + 1)];
    while (cells.length % 7) cells.push(null);

    const monthPrefix = `${year}-${pad2(month + 1)}-`;
    const monthInvoices = invoices.filter((i) => invoiceDay(i).startsWith(monthPrefix) && i.status !== "void");
    const monthTotal = monthInvoices.reduce((t, i) => t + (Number(i.total_kes) || 0), 0);
    const todayKey = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
    const step = (d: number) => {
        const t = new Date(year, month + d, 1);
        setYear(t.getFullYear()); setMonth(t.getMonth());
    };
    const years = useMemo(() => {
        const ys = new Set<number>([now.getFullYear(), year]);
        byDay.forEach((_, k) => ys.add(Number(k.slice(0, 4))));
        return Array.from(ys).sort((a, b) => b - a);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [byDay, year]);
    const dayList = selected ? byDay.get(selected) ?? [] : [];

    return (
        <div className="admin-card p-5" data-testid="pi-calendar">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                    <CalendarDays size={16} className="text-gray-500" />
                    <p className="text-sm font-semibold text-gray-900">Invoice calendar</p>
                </div>
                <div className="flex items-center gap-1.5">
                    <button type="button" aria-label="Previous month" onClick={() => step(-1)} className="rounded-lg border border-gray-200 bg-white p-1.5 text-gray-600 hover:bg-gray-50"><ChevronLeft size={14} /></button>
                    <select aria-label="Month" value={month} onChange={(e) => setMonth(Number(e.target.value))} className="rounded-lg border border-gray-200 bg-white px-2 py-1.5 text-xs font-semibold text-gray-800">
                        {MONTHS_LONG.map((m, i) => <option key={m} value={i}>{m}</option>)}
                    </select>
                    <select aria-label="Year" value={year} onChange={(e) => setYear(Number(e.target.value))} className="rounded-lg border border-gray-200 bg-white px-2 py-1.5 text-xs font-semibold text-gray-800">
                        {years.map((y) => <option key={y} value={y}>{y}</option>)}
                    </select>
                    <button type="button" aria-label="Next month" onClick={() => step(1)} className="rounded-lg border border-gray-200 bg-white p-1.5 text-gray-600 hover:bg-gray-50"><ChevronRight size={14} /></button>
                    <button type="button" onClick={() => { setYear(now.getFullYear()); setMonth(now.getMonth()); }} className="rounded-lg border border-gray-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-gray-700 hover:bg-gray-50">Today</button>
                </div>
            </div>
            <p className="mt-1 text-xs text-gray-500">
                {MONTHS_LONG[month]} {year}: <span className="font-semibold text-gray-800">{monthInvoices.length} invoice{monthInvoices.length === 1 ? "" : "s"}</span>
                {monthInvoices.length > 0 && <> · {kes(monthTotal)} quoted</>}
            </p>

            <div className="mt-3 grid gap-5 lg:grid-cols-[minmax(0,420px)_minmax(0,1fr)]">
                <div>
                    <div className="grid grid-cols-7 gap-1 text-center text-[10px] font-semibold uppercase tracking-wide text-gray-400">
                        {WEEK.map((w) => <span key={w}>{w}</span>)}
                    </div>
                    <div className="mt-1 grid grid-cols-7 gap-1">
                        {cells.map((d, i) => {
                            if (d == null) return <span key={i} />;
                            const key = `${monthPrefix}${pad2(d)}`;
                            const list = byDay.get(key);
                            const isSel = selected === key;
                            return (
                                <button key={i} type="button" onClick={() => onSelect(isSel ? null : key)}
                                    aria-label={`${d} ${MONTHS_LONG[month]} ${year}${list ? `, ${list.length} invoice${list.length === 1 ? "" : "s"}` : ""}`}
                                    className={`relative flex h-11 flex-col items-center justify-center rounded-xl border text-xs font-medium transition ${
                                        isSel ? "border-orange-500 bg-orange-500 text-white"
                                            : list ? "border-orange-200 bg-orange-50 text-gray-900 hover:border-orange-400"
                                                : "border-transparent text-gray-600 hover:bg-gray-100"
                                    } ${key === todayKey && !isSel ? "ring-1 ring-gray-400" : ""}`}>
                                    <span>{d}</span>
                                    {list && <span className={`text-[9px] font-bold leading-none ${isSel ? "text-white" : "text-orange-600"}`}>{list.length} PI</span>}
                                </button>
                            );
                        })}
                    </div>
                </div>

                <div className="min-w-0">
                    {selected ? (
                        <>
                            <div className="flex items-center justify-between gap-2">
                                <p className="text-sm font-semibold text-gray-900">{niceDate(selected)}</p>
                                <button type="button" onClick={() => onSelect(null)} className="text-xs font-semibold text-gray-500 hover:text-gray-800">Clear</button>
                            </div>
                            {dayList.length === 0 ? (
                                <p className="mt-2 text-sm text-gray-400">No proforma invoice was raised on this day.</p>
                            ) : (
                                <ul className="mt-2 space-y-2">
                                    {dayList.map((inv) => (
                                        <li key={inv.id}>
                                            <button type="button" onClick={() => onOpen(inv.id)}
                                                className="flex w-full items-center justify-between gap-3 rounded-xl border border-gray-200 px-3 py-2 text-left hover:bg-gray-50">
                                                <span className="min-w-0">
                                                    <span className="block text-sm font-semibold text-gray-900">{inv.pi_number}</span>
                                                    <span className="block truncate text-xs text-gray-500">{inv.customer_name}</span>
                                                </span>
                                                <span className="shrink-0 text-right">
                                                    <span className="block text-sm font-semibold text-gray-900">{kes(inv.total_kes)}</span>
                                                    <span className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-medium capitalize ${STATUS_COLORS[inv.status]}`}>{inv.status}</span>
                                                </span>
                                            </button>
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </>
                    ) : monthInvoices.length === 0 ? (
                        <p className="text-sm text-gray-400">No invoices in {MONTHS_LONG[month]} {year}. Use the arrows or the month and year lists to look at another month.</p>
                    ) : (
                        <>
                            <p className="text-sm font-semibold text-gray-900">Raised in {MONTHS_LONG[month]} {year}</p>
                            <ul className="mt-2 max-h-72 space-y-1.5 overflow-y-auto pr-1">
                                {monthInvoices.slice().sort((a, b) => invoiceDay(a).localeCompare(invoiceDay(b))).map((inv) => (
                                    <li key={inv.id}>
                                        <button type="button" onClick={() => onSelect(invoiceDay(inv))}
                                            className="flex w-full items-center justify-between gap-3 rounded-lg px-2 py-1.5 text-left text-xs hover:bg-gray-50">
                                            <span className="w-24 shrink-0 font-semibold text-orange-600">{niceDate(invoiceDay(inv)).replace(/^\w+, /, "")}</span>
                                            <span className="min-w-0 flex-1 truncate text-gray-700">{inv.pi_number} · {inv.customer_name}</span>
                                            <span className="shrink-0 font-medium text-gray-900">{kes(inv.total_kes)}</span>
                                        </button>
                                    </li>
                                ))}
                            </ul>
                        </>
                    )}
                </div>
            </div>
        </div>
    );
}

// ── Main page ───────────────────────────────────────────────────────────────

export default function ProformaInvoicesPage() {
    const { user } = useAuthStore();
    const { selectedBranchId } = useAdminBranchStore();
    const queryClient = useQueryClient();
    const [showForm, setShowForm] = useState(false);
    const [editingId, setEditingId] = useState<string | null>(null);
    const [expandedId, setExpandedId] = useState<string | null>(null);
    const [statusFilter, setStatusFilter] = useState("all");
    const [dayFilter, setDayFilter] = useState<string | null>(null);
    const [busyExportId, setBusyExportId] = useState<string | null>(null);
    const [addPartModalOpen, setAddPartModalOpen] = useState(false);
    const [addManualModalOpen, setAddManualModalOpen] = useState(false);
    const [addServiceOpen, setAddServiceOpen] = useState(false);
    const [payInv, setPayInv] = useState<any | null>(null); // invoice being marked paid
    const [pendingInv, setPendingInv] = useState<any | null>(null); // invoice a deposit is being recorded on
    // Anything that is easy to press by mistake asks "are you sure?" first.
    type Ask =
        | { kind: "release" }
        | { kind: "payment"; payment: any }
        | { kind: "paid"; payment: any }
        | { kind: "status"; inv: any; status: string }
        | { kind: "redo"; inv: any }
        | { kind: "delete"; inv: any };
    const [ask, setAsk] = useState<Ask | null>(null);

    const [form, setForm] = useState({
        pi_number: "", customer_name: "", customer_phone: "", customer_email: "", customer_address: "",
        notes: "", valid_until: "", invoice_date: todayISO(), discount_pct: "0",
    });
    const [items, setItems] = useState<Item[]>([emptyItem()]);

    // ── Parts sent over from the Products page's "Add to Proforma Invoice"
    // button ─────────────────────────────────────────────────────────────
    // Each part in the queue becomes its own line item — never overwrites a
    // row that already has something in it — so clicking "Add to PI" on
    // several different parts (even across separate visits to Products)
    // adds every one of them, not just the last one.
    const { parts: pendingParts, clearParts } = usePendingPiStore();
    // Keep the reader's place: remember where the list was when the form opens
    // and put them back there when it closes.
    const listScrollY = useRef<number | null>(null);
    useEffect(() => {
        if (showForm) {
            if (listScrollY.current === null) listScrollY.current = window.scrollY;
        } else if (listScrollY.current !== null) {
            const y = listScrollY.current;
            listScrollY.current = null;
            requestAnimationFrame(() => window.scrollTo({ top: y }));
        }
    }, [showForm]);
    useEffect(() => {
        if (pendingParts.length === 0) return;
        setShowForm(true);
        setItems((prev) => {
            const hasRealRow = prev.some((it) => it.description.trim() || it.product_id);
            const base = hasRealRow ? prev : [];
            const newRows: Item[] = pendingParts.map((p) => ({
                product_id: p.product_id,
                part_number: p.part_number || null,
                description: p.name,
                quantity: "1",
                unit_price_kes: kshInput(p.price_kes),
                kind: "PART",
            }));
            return [...base, ...newRows];
        });
        clearParts();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [pendingParts.length]);

    const isSecretary = user?.role === "secretary";
    const canSeeAll = user?.role === "super_admin" || user?.role === "director";

    const { data, isLoading, isError, error, refetch, isFetching } = useQuery({
        queryKey: ["proforma-invoices", statusFilter],
        queryFn: () =>
            proformaApi.list(statusFilter === "all" ? undefined : { status: statusFilter }).then((r) => r.data),
    });

    // Unfiltered list for the summary at the top, so it doesn't change when
    // the status filter does. Same key as the list when the filter is "all".
    const { data: allInvoices } = useQuery({
        queryKey: ["proforma-invoices", "all"],
        queryFn: () => proformaApi.list().then((r) => r.data),
    });

    const resetForm = () => {
        setForm({ pi_number: "", customer_name: "", customer_phone: "", customer_email: "", customer_address: "", notes: "", valid_until: "", invoice_date: todayISO(), discount_pct: "0" });
        setItems([emptyItem()]);
        setEditingId(null);
    };

    const createMutation = useMutation({
        mutationFn: (payload: Record<string, unknown>) => proformaApi.create(payload),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ["proforma-invoices"] });
            queryClient.invalidateQueries({ queryKey: ["debts"] });
            toast.success("Proforma invoice created");
            setShowForm(false);
            resetForm();
        },
        onError: (err: any) => toast.error(err.response?.data?.message || err.response?.data?.detail || "The invoice wasn't created. Check your connection, then press Create again. Your entries are still on the screen."),
    });

    const updateMutation = useMutation({
        mutationFn: ({ id, payload }: { id: string; payload: Record<string, unknown> }) =>
            proformaApi.update(id, payload),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ["proforma-invoices"] });
            queryClient.invalidateQueries({ queryKey: ["debts"] });
            toast.success("Proforma invoice updated");
            setShowForm(false);
            resetForm();
        },
        onError: (err: any) => toast.error(err.response?.data?.message || err.response?.data?.detail || "The changes weren't saved. Check your connection, then press Save changes again."),
    });

    const statusMutation = useMutation({
        mutationFn: ({ id, status, payment }: { id: string; status: string; payment?: Record<string, unknown> }) =>
            proformaApi.updateStatus(id, status, payment),
        onSuccess: (_res, vars) => {
            queryClient.invalidateQueries({ queryKey: ["proforma-invoices"] });
            // Stock moved (or came back), so refresh anything showing parts.
            queryClient.invalidateQueries({ queryKey: ["products"] });
            queryClient.invalidateQueries({ queryKey: ["dashboard"] });
            queryClient.invalidateQueries({ queryKey: ["debts"] });
            setPayInv(null);
            toast.success(vars.status === "paid" ? "Marked as paid — parts taken off the shelf" : "Status updated");
        },
        onError: (err: any) => toast.error(err.response?.data?.message || err.response?.data?.detail || "The status didn't change. Refresh the page and try again."),
    });

    const paymentMutation = useMutation({
        mutationFn: ({ id, payment }: { id: string; payment: Record<string, unknown> }) =>
            proformaApi.addPayment(id, payment),
        onSuccess: (res) => {
            queryClient.invalidateQueries({ queryKey: ["proforma-invoices"] });
            queryClient.invalidateQueries({ queryKey: ["debts"] });
            queryClient.invalidateQueries({ queryKey: ["products"] });
            queryClient.invalidateQueries({ queryKey: ["dashboard"] });
            setPendingInv(null);
            const inv = res.data;
            toast.success(inv?.status === "paid"
                ? "Paid in full — parts taken off the shelf"
                : `Pending payment recorded — parts are off the shelf and ${kes(inv?.balance_kes ?? 0)} is now a debt`);
        },
        onError: (err: any) => toast.error(err.response?.data?.detail || err.response?.data?.message || "Couldn't record the payment"),
    });

    // Pending payment with nothing paid yet: parts leave the shelf, the whole total is owed.
    const releaseMutation = useMutation({
        mutationFn: (id: string) => proformaApi.releaseParts(id),
        onSuccess: (res) => {
            queryClient.invalidateQueries({ queryKey: ["proforma-invoices"] });
            queryClient.invalidateQueries({ queryKey: ["debts"] });
            queryClient.invalidateQueries({ queryKey: ["products"] });
            queryClient.invalidateQueries({ queryKey: ["dashboard"] });
            setPendingInv(null);
            toast.success(`Parts are off the shelf and ${kes(res.data?.balance_kes ?? 0)} is now a debt on the Debts page`);
        },
        onError: (err: any) => toast.error(err.response?.data?.detail || err.response?.data?.message || "Couldn't release the parts"),
    });

    const deleteMutation = useMutation({
        mutationFn: (id: string) => proformaApi.remove(id),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ["proforma-invoices"] });
            queryClient.invalidateQueries({ queryKey: ["debts"] });
            toast.success("Draft deleted");
        },
        onError: (err: any) => toast.error(err.response?.data?.message || err.response?.data?.detail || "The draft wasn't deleted. Refresh the page and try again."),
    });

    const updateItem = (idx: number, field: keyof Item, value: string | null) => {
        setItems((prev) => prev.map((it, i) => (i === idx ? { ...it, [field]: value } : it)));
    };
    const addItem = () => setItems((prev) => [...prev, emptyItem()]);
    // The last remaining line is cleared rather than removed, so the form always has one to fill in.
    const removeItem = (idx: number) => setItems((prev) => (prev.length <= 1 ? [emptyItem()] : prev.filter((_, i) => i !== idx)));

    // Adds a part chosen from the full-screen Add Part window as its own new
    // line — drops into the first empty row if one's sitting there unused,
    // otherwise appends a fresh row, so it never overwrites a part already
    // added.
    const handleAddPartFromModal = (p: { id: string; name: string; part_number?: string | null; price_kes: number }) => {
        setShowForm(true);
        setItems((prev) => {
            const emptyIdx = prev.findIndex((it) => !it.description.trim() && !it.product_id);
            const newItem: Item = {
                product_id: p.id,
                part_number: p.part_number || null,
                description: p.name,
                quantity: "1",
                unit_price_kes: kshInput(p.price_kes),
                kind: "PART",
            };
            if (emptyIdx !== -1) {
                return prev.map((it, i) => (i === emptyIdx ? newItem : it));
            }
            return [...prev, newItem];
        });
    };

    // Adds a manually-typed part (from AddManualPartModal) as its own new
    // line — same "drop into the first empty row, else append" behavior as
    // handleAddPartFromModal above, so the two entry points never fight
    // over the same row.
    const handleAddManualPart = (p: { name: string; part_number: string; quantity: string; unit_price_kes: string }) => {
        setShowForm(true);
        setItems((prev) => {
            const emptyIdx = prev.findIndex((it) => !it.description.trim() && !it.product_id && !(it.part_number || "").trim());
            const newItem: Item = {
                product_id: null,
                part_number: p.part_number || null,
                description: p.name || p.part_number,
                quantity: p.quantity || "1",
                unit_price_kes: p.unit_price_kes,
                kind: "PART",
            };
            if (emptyIdx !== -1) {
                return prev.map((it, i) => (i === emptyIdx ? newItem : it));
            }
            return [...prev, newItem];
        });
    };

    // Adds a service (labour, repairs…) as its own line, filling an empty row if
    // there is one. Services have no catalogue link or part number.
    const handleAddService = (sv: { description: string; quantity: string; unit_price_kes: string }) => {
        setShowForm(true);
        setItems((prev) => {
            const emptyIdx = prev.findIndex((it) => !it.description.trim() && !it.product_id && !(it.part_number || "").trim());
            const newItem: Item = { product_id: null, part_number: null, description: sv.description, quantity: sv.quantity || "1", unit_price_kes: sv.unit_price_kes, kind: "SERVICE" };
            if (emptyIdx !== -1) return prev.map((it, i) => (i === emptyIdx ? newItem : it));
            return [...prev, newItem];
        });
    };

    // ── Live preview totals — mirrors the server's calc, display only ────────
    const subtotalCents = items.reduce((sum, it) => {
        const qty = parseFloat(it.quantity) || 0;
        const price = Math.round((parseFloat(it.unit_price_kes) || 0) * 100);
        return sum + qty * price;
    }, 0);
    const kindSubtotal = (k: "PART" | "SERVICE") => items.filter((it) => it.kind === k).reduce((sum, it) => sum + (parseFloat(it.quantity) || 0) * Math.round((parseFloat(it.unit_price_kes) || 0) * 100), 0);
    const partsCents = kindSubtotal("PART");
    const servicesCents = kindSubtotal("SERVICE");
    const hasBothKinds = items.some((it) => it.kind === "PART" && (it.description.trim() || it.part_number)) && items.some((it) => it.kind === "SERVICE" && it.description.trim());
    const discountPct = Math.min(100, Math.max(0, parseFloat(form.discount_pct) || 0));
    const discountCents = Math.round(subtotalCents * (discountPct / 100));
    const taxableCents = subtotalCents - discountCents;
    const vatCents = Math.round(taxableCents * VAT_RATE);
    const totalCents = taxableCents + vatCents;

    const buildPayload = () => {
        const cleanItems = items
            // A manually-added row is "real" if EITHER field is filled — not
            // just the name/search box. Filtering on description alone
            // silently dropped a row where someone typed a Part No. first
            // (the natural order for a manual part) but hadn't yet typed a
            // name, so Save appeared to do nothing useful and then showed
            // "Add at least one line item" even though a row had content.
            .filter((it) => it.description.trim() || (it.part_number || "").trim())
            .map((it) => ({
                product_id: it.kind === "SERVICE" ? null : it.product_id || null,
                kind: it.kind,
                part_number: it.kind === "SERVICE" ? null : (it.part_number || "").trim() || null,
                // Fall back to the part number as the line's description
                // when no name was typed — the backend's ProformaItemCreate
                // requires a non-blank description, and the PDF/Excel export
                // need something to print in the name column either way.
                description: it.description.trim() || (it.part_number || "").trim(),
                quantity: parseFloat(it.quantity) || 1,
                unit_price_kes: Math.round((parseFloat(it.unit_price_kes) || 0) * 100),
            }));
        return {
            pi_number: form.pi_number.trim() || null,
            customer_name: form.customer_name,
            customer_phone: form.customer_phone || null,
            customer_email: form.customer_email || null,
            customer_address: form.customer_address || null,
            // Which branch's shelf this quote's parts come off. Falls back to
            // null (no auto stock deduction happens) when "All branches" is
            // selected in the header, since there'd be no single branch to
            // deduct from.
            branch_id: selectedBranchId || null,
            notes: form.notes || null,
            valid_until: form.valid_until || null,
            invoice_date: form.invoice_date || null,
            discount_pct: discountPct,
            items: cleanItems,
        };
    };

    // Why the invoice can't be saved yet, in plain words (also shown above the button).
    const emailBad = form.customer_email.trim() !== "" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.customer_email.trim());
    const hasLine = items.some((it: any) => String(it.description ?? "").trim() !== "" || String(it.part_number ?? "").trim() !== "");
    const saveBlocker = !form.pi_number.trim() ? "Type the PI No. at the top to continue."
        : !form.customer_name.trim() ? "Type the customer's name to continue."
        : emailBad ? "Fix the email (like name@company.com) or clear it to continue."
        : !hasLine ? "Add at least one part or service below to continue."
        : "";

    const handleSave = () => {
        if (!form.pi_number.trim()) { toast.error("Type the proforma invoice number (PI No.) next to the date, for example 1045."); return; }
        if (!form.customer_name.trim()) { toast.error("Type the customer's name, for example Modern Printers Ltd."); return; }
        if (emailBad) { toast.error("Enter the email like name@company.com, or clear the email box."); return; }
        const payload = buildPayload();
        if ((payload.items as unknown[]).length === 0) { toast.error("Add at least one part or service with Add from Inventory, Add Manually or Add Service."); return; }
        if (editingId) updateMutation.mutate({ id: editingId, payload });
        else createMutation.mutate(payload);
    };

    const startEdit = (inv: any) => {
        setEditingId(inv.id);
        setForm({
            pi_number: inv.pi_number || "",
            customer_name: inv.customer_name,
            customer_phone: inv.customer_phone || "",
            customer_email: inv.customer_email || "",
            customer_address: inv.customer_address || "",
            notes: inv.notes || "",
            valid_until: inv.valid_until || "",
            invoice_date: inv.invoice_date || (inv.created_at ? String(inv.created_at).slice(0, 10) : todayISO()),
            discount_pct: String(inv.discount_pct ?? "0"),
        });
        setItems(
            inv.items.map((it: any) => ({
                product_id: it.product_id,
                part_number: it.part_number ?? null,
                description: it.description,
                quantity: String(it.quantity),
                unit_price_kes: kshInput(it.unit_price_kes),
                kind: it.kind === "SERVICE" ? "SERVICE" : "PART",
            }))
        );
        setShowForm(true);
        setExpandedId(null);
    };

    const handlePrint = async (id: string) => {
        setBusyExportId(id);
        try {
            const res = await proformaApi.pdfBlob(id);
            printPdfBlob(res);
        } catch {
            toast.error("Couldn't load the PDF for printing");
        } finally {
            setBusyExportId(null);
        }
    };
    const handleDownloadPdf = async (id: string, piNumber: string) => {
        setBusyExportId(id);
        try {
            const res = await proformaApi.pdfBlob(id);
            openPdfBlob(res);
        } catch {
            toast.error("Couldn't download the PDF");
        } finally {
            setBusyExportId(null);
        }
    };
    const handleDownloadExcel = async (id: string, piNumber: string) => {
        setBusyExportId(id);
        try {
            const res = await proformaApi.excelBlob(id);
            downloadBlob(res, `${piNumber}.xlsx`);
        } catch {
            toast.error("Couldn't export to Excel");
        } finally {
            setBusyExportId(null);
        }
    };

    const [registerBusy, setRegisterBusy] = useState<"" | "pdf" | "excel">("");
    const handleRegister = async (kind: "pdf" | "excel") => {
        setRegisterBusy(kind);
        try {
            const params = statusFilter === "all" ? undefined : { status: statusFilter };
            if (kind === "pdf") openPdfBlob(await proformaApi.registerPdfBlob(params));
            else downloadBlob(await proformaApi.registerExcelBlob(params), "proforma_register.xlsx");
        } catch {
            toast.error("Couldn't export the register");
        } finally {
            setRegisterBusy("");
        }
    };

    const invoices = (data || []).filter((inv: any) => !dayFilter || invoiceDay(inv) === dayFilter);
    const saving = createMutation.isPending || updateMutation.isPending;

    return (
        <div className="max-w-[1500px] overflow-x-hidden pb-20 sm:pb-0">
          <div className="space-y-4">
            <div className="flex items-center justify-between flex-wrap gap-3">
                <div className="min-w-0 flex-1 basis-72">
                    <h1 className="text-xl font-bold text-gray-900">Proforma Invoices</h1>
                    <p className="text-sm text-gray-500 mt-0.5">
                        {canSeeAll
                            ? "Every proforma invoice raised across the business — including secretaries' work."
                            : "Quotes you've raised for customers."}
                    </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className={`${inp} !w-44 shrink-0`}>
                        <option value="all">All statuses</option>
                        {STATUS_OPTIONS.map((s) => <option key={s} value={s}>{s}</option>)}
                    </select>
                    <button onClick={() => handleRegister("pdf")} disabled={registerBusy !== ""} title="Download or print the register of invoices — a hard copy for filing"
                        className="flex items-center gap-1.5 rounded-xl border border-gray-200 bg-white px-3 py-2 text-xs font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50">
                        <Archive size={13} /> Register PDF
                    </button>
                    <button onClick={() => handleRegister("excel")} disabled={registerBusy !== ""} title="Excel copy of the register — a soft copy for tracking"
                        className="flex items-center gap-1.5 rounded-xl border border-gray-200 bg-white px-3 py-2 text-xs font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-50">
                        <FileSpreadsheet size={13} /> Register Excel
                    </button>
                    <SharePdfButton getPdf={() => proformaApi.registerPdfBlob(statusFilter === "all" ? undefined : { status: statusFilter })}
                        filename={`printex-proforma-register-${new Date().toISOString().slice(0, 10)}.pdf`} title="Printex proforma register" label="Share register" />
                    <button
                        onClick={() => { if (showForm) resetForm(); setShowForm(!showForm); }}
                        className="glass-btn text-sm whitespace-nowrap"
                    >
                        {showForm ? <X size={15} /> : <Plus size={15} />}
                        {showForm ? "Cancel" : "New Proforma Invoice"}
                    </button>
                </div>
            </div>

            <ProformaOverview invoices={allInvoices ?? []} />

            <ProformaCalendar
                invoices={allInvoices ?? []}
                selected={dayFilter}
                onSelect={setDayFilter}
                onOpen={(id) => { setExpandedId(id); document.getElementById(`pi-${id}`)?.scrollIntoView({ behavior: "smooth", block: "center" }); }}
            />

            {showForm && (
                <div className="admin-card p-4 space-y-4">
                    <h2 className="font-semibold text-gray-900 text-sm">
                        {editingId ? "Edit draft proforma invoice" : "New proforma invoice"}
                    </h2>

                    {(() => {
                        const s1 = !!form.pi_number.trim() && !!form.customer_name.trim() && !emailBad;
                        const stepList = [
                            { label: "Invoice & customer", done: s1 },
                            { label: "Parts & services", done: hasLine },
                            { label: "Check totals & save", done: s1 && hasLine },
                        ];
                        const current = !s1 ? 1 : !hasLine ? 2 : 3;
                        return (
                            <ol className="flex flex-wrap gap-2 text-xs" aria-label="Progress">
                                {stepList.map((st, i) => (
                                    <li key={st.label} aria-current={current === i + 1 ? "step" : undefined}
                                        className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 ${current === i + 1 ? "border-gray-900 font-semibold text-gray-900" : "border-gray-200 text-gray-500"}`}>
                                        {st.done && i < 2 ? <Check size={12} aria-hidden /> : <span aria-hidden>{i + 1}</span>}
                                        <span>Step {i + 1} of 3 · {st.label}</span>
                                    </li>
                                ))}
                            </ol>
                        );
                    })()}

                    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-gray-200 bg-gray-50 px-3 py-2.5">
                        <CalendarDays size={16} className="text-blue-600 flex-shrink-0" />
                        <label htmlFor="pi-date" className="text-xs font-semibold text-gray-600">Invoice date</label>
                        <input id="pi-date" type="date" value={form.invoice_date}
                            onChange={(e) => setForm({ ...form, invoice_date: e.target.value })}
                            className={`${inp} !w-44`} />
                        <span className="text-sm font-semibold text-gray-900">{niceDate(form.invoice_date) || "Pick a date"}</span>
                        <label htmlFor="pi-number" className="ml-2 text-xs font-semibold text-gray-600">PI No.</label>
                        <input id="pi-number" value={form.pi_number} maxLength={20} placeholder="e.g. 1045"
                            onChange={(e) => setForm({ ...form, pi_number: e.target.value })}
                            className={`${inp} !w-28`} aria-label="Proforma invoice number" />
                        <button type="button" onClick={() => setForm({ ...form, invoice_date: todayISO() })}
                            className="ml-auto text-xs font-semibold text-blue-600 hover:underline">Today</button>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                            <label htmlFor="pi-customer" className="mb-1 block text-xs font-medium text-gray-600">Customer name (required)</label>
                            <input id="pi-customer" placeholder="e.g. Modern Printers Ltd" value={form.customer_name}
                                onChange={(e) => setForm({ ...form, customer_name: e.target.value })} className={inp} />
                        </div>
                        <div>
                            <label htmlFor="pi-address" className="mb-1 block text-xs font-medium text-gray-600">Address</label>
                            <input id="pi-address" placeholder="e.g. Business name, location" value={form.customer_address}
                                onChange={(e) => setForm({ ...form, customer_address: e.target.value })} className={inp} />
                        </div>
                        <div>
                            <label htmlFor="pi-phone" className="mb-1 block text-xs font-medium text-gray-600">Phone</label>
                            <input id="pi-phone" type="tel" inputMode="tel" placeholder="e.g. 0712 345 678" value={form.customer_phone}
                                onChange={(e) => setForm({ ...form, customer_phone: e.target.value })} className={inp} />
                        </div>
                        <div>
                            <label htmlFor="pi-email" className="mb-1 block text-xs font-medium text-gray-600">Email</label>
                            <input id="pi-email" type="email" inputMode="email" placeholder="e.g. accounts@company.com" value={form.customer_email}
                                aria-invalid={emailBad} aria-describedby={emailBad ? "pi-email-help" : undefined}
                                onChange={(e) => setForm({ ...form, customer_email: e.target.value })} className={`${inp} ${emailBad ? "!border-red-400" : ""}`} />
                            {emailBad && <p id="pi-email-help" className="mt-1 text-xs text-red-600">Enter the email like name@company.com, or leave it empty.</p>}
                        </div>
                    </div>

                    <div>
                        <p className="text-xs font-semibold text-gray-500 mb-2">
                            Line items — search links straight to inventory; price fills in automatically but can still be edited
                        </p>
                        <div className="space-y-2">
                            {items.map((it, idx) => {
                                // Read straight off the row now that part_number is
                                // its own field. This used to be recovered by slicing
                                // the description at " — ", which silently mangled any
                                // part whose own name contained an em dash.
                                const linkedPartNumber = it.part_number;
                                const linkedName = it.product_id ? it.description : null;

                                const qty = parseFloat(it.quantity) || 0;
                                const priceCents = Math.round((parseFloat(it.unit_price_kes) || 0) * 100);
                                const lineTotalCents = qty * priceCents;

                                return (
                                    <div key={idx} className="min-w-0 space-y-2 rounded-xl border border-gray-200 p-2.5" data-testid={`pi-line-${idx + 1}`}>
                                        {/* Which line this is, in full, with its own remove button - always visible, also on a phone */}
                                        <div className="flex items-start gap-2">
                                            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-gray-100 text-xs font-bold text-gray-700" aria-hidden>{idx + 1}</span>
                                            <p className="min-w-0 flex-1 break-words text-sm font-semibold text-gray-800">
                                                <span className={`mr-1.5 inline-block rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${it.kind === "SERVICE" ? "bg-orange-50 text-orange-700" : "bg-blue-50 text-blue-700"}`}>{it.kind === "SERVICE" ? "Service" : "Part"}</span>
                                                {it.description.trim() || (it.kind === "SERVICE" ? "New service - describe it below" : "New part - search for it below")}
                                            </p>
                                            <button type="button" onClick={() => removeItem(idx)}
                                                aria-label={`Remove line ${idx + 1}`} title={items.length === 1 ? "Clear this line" : "Remove this line"}
                                                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-gray-500 hover:bg-red-50 hover:text-red-600 sm:h-9 sm:w-9">
                                                <Trash2 size={16} />
                                            </button>
                                        </div>
                                        <div className="flex flex-wrap items-end gap-2">
                                          <div className="shrink-0">
                                            <span className="mb-1 block text-[11px] font-medium text-gray-500">Type</span>
                                            <select aria-label="Line type" value={it.kind}
                                                onChange={(e) => {
                                                    const k = e.target.value as "PART" | "SERVICE";
                                                    updateItem(idx, "kind", k);
                                                    if (k === "SERVICE") { updateItem(idx, "product_id", null); updateItem(idx, "part_number", null); }
                                                }}
                                                className={`${inp} !w-[104px] shrink-0 font-semibold ${it.kind === "SERVICE" ? "!text-orange-600" : "!text-blue-700"}`}
                                                title="Part = a physical part (can link to stock). Service = labour, repairs, servicing.">
                                                <option value="PART">Part</option>
                                                <option value="SERVICE">Service</option>
                                            </select>
                                          </div>
                                            {it.kind === "SERVICE" ? (
                                                <div className="min-w-0 flex-1 basis-full sm:basis-56">
                                                    <span className="mb-1 block text-[11px] font-medium text-gray-500">Service description</span>
                                                    <div className="relative">
                                                        <Wrench size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-orange-500" />
                                                        <input placeholder="e.g. SM74 repairs, 8 hrs" value={it.description} aria-label="Service description"
                                                            onChange={(e) => updateItem(idx, "description", e.target.value)} className={`${inp} pl-7`} />
                                                    </div>
                                                </div>
                                            ) : (
                                            <div className="min-w-0 flex-1 basis-full sm:basis-56">
                                            <span className="mb-1 block text-[11px] font-medium text-gray-500">Part (search by name or number)</span>
                                            <ProductSearchBox
                                                item={it}
                                                onDescriptionChange={(value) => {
                                                    updateItem(idx, "description", value);
                                                    updateItem(idx, "product_id", null);
                                                    // The old catalogue number must not survive
                                                    // onto what is now a different, manual line.
                                                    updateItem(idx, "part_number", null);
                                                }}
                                                onSelectProduct={(p) => {
                                                    updateItem(idx, "product_id", p.id);
                                                    updateItem(idx, "description", p.name);
                                                    updateItem(idx, "part_number", p.part_number || null);
                                                    updateItem(idx, "unit_price_kes", kshInput(p.price_kes));
                                                    // Picking a part on the last row opens a fresh
                                                    // empty row right away, so adding several parts
                                                    // in a row never requires reaching for "+ Add
                                                    // line item" in between each one.
                                                    if (idx === items.length - 1) addItem();
                                                }}
                                            />
                                            </div>
                                            )}
                                            {it.kind === "PART" && (
                                            <div className="w-32 shrink-0">
                                            <span className="mb-1 block text-[11px] font-medium text-gray-500">Part No.</span>
                                            <input
                                                type="text"
                                                placeholder="e.g. CE305A"
                                                aria-label="Part number"
                                                value={it.part_number ?? ""}
                                                onChange={(e) => updateItem(idx, "part_number", e.target.value || null)}
                                                className={`${inp} font-mono`}
                                                title="Printed in its own column on the PDF. Filled in automatically when you link a catalogue part; type it by hand for a manual line."
                                            />
                                            </div>
                                            )}
                                            <div className="w-20 shrink-0">
                                                <span className="mb-1 block text-[11px] font-medium text-gray-500">Qty</span>
                                                <input type="number" min="0" step="0.01" placeholder="1" value={it.quantity} aria-label="Quantity"
                                                    onChange={(e) => updateItem(idx, "quantity", e.target.value)}
                                                    className={inp} />
                                            </div>
                                            <div className="w-36 shrink-0">
                                                <span className="mb-1 block text-[11px] font-medium text-gray-500">Unit price</span>
                                                <div className="relative">
                                                    <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-gray-400">KSh</span>
                                                    <input type="number" min="0" step="0.01" placeholder="0.00" value={it.unit_price_kes} aria-label="Unit price in Kenya Shillings"
                                                        onChange={(e) => updateItem(idx, "unit_price_kes", e.target.value)}
                                                        className={`${inp} pl-9`} title="Kenya Shillings — editable even after linking to inventory" />
                                                </div>
                                            </div>
                                        </div>
                                        {(linkedName || qty > 0) && (
                                            <div className="flex items-center justify-between gap-2 pl-1 text-xs">
                                                {linkedName ? (
                                                    <p className="text-green-700 truncate">
                                                        ✓ Linked to inventory
                                                        {linkedPartNumber && (
                                                            <span className="font-mono text-blue-600"> · {linkedPartNumber}</span>
                                                        )}
                                                        <span className="text-gray-400"> · Qty {it.quantity || 0}</span>
                                                    </p>
                                                ) : <span />}
                                                {lineTotalCents > 0 && (
                                                    <p className="font-semibold text-gray-700 flex-shrink-0">= {kes(lineTotalCents)}</p>
                                                )}
                                            </div>
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                        <div className="mt-2 flex flex-wrap items-center gap-2">
                            <button
                                onClick={() => setAddPartModalOpen(true)}
                                className="glass-btn text-xs px-3 py-1.5 flex items-center gap-1.5"
                            >
                                <Search size={12} />
                                Add from Inventory
                            </button>
                            <button
                                onClick={() => setAddServiceOpen(true)}
                                className="flex items-center gap-1.5 bg-orange-50 hover:bg-orange-100 text-orange-700 border border-orange-200 px-3 py-1.5 rounded-xl text-xs font-semibold shadow-sm"
                            >
                                <Wrench size={12} />
                                Add Service
                            </button>
                            <button
                                onClick={() => setAddManualModalOpen(true)}
                                className="flex items-center gap-1.5 bg-white hover:bg-gray-50 text-gray-700 border border-gray-200 px-3 py-1.5 rounded-xl text-xs font-semibold shadow-sm"
                            >
                                <Plus size={12} />
                                Add Manually
                            </button>
                        </div>
                        <ul className="max-w-prose list-disc space-y-1 pl-4 text-xs text-gray-500">
                            <li>An invoice can quote parts, services, or both. Each is printed under its own quotation.</li>
                            <li><b>Add from Inventory</b> fills in the price from the catalogue.</li>
                            <li><b>Add Manually</b> is for a part that is not in the system.</li>
                            <li><b>Add Service</b> is for labour or repairs.</li>
                            <li>Stock comes off the shelf when the invoice is marked paid, or when a pending payment is recorded (the balance is then a debt).</li>
                            <li>VAT (16%) is added to everything.</li>
                        </ul>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div className="space-y-3">
                            <div>
                                <label htmlFor="pi-notes" className="mb-1 block text-xs text-gray-500">Notes (printed on the invoice)</label>
                                <textarea id="pi-notes" placeholder="e.g. Delivery within 7 days" value={form.notes}
                                    onChange={(e) => setForm({ ...form, notes: e.target.value })} className={`${inp} h-20`} />
                            </div>
                            <div>
                                <label className="text-xs text-gray-500 mb-1 block">Valid until</label>
                                <input type="date" value={form.valid_until}
                                    onChange={(e) => setForm({ ...form, valid_until: e.target.value })} className={inp} />
                            </div>
                        </div>
                        <div className="bg-gray-50 rounded-xl p-3 space-y-1.5 text-sm">
                            <div className="flex items-center justify-between">
                                <label className="text-xs text-gray-500">Discount (%)</label>
                                <input type="number" min="0" max="100" step="0.1" value={form.discount_pct}
                                    onChange={(e) => setForm({ ...form, discount_pct: e.target.value })}
                                    className="w-20 px-2 py-1 text-sm text-right bg-white border border-gray-200 rounded-lg" />
                            </div>
                            {hasBothKinds && (
                                <>
                                    <div className="flex justify-between text-gray-500 text-xs"><span>Parts quotation</span><span>{kes(partsCents)}</span></div>
                                    <div className="flex justify-between text-gray-500 text-xs"><span>Services quotation</span><span>{kes(servicesCents)}</span></div>
                                </>
                            )}
                            <div className="flex justify-between text-gray-600"><span>Subtotal</span><span>{kes(subtotalCents)}</span></div>
                            {discountCents > 0 && (
                                <div className="flex justify-between text-gray-600"><span>Discount ({discountPct}%)</span><span>- {kes(discountCents)}</span></div>
                            )}
                            <div className="flex justify-between text-gray-600"><span>VAT (16%, fixed)</span><span>{kes(vatCents)}</span></div>
                            <div className="flex justify-between font-bold text-gray-900 pt-1 border-t border-gray-200"><span>Total</span><span>{kes(totalCents)}</span></div>
                        </div>
                    </div>

                    {/* Always the last thing in the form, full width, same place every time */}
                    <div className="sticky bottom-0 -mx-4 -mb-4 space-y-1 rounded-b-2xl border-t border-gray-200 bg-white/90 px-4 py-3 backdrop-blur">
                        {!saving && saveBlocker && <p className="text-xs text-gray-600" role="status">{saveBlocker}</p>}
                        <button onClick={handleSave} disabled={saving || !!saveBlocker} className="glass-btn text-sm w-full disabled:opacity-50">
                            {saving ? "Saving..." : editingId ? "Save changes" : "Create Proforma Invoice"}
                        </button>
                    </div>
                </div>
            )}

            {dayFilter && (
                <div className="flex items-center gap-2 text-xs text-gray-600">
                    <span>Showing invoices dated <b className="text-gray-900">{niceDate(dayFilter)}</b></span>
                    <button type="button" onClick={() => setDayFilter(null)} className="rounded-full border border-gray-200 bg-white px-2 py-0.5 font-semibold hover:bg-gray-50">Show all</button>
                </div>
            )}

            {isLoading ? (
                <div className="space-y-2" aria-busy="true">
                    {[0, 1, 2].map((i) => <div key={i} className="admin-card h-[68px] animate-pulse bg-white/70" />)}
                    <p className="text-xs text-gray-400">Loading your proforma invoices — the server can take a few seconds…</p>
                </div>
            ) : isError ? (
                <div className="admin-card p-6 text-center">
                    <p className="text-sm font-semibold text-gray-900">Couldn&apos;t load proforma invoices</p>
                    <p className="mx-auto mt-1 max-w-md text-xs text-gray-500">
                        {(error as any)?.response?.data?.message || (error as any)?.message || "The server didn't answer."}
                    </p>
                    <button onClick={() => refetch()} disabled={isFetching} className="glass-btn mt-3 text-sm disabled:opacity-50">
                        {isFetching ? "Retrying…" : "Try again"}
                    </button>
                </div>
            ) : invoices.length === 0 ? (
                <div className="admin-card p-8 text-center text-gray-400">
                    <FileText size={28} className="mx-auto mb-2 opacity-40" />
                    <p className="text-sm font-semibold text-gray-600">{dayFilter ? `No proforma invoices on ${niceDate(dayFilter)}.` : "No proforma invoices yet."}</p>
                    <p className="mx-auto mt-1 max-w-sm text-xs text-gray-500">
                        {dayFilter
                            ? "Choose another day on the calendar, or press Show all to see every invoice."
                            : "Press New proforma invoice above, add the customer and the parts or services, then create it. It appears here and, once sent, on the Debts page."}
                    </p>
                    {dayFilter && (
                        <button type="button" onClick={() => setDayFilter(null)} className="glass-btn mt-3 text-sm">Show all invoices</button>
                    )}
                </div>
            ) : (
                <div className="space-y-2">
                    {invoices.map((inv: any) => {
                        const expanded = expandedId === inv.id;
                        const canEdit = inv.status === "draft" && (canSeeAll || inv.created_by_id === user?.id);
                        const exportBusy = busyExportId === inv.id;
                        return (
                            <div key={inv.id} id={`pi-${inv.id}`} className="admin-card p-4">
                                <button
                                    onClick={() => setExpandedId(expanded ? null : inv.id)}
                                    className="w-full flex items-center justify-between gap-3 text-left"
                                >
                                    <div className="min-w-0">
                                        <div className="flex items-center gap-2">
                                            <span className="font-semibold text-gray-900 text-sm">{inv.pi_number}</span>
                                            <span className={`text-xs px-2 py-0.5 rounded-full font-medium capitalize ${STATUS_COLORS[inv.status]}`}>
                                                {inv.status}
                                            </span>
                                            {inv.status === "paid" && inv.paid_on && (
                                                <span className="text-[11px] text-green-700">paid {niceDate(inv.paid_on).replace(/^\w+, /, "")}</span>
                                            )}
                                        </div>
                                        <p className="text-xs text-gray-500 mt-0.5 truncate">
                                            {niceDate(inv.invoice_date || inv.created_at)} · {inv.customer_name} · {kes(inv.total_kes)}
                                            {canSeeAll && inv.created_by_name ? ` · by ${inv.created_by_name}` : ""}
                                        </p>
                                    </div>
                                    {expanded ? <ChevronUp size={16} className="text-gray-400 flex-shrink-0" /> : <ChevronDown size={16} className="text-gray-400 flex-shrink-0" />}
                                </button>

                                {expanded && (
                                    <div className="mt-3 pt-3 border-t border-gray-100 space-y-3">
                                        <div className="text-xs text-gray-500 space-y-1">
                                            <p>Invoice date: <span className="font-medium text-gray-700">{niceDate(inv.invoice_date || inv.created_at)}</span></p>
                                            {inv.customer_phone && <p>Phone: {inv.customer_phone}</p>}
                                            {inv.customer_email && <p>Email: {inv.customer_email}</p>}
                                            {inv.customer_address && <p>Address: {inv.customer_address}</p>}
                                            {inv.valid_until && <p>Valid until: {inv.valid_until}</p>}
                                            {inv.notes && <p>Notes: {inv.notes}</p>}
                                        </div>

                                        {inv.status === "paid" ? (
                                            <div className="flex items-start gap-2 rounded-xl border border-green-100 bg-green-50 px-3 py-2 text-xs text-green-800">
                                                <BadgeCheck size={15} className="mt-0.5 shrink-0" />
                                                <p>
                                                    <b>Paid</b>{inv.paid_on ? ` on ${niceDate(inv.paid_on)}` : ""}
                                                    {inv.payment_method ? ` · ${PAY_METHODS.find(([v]) => v === inv.payment_method)?.[1] ?? inv.payment_method}` : ""}
                                                    {inv.payment_reference ? ` · ref ${inv.payment_reference}` : ""}
                                                    {inv.paid_by_name ? ` · recorded by ${inv.paid_by_name}` : ""}
                                                </p>
                                            </div>
                                        ) : (inv.status === "sent" || inv.status === "accepted") ? (
                                            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-blue-100 bg-blue-50 px-3 py-2 text-xs text-blue-800">
                                                <div>
                                                    <p>
                                                        Total <b>{kes(inv.total_kes)}</b>
                                                        {(inv.paid_total_kes ?? 0) > 0 && <> · paid so far <b>{kes(inv.paid_total_kes)}</b></>}
                                                        {" · "}still to pay <b className="text-red-700">{kes(inv.balance_kes ?? inv.total_kes)}</b>
                                                    </p>
                                                    <p className="mt-0.5"><b>Pending payment:</b> parts come off the shelf now and the balance is a debt. <b>Mark as paid:</b> paid in full, parts come off the shelf.</p>
                                                </div>
                                                <div className="flex flex-col items-stretch gap-1.5">
                                                    <button onClick={() => setPendingInv(inv)} className="flex items-center justify-center gap-1.5 rounded-lg bg-amber-500 px-3 py-1.5 font-semibold text-white hover:bg-amber-600">
                                                        <Wallet size={13} /> Pending payment
                                                    </button>
                                                    <button onClick={() => setPayInv(inv)} className="flex items-center justify-center gap-1.5 rounded-lg bg-green-600 px-3 py-1.5 font-semibold text-white hover:bg-green-700">
                                                        <BadgeCheck size={13} /> Mark as paid
                                                    </button>
                                                </div>
                                            </div>
                                        ) : null}

                                        {(["PART", "SERVICE"] as const).map((k) => {
                                            const rows = inv.items.filter((it: any) => (it.kind ?? "PART") === k);
                                            if (rows.length === 0) return null;
                                            const both = inv.items.some((it: any) => (it.kind ?? "PART") === "PART") && inv.items.some((it: any) => it.kind === "SERVICE");
                                            return (
                                                <div key={k}>
                                                    {both && (
                                                        <p className={`mb-1 flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide ${k === "SERVICE" ? "text-orange-600" : "text-blue-700"}`}>
                                                            {k === "SERVICE" ? <Wrench size={11} /> : <Package size={11} />}
                                                            {k === "SERVICE" ? "Services quotation" : "Parts quotation"}
                                                            <span className="ml-auto font-semibold normal-case tracking-normal text-gray-700">{kes(k === "SERVICE" ? inv.services_subtotal_kes : inv.parts_subtotal_kes)}</span>
                                                        </p>
                                                    )}
                                                    <table className="w-full text-xs">
                                                        <thead>
                                                            <tr className="text-left text-gray-400 border-b border-gray-100">
                                                                <th className="pb-1.5 font-medium">{k === "SERVICE" ? "Service" : "Item"}</th>
                                                                <th className="pb-1.5 font-medium text-right">Qty</th>
                                                                <th className="pb-1.5 font-medium text-right">Unit price</th>
                                                                <th className="pb-1.5 font-medium text-right">Total</th>
                                                            </tr>
                                                        </thead>
                                                        <tbody>
                                                            {rows.map((it: any) => (
                                                                <tr key={it.id} className="border-b border-gray-50 text-gray-700">
                                                                    <td className="py-1.5">{it.description}</td>
                                                                    <td className="py-1.5 text-right">{it.quantity}</td>
                                                                    <td className="py-1.5 text-right">{kes(it.unit_price_kes)}</td>
                                                                    <td className="py-1.5 text-right">{kes(it.line_total_kes)}</td>
                                                                </tr>
                                                            ))}
                                                        </tbody>
                                                    </table>
                                                </div>
                                            );
                                        })}

                                        <div className="flex flex-wrap items-end justify-between gap-3 text-xs text-gray-600">
                                            <div className="space-y-0.5">
                                                <p>Subtotal: {kes(inv.subtotal_kes)}</p>
                                                {inv.discount_kes > 0 && <p>Discount ({Number(inv.discount_pct)}%): - {kes(inv.discount_kes)}</p>}
                                                <p>VAT (16%): {kes(inv.tax_kes)}</p>
                                                <p className="font-semibold text-gray-900">Total: {kes(inv.total_kes)}</p>
                                            </div>
                                            <div className="flex w-full items-center gap-1.5 flex-wrap pb-14 sm:w-auto sm:pb-0 [&_button]:touch-manipulation max-sm:[&_button:not([class*='h-10'])]:min-h-10 max-sm:[&_button:not([class*='h-10'])]:min-w-10 max-sm:[&_select]:min-h-10">
                                                {canEdit && (
                                                    <button onClick={() => startEdit(inv)} title="Edit draft"
                                                        className="p-2 text-gray-400 hover:text-blue-600 hover:bg-blue-50 rounded-lg">
                                                        <Pencil size={14} />
                                                    </button>
                                                )}
                                                <button onClick={() => handleDownloadPdf(inv.id, inv.pi_number)} disabled={exportBusy}
                                                    title="Open / download PDF" className="p-2 text-gray-400 hover:text-blue-600 hover:bg-blue-50 rounded-lg disabled:opacity-40">
                                                    <Download size={14} />
                                                </button>
                                                <button onClick={() => handlePrint(inv.id)} disabled={exportBusy}
                                                    title="Print" className="p-2 text-gray-400 hover:text-blue-600 hover:bg-blue-50 rounded-lg disabled:opacity-40">
                                                    <Printer size={14} />
                                                </button>
                                                <button onClick={() => handleDownloadExcel(inv.id, inv.pi_number)} disabled={exportBusy}
                                                    title="Export to Excel" className="p-2 text-gray-400 hover:text-green-600 hover:bg-green-50 rounded-lg disabled:opacity-40">
                                                    <FileSpreadsheet size={14} />
                                                </button>
                                                <SharePdfButton getPdf={() => proformaApi.pdfBlob(inv.id)}
                                                    filename={`${inv.pi_number}.pdf`.replace(/[\\/:*?"<>|]+/g, "-")} title={`Proforma invoice ${inv.pi_number} - Printex Engineers`}
                                                    iconSize={14} />
                                                <select
                                                    value={inv.status}
                                                    onChange={(e) => {
                                                        // Paid asks how/when the customer paid first; anything else asks "are you sure?".
                                                        if (e.target.value === "paid") setPayInv(inv);
                                                        else setAsk({ kind: "status", inv, status: e.target.value });
                                                    }}
                                                    className={`${inp} w-auto py-1.5`}
                                                >
                                                    {(STATUS_OPTIONS.includes(inv.status) ? STATUS_OPTIONS : [inv.status, ...STATUS_OPTIONS]).map((s) => (
                                                        <option key={s} value={s} disabled={s === "paid" && !["sent", "accepted", "paid"].includes(inv.status)}>
                                                            {s}{s === "paid" && !["sent", "accepted", "paid"].includes(inv.status) ? " (send it first)" : ""}
                                                        </option>
                                                    ))}
                                                </select>
                                                {["sent", "accepted", "paid"].includes(inv.status) && (
                                                    <button type="button" onClick={() => setAsk({ kind: "redo", inv })} data-testid="redo-invoice"
                                                        title="Made a mistake? Put the parts back and turn this into a draft you can change"
                                                        className="flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-800 hover:bg-amber-100">
                                                        <RotateCcw size={13} /> Redo this invoice
                                                    </button>
                                                )}
                                                {inv.status === "draft" && (
                                                    <button
                                                        type="button"
                                                        onClick={() => setAsk({ kind: "delete", inv })}
                                                        disabled={deleteMutation.isPending}
                                                        aria-label={`Delete draft ${inv.pi_number}`}
                                                        className="flex h-10 w-10 touch-manipulation items-center justify-center rounded-lg bg-red-500/10 text-red-500 hover:bg-red-500/20 disabled:opacity-40 sm:h-auto sm:w-auto sm:bg-transparent sm:p-2 sm:text-gray-400 sm:hover:text-red-500"
                                                        title="Delete draft"
                                                    >
                                                        <Trash2 size={14} />
                                                    </button>
                                                )}
                                            </div>
                                        </div>
                                    </div>
                                )}
                            </div>
                        );
                    })}
                </div>
            )}
          </div>

            <AddPartModal
                open={addPartModalOpen}
                onClose={() => setAddPartModalOpen(false)}
                onAdd={handleAddPartFromModal}
            />
            <AddManualPartModal
                open={addManualModalOpen}
                onClose={() => setAddManualModalOpen(false)}
                onAdd={handleAddManualPart}
            />
            <AddServiceModal open={addServiceOpen} onClose={() => setAddServiceOpen(false)} onAdd={handleAddService} />
            <PendingPaymentModal
                inv={pendingInv}
                busy={paymentMutation.isPending || releaseMutation.isPending}
                onClose={() => setPendingInv(null)}
                onConfirm={(payment) => setAsk({ kind: "payment", payment })}
                onRelease={() => setAsk({ kind: "release" })}
            />
            <MarkPaidModal
                inv={payInv}
                busy={statusMutation.isPending}
                onClose={() => setPayInv(null)}
                onConfirm={(payment) => setAsk({ kind: "paid", payment })}
            />
            {(() => {
                // One "Are you sure?" window for every action that is easy to press by mistake.
                if (!ask) return null;
                const busy = paymentMutation.isPending || releaseMutation.isPending || statusMutation.isPending || deleteMutation.isPending;
                const close = () => setAsk(null);
                const stockNote = "Parts already taken off the shelf for it are put back.";
                let title = ""; let body: React.ReactNode = null; let yes = "Yes, continue"; let danger = false; let go: () => void = close;
                if (ask.kind === "release" && pendingInv) {
                    title = "Release the parts with nothing paid?";
                    body = <>The parts on {pendingInv.pi_number} come off the shelf now, and the whole {kes(pendingInv.balance_kes ?? pendingInv.total_kes)} becomes a debt for {pendingInv.customer_name}. If this was a mistake or a test, press <b>Redo this invoice</b> afterwards to put the parts back.</>;
                    yes = "Yes, release the parts";
                    go = () => { releaseMutation.mutate(pendingInv.id); close(); };
                } else if (ask.kind === "payment" && pendingInv) {
                    title = "Record this pending payment?";
                    const left = Math.max((pendingInv.balance_kes ?? pendingInv.total_kes) - ask.payment.amount_kes, 0);
                    body = <>{kes(ask.payment.amount_kes)} received on {pendingInv.pi_number}. The parts come off the shelf now{left > 0 ? <> and {kes(left)} stays as a debt for {pendingInv.customer_name}</> : <> and the invoice is marked fully paid</>}.</>;
                    yes = "Yes, record it";
                    go = () => { paymentMutation.mutate({ id: pendingInv.id, payment: ask.payment }); close(); };
                } else if (ask.kind === "paid" && payInv) {
                    title = `Mark ${payInv.pi_number} as fully paid?`;
                    body = <>{payInv.customer_name} has paid {kes(payInv.balance_kes ?? payInv.total_kes)} in full. The parts come off the shelf (if they have not already) and nothing is left owing.</>;
                    yes = "Yes, mark as paid";
                    go = () => { statusMutation.mutate({ id: payInv.id, status: "paid", payment: ask.payment }); close(); };
                } else if (ask.kind === "status") {
                    const back = ["draft", "void", "expired"].includes(ask.status);
                    title = `Change ${ask.inv.pi_number} to "${ask.status}"?`;
                    body = <>{back ? stockNote : "Stock does not change."}</>;
                    danger = ask.status === "void";
                    go = () => { statusMutation.mutate({ id: ask.inv.id, status: ask.status }); close(); };
                } else if (ask.kind === "redo") {
                    title = `Redo ${ask.inv.pi_number}?`;
                    body = <>It goes back to a draft you can change. {stockNote} Payments already recorded stay on file, and you send it again when it is right.</>;
                    yes = "Yes, redo it";
                    go = () => { statusMutation.mutate({ id: ask.inv.id, status: "draft" }); close(); };
                } else if (ask.kind === "delete") {
                    title = `Delete draft ${ask.inv.pi_number}?`;
                    body = <>This cannot be undone.</>;
                    yes = "Yes, delete it"; danger = true;
                    go = () => { deleteMutation.mutate(ask.inv.id); close(); };
                } else return null;
                return <ConfirmDialog open title={title} confirmLabel={yes} tone={danger ? "danger" : "default"} busy={busy} onConfirm={go} onCancel={close}>{body}</ConfirmDialog>;
            })()}
        </div>
    );
}
