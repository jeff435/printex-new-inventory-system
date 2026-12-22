"use client";
/**
 * What the payroll screens share: types, the pay sums and small pieces of UI.
 *
 * Pay follows the business's own pay slip: days x day rate, holiday days x day rate x 2,
 * O.T (Sundays x day rate x 2, plus overtime hours x day rate / 8 x 1.5), extra-time lines
 * (company, hours x rate), fare days x fare rate, rural fare days x rural rate; less advance,
 * loan, savings and the statutory deductions on the taxable pay; then plus the bonus and spare
 * parts, which are added after the deductions and never taxed. The same sums are in
 * backend/app/payroll/models.py, which has the final word on what is saved.
 */
import { useEffect } from "react";
import { X } from "lucide-react";

export type Money = "et" | "ot" | "wages" | "holiday" | "fare" | "rural" | "bonus" | "spare" | "housing_levy" | "nssf" | "shif" | "advance" | "loan" | "savings" | "paye";
export type Quantity = "days_worked" | "holiday_days" | "sundays" | "ot_hours" | "et_hours" | "fare_days" | "rural_days";
export type Rate = "daily_rate" | "hour_rate" | "ot_rate" | "fare_rate" | "rural_rate" | "statutory_basic";
export type Totals = Record<Money | "total" | "after" | "deductions" | "amount_due" | "leave_days", number>;
/** Extra time done for one company. Rate is cents an hour. */
export type EtLine = { company: string; hours: number; rate: number };
/** One day on the timesheet: m is P, L or A; times are "HH:MM"; w is the work done; h is extra hours typed without times. */
export type DayCell = { m?: string; in?: string; out?: string; w?: string; h?: number };
export type Row = Totals & Record<Rate, number> & Record<Quantity, number | null> & {
    entry_id: string; employee_id: string; period: string; name: string; phone: string | null;
    paid_on: string | null; note: string | null;
    timesheet: Record<string, DayCell>;
    et_lines: EtLine[];
};
export type Saved = {
    period: string; status: "draft" | "final"; finalised_by: string | null; finalised_at: string | null;
    people: number; gross: number; net: number; deducted: number; on_leave: number; leave_days: number; unpaid: number;
    advance: number; savings: number; statutory: number; created_at: string;
    day_hours: number; break_hours: number;
};
export type Payroll = { payrolls: Saved[]; current: Saved | null; rows: Row[]; totals: Totals };

export const EARNINGS: [Money, string][] = [["et", "E.T"], ["ot", "O.T"], ["wages", "Wages"], ["holiday", "Holiday"], ["fare", "Fare"], ["rural", "Rural fare"]];
/** Added after the deductions: never taxed, not carried to the next month. */
export const AFTER: [Money, string][] = [["bonus", "Bonus"], ["spare", "Spare parts"]];
export const DEDUCTIONS: [Money, string][] = [
    ["housing_levy", "Housing levy"], ["nssf", "NSSF"], ["shif", "SHIF"],
    ["advance", "Advance"], ["loan", "Loan"], ["savings", "Savings"], ["paye", "PAYE"],
];
export const MONEY = [...EARNINGS, ...AFTER, ...DEDUCTIONS];
// et_hours is not a form field any more: extra time is typed as lines (see EtLine).
const QUANTITIES: Quantity[] = ["days_worked", "holiday_days", "sundays", "ot_hours", "fare_days", "rural_days"];
const RATES: Rate[] = ["daily_rate", "hour_rate", "ot_rate", "fare_rate", "rural_rate", "statutory_basic"];

// Amounts arrive in cents.
export const exact = (cents: number) => (cents / 100).toLocaleString("en-KE", { maximumFractionDigits: 2 });
export const ksh = (cents: number) => `KSh ${Math.round(cents / 100).toLocaleString("en-KE")}`;
export const cell = (cents: number) => (cents ? exact(cents) : "-");
export const toCents = (text?: string) => Math.round(Number(text || 0) * 100);
const fromCents = (c: number) => (c ? String(c / 100) : "");
export const monthDate = (p: string) => new Date(Number(p.slice(0, 4)), Number(p.slice(5, 7)) - 1, 1);
export const monthName = (p: string) => monthDate(p).toLocaleDateString("en-GB", { month: "long", year: "numeric" });
export const monthKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const errorText = (e: any) => {
    const d = e?.response?.data?.detail ?? e?.response?.data?.message;
    return typeof d === "string" ? d : "Couldn't save. Please try again.";
};

// Statutory deductions on a monthly basic figure, in cents (rates in parts per thousand).
const PAYE_BANDS: [number, number][] = [[2_400_000, 100], [3_233_300, 250], [50_000_000, 300], [80_000_000, 325], [Infinity, 350]];
function statutory(basic: number) {
    const housing_levy = Math.round((basic * 15) / 1000);
    const nssf = Math.round((Math.min(basic, 10_800_000) * 60) / 1000);
    const shif = Math.max(Math.round((basic * 275) / 10000), 30_000);
    const taxable = basic - housing_levy - nssf - shif;
    let tax = 0, floor = 0;
    for (const [top, rate] of PAYE_BANDS) {
        tax += Math.max(0, Math.min(taxable, top) - floor) * rate;
        floor = top;
    }
    return { housing_levy, nssf, shif, paye: Math.max(0, Math.round((tax - 240_000 * 1000) / 1000)) };
}

export type Values = Record<string, string>;
/** E.T lines live in the form values as JSON text: [{company, hours, rate}] with hours and rate as typed. */
export type EtDraft = { company: string; hours: string; rate: string };
/** Extra overtime boxes ("Add another overtime"): hours typed as text. They add up with the first box into ot_hours. */
export function otBoxes(v: Values): string[] {
    try { const list = JSON.parse(v.ot_boxes || "[]"); return Array.isArray(list) ? list.map(String) : []; } catch { return []; }
}
/** All the overtime hours typed, added together; null when none is filled in. */
export function otHoursOf(v: Values): number | null {
    const typed = [v.ot_hours ?? "", ...otBoxes(v)].filter((x) => x !== "");
    return typed.length ? Math.round(typed.reduce((s, x) => s + Number(x), 0) * 100) / 100 : null;
}
export function etLines(v: Values): EtDraft[] {
    try { const list = JSON.parse(v.et_lines || "[]"); return Array.isArray(list) ? list : []; } catch { return []; }
}
const quantity = (text?: string) => (text === undefined || text === "" ? null : Number(text));

/**
 * An amount the person typed over by hand is flagged manual_<amount> = "1". It is then
 * no longer worked out from days / hours / rates, and saving sends those quantities as
 * empty so the server keeps the typed amount.
 */
export const STATUTORY_KEYS: Money[] = ["housing_levy", "nssf", "shif", "paye"];
export const isManual = (v: Values, k: string) => v[`manual_${k}`] === "1";
export const plain = (cents: number) => (cents ? String(Math.round(cents) / 100) : "");

/** What the form adds up to. "auto" marks the amounts worked out from other fields. */
export function work(v: Values) {
    const amount = Object.fromEntries(MONEY.map(([k]) => [k, toCents(v[k])])) as Record<Money, number>;
    const auto = new Set<Money>();
    const put = (k: Money, cents: number) => { amount[k] = Math.round(cents); auto.add(k); };
    const rate = toCents(v.daily_rate);
    const days = quantity(v.days_worked), sundays = quantity(v.sundays), overtime = otHoursOf(v);
    const fares = quantity(v.fare_days), holidays = quantity(v.holiday_days), rural = quantity(v.rural_days);
    if (rate && days !== null && !isManual(v, "wages")) put("wages", days * rate);
    // A holiday worked is paid double the day rate.
    if (rate && holidays !== null && !isManual(v, "holiday")) put("holiday", holidays * rate * 2);
    // O.T is the Sunday pay (double the day rate) plus the overtime hours, each paid at day rate / 8 x 1.5;
    // with neither filled in it is typed.
    const ot: number[] = [];
    if (rate && sundays !== null) ot.push(Math.round(sundays * rate * 2));
    if (rate && overtime !== null) ot.push(Math.round((overtime * rate * 1.5) / 8));
    if (ot.length && !isManual(v, "ot")) put("ot", ot.reduce((n, c) => n + c, 0));
    // E.T is one line per company, added together.
    const lines = etLines(v).filter((l) => l.hours !== "");
    if (lines.length && !isManual(v, "et")) put("et", lines.reduce((n, l) => n + Math.round(Number(l.hours) * toCents(l.rate)), 0));
    if (fares !== null && !isManual(v, "fare")) put("fare", fares * toCents(v.fare_rate));
    if (rural !== null && !isManual(v, "rural")) put("rural", rural * toCents(v.rural_rate));
    const basic = toCents(v.statutory_basic);
    if (basic && !STATUTORY_KEYS.some((k) => isManual(v, k))) Object.entries(statutory(basic)).forEach(([k, c]) => put(k as Money, c));
    const total = EARNINGS.reduce((s, [k]) => s + amount[k], 0);
    const less = DEDUCTIONS.reduce((s, [k]) => s + amount[k], 0);
    const after = AFTER.reduce((s, [k]) => s + amount[k], 0);
    return { amount, auto, total, less, after, due: total + after ? Math.round((total - less + after) / 100) * 100 : 0 };
}

/** The same sums written out, as on the pay slip. */
export function workings(r: Row): Partial<Record<Money, string>> {
    const out: Partial<Record<Money, string>> = {};
    if (r.daily_rate && r.days_worked !== null) out.wages = `${r.days_worked} days × ${exact(r.daily_rate)}`;
    if (r.daily_rate && r.holiday_days !== null) out.holiday = `${r.holiday_days} days × ${exact(r.daily_rate)} × 2`;
    const ot: string[] = [];
    if (r.daily_rate && r.sundays !== null) ot.push(`${r.sundays} Sun × ${exact(r.daily_rate)} × 2`);
    if (r.daily_rate && r.ot_hours !== null) ot.push(`${r.ot_hours} hrs × ${exact(r.daily_rate)} ÷ 8 × 1.5`);
    if (ot.length) out.ot = ot.join(" + ");
    const et = (r.et_lines ?? []).map((l) => `${l.company ? `${l.company} ` : ""}${l.hours} hrs × ${exact(l.rate)}`);
    if (r.et_hours !== null) et.push(`${r.et_hours} hrs × ${exact(r.hour_rate)}`);
    if (et.length) out.et = et.join(" + ");
    if (r.fare_days !== null) out.fare = `${r.fare_days} days × ${exact(r.fare_rate)}`;
    if (r.rural_days !== null) out.rural = `${r.rural_days} days × ${exact(r.rural_rate)}`;
    if (r.statutory_basic) {
        const basic = exact(r.statutory_basic);
        Object.assign(out, { housing_levy: `1.5% of ${basic}`, nssf: `6% of ${basic}`, shif: `2.75% of ${basic}`, paye: `on ${basic}, less 2,400 relief` });
    }
    return out;
}

export const formValues = (row: Row): Values => ({
    ...Object.fromEntries(MONEY.map(([k]) => [k, fromCents(row[k])])),
    // A quantity of 0 is shown empty: nothing was entered, so there is no 0 to clear.
    ...Object.fromEntries(QUANTITIES.map((k) => [k, row[k] == null || row[k] === 0 ? "" : String(row[k])])),
    ...Object.fromEntries(RATES.map((k) => [k, fromCents(row[k])])),
    leave_days: row.leave_days ? String(row.leave_days) : "",
    // Extra time as lines. An older single hours figure becomes the first line, so nothing is lost.
    ot_boxes: "[]",
    et_lines: JSON.stringify(
        (row.et_lines ?? []).map((l): EtDraft => ({ company: l.company, hours: String(l.hours), rate: fromCents(l.rate) }))
            .concat(row.et_hours ? [{ company: "", hours: String(row.et_hours), rate: fromCents(row.hour_rate) }] : [])),
});

export function formPayload(v: Values) {
    const qty: Record<string, number | null> = Object.fromEntries(QUANTITIES.map((k) => [k, quantity(v[k])]));
    qty.ot_hours = otHoursOf(v);
    const rates: Record<string, number> = Object.fromEntries(RATES.map((k) => [k, toCents(v[k])]));
    // Typed-over amounts: drop the quantities behind them so the server keeps what was typed.
    if (isManual(v, "wages")) qty.days_worked = null;
    if (isManual(v, "ot")) { qty.sundays = null; qty.ot_hours = null; }
    if (isManual(v, "holiday")) qty.holiday_days = null;
    if (isManual(v, "fare")) qty.fare_days = null;
    if (isManual(v, "rural")) qty.rural_days = null;
    if (STATUTORY_KEYS.some((k) => isManual(v, k))) rates.statutory_basic = 0;
    // Extra time goes as lines; the older single hours figure is folded into them.
    const lines = isManual(v, "et") ? [] : etLines(v).filter((l) => l.hours !== "")
        .map((l) => ({ company: l.company.trim(), hours: Number(l.hours), rate: toCents(l.rate) }));
    return { ...work(v).amount, ...qty, ...rates, et_hours: null, et_lines: lines, leave_days: Number(v.leave_days || 0) };
}

/**
 * A number box that never changes by itself. A real number input adds or takes one off
 * when the mouse wheel or the arrow keys touch it, which silently altered pay figures.
 * This is a text box that only accepts digits and one decimal point, and selects its
 * contents when tapped so typing replaces a 0.
 */
export function NumInput({ value, onValue, decimals = 2, ...rest }: {
    value: string; onValue: (v: string) => void; decimals?: number;
} & Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "type" | "inputMode">) {
    const shape = new RegExp(`^\\d*\\.?\\d{0,${decimals}}$`);
    return (
        <input {...rest} type="text" inputMode="decimal" autoComplete="off" value={value}
            onFocus={(e) => { e.currentTarget.select(); rest.onFocus?.(e); }}
            onChange={(e) => { const next = e.target.value.replace(/,/g, "").trim(); if (shape.test(next)) onValue(next); }} />
    );
}

export const card = "min-w-0 rounded-3xl border border-white/[.06] bg-[#141415] p-4 sm:p-5";
export const pill = "flex items-center gap-1.5 rounded-full border border-white/10 bg-[#1b1c1e] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#26272a] disabled:opacity-50";
export const mint = "flex items-center justify-center gap-1.5 rounded-full bg-[#4ee6b0] px-4 py-2.5 text-sm font-bold text-[#06231a] hover:bg-[#6ff0c2] disabled:opacity-50";
export const field = "w-full rounded-xl border border-white/10 px-3 py-2 text-sm outline-none focus:border-[#4ee6b0]";
export const GREEN = "#1baf7a";

export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
    useEffect(() => {
        const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
        window.addEventListener("keydown", esc);
        return () => window.removeEventListener("keydown", esc);
    }, [onClose]);
    return (
        <div className="fixed inset-0 z-[60] flex items-end justify-center bg-black/70 sm:items-center sm:p-4" onClick={onClose}>
            <div role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}
                className="payroll-dark max-h-[92dvh] w-full max-w-lg overflow-y-auto rounded-t-3xl border border-white/10 bg-[#141415] p-4 text-white sm:rounded-3xl sm:p-5">
                <div className="mb-3 flex items-center justify-between gap-3">
                    <h3 className="min-w-0 truncate text-lg font-semibold">{title}</h3>
                    <button type="button" onClick={onClose} aria-label="Close" className="rounded-full bg-white/10 p-1.5"><X size={16} /></button>
                </div>
                {children}
            </div>
        </div>
    );
}

export function Field({ label, children }: { label: string; children: React.ReactNode }) {
    return <label className="block"><span className="mb-1 block text-[11px] text-white/55">{label}</span>{children}</label>;
}

export function StatusChip({ status }: { status: Saved["status"] }) {
    return status === "final"
        ? <span className="whitespace-nowrap rounded-full bg-[#dff8ec] px-2.5 py-0.5 text-[11px] font-bold text-[#06603f]">Final · locked</span>
        : <span className="whitespace-nowrap rounded-full bg-[#ffeccc] px-2.5 py-0.5 text-[11px] font-bold text-[#8a4b00]">Draft · can be changed</span>;
}
