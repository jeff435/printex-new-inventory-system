"use client";
/** One person's pay for one month, laid out like the business's pay slip. */
import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { FileText, Gift, Loader2, Trash2, UserX } from "lucide-react";
import toast from "react-hot-toast";
import { payrollApi } from "@/lib/api";
import { downloadBlob } from "@/lib/file-export";
import SharePdfButton from "@/components/admin/SharePdfButton";
import {
    Field, GREEN, MONEY, NumInput, STATUTORY_KEYS, Sheet, cell, errorText, exact, field, formPayload, formValues, isManual, ksh, mint,
    monthName, pill, plain, plural, toCents, work, workings, type Money, type Row, type Values,
} from "./pay";

const STATUTORY: [Money, string][] = [["housing_levy", "Housing levy 1.5%"], ["nssf", "NSSF 6%"], ["shif", "SHIF 2.75%"], ["paye", "PAYE"]];

/** Which amount each days / hours / rate box belongs to. Typing in one takes that amount back to "worked out". */
const BELONGS: Record<string, Money> = {
    days_worked: "wages", daily_rate: "wages", sundays: "ot", ot_hours: "ot", ot_rate: "ot",
    et_hours: "et", hour_rate: "et", fare_days: "fare", fare_rate: "fare",
};
const QTY_KEYS = ["days_worked", "sundays", "ot_hours", "et_hours", "fare_days"];

/**
 * What they earned: one amount per line, typed straight in. Days, hours and rates are an
 * optional extra under "Work it out", for people who want the system to do the sum. Every
 * box can be typed in. What comes off is below it.
 */
function PayForm({ values, set, setMany }: { values: Values; set: (k: string, v: string) => void; setMany: (o: Values) => void }) {
    const w = work(values);
    const input = (key: string, label: string, placeholder = "0") => (
        <NumInput aria-label={label} placeholder={placeholder} value={values[key] ?? ""}
            onValue={(v) => (BELONGS[key] && QTY_KEYS.includes(key) ? setMany({ [key]: v, [`manual_${BELONGS[key]}`]: "" }) : set(key, v))}
            className={`${field} min-w-0 !px-2`} />
    );
    // Typing over an amount keeps what was typed; the days / hours behind it stop counting for that line.
    const edit = (k: Money, text: string) => {
        if (STATUTORY_KEYS.includes(k)) {
            const frozen: Values = { statutory_basic: "" };
            for (const s of STATUTORY_KEYS) { frozen[s] = s === k ? text : plain(w.amount[s]); frozen[`manual_${s}`] = "1"; }
            setMany(frozen);
        } else setMany({ [k]: text, [`manual_${k}`]: "1" });
    };
    const amount = (k: Money, label: string) => (
        <NumInput aria-label={label} placeholder="0" value={w.auto.has(k) ? plain(w.amount[k]) : (values[k] ?? "")}
            onValue={(v) => edit(k, v)} className={`${field} min-w-0 !px-2 text-right font-semibold tabular-nums`} />
    );
    const hasWorking = (k: Money) => QTY_KEYS.some((q) => BELONGS[q] === k && (values[q] ?? "") !== "");
    const EARNED: Money[] = ["wages", "ot", "et", "fare"];
    // Two ways to fill in the earnings. Type the amounts, or let the system work them out from days, hours and rates.
    const [mode, setMode] = useState<"direct" | "calc">(() => (EARNED.some(hasWorking) ? "calc" : "direct"));
    const pick = (next: "direct" | "calc") => {
        setMode(next);
        // Going back to the sums: lines that have days or hours are worked out again.
        if (next === "calc") setMany(Object.fromEntries(EARNED.filter(hasWorking).map((k) => [`manual_${k}`, ""])));
    };
    const again = (k: Money) => isManual(values, k) && hasWorking(k) && (
        <button type="button" className="ml-2 text-[11px] font-semibold text-[#4ee6b0] underline" onClick={() => setMany({ [`manual_${k}`]: "" })}>
            you typed this amount · use the days and rate instead
        </button>
    );
    const rate = (key: string) => toCents(values[key]);
    const hoursPay = Math.round(Number(values.ot_hours || 0) * rate("ot_rate"));
    // Type the amount: one box per earning, no days or rates needed.
    const direct = (k: Money, title: string, note: string) => (
        <div className="rounded-2xl border border-white/10 p-3">
            <Field label={title}>{amount(k, `${title}: amount`)}</Field>
            <p className="mt-1 text-[11px] leading-relaxed text-white/45">{note}</p>
        </div>
    );
    // Work it out: quantity × rate = amount. The amount can still be typed over.
    const line = (title: string, money: Money, qty: string, qtyLabel: string, rateBox: React.ReactNode) => (
        <div>
            <p className="mb-1 text-[11px] text-white/55">{title}{again(money)}</p>
            <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto_minmax(0,1.25fr)] items-center gap-1.5">
                {input(qty, qtyLabel, qtyLabel)}
                <span className="text-xs text-white/40">×</span>
                {rateBox}
                <span className="text-xs text-white/40">=</span>
                {amount(money, `${title}: amount`)}
            </div>
        </div>
    );
    // The bonus stands out in green in both ways of filling in, so nobody misses it.
    const bonusBox = (
        <div className="rounded-2xl border-2 border-[#22c55e] bg-[#22c55e]/10 p-3" data-testid="bonus-box">
            <label className="block">
                <span className="mb-1 flex items-center gap-1.5 text-sm font-extrabold uppercase tracking-wide text-[#4ade80]"><Gift size={16} aria-hidden /> Bonus</span>
                <NumInput aria-label="Bonus: amount" placeholder="0" value={values.bonus ?? ""} onValue={(v) => set("bonus", v)}
                    className={`${field} min-w-0 !border-[#22c55e]/60 !px-2 text-right font-semibold tabular-nums`} />
            </label>
            <p className="mt-1 text-[11px] leading-relaxed text-[#86efac]">A bonus for this month only. It is added to the gross pay and is not carried to the next month.</p>
        </div>
    );
    const choice = (value: "direct" | "calc", title: string, text: string) => (
        <button type="button" role="radio" aria-checked={mode === value} onClick={() => pick(value)}
            className={`min-w-0 rounded-2xl border-2 p-3 text-left transition ${mode === value ? "border-[#4ee6b0] bg-[#4ee6b0]/10" : "border-white/10 hover:bg-white/5"}`}>
            <span className={`block text-sm font-semibold ${mode === value ? "text-[#4ee6b0]" : "text-white"}`}>{mode === value ? "✓ " : ""}{title}</span>
            <span className="mt-0.5 block text-[11px] leading-relaxed text-white/60">{text}</span>
        </button>
    );    const legend = "mb-2 text-xs font-bold text-white/80";
    const [pays, setPays] = useState(() => ["statutory_basic", ...STATUTORY.map(([k]) => k)].some((k) => toCents(values[k]) > 0));
    const choose = (yes: boolean) => {
        setPays(yes);
        if (!yes) {
            const cleared: Values = {};
            ["statutory_basic", ...STATUTORY.map(([k]) => k)].forEach((k) => { cleared[k] = ""; cleared[`manual_${k}`] = ""; });
            setMany(cleared);
        }
    };
    return (
        <div className="space-y-3">
            <fieldset className="space-y-2.5">
                <legend className={legend}>What they earned (KSh)</legend>
                <p className="text-[11px] leading-relaxed text-white/55">How do you want to fill this in? You can change your mind at any time. Nothing is lost.</p>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2" role="radiogroup" aria-label="How to fill in what they earned">
                    {choice("direct", "Type the amounts", "Just type each amount, like 30,000, 3,500 or 400. No days or rates.")}
                    {choice("calc", "Work it out", "Type days, hours and rates. The system does the sums.")}
                </div>

                {mode === "direct" ? (
                    <>
                        {direct("wages", "Wages (basic pay)", "The pay for the month. For example 30,000.")}
                        {direct("ot", "Overtime (O.T)", "Sunday work and other overtime are both O.T. Type the total of both here.")}
                        {direct("et", "Extra time (E.T)", "Pay for extra hours worked.")}
                        {direct("fare", "Fare", "Transport money, for example 400.")}
                    </>
                ) : (
                    <>
                        {line("Days worked × day rate = wages", "wages", "days_worked", "Days", input("daily_rate", "Day rate", "Day rate"))}
                        <div className="space-y-2 rounded-2xl bg-white/[.05] p-3">
                            <p className="text-xs font-semibold">Sunday and overtime are the same thing: O.T</p>
                            <p className="text-[11px] leading-relaxed text-white/60">
                                Sunday work counts as overtime and is paid <b>double the day rate</b>. Other overtime hours are paid at the <b>overtime rate per hour</b>.
                                Both add up into one O.T amount. Leave a box empty if it does not apply.
                            </p>
                            {line("Sundays worked × (day rate × 2) = O.T", "ot", "sundays", "Sundays",
                                <span className="block truncate px-1 text-center text-sm tabular-nums text-white/60">{rate("daily_rate") ? exact(rate("daily_rate") * 2) : "needs day rate"}</span>)}
                            <div>
                                <p className="mb-1 text-[11px] text-white/55">Other overtime hours × overtime rate (added to the O.T above)</p>
                                <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto_minmax(0,1.25fr)] items-center gap-1.5">
                                    {input("ot_hours", "Overtime hours", "Hours")}
                                    <span className="text-xs text-white/40">×</span>
                                    {input("ot_rate", "Overtime rate", "Rate")}
                                    <span className="text-xs text-white/40">=</span>
                                    <output aria-label="Overtime hours: amount" className="block min-w-0 rounded-xl bg-white/[.06] px-2 py-2 text-right text-sm font-semibold tabular-nums">{exact(hoursPay)}</output>
                                </div>
                            </div>
                        </div>
                        {line("Extra-time hours × hour rate = E.T", "et", "et_hours", "Hours", input("hour_rate", "Hour rate", "Rate"))}
                        {line("Fare days × fare rate = fare", "fare", "fare_days", "Fare days", input("fare_rate", "Fare rate", "Rate"))}
                    </>
                )}
                {bonusBox}
                <p className="flex justify-between border-t border-white/10 pt-2 text-sm font-semibold"><span>Gross</span><span className="tabular-nums">{exact(w.total)}</span></p>
                {w.amount.bonus > 0 && <p className="flex justify-between text-sm font-bold text-[#4ade80]"><span className="flex items-center gap-1.5"><Gift size={14} aria-hidden /> Bonus included in the gross</span><span className="tabular-nums">{exact(w.amount.bonus)}</span></p>}
            </fieldset>            <fieldset>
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
                        <Field label="Type the pay to work them out on (they fill in by themselves)">
                            <NumInput aria-label="Pay the deductions are worked out on" placeholder="0" value={values.statutory_basic ?? ""} className={`${field} min-w-0 !px-2`}
                                onValue={(v) => setMany({ statutory_basic: v, ...Object.fromEntries(STATUTORY_KEYS.map((k) => [`manual_${k}`, ""])) })} />
                        </Field>
                        <p className="text-[11px] leading-relaxed text-white/45">Or leave that box empty and type each amount yourself. You can also type over any amount below.</p>
                        <div className="grid grid-cols-2 gap-2">
                            {STATUTORY.map(([k, l]) => <Field key={k} label={l}>{amount(k, l)}</Field>)}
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
    const setMany = (o: Values) => setValues((s) => ({ ...s, ...o }));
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
                    <span className="text-xs text-white/60">Gross {ksh(totals.total)}<br />Taken off {ksh(totals.less)}{(editable ? work(values).amount.bonus : row.bonus) > 0 && <b className="mt-0.5 flex items-center gap-1 text-[#4ade80]"><Gift size={12} aria-hidden /> Bonus {ksh(editable ? work(values).amount.bonus : row.bonus)}</b>}</span>
                    <span className="text-right"><span className="block text-[11px] text-white/50">Take-home pay</span><b className="text-2xl tabular-nums" style={{ color: GREEN }}>{ksh(totals.due)}</b></span>
                </div>

                {editable ? (
                    <form className="space-y-4" onSubmit={(e) => {
                        e.preventDefault();
                        if (!values.name.trim()) { toast.error("Type the person's name"); return; }
                        const leave = Number(values.leave_days || 0);
                        if (onLeave && !(leave >= 0.5 && leave <= 31)) { toast.error("Type how many days they were on leave (0.5 to 31), or choose No."); return; }
                        save.mutate("close");
                    }}>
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
                                        <NumInput aria-label="Days on leave" decimals={1} placeholder="0" value={values.leave_days} onValue={(v) => set("leave_days", v)} className={field} />
                                    </Field>
                                </div>
                            )}
                        </div>

                        <PayForm values={values} set={set} setMany={setMany} />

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
                                <div key={k} className={`flex items-baseline justify-between gap-3 border-b border-white/[.07] py-1.5 ${k === "bonus" && row.bonus > 0 ? "rounded-lg bg-[#22c55e]/10 px-2 font-bold text-[#4ade80]" : ""}`}>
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
