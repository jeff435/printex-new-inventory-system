"use client";
/** One person's pay for one month, laid out like the business's pay slip. */
import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { FileText, Gift, Loader2, Plus, Printer, Trash2, UserX, Wrench } from "lucide-react";
import toast from "react-hot-toast";
import { payrollApi } from "@/lib/api";
import { downloadBlob, printPdfBlob } from "@/lib/file-export";
import SharePdfButton from "@/components/admin/SharePdfButton";
import {
    Field, GREEN, MONEY, NumInput, STATUTORY_KEYS, Sheet, cell, errorText, etLines, exact, field, formPayload, formValues, isManual, ksh, mint, otBoxes, otHoursOf,
    monthName, pill, plain, plural, toCents, work, workings, type EtDraft, type Money, type Row, type Values,
} from "./pay";

const STATUTORY: [Money, string][] = [["housing_levy", "Housing levy 1.5%"], ["nssf", "NSSF 6%"], ["shif", "SHIF 2.75%"], ["paye", "PAYE"]];

/** Which amount each days / hours / rate box belongs to. Typing in one takes that amount back to "worked out". */
const BELONGS: Record<string, Money> = {
    days_worked: "wages", daily_rate: "wages", holiday_days: "holiday", sundays: "ot", ot_hours: "ot",
    fare_days: "fare", fare_rate: "fare", rural_days: "rural", rural_rate: "rural",
};
const QTY_KEYS = ["days_worked", "holiday_days", "sundays", "ot_hours", "fare_days", "rural_days"];

/**
 * What they earned: two ways to fill it in (type the amounts, or work them out from days,
 * hours and rates), then three separate sections: 1. what is added after the deductions
 * (bonus, spare parts), 2. what comes off (advance, loan, savings), 3. the government
 * deductions and the taxable pay they are worked out on.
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
    const lines = etLines(values);
    const hasWorking = (k: Money) => k === "et"
        ? lines.some((l) => l.hours !== "")
        : QTY_KEYS.some((q) => BELONGS[q] === k && (values[q] ?? "") !== "") || (k === "ot" && otBoxes(values).some((x) => x !== ""));
    const EARNED: Money[] = ["wages", "holiday", "ot", "et", "fare", "rural"];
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
    const extraOt = otBoxes(values);
    const saveOt = (next: string[]) => setMany({ ot_boxes: JSON.stringify(next), manual_ot: "" });
    const hoursPay = Math.round(((otHoursOf(values) ?? 0) * rate("daily_rate") * 1.5) / 8);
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
    const needsRate = <span className="block truncate px-1 text-center text-sm tabular-nums text-white/60">needs day rate</span>;

    // Extra time: one line for each company, added together into E.T.
    const blank: EtDraft = { company: "", hours: "", rate: values.hour_rate ?? "" };
    const rows = lines.length ? lines : [blank];
    const saveLines = (next: EtDraft[]) => setMany({ et_lines: JSON.stringify(next), manual_et: "" });
    const change = (i: number, patch: Partial<EtDraft>) => saveLines(rows.map((l, n) => (n === i ? { ...l, ...patch } : l)));
    const etBlock = (
        <div className="space-y-2 rounded-2xl bg-white/[.05] p-3" data-testid="et-lines">
            <p className="text-xs font-semibold">Extra time (E.T){again("et")}</p>
            <p className="text-[11px] leading-relaxed text-white/60">One line for each company the extra time was done for. They add up into one E.T amount.</p>
            {rows.map((l, i) => (
                <div key={i} className="space-y-1.5 rounded-xl border border-white/10 p-2">
                    <div className="flex items-center gap-1.5">
                        <input aria-label={`Extra time ${i + 1}: company`} placeholder="Company (for example Smart)" maxLength={60} value={l.company}
                            onChange={(e) => change(i, { company: e.target.value })} className={`${field} min-w-0 flex-1 !px-2`} />
                        {rows.length > 1 && (
                            <button type="button" aria-label={`Remove extra time line ${i + 1}`} onClick={() => saveLines(rows.filter((_, n) => n !== i))}
                                className="rounded-full bg-white/10 p-2 text-white/70 hover:bg-white/20"><Trash2 size={13} /></button>
                        )}
                    </div>
                    <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto_minmax(0,1.25fr)] items-center gap-1.5">
                        <NumInput aria-label={`Extra time ${i + 1}: hours`} placeholder="Hours" value={l.hours} onValue={(v) => change(i, { hours: v })} className={`${field} min-w-0 !px-2`} />
                        <span className="text-xs text-white/40">×</span>
                        <NumInput aria-label={`Extra time ${i + 1}: rate per hour`} placeholder="Rate" value={l.rate} onValue={(v) => change(i, { rate: v })} className={`${field} min-w-0 !px-2`} />
                        <span className="text-xs text-white/40">=</span>
                        <output aria-label={`Extra time ${i + 1}: amount`} className="block min-w-0 rounded-xl bg-white/[.06] px-2 py-2 text-right text-sm font-semibold tabular-nums">
                            {exact(l.hours === "" ? 0 : Math.round(Number(l.hours) * toCents(l.rate)))}
                        </output>
                    </div>
                </div>
            ))}
            <button type="button" disabled={rows.length >= 20} onClick={() => saveLines([...rows, { ...blank }])}
                className="flex items-center gap-1.5 text-xs font-semibold text-[#4ee6b0]"><Plus size={13} /> Add another company</button>
            <div className="flex items-center justify-between gap-3">
                <span className="text-[11px] text-white/55">E.T total</span>
                <div className="w-1/2">{amount("et", "E.T total: amount")}</div>
            </div>
        </div>
    );

    // Added after the deductions: the bonus stands out in green, spare parts in amber, so nobody misses them.
    const bonusBox = (
        <div className="rounded-2xl border-2 border-[#22c55e] bg-[#22c55e]/10 p-3" data-testid="bonus-box">
            <label className="block">
                <span className="mb-1 flex items-center gap-1.5 text-sm font-extrabold uppercase tracking-wide text-[#4ade80]"><Gift size={16} aria-hidden /> Bonus</span>
                <NumInput aria-label="Bonus: amount" placeholder="0" value={values.bonus ?? ""} onValue={(v) => set("bonus", v)}
                    className={`${field} min-w-0 !border-[#22c55e]/60 !px-2 text-right font-semibold tabular-nums`} />
            </label>
            <p className="mt-1 text-[11px] leading-relaxed text-[#86efac]">For this month only. Added after the deductions, so no tax is taken off it.</p>
        </div>
    );
    const spareBox = (
        <div className="rounded-2xl border-2 border-[#f59e0b] bg-[#f59e0b]/10 p-3" data-testid="spare-box">
            <label className="block">
                <span className="mb-1 flex items-center gap-1.5 text-sm font-extrabold uppercase tracking-wide text-[#fbbf24]"><Wrench size={16} aria-hidden /> Spare parts</span>
                <NumInput aria-label="Spare parts: amount" placeholder="0" value={values.spare ?? ""} onValue={(v) => set("spare", v)}
                    className={`${field} min-w-0 !border-[#f59e0b]/60 !px-2 text-right font-semibold tabular-nums`} />
            </label>
            <p className="mt-1 text-[11px] leading-relaxed text-[#fcd34d]">Money paid back for spare parts. Added after the deductions, for this month only.</p>
        </div>
    );
    const choice = (value: "direct" | "calc", title: string, text: string) => (
        <button type="button" role="radio" aria-checked={mode === value} onClick={() => pick(value)}
            className={`min-w-0 rounded-2xl border-2 p-3 text-left transition ${mode === value ? "border-[#4ee6b0] bg-[#4ee6b0]/10" : "border-white/10 hover:bg-white/5"}`}>
            <span className={`block text-sm font-semibold ${mode === value ? "text-[#4ee6b0]" : "text-white"}`}>{mode === value ? "✓ " : ""}{title}</span>
            <span className="mt-0.5 block text-[11px] leading-relaxed text-white/60">{text}</span>
        </button>
    );
    const legend = "mb-2 text-xs font-bold text-white/80";
    const [pays, setPays] = useState(() => ["statutory_basic", ...STATUTORY.map(([k]) => k)].some((k) => toCents(values[k]) > 0));
    const choose = (yes: boolean) => {
        setPays(yes);
        if (!yes) {
            const cleared: Values = {};
            ["statutory_basic", ...STATUTORY.map(([k]) => k)].forEach((k) => { cleared[k] = ""; cleared[`manual_${k}`] = ""; });
            setMany(cleared);
        }
    };
    const noTax = Object.fromEntries(STATUTORY_KEYS.map((k) => [`manual_${k}`, ""]));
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
                        {direct("holiday", "Holiday pay", "Pay for holidays worked (double the day rate).")}
                        {direct("ot", "Overtime (O.T)", "Sunday work and other overtime are both O.T. Type the total of both here.")}
                        {direct("et", "Extra time (E.T)", "Pay for extra hours worked for other companies.")}
                        {direct("fare", "Fare", "Transport money, for example 400.")}
                        {direct("rural", "Rural fare", "Transport money for rural trips, for example 500.")}
                    </>
                ) : (
                    <>
                        {line("Days worked × day rate = wages", "wages", "days_worked", "Days", input("daily_rate", "Day rate", "Day rate"))}
                        {line("Holiday days × (day rate × 2) = holiday pay", "holiday", "holiday_days", "Holiday days",
                            rate("daily_rate") ? <span className="block truncate px-1 text-center text-sm tabular-nums text-white/60">{exact(rate("daily_rate") * 2)}</span> : needsRate)}
                        <div className="space-y-2 rounded-2xl bg-white/[.05] p-3">
                            <p className="text-xs font-semibold">Sunday and overtime are the same thing: O.T</p>
                            <p className="text-[11px] leading-relaxed text-white/60">
                                Sunday work counts as overtime and is paid <b>double the day rate</b>. Other overtime hours are paid at <b>day rate ÷ 8 × 1.5</b> for each hour.
                                Both add up into one O.T amount. Leave a box empty if it does not apply.
                            </p>
                            {line("Sundays worked × (day rate × 2) = O.T", "ot", "sundays", "Sundays",
                                rate("daily_rate") ? <span className="block truncate px-1 text-center text-sm tabular-nums text-white/60">{exact(rate("daily_rate") * 2)}</span> : needsRate)}
                            <div>
                                <p className="mb-1 text-[11px] text-white/55">Other overtime hours × (day rate ÷ 8 × 1.5) (added to the O.T above)</p>
                                <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto_minmax(0,1.25fr)] items-center gap-1.5">
                                    {input("ot_hours", "Overtime hours", "Hours")}
                                    <span className="text-xs text-white/40">×</span>
                                    {rate("daily_rate")
                                        ? <span className="block truncate px-1 text-center text-sm tabular-nums text-white/60">{exact(Math.round((rate("daily_rate") * 1.5) / 8))}</span>
                                        : needsRate}
                                    <span className="text-xs text-white/40">=</span>
                                    <output aria-label="Overtime hours: amount" className="block min-w-0 rounded-xl bg-white/[.06] px-2 py-2 text-right text-sm font-semibold tabular-nums">{exact(hoursPay)}</output>
                                </div>
                                {extraOt.map((x, i) => (
                                    <div key={i} className="mt-1.5 flex items-center gap-1.5">
                                        <NumInput aria-label={`Overtime hours, box ${i + 2}`} placeholder="Hours" value={x}
                                            onValue={(v) => saveOt(extraOt.map((y, n) => (n === i ? v : y)))} className={`${field} min-w-0 flex-1 !px-2`} />
                                        <button type="button" aria-label={`Remove overtime box ${i + 2}`} onClick={() => saveOt(extraOt.filter((_, n) => n !== i))}
                                            className="rounded-full bg-white/10 p-2 text-white/70 hover:bg-white/20"><Trash2 size={13} /></button>
                                    </div>
                                ))}
                                <button type="button" disabled={extraOt.length >= 19} onClick={() => saveOt([...extraOt, ""])}
                                    className="mt-1.5 flex items-center gap-1.5 text-xs font-semibold text-[#4ee6b0]"><Plus size={13} /> Add another overtime</button>
                                {extraOt.length > 0 && <p className="mt-1 text-[11px] text-white/55">Overtime hours in total: <b className="text-white">{otHoursOf(values) ?? 0}</b></p>}
                            </div>
                        </div>
                        {etBlock}
                        {line("Fare days × fare rate = fare", "fare", "fare_days", "Fare days", input("fare_rate", "Fare rate", "Rate"))}
                        {line("Rural fare days × rural rate = rural fare", "rural", "rural_days", "Rural days", input("rural_rate", "Rural rate", "Rate"))}
                    </>
                )}
                <p className="flex justify-between border-t border-white/10 pt-2 text-sm font-semibold"><span>Gross</span><span className="tabular-nums">{exact(w.total)}</span></p>
            </fieldset>

            <fieldset className="space-y-2 rounded-2xl border border-[#22c55e]/40 p-3">
                <legend className="px-1 text-xs font-bold text-[#4ade80]">1. Added after the deductions</legend>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">{bonusBox}{spareBox}</div>
                {w.after > 0 && <p className="flex justify-between text-sm font-bold text-[#4ade80]"><span className="flex items-center gap-1.5"><Gift size={14} aria-hidden /> Added after the deductions</span><span className="tabular-nums">{exact(w.after)}</span></p>}
            </fieldset>

            <fieldset>
                <legend className={legend}>2. What comes off</legend>
                <div className="grid grid-cols-3 gap-2">
                    <Field label="Advance">{input("advance", "Advance")}</Field>
                    <Field label="Loan">{input("loan", "Loan")}</Field>
                    <Field label="Savings">{input("savings", "Savings")}</Field>
                </div>
            </fieldset>

            <fieldset className="space-y-2">
                <legend className={legend}>3. Government deductions</legend>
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
                        <Field label="Taxable pay: the pay the deductions are worked out on (different for each person)">
                            <NumInput aria-label="Taxable pay" placeholder="0" value={values.statutory_basic ?? ""} className={`${field} min-w-0 !px-2`}
                                onValue={(v) => setMany({ statutory_basic: v, ...noTax })} />
                        </Field>
                        <div className="flex flex-wrap items-center gap-2">
                            <button type="button" disabled={!w.total} className={pill} onClick={() => setMany({ statutory_basic: plain(w.total), ...noTax })}>
                                Use the gross pay ({exact(w.total)})
                            </button>
                            <span className="text-[11px] leading-relaxed text-white/45">Change it whenever their taxable pay changes. It is remembered for next month. Bonus and spare parts are never taxed.</span>
                        </div>
                        <p className="text-[11px] leading-relaxed text-white/45">Or leave that box empty and type each amount yourself. You can also type over any amount below.</p>
                        <div className="grid grid-cols-2 gap-2">
                            {STATUTORY.map(([k, l]) => <Field key={k} label={l}>{amount(k, l)}</Field>)}
                        </div>
                    </>
                )}
            </fieldset>

            <div className="space-y-1 rounded-2xl bg-white/[.06] p-3 text-sm" data-testid="take-home">
                <p className="flex justify-between"><span className="text-white/60">Gross</span><span className="tabular-nums">{exact(w.total)}</span></p>
                <p className="flex justify-between"><span className="text-white/60">− Taken off</span><span className="tabular-nums">{exact(w.less)}</span></p>
                <p className="flex justify-between text-[#4ade80]"><span>+ Added after the deductions</span><span className="tabular-nums">{exact(w.after)}</span></p>
                <p className="flex justify-between border-t border-white/10 pt-1 font-bold"><span>Take-home pay</span><span className="tabular-nums" style={{ color: GREEN }}>{exact(w.due)}</span></p>
            </div>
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
                    <span className="text-xs text-white/60">Gross {ksh(totals.total)}<br />Taken off {ksh(totals.less)}{(editable ? work(values).after : row.after) > 0 && <b className="mt-0.5 flex items-center gap-1 text-[#4ade80]"><Gift size={12} aria-hidden /> Added after tax {ksh(editable ? work(values).after : row.after)}</b>}</span>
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
                                <div key={k} className={`flex items-baseline justify-between gap-3 border-b border-white/[.07] py-1.5 ${(k === "bonus" || k === "spare") && row[k] > 0 ? "rounded-lg bg-[#22c55e]/10 px-2 font-bold text-[#4ade80]" : ""}`}>
                                    <dt className="min-w-0 text-white/55">{l}{workings(row)[k] && <span className="block text-[11px] text-white/35">{workings(row)[k]}</span>}</dt>
                                    <dd className="shrink-0 tabular-nums">{cell(row[k])}</dd>
                                </div>
                            ))}
                        </dl>
                        {row.note && <p className="text-xs text-white/60">Note: {row.note}</p>}
                        {canEdit && row.total + row.after > 0 && (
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
                    <button type="button" className={pill} onClick={async () => {
                        try { printPdfBlob(await payrollApi.payslipBlob(row.entry_id)); } catch { toast.error("Couldn't prepare the payslip"); }
                    }}><Printer size={13} /> Print payslip</button>
                    <SharePdfButton getPdf={() => payrollApi.payslipBlob(row.entry_id)} filename={slip} label="Share payslip"
                        title={`Payslip - ${row.name} - ${monthName(row.period)}`} className={`${pill} !border-[#4ee6b0]/40 !text-[#4ee6b0]`} />
                    {dirty && <span className="w-full text-[11px] text-[#ffd479]">Save first: the payslip shows what is saved.</span>}
                </div>
            </div>
        </Sheet>
    );
}
