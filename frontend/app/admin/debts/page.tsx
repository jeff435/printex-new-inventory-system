"use client";
/**
 * Debts — which companies still owe money on their proforma invoices.
 *
 * Built from the proforma invoices: an invoice is a debt while it has gone to
 * the customer (sent / accepted) and its payments do not yet cover its total.
 * Open to every staff role (administrator, director, secretary), and everyone
 * sees every company's debts. Anyone can record a payment received; the
 * calendar shows the day each payment came in.
 *
 * Layout follows an accounts-receivable "debtor deep-dive": outstanding vs
 * overdue, ageing columns, payment reliability against the agreed terms, the
 * invoices still open, and collections against what fell due each month.
 * Pick one company at the top to dive into just that company.
 *
 * Due date = the invoice's "valid until" date, or 30 days after the invoice
 * date when none is set (worked out by the server).
 */
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
    AlertTriangle, BadgeCheck, CalendarDays, Check, ChevronLeft, ChevronRight, Download, FileSpreadsheet, FileText,
    FileUp, Landmark, Lightbulb, Loader2, Pencil, Printer, RefreshCw, Search, Trash2, Wallet, X,
} from "lucide-react";
import {
    Bar, BarChart, CartesianGrid, Cell, Legend, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";
import toast from "react-hot-toast";
import { debtsApi, proformaApi } from "@/lib/api";
import { useAuthStore } from "@/stores";
import { downloadBlob, printPdfBlob } from "@/lib/file-export";
import SharePdfButton from "@/components/admin/SharePdfButton";
import ConfirmDialog from "@/components/admin/ConfirmDialog";
import StatementLoader from "./StatementLoader";

const INK = "#14151a";
const PAY_METHODS = [["MPESA", "M-Pesa"], ["BANK", "Bank transfer"], ["CASH", "Cash"], ["CHEQUE", "Cheque"], ["OTHER", "Other"]];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEK = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const pad2 = (n: number) => String(n).padStart(2, "0");
const todayISO = () => {
    const d = new Date();
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
};
const nameKey = (n: string) => String(n || "").trim().replace(/\s+/g, " ").toLowerCase();
const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const dayDiff = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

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
const errText = (e: any, fallback: string) => {
    const d = e?.response?.data?.detail ?? e?.response?.data?.message;
    return typeof d === "string" && d ? d : fallback;
};
const CHEQUE_FOR: { v: "PARTS" | "SERVICES" | "UNKNOWN"; label: string; hint: string }[] = [
    { v: "PARTS", label: "Parts", hint: "The cheque is for spare parts" },
    { v: "SERVICES", label: "Services", hint: "The cheque is for labour or services" },
    { v: "UNKNOWN", label: "Not sure", hint: "The customer did not say which" },
];
const forLabel = (v: string) => (v === "PARTS" ? "parts" : v === "SERVICES" ? "services" : "parts or services (not sure which)");
const fileSlug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "company";

function Card({ children, className = "" }: { children: React.ReactNode; className?: string }) {
    return <section className={`rounded-[24px] bg-white p-5 shadow-[0_1px_2px_rgba(20,21,26,.05)] ${className}`}>{children}</section>;
}
function CardTitle({ title, hint }: { title: string; hint?: string }) {
    return (
        <div className="mb-2">
            <h2 className="text-base font-semibold text-[#14151a]">{title}</h2>
            {hint && <p className="text-xs text-[#6b7078]">{hint}</p>}
        </div>
    );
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
                    {inv.cheque_kes > 0 && (
                        <p className="rounded-xl border border-green-200 bg-green-50 px-3 py-2 text-xs text-green-900" role="note">
                            A cheque of <b>{kes(inv.cheque_kes)}</b> that is not matched to an invoice is already counted toward this one.
                            If the payment you are recording now <b>is that cheque</b>, delete the cheque from the company&apos;s card afterwards so it is not counted twice.
                        </p>
                    )}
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
                <div className="flex flex-shrink-0 flex-wrap items-center justify-end gap-2 border-t border-gray-100 px-5 py-3">
                    {!save.isPending && (cents <= 0 || over || !paidOn) && (
                        <p className="mr-auto text-xs text-gray-500" role="status">
                            {!paidOn ? "Choose the date the money was paid to continue."
                                : over ? `Lower the amount to ${kes(inv.balance_kes)} or less to continue.`
                                : "Type the amount received to continue."}
                        </p>
                    )}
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

// ── Correct a payment that was typed wrongly (e.g. 5,000 instead of 50,000) ─
// Any staff member can. Only the payment changes: the invoice follows the new figures
// (paid in full / part paid) and no stock moves.
function EditPaymentModal({ inv, company, firstId, onClose }: {
    inv: any | null; company: string; firstId: string | null; onClose: () => void;
}) {
    const queryClient = useQueryClient();
    const list: any[] = inv?.payments ?? [];
    const init = list.find((p) => p.id === (firstId ?? (list.length === 1 ? list[0].id : null))) ?? null;
    const [pickedId, setPickedId] = useState<string | null>(init?.id ?? null);
    const [amount, setAmount] = useState(init ? (init.amount_kes / 100).toFixed(2) : "");
    const [paidOn, setPaidOn] = useState<string>(init?.paid_on ?? todayISO());
    const [method, setMethod] = useState<string>(init?.method ?? "");
    const [reference, setReference] = useState<string>(init?.reference ?? "");
    const [note, setNote] = useState<string>(init?.note ?? "");

    const save = useMutation({
        mutationFn: (payload: Record<string, unknown>) => proformaApi.editPayment(inv.id, pickedId as string, payload),
        onSuccess: (res) => {
            for (const key of ["debts", "proforma-invoices", "dashboard"]) queryClient.invalidateQueries({ queryKey: [key] });
            toast.success(res.data?.status === "paid" ? "Payment corrected — the invoice is now paid in full" : "Payment corrected");
            onClose();
        },
        onError: (e: any) => toast.error(errText(e, "Couldn't change that payment. Check the amount and try again.")),
    });

    if (!inv) return null;
    const pay = list.find((p) => p.id === pickedId) ?? null;
    const choose = (p: any) => {
        setPickedId(p.id); setAmount((p.amount_kes / 100).toFixed(2)); setPaidOn(p.paid_on);
        setMethod(p.method ?? ""); setReference(p.reference ?? ""); setNote(p.note ?? "");
    };
    const cents = Math.round((parseFloat(amount) || 0) * 100);
    // What the other payments add up to, when we know every payment on this invoice.
    const others: number | null = pay && !inv.partial ? list.filter((p) => p.id !== pay.id).reduce((n, p) => n + p.amount_kes, 0) : null;
    const max = others !== null && inv.total_kes != null ? inv.total_kes - others : null;
    const over = max !== null && cents > max;
    const left = max !== null ? Math.max(max - cents, 0) : null;
    const field = "w-full rounded-xl border border-gray-200 bg-gray-50 px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400";
    const why = !pay ? "" : cents <= 0 ? "Type the correct amount to continue."
        : over ? `Lower the amount to ${kes(max as number)} or less to continue.` : !paidOn ? "Choose the date the money was paid to continue."
        : cents === pay.amount_kes && paidOn === pay.paid_on && (method || null) === (pay.method ?? null)
            && reference.trim() === (pay.reference ?? "") && note.trim() === (pay.note ?? "") ? "Change something to save." : "";

    return (
        <div className="fixed inset-0 z-[999] flex items-start justify-center bg-black/40 p-3 sm:items-center sm:p-6" role="dialog" aria-modal="true" aria-label="Correct a payment" data-testid="edit-payment-modal">
            <div className="mt-10 flex max-h-[90vh] w-full max-w-md flex-col rounded-2xl bg-white shadow-2xl sm:mt-0">
                <div className="flex flex-shrink-0 items-center justify-between border-b border-gray-100 px-5 py-4">
                    <h3 className="flex items-center gap-2 font-semibold text-gray-900"><Pencil size={16} /> Correct a payment — {inv.pi_number}</h3>
                    <button onClick={onClose} aria-label="Close" className="rounded-lg p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700"><X size={18} /></button>
                </div>
                <div className="space-y-4 overflow-y-auto p-5">
                    <p className="text-sm font-semibold text-gray-900">{company}</p>
                    {list.length > 1 && (
                        <div>
                            <p className="mb-1.5 text-xs font-medium text-gray-500">Which payment do you want to correct?</p>
                            <div className="space-y-1.5" role="radiogroup" aria-label="Payments on this invoice">
                                {list.map((p) => {
                                    const on = p.id === pickedId;
                                    return (
                                        <button key={p.id} type="button" role="radio" aria-checked={on} onClick={() => choose(p)}
                                            className={`relative flex w-full items-center justify-between rounded-xl border-2 px-3 py-2 text-left text-xs ${on ? "border-blue-600 bg-blue-50" : "border-gray-200 bg-white hover:border-gray-300"}`}>
                                            <span>{on && <Check size={13} className="mr-1 inline text-blue-600" />}{niceDate(p.paid_on)}{p.method ? ` · ${PAY_METHODS.find(([v]) => v === p.method)?.[1] ?? p.method}` : ""}</span>
                                            <b className="text-green-700">{kes(p.amount_kes)}</b>
                                        </button>
                                    );
                                })}
                            </div>
                        </div>
                    )}
                    {!pay ? (
                        <p className="py-4 text-center text-xs text-gray-500">Choose a payment above to correct it.</p>
                    ) : (
                        <>
                            <div>
                                <label className="mb-1 block text-xs font-medium text-gray-500">Correct amount (KSh) — it was recorded as {kes(pay.amount_kes)}</label>
                                {/* eslint-disable-next-line jsx-a11y/no-autofocus */}
                                <input autoFocus type="number" min="0" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} className={field} />
                                {cents > 0 && !over && left !== null && inv.total_kes != null && (
                                    <p className="mt-1.5 text-xs text-gray-600">
                                        {left === 0 ? <b className="text-green-700">This clears the invoice — it will be marked paid.</b>
                                            : <>Still not paid on this invoice after the correction: <b className="text-red-700">{kes(left)}</b></>}
                                    </p>
                                )}
                                {over && <p className="mt-1.5 text-xs text-red-600">That is more than the {kes(max as number)} this payment can be. Payments cannot add up to more than the invoice total.</p>}
                            </div>
                            <div className="grid grid-cols-2 gap-3">
                                <div>
                                    <label className="mb-1 block text-xs font-medium text-gray-500">Date paid</label>
                                    <input type="date" value={paidOn} max={todayISO()} onChange={(e) => setPaidOn(e.target.value)} className={field} />
                                </div>
                                <div>
                                    <label className="mb-1 block text-xs font-medium text-gray-500">Paid by</label>
                                    <select value={method} onChange={(e) => setMethod(e.target.value)} className={field}>
                                        <option value="">Not stated</option>
                                        {PAY_METHODS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                                    </select>
                                </div>
                            </div>
                            <div>
                                <label className="mb-1 block text-xs font-medium text-gray-500">Reference (M-Pesa code, cheque no., bank ref) — optional</label>
                                <input value={reference} onChange={(e) => setReference(e.target.value)} maxLength={100} className={field} />
                            </div>
                            <div>
                                <label className="mb-1 block text-xs font-medium text-gray-500">Note — optional</label>
                                <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} className={field} />
                            </div>
                            <p className="text-xs text-gray-500">Only this payment changes. Stock is not touched, and the proforma invoice itself stays as it is.</p>
                        </>
                    )}
                </div>
                <div className="flex flex-shrink-0 flex-wrap items-center justify-end gap-2 border-t border-gray-100 px-5 py-3">
                    {!save.isPending && pay && why && <p className="mr-auto text-xs text-gray-500" role="status">{why}</p>}
                    <button onClick={onClose} className="px-3 py-2 text-sm text-gray-500 hover:text-gray-700">Cancel</button>
                    <button
                        disabled={save.isPending || !pay || !!why}
                        onClick={() => save.mutate({ amount_kes: cents, paid_on: paidOn, method: method || null, reference: reference.trim() || null, note: note.trim() || null })}
                        className="glass-btn flex items-center gap-1.5 px-4 py-2 text-sm disabled:opacity-40"
                    >
                        <Pencil size={14} /> {save.isPending ? "Saving…" : "Save correction"}
                    </button>
                </div>
            </div>
        </div>
    );
}

// ── A cheque from a company when nobody knows which invoice it is for ───────
function ChequeModal({ company, owed, onClose }: { company: string | null; owed: number; onClose: () => void }) {
    const queryClient = useQueryClient();
    const [forWhat, setForWhat] = useState<"PARTS" | "SERVICES" | "UNKNOWN" | "">("");
    const [amount, setAmount] = useState("");
    const [paidOn, setPaidOn] = useState(todayISO());
    const [reference, setReference] = useState("");
    const [note, setNote] = useState("");

    const save = useMutation({
        mutationFn: (payload: Parameters<typeof debtsApi.addCheque>[0]) => debtsApi.addCheque(payload),
        onSuccess: () => {
            for (const key of ["debts", "dashboard"]) queryClient.invalidateQueries({ queryKey: [key] });
            toast.success(`Cheque recorded — counted as paid by ${company}`);
            onClose();
        },
        onError: (e: any) => toast.error(errText(e, "Couldn't record the cheque. Check the amount and try again.")),
    });

    if (!company) return null;
    const cents = Math.round((parseFloat(amount) || 0) * 100);
    const after = Math.max(owed - cents, 0);
    const extra = Math.max(cents - owed, 0);
    const field = "w-full rounded-xl border border-gray-200 bg-gray-50 px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400";
    const why = !forWhat ? "Choose what the cheque is for (step 1) to continue."
        : cents <= 0 ? "Type the amount on the cheque (step 2) to continue."
        : !paidOn ? "Choose the date on the cheque to continue." : "";

    return (
        <div className="fixed inset-0 z-[999] flex items-start justify-center bg-black/40 p-3 sm:items-center sm:p-6" role="dialog" aria-modal="true" aria-label="Paid by cheque" data-testid="cheque-modal">
            <div className="mt-10 flex max-h-[90vh] w-full max-w-md flex-col rounded-2xl bg-white shadow-2xl sm:mt-0">
                <div className="flex flex-shrink-0 items-center justify-between border-b border-gray-100 px-5 py-4">
                    <h3 className="flex items-center gap-2 font-semibold text-gray-900"><Landmark size={17} /> Paid by cheque — {company}</h3>
                    <button onClick={onClose} aria-label="Close" className="rounded-lg p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700"><X size={18} /></button>
                </div>
                <div className="space-y-4 overflow-y-auto p-5">
                    <p className="rounded-xl border border-blue-100 bg-blue-50 px-3 py-2.5 text-xs leading-relaxed text-blue-900">
                        Use this when a company sends a cheque and you <b>do not know which invoice</b> it is for. It counts as paid by this company
                        and comes off what they owe, oldest invoice first. <b>No invoice and no stock is changed.</b>
                    </p>
                    <div>
                        <p className="mb-1.5 text-xs font-medium text-gray-500">Step 1 of 3 — What is the cheque for?</p>
                        <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="What the cheque is for">
                            {CHEQUE_FOR.map((o) => {
                                const on = forWhat === o.v;
                                return (
                                    <button key={o.v} type="button" role="radio" aria-checked={on} onClick={() => setForWhat(o.v)} title={o.hint}
                                        className={`relative rounded-xl border-2 px-2 py-3 text-center text-sm font-semibold transition ${on ? "border-blue-600 bg-blue-50 text-blue-900" : "border-gray-200 bg-white text-gray-700 hover:border-gray-300"}`}>
                                        {on && <Check size={14} className="absolute right-1.5 top-1.5 text-blue-600" />}
                                        {o.label}
                                    </button>
                                );
                            })}
                        </div>
                        {forWhat && <p className="mt-1 text-[11px] text-gray-500">{CHEQUE_FOR.find((o) => o.v === forWhat)?.hint}.</p>}
                    </div>
                    <div>
                        <label className="mb-1 block text-xs font-medium text-gray-500">Step 2 of 3 — Amount on the cheque (KSh)</label>
                        <input type="number" min="0" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="e.g. 300000" className={field} />
                        {cents > 0 && (
                            <p className="mt-1.5 text-xs text-gray-600">
                                {owed > 0 ? <>Owed now: <b>{kes(owed)}</b>. </> : null}
                                {extra > 0
                                    ? <>This is <b className="text-green-700">{kes(extra)} more</b> than they owe, so it stays as credit for their next invoices.</>
                                    : <>Still owed after this cheque: <b className="text-red-700">{kes(after)}</b></>}
                            </p>
                        )}
                    </div>
                    <div>
                        <p className="mb-1.5 text-xs font-medium text-gray-500">Step 3 of 3 — Details</p>
                        <div className="space-y-3">
                            <div>
                                <label className="mb-1 block text-xs font-medium text-gray-500">Date on the cheque</label>
                                <input type="date" value={paidOn} max={todayISO()} onChange={(e) => setPaidOn(e.target.value)} className={field} />
                            </div>
                            <div>
                                <label className="mb-1 block text-xs font-medium text-gray-500">Cheque number — optional</label>
                                <input value={reference} onChange={(e) => setReference(e.target.value)} maxLength={100} className={field} />
                            </div>
                            <div>
                                <label className="mb-1 block text-xs font-medium text-gray-500">Note — optional</label>
                                <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder="e.g. bank, or who brought it" className={field} />
                            </div>
                        </div>
                    </div>
                </div>
                <div className="flex flex-shrink-0 flex-wrap items-center justify-end gap-2 border-t border-gray-100 px-5 py-3">
                    {!save.isPending && why && <p className="mr-auto text-xs text-gray-500" role="status">{why}</p>}
                    <button onClick={onClose} className="px-3 py-2 text-sm text-gray-500 hover:text-gray-700">Cancel</button>
                    <button
                        disabled={save.isPending || !!why}
                        onClick={() => forWhat && save.mutate({ customer_name: company, amount_kes: cents, applies_to: forWhat, paid_on: paidOn, reference: reference.trim() || null, note: note.trim() || null })}
                        className="glass-btn flex items-center gap-1.5 px-4 py-2 text-sm disabled:opacity-40"
                    >
                        <Landmark size={14} /> {save.isPending ? "Saving…" : "Record cheque"}
                    </button>
                </div>
            </div>
        </div>
    );
}

// ── Calendar of payments received ───────────────────────────────────────────
function PaymentCalendar({ payments, unpaidDays, view, onView, filtered, onToggleFilter, onRemove, onEdit }: {
    payments: any[]; unpaidDays: Record<string, number>;
    view: string; onView: (yyyyMm: string) => void; filtered: boolean; onToggleFilter: () => void;
    /** Given only to people allowed to remove a recorded payment (director, administrator). */
    onRemove?: (p: any) => void;
    /** Open the correct-this-payment window (any staff member). */
    onEdit?: (p: any) => void;
}) {
    const year = Number(view.slice(0, 4));
    const month = Number(view.slice(5, 7)) - 1;
    const [picked, setPicked] = useState<string | null>(null);

    const byDay = useMemo(() => {
        const m: Record<string, any[]> = {};
        for (const p of payments) (m[p.paid_on] = m[p.paid_on] ?? []).push(p);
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
        onView(`${next.getFullYear()}-${pad2(next.getMonth() + 1)}`); setPicked(null);
    };
    const dayList = picked ? (byDay[picked] ?? []) : [];

    return (
        <Card>
            <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="flex items-center gap-2 text-base font-semibold text-[#14151a]"><CalendarDays size={17} /> Payments calendar</h2>
                <div className="flex flex-wrap items-center gap-1">
                    <button onClick={() => step(-1)} aria-label="Previous month" className="rounded-full p-1.5 hover:bg-gray-100/20"><ChevronLeft size={16} /></button>
                    <span className="min-w-[130px] text-center text-sm font-semibold">{MONTHS[month]} {year}</span>
                    <button onClick={() => step(1)} aria-label="Next month" className="rounded-full p-1.5 hover:bg-gray-100/20"><ChevronRight size={16} /></button>
                    <button onClick={() => onView(todayISO().slice(0, 7))} className="rounded-full px-2.5 py-1 text-xs font-semibold text-[#6b7078] ring-1 ring-gray-300/40 hover:text-[#14151a]">This month</button>
                    <button onClick={onToggleFilter} aria-pressed={filtered}
                        className={`rounded-full px-3 py-1 text-xs font-semibold ${filtered ? "bg-[#ff3d00] text-white" : "text-[#14151a] ring-1 ring-gray-300/50 hover:ring-[#ff3d00]"}`}>
                        {filtered ? `Showing only ${MONTHS_SHORT[month]} ${year} — show all` : `Show only ${MONTHS_SHORT[month]} ${year}`}
                    </button>
                </div>
            </div>
            <p className="mt-1 text-xs text-[#6b7078]">
                Received in {MONTHS[month]}: <b className="text-green-600">{kes(monthTotal)}</b>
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
                            className={`flex min-h-[54px] flex-col items-center justify-start rounded-xl border p-1 text-xs transition ${isPicked ? "border-[#ff3d00] ring-1 ring-[#ff3d00]" : "border-transparent hover:border-gray-300/40"} ${got ? "bg-green-500/15" : "bg-gray-500/10"}`}
                            aria-label={`${iso}${got ? `, received ${kes(sum)}` : ""}${owed ? `, ${owed} unpaid invoice(s)` : ""}`}
                        >
                            <span className={`font-semibold ${iso === todayISO() ? "text-[#ff3d00]" : "text-[#14151a]"}`}>{d}</span>
                            {got && <span className="mt-0.5 text-[10px] font-bold leading-none text-green-600">{kesShort(sum)}</span>}
                            {owed ? <span className="mt-1 h-1.5 w-1.5 rounded-full bg-red-500" /> : null}
                        </button>
                    );
                })}
            </div>
            {picked && (
                <div className="mt-4 rounded-2xl bg-gray-500/10 p-3">
                    <p className="text-sm font-semibold">{niceDate(picked)}</p>
                    {dayList.length === 0 ? (
                        <p className="mt-1 text-xs text-[#6b7078]">No payments were recorded on this day.</p>
                    ) : (
                        <ul className="mt-2 space-y-1.5 text-xs">
                            {dayList.map((p) => (
                                <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-gray-500/10 px-3 py-2">
                                    <span>
                                        <b>{p.customer_name}</b> paid on <span className="font-mono">{p.pi_number}</span>
                                        {p.method ? ` · ${PAY_METHODS.find(([v]) => v === p.method)?.[1] ?? p.method}` : ""}
                                        {p.reference ? ` · ${p.reference}` : ""}{p.note ? ` · ${p.note}` : ""}
                                    </span>
                                    <span className="flex items-center gap-2">
                                        <b className="text-green-600">{kes(p.amount_kes)}</b>
                                        {onEdit && p.invoice_id && (
                                            <button type="button" onClick={() => onEdit(p)} aria-label={`Correct the ${kes(p.amount_kes)} payment on ${p.pi_number}`}
                                                title="Correct this payment (wrong amount or date)" data-testid="edit-payment"
                                                className="inline-flex items-center gap-1 rounded-lg bg-blue-500/15 px-2 py-1 font-semibold text-blue-600 hover:bg-blue-500/25">
                                                <Pencil size={12} /> Edit
                                            </button>
                                        )}
                                        {onRemove && p.invoice_id && (
                                            <button type="button" onClick={() => onRemove(p)} aria-label={`Remove the ${kes(p.amount_kes)} payment on ${p.pi_number}`}
                                                title="Remove this payment (entered by mistake)" data-testid="remove-payment"
                                                className="inline-flex items-center gap-1 rounded-lg bg-red-500/15 px-2 py-1 font-semibold text-red-500 hover:bg-red-500/25">
                                                <Trash2 size={12} /> Remove
                                            </button>
                                        )}
                                    </span>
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
    const [who, setWho] = useState("all"); // "all" or a company's nameKey
    const [menu, setMenu] = useState(false);
    const [loadOpen, setLoadOpen] = useState(false);
    const [busy, setBusy] = useState<"" | "xlsx" | "pdf" | "print">("");
    const [paying, setPaying] = useState<{ inv: any; company: string } | null>(null);
    const [cheque, setCheque] = useState<{ company: string; owed: number } | null>(null);
    const [askCheque, setAskCheque] = useState<{ id: string; company: string; amount: number; what: string } | null>(null);
    const [coBusy, setCoBusy] = useState(""); // "<company>|<xlsx|pdf|print>" while that company's file is being made
    const queryClient = useQueryClient();
    const { user } = useAuthStore();
    const canDelete = user?.role === "super_admin" || user?.role === "director";
    const syncAll = () => {
        for (const key of ["debts", "proforma-invoices", "products", "dashboard"]) queryClient.invalidateQueries({ queryKey: [key] });
    };
    const rename = useMutation({
        mutationFn: ({ from, to }: { from: string; to: string }) => debtsApi.renameCompany(from, to),
        onSuccess: (res, v) => {
            toast.success(`Renamed to ${v.to} on ${res.data?.invoices ?? "all"} invoice${res.data?.invoices === 1 ? "" : "s"}`);
            setWho("all"); syncAll();
        },
        onError: (e: any) => toast.error(errText(e, "Couldn't rename the company")),
    });
    const askRename = (name: string) => {
        const next = window.prompt(`Rename "${name}" on all of its proforma invoices to:`, name);
        if (next === null) return;
        const to = next.trim().replace(/\s+/g, " ");
        if (!to) { toast.error("Type the company's new name"); return; }
        if (to === name) return;
        rename.mutate({ from: name, to });
    };
    const removeInvoice = useMutation({
        mutationFn: (id: string) => debtsApi.deleteInvoice(id),
        onSuccess: () => { toast.success("Proforma invoice deleted"); syncAll(); },
        onError: (e: any) => toast.error(errText(e, "Couldn't delete that invoice")),
    });
    const removeCheque = useMutation({
        mutationFn: (id: string) => debtsApi.deleteCheque(id),
        onSuccess: () => { toast.success("Cheque removed"); setAskCheque(null); syncAll(); },
        onError: (e: any) => toast.error(errText(e, "Couldn't remove that cheque")),
    });
    const [editing, setEditing] = useState<{ inv: any; company: string; firstId: string | null } | null>(null);
    // From the calendar: use the invoice's full list of payments when it is still owing, otherwise just that payment.
    const editFromCalendar = (p: any) => {
        const card = (data?.companies ?? []).flatMap((c: any) => c.invoices).find((i: any) => i.id === p.invoice_id);
        if (card) { setEditing({ inv: card, company: p.customer_name, firstId: p.id }); return; }
        const total = (data?.settled ?? []).find((s: any) => s.id === p.invoice_id)?.total_kes;
        setEditing({
            inv: { id: p.invoice_id, pi_number: p.pi_number, total_kes: total, partial: true,
                payments: [{ id: p.id, amount_kes: p.amount_kes, paid_on: p.paid_on, method: p.method, reference: p.reference, note: p.note }] },
            company: p.customer_name, firstId: p.id,
        });
    };
    // The pencil beside a Paid amount. The Debts data lists each invoice's payments; if it does not (the server
    // is still on an older version), the payments are read from the invoice itself.
    const openEditor = async (inv: any, company: string) => {
        if (inv.payments?.length) { setEditing({ inv, company, firstId: null }); return; }
        try {
            const res = await proformaApi.get(inv.id);
            const payments = (res.data?.payments ?? []).map((p: any) => ({
                id: p.id, amount_kes: p.amount_kes, paid_on: String(p.paid_on).slice(0, 10), method: p.method, reference: p.reference, note: p.note,
            }));
            if (!payments.length) { toast.error("No payment is recorded on this invoice yet, so there is nothing to correct."); return; }
            setEditing({ inv: { ...inv, payments }, company, firstId: null });
        } catch { toast.error("Couldn't load the payments on this invoice. Please try again."); }
    };
    const [askPay, setAskPay] = useState<any | null>(null);
    const removePay = useMutation({
        mutationFn: (p: any) => proformaApi.removePayment(p.invoice_id, p.id),
        onSuccess: () => { toast.success("Payment removed — the balance is owed again"); setAskPay(null); syncAll(); },
        onError: (e: any) => { toast.error(errText(e, "Couldn't remove that payment")); setAskPay(null); },
    });
    const askDelete = (inv: any, company: string) => {
        if (window.confirm(`Delete proforma invoice ${inv.pi_number} (${company})? Any payments recorded on it are removed and any parts it took off the shelf are put back. This cannot be undone.`))
            removeInvoice.mutate(inv.id);
    };
    // When an invoice counts as overdue: "own" = each invoice's own due date, otherwise N days after the invoice date.
    const [term, setTermState] = useState("own");
    const [customDays, setCustomDays] = useState("21");
    // Month shown on the calendar, and (when `monthFilter`) the month all the figures are limited to.
    const [view, setView] = useState(() => todayISO().slice(0, 7));
    const [monthFilter, setMonthFilter] = useState(false);

    useEffect(() => {
        try {
            const t = localStorage.getItem("printex-debt-term");
            if (t) setTermState(t);
            const c = localStorage.getItem("printex-debt-custom");
            if (c) setCustomDays(c);
        } catch { /* private mode: keep the defaults */ }
    }, []);
    const setTerm = (t: string) => { setTermState(t); try { localStorage.setItem("printex-debt-term", t); } catch { /* ignore */ } };
    const changeCustom = (c: string) => { setCustomDays(c); try { localStorage.setItem("printex-debt-custom", c); } catch { /* ignore */ } };
    const termDays: number | null = term === "own" ? null : term === "custom" ? Math.max(1, Math.min(3650, parseInt(customDays, 10) || 30)) : Number(term);
    const month: string | null = monthFilter ? view : null;
    const inMonth = (iso?: string | null) => !month || String(iso ?? "").startsWith(month);

    const debts = useQuery({
        queryKey: ["debts"],
        queryFn: () => debtsApi.get().then((r) => r.data),
        refetchInterval: 60_000,
        retry: 1,
    });
    const data = debts.data;
    const stamp = new Date().toISOString().slice(0, 10);
    const today = todayISO();

    // Re-date every invoice when a fixed number of days has been chosen.
    const withTerm = (i: any): any => {
        if (termDays === null || !i.date) return i;
        const due = addDays(i.date, termDays);
        return { ...i, due_date: due, agreed_days: termDays, days_overdue: Math.max(dayDiff(due, today), 0) };
    };
    const allCompanies: any[] = useMemo(
        () => (data?.companies ?? []).map((c: any) => ({ ...c, invoices: c.invoices.map(withTerm) })),
        [data, termDays, today], // eslint-disable-line react-hooks/exhaustive-deps
    );
    // A company that was picked and has since paid up simply falls back to "all".
    const picked = who !== "all" && allCompanies.some((c) => nameKey(c.customer_name) === who) ? who : "all";
    const inScope = (name: string) => picked === "all" || nameKey(name) === picked;

    // Everything for the chosen company (or all), over all time. The charts and the calendar use these.
    // `covered` = a cheque not matched to an invoice already pays all of it (the server takes cheques off the oldest
    // invoices first). Those stay on the company's card but are not counted as unpaid anywhere else.
    const everyInvoiceAllTime = useMemo(
        () => allCompanies.filter((c) => inScope(c.customer_name)).flatMap((c) => c.invoices.map((i: any) => ({ ...i, company: c.customer_name }))),
        [allCompanies, picked], // eslint-disable-line react-hooks/exhaustive-deps
    );
    const invoicesAllTime = useMemo(() => everyInvoiceAllTime.filter((i) => !i.covered), [everyInvoiceAllTime]);
    const paymentsAllTime: any[] = useMemo(() => (data?.payments ?? []).filter((p: any) => inScope(p.customer_name)), [data, picked]); // eslint-disable-line react-hooks/exhaustive-deps
    const settledAllTime: any[] = useMemo(
        () => (data?.settled ?? []).filter((s: any) => inScope(s.customer_name)).map((s: any) =>
            termDays === null || !s.date ? s : { ...s, due_date: addDays(s.date, termDays), agreed_days: termDays }),
        [data, picked, termDays], // eslint-disable-line react-hooks/exhaustive-deps
    );

    // The same, limited to the month picked on the calendar when the month filter is on.
    const invoices = useMemo(() => invoicesAllTime.filter((i) => inMonth(i.date)), [invoicesAllTime, month]); // eslint-disable-line react-hooks/exhaustive-deps
    const scopeSettled: any[] = useMemo(() => settledAllTime.filter((s) => inMonth(s.paid_on)), [settledAllTime, month]); // eslint-disable-line react-hooks/exhaustive-deps
    // Companies rebuilt from the invoices that are showing, biggest debt first.
    const scopeCompanies = useMemo(() => {
        const rows: any[] = [];
        for (const base of allCompanies) {
            if (!inScope(base.customer_name)) continue;
            // Every invoice of the company in this period, covered ones included (they show on its card).
            const mine = base.invoices.filter((i: any) => inMonth(i.date)).map((i: any) => ({ ...i, company: base.customer_name }));
            if (!mine.length) continue;
            const open = mine.filter((i: any) => !i.covered);
            rows.push({
                ...base, invoices: mine,
                outstanding_kes: mine.reduce((n: number, i: any) => n + i.balance_kes, 0),
                billed_kes: mine.reduce((n: number, i: any) => n + i.total_kes, 0),
                paid_kes: mine.reduce((n: number, i: any) => n + i.paid_kes, 0),
                invoice_count: open.length,
                oldest_date: open.find((i: any) => i.date)?.date ?? null,
            });
        }
        return rows.sort((a, b) => b.outstanding_kes - a.outstanding_kes);
    }, [allCompanies, picked, month]); // eslint-disable-line react-hooks/exhaustive-deps
    // What each overdue-after setting would show, so the effect of changing it is visible.
    const termPreview = [7, 14, 30, 60, 90].map((days) => {
        const late = invoices.filter((i) => i.date && dayDiff(addDays(i.date, days), today) > 0);
        return { days, count: late.length, amount: late.reduce((n, i) => n + i.balance_kes, 0) };
    });
    // Payment status: nothing paid yet, part paid, and fully paid.
    const unpaidNone = invoices.filter((i) => !i.paid_kes);
    const unpaidPart = invoices.filter((i) => i.paid_kes > 0);
    const paidFull = [...scopeSettled].sort((a, b) => String(b.paid_on).localeCompare(String(a.paid_on)));
    const paidFullTotal = paidFull.reduce((n, s) => n + s.total_kes, 0);
    const outstanding = invoices.reduce((n, i) => n + i.balance_kes, 0);
    const overdueInv = invoices.filter((i) => (i.days_overdue ?? 0) > 0);
    const onTimeInv = invoices.filter((i) => (i.days_overdue ?? 0) <= 0);
    const overdue = overdueInv.reduce((n, i) => n + i.balance_kes, 0);
    const onTime = outstanding - overdue;
    const billed = scopeCompanies.reduce((n, c) => n + c.billed_kes, 0);
    const received = scopeCompanies.reduce((n, c) => n + c.paid_kes, 0);

    // Ageing columns: not yet due vs how late.
    const columns = useMemo(() => {
        const b = [
            { label: "Due in 31+ days", value: 0, count: 0, color: "#22c55e" },
            { label: "Due in 0–30 days", value: 0, count: 0, color: "#3b82f6" },
            { label: "1–30 days late", value: 0, count: 0, color: "#f59e0b" },
            { label: "31–60 days late", value: 0, count: 0, color: "#f97316" },
            { label: "61–90 days late", value: 0, count: 0, color: "#ef4444" },
            { label: "Over 90 days late", value: 0, count: 0, color: "#b42318" },
        ];
        for (const i of invoices) {
            const late = i.days_overdue ?? 0;
            const untilDue = i.due_date ? dayDiff(today, i.due_date) : 0;
            const idx = late <= 0 ? (untilDue > 30 ? 0 : 1) : late <= 30 ? 2 : late <= 60 ? 3 : late <= 90 ? 4 : 5;
            b[idx].value += i.balance_kes / 100;
            b[idx].count += 1;
        }
        return b;
    }, [invoices, today]);

    // Payment reliability from invoices that have been paid in full.
    const reliability = useMemo(() => {
        const n = scopeSettled.length;
        if (!n) return null;
        const avg = (f: (s: any) => number) => scopeSettled.reduce((t, s) => t + f(s), 0) / n;
        const agreed = avg((s) => s.agreed_days);
        const actual = avg((s) => s.days_to_pay);
        const onTimeCount = scopeSettled.filter((s) => s.paid_on <= s.due_date).length;
        return { n, agreed, actual, delta: actual - agreed, onTimePct: Math.round((onTimeCount / n) * 100) };
    }, [scopeSettled]);

    // Collections against what fell due, month by month (last 12 months).
    const monthly = useMemo(() => {
        const now = new Date();
        const rows: { key: string; label: string; due: number; collected: number }[] = [];
        for (let k = 11; k >= 0; k--) {
            const d = new Date(now.getFullYear(), now.getMonth() - k, 1);
            rows.push({ key: `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`, label: `${MONTHS_SHORT[d.getMonth()]} ${String(d.getFullYear()).slice(2)}`, due: 0, collected: 0 });
        }
        const at = (iso: string) => rows.find((r) => r.key === iso.slice(0, 7));
        for (const i of everyInvoiceAllTime) { const r = i.due_date ? at(i.due_date) : null; if (r) r.due += i.total_kes / 100; }
        for (const s of settledAllTime) { const r = s.due_date ? at(s.due_date) : null; if (r) r.due += s.total_kes / 100; }
        for (const p of paymentsAllTime) { const r = at(p.paid_on); if (r) r.collected += p.amount_kes / 100; }
        return rows;
    }, [everyInvoiceAllTime, settledAllTime, paymentsAllTime]);

    // Money in, for the green boxes: everything each company shown has ever paid (invoices and cheques), and the cheque part.
    const paidTotal = scopeCompanies.reduce((n, c) => n + (c.paid_total_kes ?? 0), 0);
    const chequeTotal = scopeCompanies.reduce((n, c) => n + (c.cheque_kes ?? 0), 0);
    const creditTotal = scopeCompanies.reduce((n, c) => n + (c.credit_kes ?? 0), 0);
    const owingCompanies = scopeCompanies.filter((c) => c.outstanding_kes > 0);

    const companyBars = owingCompanies.slice(0, 10).map((c, i) => ({
        name: c.customer_name.length > 22 ? `${c.customer_name.slice(0, 21)}…` : c.customer_name,
        full: c.customer_name, value: Math.round(c.outstanding_kes) / 100, rank: i,
    }));
    const barColor = (rank: number) => (rank === 0 ? "#b42318" : rank < 3 ? "#ef4444" : "#f59e0b");

    // Plain, rule-based advice from the figures above.
    const actions = useMemo(() => {
        const out: string[] = [];
        if (!invoices.length) return ["Nothing is owed right now. Keep recording payments as they arrive so this stays accurate."];
        if (overdueInv.length) {
            const byCo = new Map<string, number>();
            for (const i of overdueInv) byCo.set(i.company, (byCo.get(i.company) ?? 0) + i.balance_kes);
            const [topName, topAmt] = [...byCo.entries()].sort((a, b) => b[1] - a[1])[0];
            out.push(`Follow up now: ${overdueInv.length} invoice${overdueInv.length === 1 ? " is" : "s are"} past the due date, ${kes(overdue)} in total. Start with ${topName} (${kes(topAmt)}).`);
        } else {
            out.push("Nothing is past its due date yet. Send a polite reminder a few days before each due date.");
        }
        const late60 = overdueInv.filter((i) => i.days_overdue > 60);
        if (late60.length) {
            out.push(`Escalate: ${late60.length} invoice${late60.length === 1 ? " is" : "s are"} more than 60 days late (${kes(late60.reduce((n, i) => n + i.balance_kes, 0))}). Ask for payment confirmation or a written payment plan before supplying more on credit.`);
        }
        const deposits = [...new Set(invoices.filter((i) => i.paid_kes > 0).map((i) => i.company))];
        if (deposits.length) {
            out.push(`Part-paid: ${deposits.slice(0, 3).join(", ")}${deposits.length > 3 ? ` and ${deposits.length - 3} more` : ""} already paid a deposit. Confirm when the balance will be settled.`);
        }
        if (reliability && reliability.delta > 3) {
            out.push(`Customers have paid on average ${Math.round(reliability.delta)} days later than agreed. Consider shorter terms or a bigger deposit up front.`);
        }
        if (picked === "all" && scopeCompanies.length > 1 && outstanding > 0) {
            const share = Math.round((scopeCompanies[0].outstanding_kes / outstanding) * 100);
            if (share >= 40) out.push(`Concentration risk: ${scopeCompanies[0].customer_name} makes up ${share}% of everything owed. Agree a payment date with them first.`);
        }
        out.push("Record every payment as it arrives (Record payment on an invoice) so these figures and the calendar stay correct.");
        return out;
    }, [invoices, overdueInv, overdue, reliability, picked, scopeCompanies, outstanding]);

    const unpaidDays = useMemo(() => {
        const m: Record<string, number> = {};
        for (const i of invoicesAllTime) if (i.date) m[i.date] = (m[i.date] ?? 0) + 1;
        return m;
    }, [invoicesAllTime]);

    const listed = useMemo(() => {
        const n = q.trim().toLowerCase();
        return n ? scopeCompanies.filter((c) => c.customer_name.toLowerCase().includes(n) || c.invoices.some((i: any) => i.pi_number.toLowerCase().includes(n))) : scopeCompanies;
    }, [scopeCompanies, q]);

    async function run(kind: "xlsx" | "pdf" | "print") {
        setMenu(false); setBusy(kind);
        try {
            if (kind === "xlsx") downloadBlob(await debtsApi.excelBlob(), `printex-debts-${stamp}.xlsx`);
            else if (kind === "pdf") downloadBlob(await debtsApi.pdfBlob(), `printex-debts-${stamp}.pdf`);
            else printPdfBlob(await debtsApi.pdfBlob());
        } catch { toast.error("Couldn't prepare that file. Please try again."); }
        finally { setBusy(""); }
    }

    // One company's own statement: download as Excel or PDF, or print it.
    async function runCompany(name: string, kind: "xlsx" | "pdf" | "print") {
        setCoBusy(`${name}|${kind}`);
        try {
            const slug = fileSlug(name);
            if (kind === "xlsx") downloadBlob(await debtsApi.excelBlob(name), `printex-debts-${slug}-${stamp}.xlsx`);
            else if (kind === "pdf") downloadBlob(await debtsApi.pdfBlob(name), `printex-debts-${slug}-${stamp}.pdf`);
            else printPdfBlob(await debtsApi.pdfBlob(name));
        } catch { toast.error("Couldn't prepare that file. Please try again."); }
        finally { setCoBusy(""); }
    }

    const maxBal = Math.max(1, ...invoices.map((i) => i.balance_kes));
    const dueText = (i: any) => {
        if ((i.days_overdue ?? 0) > 0) return { t: `${i.days_overdue} d overdue`, cls: "text-red-500" };
        const left = i.due_date ? dayDiff(today, i.due_date) : null;
        return { t: left === null ? "—" : left === 0 ? "due today" : `due in ${left} d`, cls: "text-green-600" };
    };

    function InvoiceRows({ rows, tone }: { rows: any[]; tone: "late" | "ok" }) {
        return (
            <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] text-xs">
                    <thead>
                        <tr className="border-b border-gray-300/20 text-left text-[#8b8f97]">
                            <th className="py-1.5 font-medium">Invoice</th>
                            {picked === "all" && <th className="py-1.5 font-medium">Company</th>}
                            <th className="py-1.5 font-medium">Invoice date</th>
                            <th className="py-1.5 font-medium">Due date</th>
                            <th className="py-1.5 text-right font-medium">Term</th>
                            <th className="py-1.5 font-medium">Status</th>
                            <th className="w-[26%] py-1.5 pl-3 font-medium">Not paid</th>
                        </tr>
                    </thead>
                    <tbody>
                        {rows.map((i) => {
                            const st = dueText(i);
                            return (
                                <tr key={i.id} className="border-b border-gray-300/10 last:border-0">
                                    <td className="py-1.5 font-mono font-semibold">{i.pi_number}</td>
                                    {picked === "all" && <td className="max-w-[140px] truncate py-1.5">{i.company}</td>}
                                    <td className="py-1.5">{niceDate(i.date)}</td>
                                    <td className="py-1.5">{niceDate(i.due_date)}</td>
                                    <td className="py-1.5 text-right">{i.agreed_days ?? "—"} d</td>
                                    <td className={`py-1.5 font-semibold ${st.cls}`}>{st.t}</td>
                                    <td className="py-1.5 pl-3">
                                        <div className="flex items-center gap-2">
                                            <div className="h-2 flex-1 overflow-hidden rounded-full bg-gray-500/15">
                                                <div className="h-full rounded-full" style={{ width: `${Math.max(4, (i.balance_kes / maxBal) * 100)}%`, background: tone === "late" ? "#ef4444" : "#3b82f6" }} />
                                            </div>
                                            <b className="whitespace-nowrap">{kes(i.balance_kes)}</b>
                                        </div>
                                    </td>
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
            </div>
        );
    }

    return (
        <div className="mx-auto max-w-[1400px] space-y-4 pb-10">
            <div className="flex flex-wrap items-start justify-between gap-4 px-1">
                <div className="max-w-2xl">
                    <h1 className="text-[30px] font-semibold leading-tight text-[#14151a] sm:text-[38px]">Debts</h1>
                    <p className="mt-1.5 text-sm leading-relaxed text-[#6b7078]">
                        This page is connected to the proforma invoices. It lists every company that has not paid its full amount, the invoices
                        still unpaid with their dates, and the balance left on each. When a customer pays a deposit or the full amount,
                        record it here (or on the proforma invoice) and it moves to the payments calendar. If a company pays with a cheque and
                        you do not know which invoice it is for, press <b>Paid by cheque</b> on that company: choose parts or services, type the amount,
                        and it counts as paid by that company. Each company also has its own Preview, Share, Print, PDF and Excel statement.
                    </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    <button onClick={() => debts.refetch()} disabled={debts.isFetching} aria-label="Refresh"
                        className="flex items-center gap-2 rounded-full bg-white px-4 py-2.5 text-sm font-semibold text-[#14151a] ring-1 ring-[#e6e8eb] disabled:opacity-60">
                        <RefreshCw size={14} className={debts.isFetching ? "animate-spin" : ""} /> Refresh
                    </button>
                    {canDelete && (
                        <button onClick={() => setLoadOpen(true)}
                            className="flex items-center gap-2 whitespace-nowrap rounded-full bg-[#14151a] px-4 py-2.5 text-sm font-semibold text-white hover:bg-black">
                            <FileUp size={15} /> Load statements
                        </button>
                    )}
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
                    <p className="text-sm text-[#6b7078]">Couldn&apos;t load the debts.</p>
                    <p className="mt-1 text-xs text-[#8b8f97]">
                        {(debts.error as any)?.response?.status ? `Server answered ${(debts.error as any).response.status}: ` : ""}
                        {errText(debts.error, (debts.error as any)?.message || "No answer from the server")}
                    </p>
                    <button onClick={() => debts.refetch()} className="glass-btn mt-3 text-sm">Try again</button>
                </Card>
            ) : debts.isLoading ? (
                <Card className="py-16 text-center text-sm text-[#8b8f97]"><Loader2 className="mx-auto mb-2 animate-spin" /> Loading debts…</Card>
            ) : (
                <>
                    {/* Company picker + headline figures */}
                    <Card>
                        <div className="flex flex-wrap items-center justify-between gap-3">
                            <div>
                                <p className="text-xs font-medium text-[#6b7078]">
                                    Outstanding (as of {niceDate(data?.as_of)})
                                    {month && <span className="ml-2 rounded-full bg-[#ff3d00] px-2 py-0.5 text-[10px] font-bold text-white">Invoices dated {MONTHS[Number(month.slice(5, 7)) - 1]} {month.slice(0, 4)}</span>}
                                </p>
                                <p className="mt-0.5 flex flex-wrap items-baseline gap-x-5 gap-y-1">
                                    <span className="text-2xl font-bold text-[#14151a] sm:text-3xl">{kes(outstanding)}</span>
                                    <span className="text-sm font-semibold text-red-500">{kes(overdue)} overdue</span>
                                    <span className="text-sm font-semibold text-green-600">{kes(received)} received of {kes(billed)} billed</span>
                                </p>
                            </div>
                            <label className="flex items-center gap-2 text-sm">
                                <span className="font-medium text-[#6b7078]">Show</span>
                                <select value={picked} onChange={(e) => setWho(e.target.value)} aria-label="Choose a company"
                                    className="max-w-[240px] rounded-xl border border-gray-300/30 bg-transparent px-3 py-2 text-sm font-semibold text-[#14151a] focus:outline-none focus:ring-2 focus:ring-[#ff3d00]/40">
                                    <option value="all">All companies ({allCompanies.length})</option>
                                    {allCompanies.map((c) => <option key={nameKey(c.customer_name)} value={nameKey(c.customer_name)}>{c.customer_name}</option>)}
                                </select>
                            </label>
                        </div>
                        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3" data-testid="debts-money-boxes">
                            <div className="rounded-2xl border-2 border-green-500/60 bg-green-500/15 px-4 py-3">
                                <p className="text-[11px] font-medium text-[#6b7078]">Paid in total {picked === "all" ? "by these companies" : "by this company"}</p>
                                <p className="text-xl font-bold text-green-600">{kes(paidTotal)}</p>
                                <p className="text-[11px] text-[#6b7078]">every invoice payment and cheque, all time</p>
                            </div>
                            <div className="rounded-2xl bg-amber-500/15 px-4 py-3">
                                <p className="text-[11px] font-medium text-[#6b7078]">Of which cheques (not matched to an invoice)</p>
                                <p className="text-xl font-bold text-amber-600">{kes(chequeTotal)}</p>
                                <p className="text-[11px] text-[#6b7078]">{creditTotal > 0 ? `${kes(creditTotal)} is credit — more than they owe` : "taken off the oldest invoices first"}</p>
                            </div>
                            <div className="rounded-2xl bg-red-500/10 px-4 py-3">
                                <p className="text-[11px] font-medium text-[#6b7078]">Not paid</p>
                                <p className="text-xl font-bold text-red-500">{kes(outstanding)}</p>
                                <p className="text-[11px] text-[#6b7078]">still to collect after the cheques</p>
                            </div>
                        </div>
                        <div className="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
                            {[
                                { l: "Companies owing", v: String(owingCompanies.length) },
                                { l: "Unpaid invoices", v: String(invoices.length) },
                                { l: "Overdue invoices", v: String(overdueInv.length) },
                                { l: "Still on time", v: String(onTimeInv.length) },
                            ].map((k) => (
                                <div key={k.l} className="rounded-2xl bg-gray-500/10 px-3 py-2.5">
                                    <p className="text-[11px] text-[#6b7078]">{k.l}</p>
                                    <p className="text-lg font-bold text-[#14151a]">{k.v}</p>
                                </div>
                            ))}
                        </div>
                        <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-gray-300/20 pt-3 text-sm">
                            <label className="flex flex-wrap items-center gap-2">
                                <span className="font-medium text-[#6b7078]">Count an invoice as overdue after</span>
                                <select value={term} onChange={(e) => setTerm(e.target.value)} aria-label="Overdue after"
                                    className="rounded-xl border border-gray-300/30 bg-transparent px-3 py-2 text-sm font-semibold text-[#14151a] focus:outline-none focus:ring-2 focus:ring-[#ff3d00]/40">
                                    <option value="own">Each invoice&apos;s own due date</option>
                                    <option value="7">7 days</option>
                                    <option value="14">14 days</option>
                                    <option value="30">30 days (1 month)</option>
                                    <option value="45">45 days</option>
                                    <option value="60">60 days (2 months)</option>
                                    <option value="90">90 days (3 months)</option>
                                    <option value="custom">Other number of days…</option>
                                </select>
                            </label>
                            {term === "custom" && (
                                <label className="flex items-center gap-2">
                                    <input type="number" min={1} max={3650} value={customDays} onChange={(e) => changeCustom(e.target.value)}
                                        aria-label="Number of days" className="w-24 rounded-xl border border-gray-300/30 bg-transparent px-3 py-2 text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-[#ff3d00]/40" />
                                    <span className="text-[#6b7078]">days</span>
                                </label>
                            )}
                            <span className="text-xs text-[#6b7078]">
                                {termDays === null
                                    ? "Using the due date on each invoice (its valid-until date, or 30 days after the invoice date)."
                                    : `Every invoice is overdue ${termDays} days after its invoice date. All figures and charts below use this.`}
                            </span>
                        </div>
                        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-5" aria-label="Overdue at each term">
                            {termPreview.map((t) => (
                                <button key={t.days} type="button" onClick={() => setTerm(String(t.days))}
                                    aria-pressed={termDays === t.days}
                                    className={`rounded-2xl border-2 px-3 py-2 text-left transition ${termDays === t.days ? "border-[#14151a] bg-[#ff3d00] text-white" : "border-transparent bg-gray-500/10 text-[#14151a] hover:bg-gray-500/20"}`}>
                                    <p className="text-[11px] opacity-80">{termDays === t.days ? "✓ " : ""}After {t.days} days</p>
                                    <p className="text-sm font-bold">{t.count} overdue</p>
                                    <p className="text-[11px] opacity-80">{kes(t.amount)}</p>
                                </button>
                            ))}
                        </div>
                    </Card>

                    <PaymentCalendar payments={paymentsAllTime} unpaidDays={unpaidDays} view={view} onView={setView}
                        filtered={monthFilter} onToggleFilter={() => setMonthFilter((v) => !v)} onRemove={canDelete ? setAskPay : undefined} onEdit={editFromCalendar} />

                    {allCompanies.length === 0 ? (
                        <Card className="py-14 text-center">
                            <BadgeCheck size={30} className="mx-auto mb-2 text-green-600" />
                            <p className="text-sm font-semibold text-[#14151a]">No company has an unpaid balance.</p>
                            <p className="mx-auto mt-1 max-w-sm text-xs text-[#6b7078]">
                                A company appears here once you send it a proforma invoice and it has not paid in full. To start, open Proforma invoices, create one, and change its status to Sent.
                            </p>
                            <a href="/admin/proforma-invoices" className="glass-btn mt-3 inline-block text-sm">Go to Proforma invoices</a>
                        </Card>
                    ) : (
                        <>
                            {/* Row 1: donut, ageing columns, reliability */}
                            <div className="grid gap-4 lg:grid-cols-3">
                                <Card>
                                    <CardTitle title="Currently outstanding" hint="On time vs past the due date" />
                                    <div className="relative h-[190px]">
                                        <ResponsiveContainer width="100%" height="100%">
                                            <PieChart>
                                                <Pie data={[{ name: "On time", value: onTime / 100 }, { name: "Overdue", value: overdue / 100 }]}
                                                    dataKey="value" nameKey="name" innerRadius={56} outerRadius={84} paddingAngle={2} stroke="none">
                                                    <Cell fill="#3b82f6" /><Cell fill="#ef4444" />
                                                </Pie>
                                                <Tooltip formatter={(v: any) => kes(Number(v) * 100)} />
                                            </PieChart>
                                        </ResponsiveContainer>
                                        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
                                            <span className="text-lg font-bold text-[#14151a]">{kesShort(outstanding)}</span>
                                            <span className="text-[10px] text-[#6b7078]">outstanding</span>
                                        </div>
                                    </div>
                                    <ul className="mt-1 space-y-1 text-xs">
                                        <li className="flex items-center justify-between"><span className="flex items-center gap-1.5"><i className="inline-block h-2.5 w-2.5 rounded-full bg-blue-500" /> On time ({onTimeInv.length})</span><b>{kes(onTime)}</b></li>
                                        <li className="flex items-center justify-between"><span className="flex items-center gap-1.5"><i className="inline-block h-2.5 w-2.5 rounded-full bg-red-500" /> Overdue ({overdueInv.length})</span><b className="text-red-500">{kes(overdue)}</b></li>
                                    </ul>
                                </Card>

                                <Card>
                                    <CardTitle title="On time vs overdue" hint="Amount not paid, by how far from the due date" />
                                    <div className="h-[230px]">
                                        <ResponsiveContainer width="100%" height="100%">
                                            <BarChart data={columns} margin={{ left: 0, right: 8, top: 14, bottom: 0 }}>
                                                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="rgba(148,163,184,.25)" />
                                                <XAxis dataKey="label" tick={{ fontSize: 9 }} interval={0} angle={-28} textAnchor="end" height={58} />
                                                <YAxis tickFormatter={(v) => kesShort(v * 100)} tick={{ fontSize: 10 }} width={42} />
                                                <Tooltip formatter={(v: any, _n: any, p: any) => [`${kes(Number(v) * 100)} (${p?.payload?.count ?? 0} invoice${p?.payload?.count === 1 ? "" : "s"})`, "Not paid"]} />
                                                <Bar dataKey="value" radius={[8, 8, 0, 0]}>
                                                    {columns.map((c) => <Cell key={c.label} fill={c.color} />)}
                                                </Bar>
                                            </BarChart>
                                        </ResponsiveContainer>
                                    </div>
                                </Card>

                                <Card>
                                    <CardTitle title="Do they pay on the agreed terms?" hint={picked === "all" ? "All companies, invoices already paid in full" : "This company, invoices already paid in full"} />
                                    {reliability ? (
                                        <div className="space-y-4">
                                            <div className="grid grid-cols-3 gap-2 text-center">
                                                <div className="rounded-2xl bg-gray-500/10 px-2 py-3"><p className="text-xl font-bold text-[#14151a]">{Math.round(reliability.agreed)} d</p><p className="text-[10px] text-[#6b7078]">agreed term</p></div>
                                                <div className="rounded-2xl bg-gray-500/10 px-2 py-3"><p className={`text-xl font-bold ${reliability.delta > 0 ? "text-red-500" : "text-green-600"}`}>{reliability.delta > 0 ? "+" : ""}{Math.round(reliability.delta)} d</p><p className="text-[10px] text-[#6b7078]">vs agreed</p></div>
                                                <div className="rounded-2xl bg-gray-500/10 px-2 py-3"><p className="text-xl font-bold text-[#14151a]">{Math.round(reliability.actual)} d</p><p className="text-[10px] text-[#6b7078]">actual to pay</p></div>
                                            </div>
                                            <div>
                                                <div className="mb-1 flex items-center justify-between text-xs"><span className="text-[#6b7078]">Paid on or before the due date</span><b>{reliability.onTimePct}%</b></div>
                                                <div className="h-2.5 overflow-hidden rounded-full bg-gray-500/15"><div className="h-full rounded-full" style={{ width: `${reliability.onTimePct}%`, background: reliability.onTimePct >= 70 ? "#22c55e" : reliability.onTimePct >= 40 ? "#f59e0b" : "#ef4444" }} /></div>
                                                <p className="mt-1 text-[10px] text-[#8b8f97]">Based on {reliability.n} paid invoice{reliability.n === 1 ? "" : "s"}.</p>
                                            </div>
                                        </div>
                                    ) : (
                                        <p className="py-10 text-center text-xs text-[#6b7078]">No invoice has been paid in full yet, so there is no payment history to compare with the agreed terms.</p>
                                    )}
                                </Card>
                            </div>

                            {/* Row 2: who owes the most + recommended actions */}
                            <div className="grid gap-4 lg:grid-cols-3">
                                {picked === "all" && owingCompanies.length > 1 ? (
                                    <Card className="lg:col-span-2">
                                        <CardTitle title="Who owes the most" hint={`Top ${companyBars.length} companies by amount not paid — the biggest debtors are in red.`} />
                                        <div style={{ height: Math.max(220, companyBars.length * 38 + 30) }}>
                                            <ResponsiveContainer width="100%" height="100%">
                                                <BarChart data={companyBars} layout="vertical" margin={{ left: 8, right: 24, top: 4, bottom: 4 }}>
                                                    <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="rgba(148,163,184,.25)" />
                                                    <XAxis type="number" tickFormatter={(v) => kesShort(v * 100)} tick={{ fontSize: 11 }} />
                                                    <YAxis type="category" dataKey="name" width={140} tick={{ fontSize: 11 }} />
                                                    <Tooltip formatter={(v: any) => [kes(Number(v) * 100), "Not paid"]} labelFormatter={(_l: any, p: any) => p?.[0]?.payload?.full ?? ""} />
                                                    <Bar dataKey="value" radius={[0, 8, 8, 0]}>
                                                        {companyBars.map((d) => <Cell key={d.full} fill={barColor(d.rank)} />)}
                                                    </Bar>
                                                </BarChart>
                                            </ResponsiveContainer>
                                        </div>
                                    </Card>
                                ) : (
                                    <Card className="lg:col-span-2">
                                        <CardTitle title="Outstanding invoices" hint="Amount not paid on each invoice" />
                                        <div style={{ height: Math.max(200, Math.min(invoices.length, 10) * 34 + 30) }}>
                                            <ResponsiveContainer width="100%" height="100%">
                                                <BarChart data={invoices.slice(0, 10).map((i) => ({ name: i.pi_number, value: i.balance_kes / 100, late: (i.days_overdue ?? 0) > 0 }))}
                                                    layout="vertical" margin={{ left: 8, right: 24, top: 4, bottom: 4 }}>
                                                    <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="rgba(148,163,184,.25)" />
                                                    <XAxis type="number" tickFormatter={(v) => kesShort(v * 100)} tick={{ fontSize: 11 }} />
                                                    <YAxis type="category" dataKey="name" width={90} tick={{ fontSize: 11 }} />
                                                    <Tooltip formatter={(v: any) => [kes(Number(v) * 100), "Not paid"]} />
                                                    <Bar dataKey="value" radius={[0, 8, 8, 0]}>
                                                        {invoices.slice(0, 10).map((i) => <Cell key={i.id} fill={(i.days_overdue ?? 0) > 0 ? "#ef4444" : "#3b82f6"} />)}
                                                    </Bar>
                                                </BarChart>
                                            </ResponsiveContainer>
                                        </div>
                                    </Card>
                                )}
                                <Card>
                                    <CardTitle title="What should we do?" hint="Suggested actions from the figures" />
                                    <ol className="space-y-2.5 text-xs leading-relaxed">
                                        {actions.map((a, n) => (
                                            <li key={n} className="flex gap-2">
                                                <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#ff3d00] text-[10px] font-bold text-white">{n === 0 ? <Lightbulb size={11} /> : n + 1}</span>
                                                <span>{a}</span>
                                            </li>
                                        ))}
                                    </ol>
                                </Card>
                            </div>

                            {/* Row 3: the open invoices, overdue first */}
                            <Card>
                                <CardTitle title="Outstanding invoices" hint={`${overdueInv.length} overdue and ${onTimeInv.length} still on time. ${termDays === null ? "Due date is the invoice's valid-until date, or 30 days after the invoice date." : `Overdue means more than ${termDays} days after the invoice date.`}`} />
                                {overdueInv.length > 0 && (
                                    <div className="mb-4">
                                        <p className="mb-1 text-sm font-semibold text-red-500">{kes(overdue)} overdue · {overdueInv.length} invoice{overdueInv.length === 1 ? "" : "s"}</p>
                                        <InvoiceRows tone="late" rows={[...overdueInv].sort((a, b) => b.days_overdue - a.days_overdue)} />
                                    </div>
                                )}
                                {onTimeInv.length > 0 && (
                                    <div>
                                        <p className="mb-1 text-sm font-semibold text-blue-500">{kes(onTime)} still on time · {onTimeInv.length} invoice{onTimeInv.length === 1 ? "" : "s"}</p>
                                        <InvoiceRows tone="ok" rows={[...onTimeInv].sort((a, b) => String(a.due_date).localeCompare(String(b.due_date)))} />
                                    </div>
                                )}
                            </Card>

                            {/* Row 4: collections against what fell due */}
                            <Card>
                                <CardTitle title="Are payments in line with the due dates?" hint="Each month: what fell due vs what was actually collected" />
                                <div className="h-[260px]">
                                    <ResponsiveContainer width="100%" height="100%">
                                        <BarChart data={monthly} margin={{ left: 0, right: 8, top: 8, bottom: 0 }}>
                                            <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="rgba(148,163,184,.25)" />
                                            <XAxis dataKey="label" tick={{ fontSize: 10 }} />
                                            <YAxis tickFormatter={(v) => kesShort(v * 100)} tick={{ fontSize: 10 }} width={44} />
                                            <Tooltip formatter={(v: any, n: any) => [kes(Number(v) * 100), n]} />
                                            <Legend wrapperStyle={{ fontSize: 11 }} />
                                            <Bar dataKey="due" name="Total due" fill="#94a3b8" radius={[6, 6, 0, 0]} />
                                            <Bar dataKey="collected" name="Collected" fill="#22c55e" radius={[6, 6, 0, 0]} />
                                        </BarChart>
                                    </ResponsiveContainer>
                                </div>
                            </Card>

                            {/* Company by company, with parts / services and totals */}
                            <div className="flex items-center gap-2 rounded-full bg-white px-4 py-2.5 shadow-[0_1px_2px_rgba(20,21,26,.05)]">
                                <Search size={15} className="text-[#8b8f97]" />
                                <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search a company or invoice number"
                                    className="w-full bg-transparent text-sm outline-none" aria-label="Search debts" />
                            </div>

                            {listed.length === 0 && <Card className="text-center text-sm text-[#6b7078]">No company matches &ldquo;{q}&rdquo;.</Card>}

                            {listed.map((co) => {
                                const rank = scopeCompanies.indexOf(co);
                                return (
                                    <section key={co.customer_name} className="overflow-hidden rounded-[24px] bg-white shadow-[0_1px_2px_rgba(20,21,26,.05)]">
                                        <div className={`flex flex-wrap items-center justify-between gap-2 px-5 py-3.5 ${co.outstanding_kes <= 0 ? "bg-green-500/15" : rank < 3 ? "bg-red-500/20" : "bg-amber-500/15"}`}>
                                            <div className="min-w-0">
                                                <h3 className="flex flex-wrap items-center gap-2 text-base font-bold text-[#14151a]">
                                                    {co.customer_name}
                                                    <button type="button" onClick={() => askRename(co.customer_name)} disabled={rename.isPending}
                                                        aria-label={`Rename ${co.customer_name}`} title="Rename this company on all its invoices"
                                                        className="rounded-lg p-1 text-[#6b7078] hover:bg-gray-500/15 hover:text-[#14151a]"><Pencil size={14} /></button>
                                                    {rank < 3 && co.outstanding_kes > 0 && (
                                                        <span className="rounded-full bg-[#b42318] px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white">
                                                            {rank === 0 ? "Highest debt" : `#${rank + 1} debt`}
                                                        </span>
                                                    )}
                                                    {co.outstanding_kes <= 0 && (
                                                        <span className="rounded-full bg-green-600 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white">Covered by cheque</span>
                                                    )}
                                                </h3>
                                                <p className="text-xs text-[#6b7078]">
                                                    {co.invoice_count} unpaid invoice{co.invoice_count === 1 ? "" : "s"}
                                                    {co.oldest_date ? ` · oldest ${niceDate(co.oldest_date)}` : ""}{co.customer_phone ? ` · ${co.customer_phone}` : ""}
                                                </p>
                                                {(() => {
                                                    const b = data?.companies?.find((x: any) => nameKey(x.customer_name) === nameKey(co.customer_name))?.buys;
                                                    if (!b || (!b.most && !(b.services?.length))) return null;
                                                    return (
                                                        <p className="mt-1 text-[11px] leading-relaxed text-[#6b7078]">
                                                            {b.most && <><b className="text-orange-600">Buys most:</b> {b.most.label} ({Math.round(b.most.units)} units)</>}
                                                            {b.least && <> · <b className="text-sky-600">Buys least:</b> {b.least.label} ({Math.round(b.least.units)} units)</>}
                                                            {b.services?.length > 0 && <> · <b className="text-blue-600">Services:</b> {b.services.slice(0, 4).map((s: any) => s.label).join(", ")}{b.services.length > 4 ? ` +${b.services.length - 4} more` : ""}</>}
                                                        </p>
                                                    );
                                                })()}
                                            </div>
                                            <div className="flex flex-wrap gap-2 text-right text-sm text-[#6b7078]">
                                                <div className="rounded-xl border-2 border-green-500/60 bg-green-500/15 px-3 py-1.5" data-testid="co-paid-total">
                                                    Paid in total<br /><b className="text-lg text-green-600">{kes(co.paid_total_kes ?? 0)}</b>
                                                </div>
                                                <div className="rounded-xl bg-red-500/10 px-3 py-1.5" data-testid="co-not-paid">
                                                    Not paid<br /><b className="text-lg text-red-500">{kes(co.outstanding_kes)}</b>
                                                </div>
                                            </div>
                                        </div>
                                        {/* This company's own report + paying by cheque */}
                                        <div className="flex flex-wrap items-center gap-2 border-b border-gray-300/20 px-5 py-2.5" data-testid="co-actions">
                                            <button type="button" onClick={() => setCheque({ company: co.customer_name, owed: co.outstanding_kes })}
                                                className="inline-flex items-center gap-1.5 rounded-full bg-[#14151a] px-3.5 py-2 text-xs font-semibold text-white hover:bg-black">
                                                <Landmark size={13} /> Paid by cheque
                                            </button>
                                            <span className="mx-1 hidden h-5 w-px bg-gray-300/40 sm:inline-block" aria-hidden />
                                            <SharePdfButton getPdf={() => debtsApi.pdfBlob(co.customer_name)} filename={`printex-debts-${fileSlug(co.customer_name)}-${stamp}.pdf`}
                                                title={`${co.customer_name} debt statement`} iconSize={13} />
                                            {([["print", "Print", Printer], ["pdf", "PDF", FileText], ["xlsx", "Excel", FileSpreadsheet]] as const).map(([kind, label, Icon]) => (
                                                <button key={kind} type="button" onClick={() => runCompany(co.customer_name, kind)} disabled={!!coBusy}
                                                    aria-label={`${label} ${co.customer_name} statement`}
                                                    className="inline-flex items-center gap-1.5 rounded-full bg-[#eef1f6] px-3.5 py-2 text-xs font-semibold text-[#2a3342] hover:bg-[#e1e6ef] disabled:opacity-60">
                                                    {coBusy === `${co.customer_name}|${kind}` ? <Loader2 size={13} className="animate-spin" /> : <Icon size={13} />} {label}
                                                </button>
                                            ))}
                                        </div>
                                        {(co.cheques?.length ?? 0) > 0 && (
                                            <div className="border-b border-gray-300/20 bg-green-500/10 px-5 py-3" data-testid="co-cheques">
                                                <p className="text-xs font-semibold text-green-700">
                                                    Cheques received — {kes(co.cheque_kes)} (parts {kes(co.cheque_parts_kes)}, services {kes(co.cheque_services_kes)}, not sure {kes(co.cheque_unsure_kes)})
                                                </p>
                                                <p className="mb-1.5 text-[11px] text-[#6b7078]">
                                                    Not matched to an invoice yet, so they are taken off the oldest invoices first.
                                                    {co.credit_kes > 0 ? ` ${kes(co.credit_kes)} is left over as credit.` : ""} When you learn which invoice a cheque is for, press Record payment on that invoice, then remove the cheque here so it is not counted twice.
                                                </p>
                                                <ul className="space-y-1">
                                                    {co.cheques.map((ch: any) => (
                                                        <li key={ch.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-white/60 px-3 py-1.5 text-xs">
                                                            <span>
                                                                <b>{niceDate(ch.paid_on)}</b> · for <b>{forLabel(ch.applies_to)}</b>
                                                                {ch.reference ? ` · cheque no. ${ch.reference}` : ""}{ch.note ? ` · ${ch.note}` : ""}
                                                            </span>
                                                            <span className="flex items-center gap-2">
                                                                <b className="text-green-600">{kes(ch.amount_kes)}</b>
                                                                <button type="button" onClick={() => setAskCheque({ id: ch.id, company: co.customer_name, amount: ch.amount_kes, what: forLabel(ch.applies_to) })}
                                                                    aria-label={`Remove cheque of ${kes(ch.amount_kes)}`} title="Remove this cheque"
                                                                    className="rounded-lg bg-red-500/15 p-1 text-red-500 hover:bg-red-500/25"><Trash2 size={12} /></button>
                                                            </span>
                                                        </li>
                                                    ))}
                                                </ul>
                                            </div>
                                        )}
                                        <div className="overflow-x-auto px-3 pb-2 sm:px-5">
                                            <table className="w-full min-w-[760px] text-xs">
                                                <thead>
                                                    <tr className="border-b border-gray-300/20 text-left text-[#8b8f97]">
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
                                                        <tr key={inv.id} className="border-b border-gray-300/10 last:border-0">
                                                            <td className="py-2">
                                                                {niceDate(inv.date)}
                                                                {inv.days_outstanding != null && inv.days_outstanding > 0 && <span className="ml-1.5 text-[10px] text-[#8b8f97]">{inv.days_outstanding}d ago</span>}
                                                            </td>
                                                            <td className="py-2 font-mono font-semibold">{inv.pi_number}</td>
                                                            <td className="py-2 text-right">{inv.parts_kes ? kes(inv.parts_kes) : "—"}</td>
                                                            <td className="py-2 text-right">{inv.services_kes ? kes(inv.services_kes) : "—"}</td>
                                                            <td className="py-2 text-right">{kes(inv.total_kes)}</td>
                                                            <td className="py-2 text-right text-green-600">
                                                                <span className="inline-flex items-center justify-end gap-1">
                                                                    {inv.paid_kes ? kes(inv.paid_kes) : "—"}
                                                                    {(inv.paid_kes - (inv.cheque_kes ?? 0)) > 0 && (
                                                                        <button type="button" onClick={() => openEditor(inv, co.customer_name)}
                                                                            aria-label={`Correct a payment on ${inv.pi_number}`} title="Wrong amount? Correct a payment on this invoice" data-testid="edit-paid"
                                                                            className="rounded-md p-1 text-[#6b7078] hover:bg-gray-500/15 hover:text-[#14151a]"><Pencil size={12} /></button>
                                                                    )}
                                                                </span>
                                                                {inv.cheque_kes > 0 && <span className="block text-[10px] text-[#8b8f97]">incl. {kes(inv.cheque_kes)} cheque</span>}
                                                            </td>
                                                            <td className="py-2 text-right font-bold text-red-500">
                                                                {inv.covered ? <span className="text-green-600">Covered by cheque</span> : kes(inv.balance_kes)}
                                                            </td>
                                                            <td className="py-2 pl-3 text-right">
                                                                {/* The payment window works with what is really owed on the invoice: cheque credit is not a payment on it. */}
                                                                <button onClick={() => setPaying({ inv: { ...inv, balance_kes: inv.balance_kes + (inv.cheque_kes ?? 0), paid_kes: inv.paid_kes - (inv.cheque_kes ?? 0) }, company: co.customer_name })}
                                                                    className="inline-flex items-center gap-1 rounded-lg bg-amber-500 px-2.5 py-1 font-semibold text-white hover:bg-amber-600">
                                                                    <Wallet size={12} /> Record payment
                                                                </button>
                                                                {canDelete && (
                                                                    <button onClick={() => askDelete(inv, co.customer_name)} disabled={removeInvoice.isPending}
                                                                        aria-label={`Delete ${inv.pi_number}`} title="Delete this proforma invoice"
                                                                        className="ml-1.5 inline-flex items-center rounded-lg bg-red-500/15 p-1.5 text-red-500 hover:bg-red-500/25">
                                                                        <Trash2 size={12} />
                                                                    </button>
                                                                )}
                                                            </td>
                                                        </tr>
                                                    ))}
                                                </tbody>
                                                <tfoot>
                                                    <tr className="border-t border-gray-300/30 font-bold">
                                                        <td className="py-2.5" colSpan={4}>Total for {co.customer_name}</td>
                                                        <td className="py-2.5 text-right">{kes(co.billed_kes)}</td>
                                                        <td className="py-2.5 text-right text-green-600">{kes(co.paid_kes)}</td>
                                                        <td className="py-2.5 text-right text-red-500">{kes(co.outstanding_kes)}</td>
                                                        <td />
                                                    </tr>
                                                </tfoot>
                                            </table>
                                        </div>
                                    </section>
                                );
                            })}

                            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[24px] px-6 py-5 text-white" style={{ background: INK }}>
                                <p className="text-sm font-semibold">Grand total not paid — {owingCompanies.length} compan{owingCompanies.length === 1 ? "y" : "ies"}, {invoices.length} invoice{invoices.length === 1 ? "" : "s"}</p>
                                <p className="text-2xl font-bold" style={{ color: "#ff7a4d" }}>{kes(outstanding)}</p>
                            </div>
                        </>
                    )}

                    {/* Which invoices are unpaid, part paid and fully paid */}
                    <Card>
                        <CardTitle title="Payment status of invoices" hint="Not paid at all, part paid (amount left), and fully paid" />
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                            <div className="rounded-2xl bg-red-500/10 px-4 py-3">
                                <p className="text-[11px] text-[#6b7078]">Not paid at all</p>
                                <p className="text-lg font-bold text-red-500">{kes(unpaidNone.reduce((n, i) => n + i.balance_kes, 0))}</p>
                                <p className="text-[11px] text-[#6b7078]">{unpaidNone.length} invoice{unpaidNone.length === 1 ? "" : "s"}</p>
                            </div>
                            <div className="rounded-2xl bg-amber-500/15 px-4 py-3">
                                <p className="text-[11px] text-[#6b7078]">Part paid — amount left to pay</p>
                                <p className="text-lg font-bold text-amber-600">{kes(unpaidPart.reduce((n, i) => n + i.balance_kes, 0))}</p>
                                <p className="text-[11px] text-[#6b7078]">{unpaidPart.length} invoice{unpaidPart.length === 1 ? "" : "s"}, {kes(unpaidPart.reduce((n, i) => n + i.paid_kes, 0))} already paid</p>
                            </div>
                            <div className="rounded-2xl bg-green-500/15 px-4 py-3">
                                <p className="text-[11px] text-[#6b7078]">Fully paid</p>
                                <p className="text-lg font-bold text-green-600">{kes(paidFullTotal)}</p>
                                <p className="text-[11px] text-[#6b7078]">{paidFull.length} invoice{paidFull.length === 1 ? "" : "s"}</p>
                            </div>
                        </div>
                        <h4 className="mb-1 mt-4 text-sm font-semibold text-green-600">Fully paid invoices</h4>
                        {paidFull.length === 0 ? (
                            <p className="mx-auto max-w-sm py-4 text-center text-xs text-[#6b7078]">
                                No invoice has been paid in full{month ? " in this month" : ""} yet. Press Record payment on an invoice above; once the payments cover its total, it moves here.
                            </p>
                        ) : (
                            <div className="overflow-x-auto">
                                <table className="w-full min-w-[620px] text-xs">
                                    <thead>
                                        <tr className="border-b border-gray-300/20 text-left text-[#8b8f97]">
                                            <th className="py-2 font-medium">Invoice no.</th>
                                            <th className="py-2 font-medium">Company</th>
                                            <th className="py-2 font-medium">Invoice date</th>
                                            <th className="py-2 font-medium">Paid on</th>
                                            <th className="py-2 text-right font-medium">Total paid</th>
                                            <th className="py-2" />
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {paidFull.slice(0, 100).map((s) => (
                                            <tr key={s.id ?? s.pi_number} className="border-b border-gray-300/10 last:border-0">
                                                <td className="py-2 font-mono font-semibold">{s.pi_number}</td>
                                                <td className="py-2">{s.customer_name}</td>
                                                <td className="py-2">{niceDate(s.date)}</td>
                                                <td className="py-2">{niceDate(s.paid_on)}</td>
                                                <td className="py-2 text-right font-bold text-green-600">{kes(s.total_kes)}</td>
                                                <td className="py-2 pl-3 text-right">
                                                    {canDelete && s.id && (
                                                        <button onClick={() => askDelete({ id: s.id, pi_number: s.pi_number }, s.customer_name)} disabled={removeInvoice.isPending}
                                                            aria-label={`Delete ${s.pi_number}`} title="Delete this proforma invoice"
                                                            className="inline-flex items-center rounded-lg bg-red-500/15 p-1.5 text-red-500 hover:bg-red-500/25"><Trash2 size={12} /></button>
                                                    )}
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        )}
                    </Card>
                </>
            )}

            <RecordPaymentModal key={paying?.inv?.id ?? "none"} inv={paying?.inv ?? null} company={paying?.company ?? ""} onClose={() => setPaying(null)} />
            <EditPaymentModal key={`${editing?.inv?.id ?? "none"}-${editing?.firstId ?? ""}`} inv={editing?.inv ?? null} company={editing?.company ?? ""} firstId={editing?.firstId ?? null} onClose={() => setEditing(null)} />
            <StatementLoader open={loadOpen} onClose={() => setLoadOpen(false)} />
            <ChequeModal key={cheque?.company ?? "none"} company={cheque?.company ?? null} owed={cheque?.owed ?? 0} onClose={() => setCheque(null)} />
            <ConfirmDialog
                open={!!askPay}
                title="Remove this payment?"
                tone="danger"
                confirmLabel="Yes, remove it"
                cancelLabel="No, go back"
                busy={removePay.isPending}
                onConfirm={() => askPay && removePay.mutate(askPay)}
                onCancel={() => setAskPay(null)}
            >
                {askPay && (
                    <p>
                        The payment of <b>{kes(askPay.amount_kes)}</b> from <b>{askPay.customer_name}</b> on invoice <b>{askPay.pi_number}</b> ({niceDate(askPay.paid_on)}) will be
                        deleted. That amount becomes owed again, and an invoice that was marked paid goes back to sent. Parts that already left the shelf stay out;
                        use Redo this invoice on the Proforma page if they should be put back. Do this only if the payment was entered by mistake.
                    </p>
                )}
            </ConfirmDialog>
            <ConfirmDialog
                open={!!askCheque}
                title="Remove this cheque?"
                tone="danger"
                confirmLabel="Yes, remove it"
                cancelLabel="No, go back"
                busy={removeCheque.isPending}
                onConfirm={() => askCheque && removeCheque.mutate(askCheque.id)}
                onCancel={() => setAskCheque(null)}
            >
                {askCheque && (
                    <p>
                        The cheque of <b>{kes(askCheque.amount)}</b> from <b>{askCheque.company}</b> (for {askCheque.what}) will no longer count as paid,
                        so what they owe goes back up by that amount. Do this if it was entered by mistake, or if you have already recorded it against its invoice with Record payment.
                    </p>
                )}
            </ConfirmDialog>
        </div>
    );
}
