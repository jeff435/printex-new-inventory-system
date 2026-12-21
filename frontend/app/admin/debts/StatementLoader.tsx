"use client";
/**
 * Load statements of account onto the Debts page.
 *
 * The user pastes one invoice per line (company, invoice number, date, amount),
 * straight from Excel or typed. The page checks every line and shows what it
 * understood, then loads them as sent proforma invoices. Optionally the invoices
 * owed right now are first moved back to drafts, so the page shows only the new
 * records. Nothing is deleted.
 */
import { useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Check, FileUp, Loader2, X } from "lucide-react";
import toast from "react-hot-toast";
import { debtsApi } from "@/lib/api";

type Line = { n: number; company: string; no: string; date: string; cents: number };
type Bad = { n: number; text: string; why: string };

const kes = (cents: number) =>
    `KSh ${((cents || 0) / 100).toLocaleString("en-KE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function parseDate(raw: string): string | null {
    const s = raw.trim();
    let y = 0, m = 0, d = 0;
    let x = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
    if (x) { y = +x[1]; m = +x[2]; d = +x[3]; }
    else {
        x = /^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})$/.exec(s);
        if (!x) return null;
        d = +x[1]; m = +x[2]; y = +x[3];
    }
    const t = new Date(Date.UTC(y, m - 1, d));
    if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return null;
    return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function parseAmount(raw: string): number | null {
    const s = raw.replace(/kes|ksh|\s/gi, "").replace(/,/g, "");
    if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
    const cents = Math.round(parseFloat(s) * 100);
    return cents > 0 && cents <= 2_000_000_000 ? cents : null;
}

export function parseStatements(text: string): { lines: Line[]; bad: Bad[] } {
    const lines: Line[] = [];
    const bad: Bad[] = [];
    const seen = new Set<string>();
    text.split(/\r?\n/).forEach((raw, i) => {
        if (!raw.trim()) return;
        const n = i + 1;
        const parts = raw.split(/\t|\|/).map((p) => p.trim());
        if (parts.length !== 4) return void bad.push({ n, text: raw, why: "needs 4 parts: company | invoice number | date | amount" });
        const [company, no, d, amt] = parts;
        if (!company) return void bad.push({ n, text: raw, why: "the company name is empty" });
        if (!no) return void bad.push({ n, text: raw, why: "the invoice number is empty" });
        if (no.length > 20) return void bad.push({ n, text: raw, why: "the invoice number is longer than 20 characters" });
        const date = parseDate(d);
        if (!date) return void bad.push({ n, text: raw, why: `"${d}" is not a date. Use 2026-10-19 or 19/10/2026` });
        const cents = parseAmount(amt);
        if (!cents) return void bad.push({ n, text: raw, why: `"${amt}" is not an amount. Type digits only, like 112,752.00` });
        const key = no.toLowerCase();
        if (seen.has(key)) return void bad.push({ n, text: raw, why: `invoice number ${no} is already on an earlier line` });
        seen.add(key);
        lines.push({ n, company: company.replace(/\s+/g, " "), no, date, cents });
    });
    return { lines, bad };
}

export default function StatementLoader({ open, onClose }: { open: boolean; onClose: () => void }) {
    const queryClient = useQueryClient();
    const [text, setText] = useState("");
    const [clearOld, setClearOld] = useState(true);
    const { lines, bad } = useMemo(() => parseStatements(text), [text]);
    const byCompany = useMemo(() => {
        const m = new Map<string, { name: string; count: number; cents: number }>();
        for (const l of lines) {
            const k = l.company.toLowerCase();
            const e = m.get(k) ?? { name: l.company, count: 0, cents: 0 };
            m.set(k, { name: e.name, count: e.count + 1, cents: e.cents + l.cents });
        }
        return [...m.values()];
    }, [lines]);
    const total = lines.reduce((s, l) => s + l.cents, 0);

    const save = useMutation({
        mutationFn: () => debtsApi.loadStatement({
            invoices: lines.map((l) => ({ customer_name: l.company, pi_number: l.no, invoice_date: l.date, total_kes: l.cents })),
            clear_old: clearOld,
        }).then((r) => r.data),
        onSuccess: (r: any) => {
            for (const key of ["debts", "dashboard", "proforma"]) queryClient.invalidateQueries({ queryKey: [key] });
            toast.success(`${r.created} invoices loaded (${kes(r.total_kes)})${r.drafted ? `; ${r.drafted} old ones moved to drafts` : ""}`);
            setText("");
            onClose();
        },
        onError: (e: any) => {
            const d = e?.response?.data?.detail;
            toast.error(typeof d === "string" && d ? d : "Couldn't load the statements. Nothing was changed. Check the list and try again.");
        },
    });

    if (!open) return null;
    const why = !text.trim() ? "Paste or type the invoices (step 1) to continue."
        : bad.length ? "Fix the lines marked in red (step 2) to continue."
        : !lines.length ? "Paste or type the invoices (step 1) to continue." : "";

    const go = () => {
        const msg = `Load ${lines.length} invoices totalling ${kes(total)}?` +
            (clearOld ? "\n\nThe invoices that are owed right now will first go back to drafts, so the Debts page shows only these. Nothing is deleted." : "") +
            "\n\nIf any line is wrong, nothing is changed.";
        if (window.confirm(msg)) save.mutate();
    };

    return (
        <div className="fixed inset-0 z-[999] flex items-start justify-center bg-black/40 p-3 sm:items-center sm:p-6" role="dialog" aria-modal="true" aria-label="Load statements of account" data-testid="statement-loader">
            <div className="mt-6 flex max-h-[92svh] w-full max-w-3xl flex-col rounded-2xl bg-white shadow-2xl sm:mt-0">
                <div className="flex flex-shrink-0 items-center justify-between border-b border-gray-100 px-5 py-4">
                    <h3 className="flex items-center gap-2 font-semibold text-gray-900"><FileUp size={17} /> Load statements of account</h3>
                    <button onClick={onClose} aria-label="Close" className="rounded-lg p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-700"><X size={18} /></button>
                </div>
                <div className="space-y-4 overflow-y-auto p-5">
                    <div>
                        <label htmlFor="stmt-text" className="mb-1 block text-xs font-medium text-gray-500">
                            Step 1 of 3 — Paste one invoice per line: company | invoice number | date | amount
                        </label>
                        <textarea id="stmt-text" value={text} onChange={(e) => setText(e.target.value)} rows={8} spellCheck={false}
                            placeholder={"Company Ltd | 1234 | 2026-10-19 | 112,752.00\nCompany Ltd | 1240 | 26/10/2026 | 32,190.00"}
                            className="w-full rounded-xl border border-gray-200 bg-gray-50 px-3 py-2.5 font-mono text-xs leading-relaxed focus:outline-none focus:ring-2 focus:ring-blue-400" />
                        <p className="mt-1 text-[11px] leading-relaxed text-gray-500">
                            You can copy four columns from Excel and paste them here. The amount is what the company owes on that invoice, VAT included.
                        </p>
                    </div>

                    {bad.length > 0 && (
                        <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-900" role="alert">
                            <p className="mb-1 flex items-center gap-1.5 font-semibold"><AlertTriangle size={14} /> {bad.length} line{bad.length > 1 ? "s" : ""} to fix</p>
                            <ul className="space-y-1">
                                {bad.slice(0, 8).map((b) => <li key={b.n}>Line {b.n}: {b.why}</li>)}
                                {bad.length > 8 && <li>…and {bad.length - 8} more.</li>}
                            </ul>
                        </div>
                    )}

                    {lines.length > 0 && (
                        <div>
                            <p className="mb-1.5 text-xs font-medium text-gray-500">Step 2 of 3 — Check what was understood</p>
                            <div className="overflow-hidden rounded-xl border border-gray-200">
                                {byCompany.map((c) => (
                                    <div key={c.name} className="flex items-center justify-between gap-3 border-b border-gray-100 px-3 py-2 text-sm last:border-0">
                                        <span className="flex min-w-0 items-center gap-1.5"><Check size={14} className="flex-shrink-0 text-green-600" /><span className="truncate font-medium">{c.name}</span>
                                            <span className="flex-shrink-0 text-xs text-gray-500">{c.count} invoice{c.count > 1 ? "s" : ""}</span></span>
                                        <b className="flex-shrink-0">{kes(c.cents)}</b>
                                    </div>
                                ))}
                                <div className="flex items-center justify-between bg-gray-50 px-3 py-2 text-sm font-semibold">
                                    <span>{lines.length} invoices in total</span><span>{kes(total)}</span>
                                </div>
                            </div>
                        </div>
                    )}

                    <div>
                        <p className="mb-1.5 text-xs font-medium text-gray-500">Step 3 of 3 — The debts already on the page</p>
                        <label className={`flex cursor-pointer items-start gap-3 rounded-xl border-2 p-3 text-sm ${clearOld ? "border-blue-600 bg-blue-50" : "border-gray-200"}`}>
                            <input type="checkbox" checked={clearOld} onChange={(e) => setClearOld(e.target.checked)} className="mt-0.5 h-4 w-4" />
                            <span><b>Take the current debts off this page first.</b>
                                <span className="block text-xs text-gray-600">They go back to drafts on the Proforma page. Nothing is deleted and you can send them again later.</span></span>
                        </label>
                    </div>
                </div>
                <div className="flex flex-shrink-0 flex-wrap items-center justify-end gap-2 border-t border-gray-100 px-5 py-3">
                    {!save.isPending && why && <p className="mr-auto text-xs text-gray-500" role="status">{why}</p>}
                    <button onClick={onClose} className="px-3 py-2 text-sm text-gray-500 hover:text-gray-700">Cancel</button>
                    <button disabled={save.isPending || !!why} onClick={go}
                        className="glass-btn flex items-center gap-1.5 whitespace-nowrap px-4 py-2 text-sm disabled:opacity-40">
                        {save.isPending ? <Loader2 size={14} className="animate-spin" /> : <FileUp size={14} />}
                        {save.isPending ? "Loading…" : `Load ${lines.length || ""} invoices`.replace("  ", " ")}
                    </button>
                </div>
            </div>
        </div>
    );
}
