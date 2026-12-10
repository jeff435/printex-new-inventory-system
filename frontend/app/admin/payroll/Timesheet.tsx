"use client";
/**
 * The month's timesheet: one mark per person per day. Pick what to mark, then
 * tap the days. It can be downloaded, printed or shared at any stage (an empty
 * one prints as a blank sheet to fill by hand), and its totals can be put into
 * the payroll.
 */
import { useRef, useState } from "react";
import { Check, FileSpreadsheet, FileText, Loader2, Printer, Wand2 } from "lucide-react";
import toast from "react-hot-toast";
import { payrollApi } from "@/lib/api";
import { downloadBlob, printPdfBlob } from "@/lib/file-export";
import SharePdfButton from "@/components/admin/SharePdfButton";
import { Sheet, card, errorText, mint, monthName, pill, plural, type DayCell, type Row, type Saved } from "./pay";

type Pen = "P" | "L" | "A" | "h" | "x";
type Marks = Record<string, DayCell | null>;
type Change = { entry_id: string; day: number; mark: string | null; hours: number | null };

const TONE: Record<string, string> = { P: "bg-[#1baf7a]/25 text-[#6ff0c2]", L: "bg-[#ffb648]/25 text-[#ffcf80]", A: "bg-[#ff6b5e]/25 text-[#ff9d94]" };
const SYMBOL: Record<string, string> = { P: "✓", L: "L", A: "A" };

function monthDays(period: string) {
    const [y, m] = period.split("-").map(Number);
    return Array.from({ length: new Date(y, m, 0).getDate() }, (_, i) => {
        const date = new Date(y, m - 1, i + 1);
        return { n: i + 1, weekday: date.getDay(), name: date.toLocaleDateString("en-GB", { weekday: "short" }) };
    });
}
type Day = ReturnType<typeof monthDays>[number];

function totalsOf(sheet: Record<string, DayCell>, days: Day[]) {
    const t = { days: 0, sundays: 0, hours: 0, leave: 0, absent: 0 };
    for (const d of days) {
        const c = sheet[d.n];
        if (c?.m === "P") t[d.weekday === 0 ? "sundays" : "days"] += 1;
        else if (c?.m === "L") t.leave += 1;
        else if (c?.m === "A") t.absent += 1;
        t.hours += c?.h ?? 0;
    }
    return t;
}

/** What one tap with the chosen pen does to a day. Tapping the same mark again clears it. */
function tapped(cell: DayCell | undefined, pen: Pen, hours: number): DayCell | null {
    if (pen === "x") return null;
    if (pen === "h") {
        if (cell?.h === hours) return cell.m ? { m: cell.m } : null;
        return { m: "P", h: hours }; // extra hours mean they were there
    }
    if (cell?.m === pen) return null;
    return pen === "P" && cell?.h ? { m: pen, h: cell.h } : { m: pen };
}

function CellFace({ cell }: { cell?: DayCell }) {
    return (
        <>
            <span className="text-xs font-bold leading-none">{cell?.m ? SYMBOL[cell.m] : ""}</span>
            {cell?.h ? <span className="text-[8px] leading-none">+{cell.h}</span> : null}
        </>
    );
}

export default function Timesheet({ saved, rows, canEdit, refresh }: {
    saved: Saved; rows: Row[]; canEdit: boolean; refresh: () => Promise<unknown>;
}) {
    const month = saved.period;
    const days = monthDays(month);
    const editable = canEdit && saved.status !== "final";
    const [pen, setPen] = useState<Pen>("P");
    const [hours, setHours] = useState("2");
    const [local, setLocal] = useState<Record<string, Marks>>({});
    const [personId, setPersonId] = useState<string | null>(null);
    const [busy, setBusy] = useState("");
    const [saving, setSaving] = useState(false);
    const queue = useRef<Promise<unknown>>(Promise.resolve());
    const waiting = useRef(0);

    // What is on screen: the saved sheet with any taps still on their way to the server.
    const sheetOf = (r: Row) => {
        const sheet: Record<string, DayCell> = { ...r.timesheet };
        for (const [day, cell] of Object.entries(local[r.entry_id] ?? {})) {
            if (cell) sheet[day] = cell; else delete sheet[day];
        }
        return sheet;
    };

    function save(changes: Change[]) {
        if (!changes.length) return;
        setLocal((prev) => {
            const next = { ...prev };
            for (const c of changes) next[c.entry_id] = { ...next[c.entry_id], [c.day]: c.mark ? { m: c.mark, ...(c.hours ? { h: c.hours } : {}) } : null };
            return next;
        });
        waiting.current += 1;
        setSaving(true);
        // One at a time, in the order tapped.
        queue.current = queue.current
            .then(() => payrollApi.setTimesheet(month, changes))
            .catch((e) => { toast.error(errorText(e)); })
            .finally(async () => {
                if (--waiting.current > 0) return;
                await refresh();
                if (waiting.current === 0) { setLocal({}); setSaving(false); }
            });
    }

    function tap(r: Row, day: number) {
        const value = Number(hours);
        if (pen === "h" && !(value > 0 && value <= 24)) { toast.error("Type the number of extra hours first (up to 24)."); return; }
        const next = tapped(sheetOf(r)[day], pen, value);
        save([{ entry_id: r.entry_id, day, mark: next?.m ?? null, hours: next?.h ?? null }]);
    }

    /** Marks present every blank Monday to Saturday; days already marked are left alone. */
    function fillWeek(people: Row[]) {
        const changes = people.flatMap((r) => {
            const sheet = sheetOf(r);
            return days.filter((d) => d.weekday !== 0 && !sheet[d.n]).map((d) => ({ entry_id: r.entry_id, day: d.n, mark: "P", hours: null }));
        });
        if (!changes.length) { toast("Every working day is already marked."); return; }
        save(changes);
    }

    async function apply() {
        if (!window.confirm(`Put the timesheet into the ${monthName(month)} payroll? Days, Sundays, extra hours and leave are replaced for everyone with marks.`)) return;
        setBusy("apply");
        try {
            await queue.current;
            const { data } = await payrollApi.applyTimesheet(month);
            toast.success(`Payroll updated for ${plural(data.updated, "person", "people")}`);
            if (data.no_rate.length) toast(`No day rate yet, so wages weren't worked out for: ${data.no_rate.join(", ")}`, { duration: 9000 });
            await refresh();
        } catch (e) { toast.error(errorText(e)); }
        finally { setBusy(""); }
    }

    const pdf = async () => { await queue.current; return payrollApi.timesheetPdf(month); };
    async function file(kind: "pdf" | "excel" | "print") {
        setBusy(kind);
        try {
            await queue.current;
            if (kind === "excel") downloadBlob(await payrollApi.timesheetExcel(month), `printex-timesheet-${month}.xlsx`);
            else if (kind === "pdf") downloadBlob(await pdf(), `printex-timesheet-${month}.pdf`);
            else printPdfBlob(await pdf());
        } catch { toast.error("Couldn't prepare that file. Please try again."); }
        finally { setBusy(""); }
    }
    const spin = (kind: string, icon: React.ReactNode) => (busy === kind ? <Loader2 size={13} className="animate-spin" /> : icon);
    const person = rows.find((r) => r.entry_id === personId);
    const lead = (days[0].weekday + 6) % 7; // blank squares before the 1st, week starting Monday

    const pens = (
        <div className="flex flex-wrap items-center gap-2" data-testid="timesheet-pens">
            <span className="text-xs text-white/55">Mark:</span>
            {([["P", "✓ Present"], ["L", "Leave"], ["A", "Absent"], ["h", "Extra hours"], ["x", "Clear"]] as const).map(([key, label]) => (
                <button key={key} type="button" onClick={() => setPen(key)} aria-pressed={pen === key}
                    className={`rounded-full px-3 py-1.5 text-xs font-semibold ${pen === key ? "bg-white text-black" : "bg-white/[.07] text-white/80"}`}>{label}</button>
            ))}
            {pen === "h" && (
                <label className="flex items-center gap-1.5 text-xs text-white/70">
                    <input type="number" inputMode="decimal" min="0.5" max="24" step="0.5" value={hours} onChange={(e) => setHours(e.target.value)}
                        aria-label="Extra hours to add" className="w-20 rounded-full border border-white/10 px-3 py-1 text-sm" />
                    hours
                </label>
            )}
        </div>
    );

    return (
        <div className="space-y-3" data-testid="timesheet">
            <section className={`${card} space-y-3`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                        <h3 className="text-sm font-semibold">Timesheet · {monthName(month)}</h3>
                        <p className="text-xs text-white/45" aria-live="polite">
                            {saving ? "Saving…" : editable ? "Choose a mark, then tap the days. It saves by itself." : saved.status === "final" ? "Locked with the finalised payroll." : "View only."}
                        </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2" data-testid="timesheet-actions">
                        <button type="button" onClick={() => file("pdf")} disabled={!!busy} className={pill}>{spin("pdf", <FileText size={13} />)} PDF</button>
                        <button type="button" onClick={() => file("excel")} disabled={!!busy} className={pill}>{spin("excel", <FileSpreadsheet size={13} />)} Excel</button>
                        <button type="button" onClick={() => file("print")} disabled={!!busy} className={pill}>{spin("print", <Printer size={13} />)} Print</button>
                        <SharePdfButton getPdf={pdf} filename={`printex-timesheet-${month}.pdf`}
                            title={`Printex timesheet - ${monthName(month)}`} className={`${pill} !border-[#4ee6b0]/40 !text-[#4ee6b0]`} />
                    </div>
                </div>
                {editable && (
                    <>
                        {pens}
                        <div className="flex flex-wrap gap-2">
                            <button type="button" onClick={() => fillWeek(rows)} className={pill}><Check size={13} /> Everyone present Mon–Sat</button>
                            <button type="button" onClick={apply} disabled={!!busy} className={mint}>{spin("apply", <Wand2 size={14} />)} Put totals into payroll</button>
                        </div>
                    </>
                )}
            </section>

            {/* Wide screens: the whole month at once. */}
            <section className={`${card} hidden !p-0 md:block`}>
                <div className="overflow-x-auto rounded-3xl p-3">
                    <table data-nostack className="border-separate border-spacing-0.5 text-center">
                        <thead>
                            <tr className="text-[10px] text-white/50">
                                <th className="sticky left-0 z-10 min-w-[9rem] bg-[#141415] text-left font-semibold">Name</th>
                                {days.map((d) => <th key={d.n} className={`w-6 font-semibold ${d.weekday === 0 ? "text-[#ffcf80]" : ""}`}>{d.name[0]}<br />{d.n}</th>)}
                                {["Days", "Sun", "E.T", "Leave", "Abs"].map((h) => <th key={h} className="px-1.5 font-semibold text-white/70">{h}</th>)}
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map((r) => {
                                const sheet = sheetOf(r), t = totalsOf(sheet, days);
                                return (
                                    <tr key={r.entry_id} data-person={r.name}>
                                        <th className="sticky left-0 z-10 bg-[#141415] text-left text-xs font-semibold">
                                            <button type="button" onClick={() => setPersonId(r.entry_id)} className="block max-w-[9rem] truncate py-1 hover:underline">{r.name}</button>
                                        </th>
                                        {days.map((d) => {
                                            const cell = sheet[d.n];
                                            const cls = `flex h-8 w-6 flex-col items-center justify-center rounded ${cell?.m ? TONE[cell.m] : d.weekday === 0 ? "bg-white/[.1]" : "bg-white/[.04]"}`;
                                            return (
                                                <td key={d.n} className="p-0">
                                                    {editable
                                                        ? <button type="button" data-day={d.n} onClick={() => tap(r, d.n)} aria-label={`${r.name}, ${d.name} ${d.n}`} className={`${cls} hover:ring-1 hover:ring-white/50`}><CellFace cell={cell} /></button>
                                                        : <span data-day={d.n} className={cls}><CellFace cell={cell} /></span>}
                                                </td>
                                            );
                                        })}
                                        {[t.days, t.sundays, t.hours, t.leave, t.absent].map((v, i) => <td key={i} data-total={i} className="px-1.5 text-xs font-semibold tabular-nums">{v || "-"}</td>)}
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            </section>

            {/* Phones: one person's calendar at a time. */}
            <section className={`${card} md:hidden`}>
                <p className="text-xs text-white/50">Tap a person to see their calendar.</p>
                <ul className="mt-1 divide-y divide-white/[.07]">
                    {rows.map((r) => {
                        const t = totalsOf(sheetOf(r), days);
                        return (
                            <li key={r.entry_id} data-person={r.name}>
                                <button type="button" onClick={() => setPersonId(r.entry_id)} className="flex w-full items-center justify-between gap-2 py-3 text-left">
                                    <span className="min-w-0">
                                        <span className="block truncate text-sm font-semibold">{r.name}</span>
                                        <span className="block text-xs text-white/45">
                                            {plural(t.days, "day")} · {plural(t.sundays, "Sunday")} · {t.hours} extra hrs{t.leave ? ` · ${t.leave} leave` : ""}{t.absent ? ` · ${t.absent} absent` : ""}
                                        </span>
                                    </span>
                                    <span className="shrink-0 rounded-full bg-white/[.07] px-3 py-1.5 text-xs font-semibold">{editable ? "Mark" : "View"}</span>
                                </button>
                            </li>
                        );
                    })}
                </ul>
            </section>

            {person && (
                <Sheet title={`${person.name} · ${monthName(month)}`} onClose={() => setPersonId(null)}>
                    <div className="space-y-3" data-testid="timesheet-person">
                        {editable && pens}
                        <div className="grid grid-cols-7 gap-1 text-center">
                            {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => <span key={d} className="text-[10px] font-semibold text-white/50">{d}</span>)}
                            {Array.from({ length: lead }, (_, i) => <span key={`blank-${i}`} />)}
                            {days.map((d) => {
                                const cell = sheetOf(person)[d.n];
                                return (
                                    <button key={d.n} type="button" data-day={d.n} disabled={!editable} onClick={() => tap(person, d.n)} aria-label={`${d.name} ${d.n}`}
                                        className={`flex h-11 flex-col items-center justify-center gap-0.5 rounded-lg ${cell?.m ? TONE[cell.m] : d.weekday === 0 ? "bg-white/[.1]" : "bg-white/[.05]"}`}>
                                        <span className="text-[9px] leading-none text-white/60">{d.n}</span>
                                        <CellFace cell={cell} />
                                    </button>
                                );
                            })}
                        </div>
                        {editable && <button type="button" onClick={() => fillWeek([person])} className={`${pill} mx-auto`}><Check size={13} /> Present Mon–Sat</button>}
                    </div>
                </Sheet>
            )}
        </div>
    );
}
