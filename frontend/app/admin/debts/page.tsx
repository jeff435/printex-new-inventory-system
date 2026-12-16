"use client";
/**
 * Debts — which companies still owe money on their proforma invoices.
 *
 * Built from the proforma invoices: an invoice is a debt while it has gone to
 * the customer (sent / accepted) and its payments do not yet cover its total.
 * Open to every staff role (administrator, director, secretary), and everyone
 * sees every company's debts. Anyone can record a payment received; the
 * calendar shows the day each payment came in.
 */
import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
    AlertTriangle, BadgeCheck, CalendarDays, ChevronLeft, ChevronRight, Download, FileSpreadsheet, FileText,
    Loader2, Printer, RefreshCw, Search, Wallet, X,
} from "lucide-react";
import {
    Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";
import toast from "react-hot-toast";
import { debtsApi, proformaApi } from "@/lib/api";
import { downloadBlob, printPdfBlob } from "@/lib/file-export";
import SharePdfButton from "@/components/admin/SharePdfButton";

const INK = "#14151a";
const PAY_METHODS = [["MPESA", "M-Pesa"], ["BANK", "Bank transfer"], ["CASH", "Cash"], ["CHEQUE", "Cheque"], ["OTHER", "Other"]];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WEEK = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const pad2 = (n: number) => String(n).padStart(2, "0");
const todayISO = () => {
    const d = new Date();
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
};

const kes = (cents: number) =>
    `KSh ${((cents || 0) / 100).toLocaleString("en-KE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const kesShort = (cents: number) => {
    const v = (cents || 0) / 100;
    if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
    if (v >= 1_000) return `${(v / 1_000).toFixed(0)}K`;
    return String(Math.round(v));
};
const niceDate = (iso?: string | null) => {
    if (!iso) return "—";
    const d = new Date(`${iso.slice(0, 10)}T00:00:00`);
    return isNaN(d.getTime()) ? "—" : d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric" });
};
const errText = (e: any, fallback: string) => e?.response?.data?.detail || e?.response?.data?.message || fallback;

function Card({ children, className = "" }: { children: React.ReactNode; className?: string }) {
    return <section className={`rounded-[24px] bg-white p-5 shadow-[0_1px_2px_rgba(20,21,26,.05)] ${className}`}>{children}</section>;
}

// ── Record a payment against one unpaid invoice ─────────────────────────────
function RecordPaymentModal({ inv, company, onClose }: { inv: any | null; company: string; onClose: () => void }) {
    const queryClient = useQueryClient();
    const [amount, setAmount] = useState("");
    const [paidOn, setPaidOn] = useState(todayISO());
    const [method, setMethod] = useState("MPESA");
    const [reference, setReference] = useState("");
    const [note, setNote] = useState("");

    const save = useMutation({
        mutationFn: (payload: Record<string, unknown>) => proformaApi.addPayment(inv.id, payload),
        onSuccess: (res) => {
            queryClient.invalidateQueries({ queryKey: ["debts"] });
            queryClient.invalidateQueries({ queryKey: ["proforma-invoices"] });
            queryClient.invalidateQueries({ queryKey: ["products"] });
            queryClient.invalidateQueries({ queryKey: ["dashboard"] });
            toast.success(res.data?.status === "paid"
                ? "Paid in full — parts taken off the shelf"
                : `Payment recorded — ${kes(res.data?.balance_kes ?? 0)} still to pay`);
            onClose();
        },
        onError: (e: any) => toast.error(errText(e, "Couldn't record the payment")),
    });

    if (!inv) return null;
    const cents = Math.round((parseFloat(amount) || 0) * 100);
    const over = cents > inv.balance_kes;
    const left = Math.max(inv.balance_kes - cents, 0);
    const field = "w-full rounded-xl border border-gray-200 bg-gray-50 px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400";

    return (
        <div className="fixed inset-0 z-[999] flex items-start justify-center bg-black/40 p-3 sm:items-center sm:p-6" role="dialog" aria-modal="true">
            <div className="mt-10 flex max-h-[90vh] w-full max-w-md flex-col rounded-2xl bg-white shadow-2xl sm:mt-0">
                <div className="flex flex-shrink-0 items-center justify-between border-b border-gray-100 px-5 py-4">
                    <h3 className="font-semibold text-gray-900">Record payment — {inv.pi_number}</h3>
                    <button onClick={onClose} aria-label="Close" className="rounded-lg p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700"><X size={18} /></button>
                </div>
                <div className="space-y-4 overflow-y-auto p-5">
                    <div className="rounded-xl border border-amber-100 bg-amber-50 px-3 py-2.5 text-sm">
                        <p className="font-semibold text-amber-900">{company}</p>
                        <div className="mt-1.5 grid grid-cols-3 gap-2 text-xs text-amber-800">
                            <div><p className="opacity-70">Invoice total</p><p className="font-semibold">{kes(inv.total_kes)}</p></div>
                            <div><p className="opacity-70">Paid so far</p><p className="font-semibold">{kes(inv.paid_kes)}</p></div>
                            <div><p className="opacity-70">Not paid</p><p className="font-bold text-red-700">{kes(inv.balance_kes)}</p></div>
                        </div>
                    </div>
                    <div>
                        <label className="mb-1 flex items-center justify-between text-xs font-medium text-gray-500">
                            <span>Amount received (KSh)</span>
                            <button type="button" onClick={() => setAmount((inv.balance_kes / 100).toFixed(2))} className="font-semibold text-blue-600 hover:underline">Pay full balance</button>
                        </label>
                        {/* eslint-disable-next-line jsx-a11y/no-autofocus */}
                        <input autoFocus type="number" min="0" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="e.g. 50000" className={field} />
                        {cents > 0 && !over && (
                            <p className="mt-1.5 text-xs text-gray-600">
                                {left === 0 ? <b className="text-green-700">This clears the invoice — it will be marked paid.</b>
                                    : <>Balance left after this payment: <b className="text-red-700">{kes(left)}</b></>}
                            </p>
                        )}
                        {over && <p className="mt-1.5 text-xs text-red-600">That is more than the {kes(inv.balance_kes)} still owed.</p>}
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                        <div>
                            <label className="mb-1 block text-xs font-medium text-gray-500">Date paid</label>
                            <input type="date" value={paidOn} max={todayISO()} onChange={(e) => setPaidOn(e.target.value)} className={field} />
                        </div>
                        <div>
                            <label className="mb-1 block text-xs font-medium text-gray-500">Paid by</label>
                            <select value={method} onChange={(e) => setMethod(e.target.value)} className={field}>
                                {PAY_METHODS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                            </select>
                        </div>
                    </div>
                    <div>
                        <label className="mb-1 block text-xs font-medium text-gray-500">Reference (M-Pesa code, cheque no., bank ref) — optional</label>
                        <input value={reference} onChange={(e) => setReference(e.target.value)} className={field} />
                    </div>
                    <div>
                        <label className="mb-1 block text-xs font-medium text-gray-500">Note — optional</label>
                        <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. 50% deposit" className={field} />
                    </div>
                    <p className="text-xs text-gray-500">When the invoice is paid in full, its catalogue parts come off the shelf.</p>
                </div>
                <div className="flex flex-shrink-0 items-center justify-end gap-2 border-t border-gray-100 px-5 py-3">
                    <button onClick={onClose} className="px-3 py-2 text-sm text-gray-500 hover:text-gray-700">Cancel</button>
                    <button
                        disabled={save.isPending || cents <= 0 || over || !paidOn}
                        onClick={() => save.mutate({ amount_kes: cents, paid_on: paidOn, method, reference: reference.trim() || null, note: note.trim() || null })}
                        className="glass-btn flex items-center gap-1.5 px-4 py-2 text-sm disabled:opacity-40"
                    >
                        <BadgeCheck size={14} /> {save.isPending ? "Saving…" : "Record payment"}
                    </button>
                </div>
            </div>
        </div>
    );
}

// ── Calendar of payments received ───────────────────────────────────────────
function PaymentCalendar({ payments, unpaidDays }: { payments: any[]; unpaidDays: Record<string, number> }) {
    const now = new Date();
    const [year, setYear] = useState(now.getFullYear());
    const [month, setMonth] = useState(now.getMonth());
    const [picked, setPicked] = useState<string | null>(null);

    const byDay = useMemo(() => {
        const m: Record<string, any[]> = {};
        for (const p of payments) (m[p.paid_on] ??= []).push(p);
        return m;
    }, [payments]);

    const first = new Date(year, month, 1);
    const lead = (first.getDay() + 6) % 7; // Monday first
    const days = new Date(year, month + 1, 0).getDate();
    const cells: (number | null)[] = [...Array(lead).fill(null), ...Array.from({ length: days }, (_, i) => i + 1)];
    while (cells.length % 7) cells.push(null);

    const monthKey = `${year}-${pad2(month + 1)}`;
    const monthTotal = payments.filter((p) => p.paid_on.startsWith(monthKey)).reduce((n, p) => n + p.amount_kes, 0);
    const step = (d: number) => {
        const next = new Date(year, month + d, 1);
        setYear(next.getFullYear()); setMonth(next.getMonth()); setPicked(null);
    };
    const dayList = picked ? byDay[picked] ?? [] : [];

    return (
        <Card>
            <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="flex items-center gap-2 text-base font-semibold text-[#14151a]"><CalendarDays size={17} /> Payments calendar</h2>
                <div className="flex items-center gap-1">
                    <button onClick={() => step(-1)} aria-label="Previous month" className="rounded-full p-1.5 hover:bg-gray-100"><ChevronLeft size={16} /></button>
                    <span className="min-w-[130px] text-center text-sm font-semibold">{MONTHS[month]} {year}</span>
                    <button onClick={() => step(1)} aria-label="Next month" className="rounded-full p-1.5 hover:bg-gray-100"><ChevronRight size={16} /></button>
                </div>
            </div>
            <p className="mt-1 text-xs text-[#6b7078]">
                Received in {MONTHS[month]}: <b className="text-green-700">{kes(monthTotal)}</b>
                <span className="ml-3 inline-flex items-center gap-1"><i className="inline-block h-2 w-2 rounded-full bg-green-500" /> payment received</span>
                <span className="ml-3 inline-flex items-center gap-1"><i className="inline-block h-2 w-2 rounded-full bg-red-500" /> unpaid invoice dated that day</span>
            </p>
            <div className="mt-3 grid grid-cols-7 gap-1 text-center text-[11px] font-semibold text-[#8b8f97]">
                {WEEK.map((w) => <div key={w}>{w}</div>)}
            </div>
            <div className="mt-1 grid grid-cols-7 gap-1">
                {cells.map((d, i) => {
                    if (d === null) return <div key={i} />;
                    const iso = `${monthKey}-${pad2(d)}`;
                    const got = byDay[iso];
                    const sum = got ? got.reduce((n, p) => n + p.amount_kes, 0) : 0;
                    const owed = unpaidDays[iso];
                    const isPicked = picked === iso;
                    return (
                        <button
                            key={i}
                            onClick={() => setPicked(isPicked ? null : iso)}
                            className={`flex min-h-[54px] flex-col items-center justify-start rounded-xl border p-1 text-xs transition ${isPicked ? "border-[#14151a] ring-1 ring-[#14151a]" : "border-transparent hover:border-gray-200"} ${got ? "bg-green-50" : "bg-[#f7f8fa]"}`}
                            aria-label={`${iso}${got ? `, received ${kes(sum)}` : ""}${owed ? `, ${owed} unpaid invoice(s)` : ""}`}
                        >
                            <span className={`font-semibold ${iso === todayISO() ? "text-[#ff3d00]" : "text-[#14151a]"}`}>{d}</span>
                            {got && <span className="mt-0.5 text-[10px] font-bold leading-none text-green-700">{kesShort(sum)}</span>}
                            {owed ? <span className="mt-1 h-1.5 w-1.5 rounded-full bg-red-500" /> : null}
                        </button>
                    );
                })}
            </div>
            {picked && (
                <div className="mt-4 rounded-2xl bg-[#f7f8fa] p-3">
                    <p className="text-sm font-semibold">{niceDate(picked)}</p>
                    {dayList.length === 0 ? (
                        <p className="mt-1 text-xs text-[#6b7078]">No payments were recorded on this day.</p>
                    ) : (
                        <ul className="mt-2 space-y-1.5 text-xs">
                            {dayList.map((p) => (
                                <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-white px-3 py-2">
                                    <span>
                                        <b>{p.customer_name}</b> paid on <span className="font-mono">{p.pi_number}</span>
                                        {p.method ? ` · ${PAY_METHODS.find(([v]) => v === p.method)?.[1] ?? p.method}` : ""}
                                        {p.reference ? ` · ${p.reference}` : ""}{p.note ? ` · ${p.note}` : ""}
                                    </span>
                                    <b className="text-green-700">{kes(p.amount_kes)}</b>
                                </li>
                            ))}
                        </ul>
                    )}
                </div>
            )}
        </Card>
    );
}

export default function DebtsPage() {
    const [q, setQ] = useState("");
    const [menu, setMenu] = useState(false);
    const [busy, setBusy] = useState<"" | "xlsx" | "pdf" | "print">("");
    const [paying, setPaying] = useState<{ inv: any; company: string } | null>(null);

    const debts = useQuery({
        queryKey: ["debts"],
        queryFn: () => debtsApi.get().then((r) => r.data),
        refetchInterval: 60_000,
    });
    const data = debts.data;
    const allCompanies: any[] = data?.companies ?? [];
    const companies = useMemo(() => {
        const n = q.trim().toLowerCase();
        return n ? allCompanies.filter((c) => c.customer_name.toLowerCase().includes(n) || c.invoices.some((i: any) => i.pi_number.toLowerCase().includes(n))) : allCompanies;
    }, [allCompanies, q]);

    const totals = data?.totals ?? { outstanding_kes: 0, billed_kes: 0, paid_kes: 0, companies: 0, invoices: 0 };
    const stamp = new Date().toISOString().slice(0, 10);

    const chartData = allCompanies.slice(0, 10).map((c, i) => ({
        name: c.customer_name.length > 22 ? `${c.customer_name.slice(0, 21)}…` : c.customer_name,
        full: c.customer_name, value: Math.round(c.outstanding_kes) / 100, rank: i,
    }));
    const barColor = (rank: number) => (rank === 0 ? "#b42318" : rank < 3 ? "#ef4444" : "#f59e0b");

    const top5 = allCompanies.slice(0, 5);
    const restSum = allCompanies.slice(5).reduce((n, c) => n + c.outstanding_kes, 0);
    const share = [...top5.map((c) => ({ name: c.customer_name, value: c.outstanding_kes / 100 })),
        ...(restSum > 0 ? [{ name: "All others", value: restSum / 100 }] : [])];
    const SHARE_COLORS = ["#b42318", "#ef4444", "#f97316", "#f59e0b", "#eab308", "#94a3b8"];

    const ageing = useMemo(() => {
        const b = [{ label: "0–30 days", value: 0 }, { label: "31–60 days", value: 0 }, { label: "61–90 days", value: 0 }, { label: "Over 90 days", value: 0 }];
        for (const c of allCompanies) for (const i of c.invoices) {
            const d = i.days_outstanding ?? 0;
            b[d <= 30 ? 0 : d <= 60 ? 1 : d <= 90 ? 2 : 3].value += i.balance_kes / 100;
        }
        return b;
    }, [allCompanies]);

    const unpaidDays = useMemo(() => {
        const m: Record<string, number> = {};
        for (const c of allCompanies) for (const i of c.invoices) if (i.date) m[i.date] = (m[i.date] ?? 0) + 1;
        return m;
    }, [allCompanies]);

    async function run(kind: "xlsx" | "pdf" | "print") {
        setMenu(false); setBusy(kind);
        try {
            if (kind === "xlsx") downloadBlob(await debtsApi.excelBlob(), `printex-debts-${stamp}.xlsx`);
            else if (kind === "pdf") downloadBlob(await debtsApi.pdfBlob(), `printex-debts-${stamp}.pdf`);
            else printPdfBlob(await debtsApi.pdfBlob());
        } catch { toast.error("Couldn't prepare that file. Please try again."); }
        finally { setBusy(""); }
    }

    const kpis = [
        { label: "Total not paid", value: kes(totals.outstanding_kes), note: "across all companies", tone: "text-[#b42318]" },
        { label: "Companies owing", value: String(totals.companies), note: "with a pending balance", tone: "text-[#14151a]" },
        { label: "Unpaid invoices", value: String(totals.invoices), note: "sent / accepted, not cleared", tone: "text-[#14151a]" },
        { label: "Already received", value: kes(totals.paid_kes), note: `of ${kes(totals.billed_kes)} billed`, tone: "text-[#0b6b3a]" },
    ];

    return (
        <div className="mx-auto max-w-[1400px] space-y-4 pb-10">
            <div className="flex flex-wrap items-start justify-between gap-4 px-1">
                <div className="max-w-2xl">
                    <h1 className="text-[30px] font-semibold leading-tight text-[#14151a] sm:text-[38px]">Debts</h1>
                    <p className="mt-1.5 text-sm leading-relaxed text-[#6b7078]">
                        This page is connected to the proforma invoices. It lists every company that has not paid its full amount, the invoices
                        still unpaid with their dates, and the balance left on each. When a customer pays a deposit or the full amount,
                        record it here (or on the proforma invoice) and it moves to the payments calendar.
                    </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    <button onClick={() => debts.refetch()} disabled={debts.isFetching} aria-label="Refresh"
                        className="flex items-center gap-2 rounded-full bg-white px-4 py-2.5 text-sm font-semibold text-[#14151a] ring-1 ring-[#e6e8eb] disabled:opacity-60">
                        <RefreshCw size={14} className={debts.isFetching ? "animate-spin" : ""} /> Refresh
                    </button>
                    <SharePdfButton getPdf={() => debtsApi.pdfBlob()} filename={`printex-debts-${stamp}.pdf`} title="Printex outstanding debts"
                        disabled={debts.isLoading} iconSize={15}
                        className="flex items-center gap-2 rounded-full bg-[#e7f8ee] px-4 py-2.5 text-sm font-semibold text-[#0b6b3a] hover:bg-[#d5f2e1] disabled:opacity-60" />
                    <div className="relative">
                        <button onClick={() => setMenu((v) => !v)} disabled={!!busy || debts.isLoading}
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

            {debts.isError ? (
                <Card className="text-center">
                    <AlertTriangle className="mx-auto mb-2 text-amber-500" />
                    <p className="text-sm text-[#6b7078]">Couldn&apos;t load the debts. Please try again.</p>
                    <button onClick={() => debts.refetch()} className="glass-btn mt-3 text-sm">Try again</button>
                </Card>
            ) : debts.isLoading ? (
                <Card className="py-16 text-center text-sm text-[#8b8f97]"><Loader2 className="mx-auto mb-2 animate-spin" /> Loading debts…</Card>
            ) : (
                <>
                    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                        {kpis.map((k) => (
                            <Card key={k.label}>
                                <p className="text-xs font-medium text-[#6b7078]">{k.label}</p>
                                <p className={`mt-1 break-words text-xl font-bold sm:text-2xl ${k.tone}`}>{k.value}</p>
                                <p className="mt-0.5 text-[11px] text-[#8b8f97]">{k.note}</p>
                            </Card>
                        ))}
                    </div>

                    {allCompanies.length === 0 ? (
                        <Card className="py-14 text-center">
                            <BadgeCheck size={30} className="mx-auto mb-2 text-green-600" />
                            <p className="text-sm font-semibold text-[#14151a]">No company has an unpaid balance.</p>
                            <p className="mt-1 text-xs text-[#6b7078]">Sent or accepted proforma invoices that are not fully paid will appear here.</p>
                        </Card>
                    ) : (
                        <>
                            <div className="grid gap-4 lg:grid-cols-3">
                                <Card className="lg:col-span-2">
                                    <h2 className="text-base font-semibold text-[#14151a]">Who owes the most</h2>
                                    <p className="text-xs text-[#6b7078]">Top {chartData.length} companies by amount not paid — the biggest debtors are in red.</p>
                                    <div className="mt-3" style={{ height: Math.max(220, chartData.length * 38 + 30) }}>
                                        <ResponsiveContainer width="100%" height="100%">
                                            <BarChart data={chartData} layout="vertical" margin={{ left: 8, right: 24, top: 4, bottom: 4 }}>
                                                <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="#eceef1" />
                                                <XAxis type="number" tickFormatter={(v) => kesShort(v * 100)} tick={{ fontSize: 11 }} />
                                                <YAxis type="category" dataKey="name" width={140} tick={{ fontSize: 11 }} />
                                                <Tooltip
                                                    formatter={(v: any) => [kes(Number(v) * 100), "Not paid"]}
                                                    labelFormatter={(_l, p: any) => p?.[0]?.payload?.full ?? ""}
                                                />
                                                <Bar dataKey="value" radius={[0, 8, 8, 0]}>
                                                    {chartData.map((d) => <Cell key={d.full} fill={barColor(d.rank)} />)}
                                                </Bar>
                                            </BarChart>
                                        </ResponsiveContainer>
                                    </div>
                                </Card>
                                <Card>
                                    <h2 className="text-base font-semibold text-[#14151a]">Share of the debt</h2>
                                    <div className="h-[190px]">
                                        <ResponsiveContainer width="100%" height="100%">
                                            <PieChart>
                                                <Pie data={share} dataKey="value" nameKey="name" innerRadius={48} outerRadius={80} paddingAngle={2}>
                                                    {share.map((_s, i) => <Cell key={i} fill={SHARE_COLORS[i % SHARE_COLORS.length]} />)}
                                                </Pie>
                                                <Tooltip formatter={(v: any) => kes(Number(v) * 100)} />
                                            </PieChart>
                                        </ResponsiveContainer>
                                    </div>
                                    <ul className="mt-1 space-y-1 text-xs">
                                        {share.map((s, i) => (
                                            <li key={s.name} className="flex items-center justify-between gap-2">
                                                <span className="flex min-w-0 items-center gap-1.5"><i className="inline-block h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: SHARE_COLORS[i % SHARE_COLORS.length] }} /><span className="truncate">{s.name}</span></span>
                                                <b>{totals.outstanding_kes ? Math.round((s.value * 100 / totals.outstanding_kes) * 100) : 0}%</b>
                                            </li>
                                        ))}
                                    </ul>
                                </Card>
                            </div>

                            <Card>
                                <h2 className="text-base font-semibold text-[#14151a]">How long it has been unpaid</h2>
                                <p className="text-xs text-[#6b7078]">Amount not paid, by age of the invoice.</p>
                                <div className="mt-3 h-[170px]">
                                    <ResponsiveContainer width="100%" height="100%">
                                        <BarChart data={ageing} margin={{ left: 8, right: 8, top: 4, bottom: 4 }}>
                                            <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#eceef1" />
                                            <XAxis dataKey="label" tick={{ fontSize: 11 }} />
                                            <YAxis tickFormatter={(v) => kesShort(v * 100)} tick={{ fontSize: 11 }} width={48} />
                                            <Tooltip formatter={(v: any) => [kes(Number(v) * 100), "Not paid"]} />
                                            <Bar dataKey="value" radius={[8, 8, 0, 0]}>
                                                {ageing.map((_a, i) => <Cell key={i} fill={["#f59e0b", "#f97316", "#ef4444", "#b42318"][i]} />)}
                                            </Bar>
                                        </BarChart>
                                    </ResponsiveContainer>
                                </div>
                            </Card>

                            <div className="flex items-center gap-2 rounded-full bg-white px-4 py-2.5 shadow-[0_1px_2px_rgba(20,21,26,.05)]">
                                <Search size={15} className="text-[#8b8f97]" />
                                <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search a company or invoice number"
                                    className="w-full bg-transparent text-sm outline-none" aria-label="Search debts" />
                            </div>

                            {companies.length === 0 && <Card className="text-center text-sm text-[#6b7078]">No company matches &ldquo;{q}&rdquo;.</Card>}

                            {companies.map((co) => {
                                const rank = allCompanies.indexOf(co);
                                return (
                                    <section key={co.customer_name} className="overflow-hidden rounded-[24px] bg-white shadow-[0_1px_2px_rgba(20,21,26,.05)]">
                                        <div className={`flex flex-wrap items-center justify-between gap-2 px-5 py-3.5 ${rank === 0 ? "bg-[#fde2e0]" : rank < 3 ? "bg-[#fee9e7]" : "bg-[#fff3df]"}`}>
                                            <div className="min-w-0">
                                                <h3 className="flex flex-wrap items-center gap-2 text-base font-bold text-[#14151a]">
                                                    {co.customer_name}
                                                    {rank < 3 && (
                                                        <span className="rounded-full bg-[#b42318] px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white">
                                                            {rank === 0 ? "Highest debt" : `#${rank + 1} debt`}
                                                        </span>
                                                    )}
                                                </h3>
                                                <p className="text-xs text-[#6b7078]">
                                                    {co.invoice_count} unpaid invoice{co.invoice_count === 1 ? "" : "s"}
                                                    {co.oldest_date ? ` · oldest ${niceDate(co.oldest_date)}` : ""}{co.customer_phone ? ` · ${co.customer_phone}` : ""}
                                                </p>
                                            </div>
                                            <p className="text-right text-sm text-[#6b7078]">Not paid<br /><b className="text-lg text-[#b42318]">{kes(co.outstanding_kes)}</b></p>
                                        </div>
                                        <div className="overflow-x-auto px-3 pb-2 sm:px-5">
                                            <table className="w-full min-w-[720px] text-xs">
                                                <thead>
                                                    <tr className="border-b border-gray-100 text-left text-[#8b8f97]">
                                                        <th className="py-2 font-medium">Invoice date</th>
                                                        <th className="py-2 font-medium">Invoice no.</th>
                                                        <th className="py-2 text-right font-medium">Parts</th>
                                                        <th className="py-2 text-right font-medium">Services</th>
                                                        <th className="py-2 text-right font-medium">Total</th>
                                                        <th className="py-2 text-right font-medium">Paid</th>
                                                        <th className="py-2 text-right font-medium">Not paid</th>
                                                        <th className="py-2" />
                                                    </tr>
                                                </thead>
                                                <tbody>
                                                    {co.invoices.map((inv: any) => (
                                                        <tr key={inv.id} className="border-b border-gray-50 last:border-0">
                                                            <td className="py-2">
                                                                {niceDate(inv.date)}
                                                                {inv.days_outstanding != null && inv.days_outstanding > 0 && <span className="ml-1.5 text-[10px] text-[#8b8f97]">{inv.days_outstanding}d ago</span>}
                                                            </td>
                                                            <td className="py-2 font-mono font-semibold">{inv.pi_number}</td>
                                                            <td className="py-2 text-right">{inv.parts_kes ? kes(inv.parts_kes) : "—"}</td>
                                                            <td className="py-2 text-right">{inv.services_kes ? kes(inv.services_kes) : "—"}</td>
                                                            <td className="py-2 text-right">{kes(inv.total_kes)}</td>
                                                            <td className="py-2 text-right text-green-700">{inv.paid_kes ? kes(inv.paid_kes) : "—"}</td>
                                                            <td className="py-2 text-right font-bold text-[#b42318]">{kes(inv.balance_kes)}</td>
                                                            <td className="py-2 pl-3 text-right">
                                                                <button onClick={() => setPaying({ inv, company: co.customer_name })}
                                                                    className="inline-flex items-center gap-1 rounded-lg bg-amber-500 px-2.5 py-1 font-semibold text-white hover:bg-amber-600">
                                                                    <Wallet size={12} /> Record payment
                                                                </button>
                                                            </td>
                                                        </tr>
                                                    ))}
                                                </tbody>
                                                <tfoot>
                                                    <tr className="border-t border-gray-200 font-bold">
                                                        <td className="py-2.5" colSpan={4}>Total not paid by {co.customer_name}</td>
                                                        <td className="py-2.5 text-right">{kes(co.billed_kes)}</td>
                                                        <td className="py-2.5 text-right text-green-700">{kes(co.paid_kes)}</td>
                                                        <td className="py-2.5 text-right text-[#b42318]">{kes(co.outstanding_kes)}</td>
                                                        <td />
                                                    </tr>
                                                </tfoot>
                                            </table>
                                        </div>
                                    </section>
                                );
                            })}

                            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[24px] px-6 py-5 text-white" style={{ background: INK }}>
                                <p className="text-sm font-semibold">Grand total not paid — {totals.companies} compan{totals.companies === 1 ? "y" : "ies"}, {totals.invoices} invoice{totals.invoices === 1 ? "" : "s"}</p>
                                <p className="text-2xl font-bold" style={{ color: "#ff7a4d" }}>{kes(totals.outstanding_kes)}</p>
                            </div>
                        </>
                    )}

                    <PaymentCalendar payments={data?.payments ?? []} unpaidDays={unpaidDays} />
                </>
            )}

            <RecordPaymentModal key={paying?.inv?.id ?? "none"} inv={paying?.inv ?? null} company={paying?.company ?? ""} onClose={() => setPaying(null)} />
        </div>
    );
}
