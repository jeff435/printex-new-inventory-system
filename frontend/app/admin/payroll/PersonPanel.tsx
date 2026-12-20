"use client";
/** One person's pay for one month, laid out like the business's pay slip. */
import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { FileText, Loader2, Trash2, UserX } from "lucide-react";
import toast from "react-hot-toast";
import { payrollApi } from "@/lib/api";
import { downloadBlob } from "@/lib/file-export";
import SharePdfButton from "@/components/admin/SharePdfButton";
import {
    Field, GREEN, MONEY, Sheet, cell, errorText, exact, field, formPayload, formValues, ksh, mint, monthName, pill,
    plural, toCents, work, workings, type Money, type Quantity, type Row, type Values,
} from "./pay";

const STATUTORY: [Money, string][] = [["housing_levy", "Housing levy 1.5%"], ["nssf", "NSSF 6%"], ["shif", "SHIF 2.75%"], ["paye", "PAYE"]];

/** Quantity x rate = amount, then what comes off. */
function PayForm({ values, set }: { values: Values; set: (k: string, v: string) => void }) {
    const w = work(values);
    const input = (key: string, label: string, placeholder = "0") => (
        <input type="number" inputMode="decimal" min="0" step="any" aria-label={label} placeholder={placeholder}
            value={values[key] ?? ""} onChange={(e) => set(key, e.target.value)} className={`${field} min-w-0 !px-2`} />
    );
    // Worked-out amounts are shown; the rest can be typed straight in.
    const result = (k: Money, label: string) => (w.auto.has(k)
        ? <output aria-label={label} className="block min-w-0 rounded-xl bg-white/[.06] px-2 py-2 text-right text-sm font-semibold tabular-nums">{exact(w.amount[k])}</output>
        : input(k, label));
    const line = (title: string, money: Money, qty: Quantity, qtyLabel: string, rate: React.ReactNode) => (
        <div>
            <p className="mb-1 text-[11px] text-white/55">{title}</p>
            <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto_minmax(0,1.25fr)] items-center gap-1.5">
                {input(qty, qtyLabel, qtyLabel)}
                <span className="text-xs text-white/40">×</span>
                {rate}
                <span className="text-xs text-white/40">=</span>
                {result(money, `${title}: amount`)}
            </div>
        </div>
    );
    const legend = "mb-2 text-xs font-bold text-white/80";
    const [pays, setPays] = useState(() => ["statutory_basic", ...STATUTORY.map(([k]) => k)].some((k) => toCents(values[k]) > 0));
    const choose = (yes: boolean) => {
        setPays(yes);
        if (!yes) ["statutory_basic", ...STATUTORY.map(([k]) => k)].forEach((k) => set(k, ""));
    };
    return (
        <div className="space-y-3">
            <fieldset className="space-y-2">
                <legend className={legend}>What they earned (KSh)</legend>
                {line("Days worked × day rate", "wages", "days_worked", "Days", input("daily_rate", "Day rate", "Day rate"))}
                {line("Sundays × day rate × 2 (O.T)", "ot", "sundays", "Sundays",
                    <span className="block truncate px-1 text-center text-sm tabular-nums text-white/60">{exact(toCents(values.daily_rate) * 2)}</span>)}
                <div>
                    <p className="mb-1 text-[11px] text-white/55">Overtime hours × rate (added to O.T)</p>
                    <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto_minmax(0,1.25fr)] items-center gap-1.5">
                        {input("ot_hours", "Overtime hours", "Hours")}
                        <span className="text-xs text-white/40">×</span>
                        {input("ot_rate", "Overtime rate", "Rate")}
                        <span className="text-xs text-white/40">=</span>
                        <output aria-label="Overtime hours: amount" className="block min-w-0 rounded-xl bg-white/[.06] px-2 py-2 text-right text-sm font-semibold tabular-nums">{exact(Math.round(Number(values.ot_hours || 0) * toCents(values.ot_rate)))}</output>
                    </div>
                </div>
                {line("Extra-time hours × rate (E.T)", "et", "et_hours", "Hours", input("hour_rate", "Hour rate", "Rate"))}
                {line("Fare days × rate", "fare", "fare_days", "Fare days", input("fare_rate", "Fare rate", "Rate"))}
                <p className="flex justify-between border-t border-white/10 pt-2 text-sm font-semibold"><span>Gross</span><span className="tabular-nums">{exact(w.total)}</span></p>
            </fieldset>
            <fieldset>
                <legend className={legend}>What comes off</legend>
                <div className="grid grid-cols-3 gap-2">
                    <Field label="Advance">{input("advance", "Advance")}</Field>
                    <Field label="Loan">{input("loan", "Loan")}</Field>
                    <Field label="Savings">{input("savings", "Savings")}</Field>
                </div>
            </fieldset>
            <fieldset className="space-y-2">
                <legend className={legend}>Government deductions</legend>
                <p className="text-[11px] leading-relaxed text-white/55">Housing levy, NSSF, SHIF and PAYE. Not everyone pays them, so choose No and they stay blank.</p>
                <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Does this person pay government deductions?">
                    {([[true, "Yes, they pay"], [false, "No, leave blank"]] as const).map(([v, l]) => (
                        <button key={l} type="button" role="radio" aria-checked={pays === v} onClick={() => choose(v)}
                            className={`whitespace-nowrap rounded-xl border px-3 py-2 text-sm font-semibold transition ${pays === v ? "border-[#4ee6b0] bg-[#4ee6b0]/10 text-[#4ee6b0]" : "border-white/10 text-white/70 hover:bg-white/5"}`}>
                            {pays === v ? "✓ " : ""}{l}
                        </button>
                    ))}
                </div>
                {pays && (
                    <>
                        <Field label="Type the pay to work them out on (they fill in by themselves)">{input("statutory_basic", "Pay the deductions are worked out on")}</Field>
                        <p className="text-[11px] leading-relaxed text-white/45">Leave that box empty if you would rather type each amount yourself.</p>
                        <div className="grid grid-cols-2 gap-2">
                            {STATUTORY.map(([k, l]) => <Field key={k} label={l}>{result(k, l)}</Field>)}
                        </div>
                    </>
                )}
            </fieldset>
        </div>
    );
}

export default function PersonPanel({ row, locked, canEdit, position, onClose, onChanged, onNext }: {
    row: Row; locked: boolean; canEdit: boolean; position: string;
    onClose: () => void; onChanged: () => void; onNext?: () => void;
}) {
    const initial = (): Values => ({ ...formValues(row), name: row.name, phone: row.phone ?? "", note: row.note ?? "" });
    const [values, setValues] = useState<Values>(initial);
    const [onLeave, setOnLeave] = useState(row.leave_days > 0);
    const [start] = useState(() => JSON.stringify(initial()));
    const set = (k: string, v: string) => setValues((s) => ({ ...s, [k]: v }));
    const editable = canEdit && !locked;
    const dirty = editable && JSON.stringify(values) !== start;
    const totals = editable ? work(values) : { total: row.total, less: row.deductions, due: row.amount_due };

    const close = () => { if (!dirty || window.confirm("Close without saving your changes?")) onClose(); };
    const done = (message: string, then: () => void) => { toast.success(message); onChanged(); then(); };

    const save = useMutation({
        mutationFn: (_then: "close" | "next") => payrollApi.updateEntry(row.entry_id, {
            ...formPayload(values), name: values.name.trim(), phone: values.phone.trim(), note: values.note.trim(),
        }),
        onSuccess: (_r, then) => done(`${values.name.trim()} saved`, then === "next" && onNext ? onNext : onClose),
        onError: (e) => toast.error(errorText(e)),
    });
    const paid = useMutation({
        mutationFn: (value: boolean) => payrollApi.updateEntry(row.entry_id, { paid: value }),
        onSuccess: (_r, value) => done(value ? "Marked as paid" : "Marked as not paid", onClose),
        onError: (e) => toast.error(errorText(e)),
    });
    const remove = useMutation({
        mutationFn: (leaver: boolean) => payrollApi.removeEntry(row.entry_id, leaver),
        onSuccess: () => done(`${row.name} removed`, onClose),
        onError: (e) => toast.error(errorText(e)),
    });

    const slip = `payslip-${row.name.replace(/[^\w]+/g, "-").toLowerCase()}-${row.period}.pdf`;

    return (
        <Sheet title={row.name} onClose={close}>
            <div className="space-y-4" data-testid="payroll-person">
                <p className="text-xs text-white/50">{monthName(row.period)} · {position}</p>
                <div className="flex items-end justify-between gap-3 rounded-2xl bg-white/[.06] px-4 py-3">
                    <span className="text-xs text-white/60">Gross {ksh(totals.total)}<br />Taken off {ksh(totals.less)}</span>
                    <span className="text-right"><span className="block text-[11px] text-white/50">Take-home pay</span><b className="text-2xl tabular-nums" style={{ color: GREEN }}>{ksh(totals.due)}</b></span>
                </div>

                {editable ? (
                    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (!values.name.trim()) { toast.error("Type the person's name"); return; } save.mutate("close"); }}>
                        <div className={`rounded-2xl border px-4 py-3 ${onLeave ? "border-[#ffb648]/50 bg-[#ffb648]/10" : "border-white/10"}`}>
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="text-sm font-semibold">On leave this month?</span>
                                <div className="flex gap-1 rounded-full bg-white/[.06] p-1 text-xs font-semibold">
                                    {[false, true].map((v) => (
                                        <button key={String(v)} type="button" aria-pressed={onLeave === v}
                                            onClick={() => { setOnLeave(v); if (!v) set("leave_days", ""); }}
                                            className={`rounded-full border-2 px-4 py-1.5 ${onLeave === v ? "border-[#4ee6b0] bg-white text-black" : "border-transparent text-white/70"}`}>
                                            {onLeave === v ? "✓ " : ""}{v ? "Yes" : "No"}
                                        </button>
                                    ))}
                                </div>
                            </div>
                            {onLeave && (
                                <div className="mt-2">
                                    <Field label="How many days?">
                                        <input type="number" inputMode="decimal" min="0.5" max="31" step="0.5" required aria-label="Days on leave"
                                            value={values.leave_days} onChange={(e) => set("leave_days", e.target.value)} className={field} />
                                    </Field>
                                </div>
                            )}
                        </div>

                        <PayForm values={values} set={set} />

                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            <Field label="Name"><input value={values.name} onChange={(e) => set("name", e.target.value)} maxLength={120} className={field} /></Field>
                            <Field label="Phone"><input value={values.phone} onChange={(e) => set("phone", e.target.value)} maxLength={30} inputMode="tel" className={field} /></Field>
                        </div>
                        <Field label="Note"><input value={values.note} onChange={(e) => set("note", e.target.value)} maxLength={300} className={field} /></Field>

                        <div className="sticky bottom-0 -mx-4 flex flex-wrap justify-end gap-2 border-t border-white/10 bg-[#141415] px-4 py-3 sm:-mx-5 sm:px-5">
                            {onNext && <button type="button" disabled={save.isPending} className={pill} onClick={() => save.mutate("next")}>Save and next person</button>}
                            <button type="submit" disabled={save.isPending} className={mint}>{save.isPending && <Loader2 size={14} className="animate-spin" />} Save</button>
                        </div>
                        <div className="flex flex-wrap justify-between gap-2">
                            <button type="button" disabled={remove.isPending} className="flex items-center gap-1.5 text-xs font-semibold text-[#ff7a6b]"
                                onClick={() => { if (window.confirm(`Remove ${row.name} from the ${monthName(row.period)} payroll? They stay on the staff list for later months.`)) remove.mutate(false); }}>
                                <Trash2 size={13} /> Remove from this payroll
                            </button>
                            <button type="button" disabled={remove.isPending} className="flex items-center gap-1.5 text-xs font-semibold text-white/50"
                                onClick={() => { if (window.confirm(`${row.name} has left the company? They won't be added to new payrolls.`)) remove.mutate(true); }}>
                                <UserX size={13} /> Left the company
                            </button>
                        </div>
                    </form>
                ) : (
                    <>
                        {row.leave_days > 0 && <p className="rounded-xl bg-[#ffb648]/10 px-3 py-2 text-sm font-semibold text-[#ffcf80]">On leave: {plural(row.leave_days, "day")}</p>}
                        <dl className="text-sm">
                            {MONEY.map(([k, l]) => (
                                <div key={k} className="flex items-baseline justify-between gap-3 border-b border-white/[.07] py-1.5">
                                    <dt className="min-w-0 text-white/55">{l}{workings(row)[k] && <span className="block text-[11px] text-white/35">{workings(row)[k]}</span>}</dt>
                                    <dd className="shrink-0 tabular-nums">{cell(row[k])}</dd>
                                </div>
                            ))}
                        </dl>
                        {row.note && <p className="text-xs text-white/60">Note: {row.note}</p>}
                        {canEdit && row.total > 0 && (
                            <button type="button" disabled={paid.isPending} onClick={() => paid.mutate(!row.paid_on)} className={row.paid_on ? pill : mint}>
                                {row.paid_on ? "Mark as not paid" : "Mark as paid"}
                            </button>
                        )}
                        {canEdit && <p className="text-xs text-white/45">This payroll is finalised. Press “Reopen to edit” to change it.</p>}
                    </>
                )}

                <div className="flex flex-wrap gap-2 border-t border-white/10 pt-3">
                    <button type="button" className={pill} onClick={async () => {
                        try { downloadBlob(await payrollApi.payslipBlob(row.entry_id), slip); } catch { toast.error("Couldn't prepare the payslip"); }
                    }}><FileText size={13} /> Payslip PDF</button>
                    <SharePdfButton getPdf={() => payrollApi.payslipBlob(row.entry_id)} filename={slip} label="Share payslip"
                        title={`Payslip - ${row.name} - ${monthName(row.period)}`} className={`${pill} !border-[#4ee6b0]/40 !text-[#4ee6b0]`} />
                    {dirty && <span className="w-full text-[11px] text-[#ffd479]">Save first: the payslip shows what is saved.</span>}
                </div>
            </div>
        </Sheet>
    );
}
