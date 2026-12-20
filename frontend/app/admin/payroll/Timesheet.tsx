"use client";
/**
 * The month's timesheet, in three steps: choose a person, fill in each day
 * (time in, time out, work done), then check the totals and send it. Regular
 * hours, overtime and the total are worked out from the times. A second view
 * marks attendance for everyone at once. Everything saves as it is filled in,
 * and an empty sheet prints with blanks to fill by hand.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Check, ChevronDown, FileSpreadsheet, FileText, Loader2, Printer, Trash2 } from "lucide-react";
import toast from "react-hot-toast";
import { payrollApi } from "@/lib/api";
import { downloadBlob, printPdfBlob } from "@/lib/file-export";
import SharePdfButton from "@/components/admin/SharePdfButton";
import { Sheet, card, errorText, field, mint, monthName, pill, plural, type DayCell, type Row, type Saved } from "./pay";

type Pen = "P" | "L" | "A" | "x";
type Marks = Record<string, Record<string, DayCell | null>>;
type Change = { entry_id: string; day: number; mark: string | null; hours: number | null; time_in: string | null; time_out: string | null; work: string | null };
type Rules = { normal: number; rest: number };

const LONG_DAY = 5; // a break is only taken off a day longer than this
const TONE: Record<string, string> = { P: "bg-[#1baf7a]/25 text-[#6ff0c2]", L: "bg-[#ffb648]/25 text-[#ffcf80]", A: "bg-[#ff6b5e]/25 text-[#ff9d94]" };
const SYMBOL: Record<string, string> = { P: "✓", L: "L", A: "A" };
const STATUS = [["", "Not set"], ["P", "Present"], ["L", "On leave"], ["A", "Absent"]] as const;

export function monthDays(period: string) {
    const [y, m] = period.split("-").map(Number);
    return Array.from({ length: new Date(y, m, 0).getDate() }, (_, i) => {
        const date = new Date(y, m - 1, i + 1);
        return { n: i + 1, weekday: date.getDay(), name: date.toLocaleDateString("en-GB", { weekday: "short" }) };
    });
}
type Day = ReturnType<typeof monthDays>[number];

const round = (n: number) => Math.round(n * 100) / 100;
const minutes = (clock: string) => { const [h, m] = clock.split(":").map(Number); return h * 60 + m; };

/** The same rule the server uses for the PDF and for pay. */
function hoursOf(cell: DayCell | undefined, sunday: boolean, rules: Rules) {
    if (cell?.in && cell.out) {
        const span = ((minutes(cell.out) - minutes(cell.in) + 1440) % 1440) / 60;
        const total = span > LONG_DAY ? Math.max(0, span - rules.rest) : span;
        const regular = sunday ? 0 : Math.min(total, rules.normal);
        return { regular: round(regular), overtime: round(total - regular), total: round(total) };
    }
    return cell?.h ? { regular: 0, overtime: cell.h, total: cell.h } : null;
}

export function totalsOf(sheet: Record<string, DayCell>, days: Day[], rules: Rules) {
    const t = { days: 0, sundays: 0, leave: 0, absent: 0, regular: 0, overtime: 0, total: 0 };
    for (const d of days) {
        const c = sheet[d.n];
        if (c?.m === "P") t[d.weekday === 0 ? "sundays" : "days"] += 1;
        else if (c?.m === "L") t.leave += 1;
        else if (c?.m === "A") t.absent += 1;
        const h = hoursOf(c, d.weekday === 0, rules);
        if (h) { t.regular = round(t.regular + h.regular); t.overtime = round(t.overtime + h.overtime); t.total = round(t.total + h.total); }
    }
    return t;
}

function useNarrow() {
    const [narrow, setNarrow] = useState(() => typeof window !== "undefined" && window.matchMedia("(max-width: 899px)").matches);
    useEffect(() => {
        const q = window.matchMedia("(max-width: 899px)");
        const on = () => setNarrow(q.matches);
        q.addEventListener("change", on);
        return () => q.removeEventListener("change", on);
    }, []);
    return narrow;
}

/**
 * A box that saves when you leave it, not on every keystroke. A time also saves
 * a moment after it is typed, so the hours show straight away. The work-done box
 * grows to fit what is written.
 */
function Entry({ value, onCommit, multiline, ...rest }: {
    value: string; onCommit: (v: string) => void; multiline?: boolean;
} & Omit<React.InputHTMLAttributes<HTMLInputElement> & React.TextareaHTMLAttributes<HTMLTextAreaElement>, "value">) {
    const [draft, setDraft] = useState<string | null>(null);
    const shown = draft ?? value;
    const area = useRef<HTMLTextAreaElement>(null);
    const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
    const commit = useRef(onCommit);
    const saved = useRef(value);
    commit.current = onCommit;
    useEffect(() => { saved.current = value; }, [value]);
    useEffect(() => () => clearTimeout(timer.current), []);
    useLayoutEffect(() => {
        const el = area.current;
        if (!el) return;
        el.style.height = "auto";
        el.style.height = `${el.scrollHeight + 2}px`;
    }, [shown]);

    const send = (v: string) => { if (v !== saved.current) { saved.current = v; commit.current(v); } };
    const props = {
        ...rest,
        value: shown,
        onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
            const v = e.target.value;
            setDraft(v);
            clearTimeout(timer.current);
            if (rest.type === "time" && v) timer.current = setTimeout(() => send(v), 700);
        },
        onBlur: () => { clearTimeout(timer.current); if (draft !== null) send(draft); setDraft(null); },
    };
    return multiline ? <textarea ref={area} {...props} /> : <input {...props} />;
}

function Step({ n, title, hint, children }: { n: number; title: string; hint: string; children: React.ReactNode }) {
    return (
        <section className={`${card} space-y-3`} data-testid={`timesheet-step-${n}`}>
            <header className="flex items-start gap-3">
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#4ee6b0] text-sm font-bold text-[#06231a]">{n}</span>
                <div className="min-w-0">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-[#4ee6b0]">Step {n} of 3</p>
                    <h3 className="text-sm font-semibold">{title}</h3>
                    <p className="text-xs text-white/45">{hint}</p>
                </div>
            </header>
            {children}
        </section>
    );
}

export default function Timesheet({ saved, rows, canEdit, refresh, flush }: {
    saved: Saved; rows: Row[]; canEdit: boolean; refresh: () => Promise<unknown>;
    flush: React.MutableRefObject<() => Promise<unknown>>;
}) {
    const month = saved.period;
    const days = monthDays(month);
    const rules: Rules = { normal: saved.day_hours, rest: saved.break_hours };
    const editable = canEdit && saved.status !== "final";
    const narrow = useNarrow();
    const [view, setView] = useState<"times" | "attendance">("times");
    const [chosen, setChosen] = useState<string | null>(null);
    const [pen, setPen] = useState<Pen>("P");
    const [start, setStart] = useState("08:00");
    const [end, setEnd] = useState("17:00");
    const [calendarId, setCalendarId] = useState<string | null>(null);
    const [busy, setBusy] = useState("");
    const [saving, setSaving] = useState(false);
    const [, setTick] = useState(0);
    const pending = useRef<Marks>({}); // changes not yet confirmed by the server
    const queue = useRef<Promise<unknown>>(Promise.resolve());
    const waiting = useRef(0);
    // The page's own download buttons wait for saves still on their way.
    useEffect(() => { flush.current = () => queue.current; }, [flush]);
    const person = rows.find((r) => r.entry_id === chosen) ?? rows[0];

    // What is on screen: the saved sheet with any changes still on their way.
    const sheetOf = (r: Row) => {
        const sheet: Record<string, DayCell> = { ...r.timesheet };
        for (const [day, cell] of Object.entries(pending.current[r.entry_id] ?? {})) {
            if (cell) sheet[day] = cell; else delete sheet[day];
        }
        return sheet;
    };

    function queued(send: () => Promise<unknown>) {
        waiting.current += 1;
        setSaving(true);
        // One at a time, in the order made.
        queue.current = queue.current
            .then(send)
            .catch((e) => { toast.error(errorText(e)); })
            .finally(async () => {
                if (--waiting.current > 0) return;
                await refresh();
                if (waiting.current === 0) { pending.current = {}; setTick((n) => n + 1); setSaving(false); }
            });
    }

    function save(list: { r: Row; day: number; cell: DayCell }[]) {
        if (!list.length) return;
        const next = { ...pending.current };
        const changes: Change[] = list.map(({ r, day, cell }) => {
            const here = cell.m === "P";
            const kept: DayCell = { m: cell.m, in: here ? cell.in : undefined, out: here ? cell.out : undefined, h: here ? cell.h : undefined, w: cell.w };
            next[r.entry_id] = { ...next[r.entry_id], [day]: kept.m || kept.w ? kept : null };
            return { entry_id: r.entry_id, day, mark: kept.m ?? null, hours: kept.h ?? null, time_in: kept.in ?? null, time_out: kept.out ?? null, work: kept.w ?? null };
        });
        pending.current = next;
        setTick((n) => n + 1);
        queued(() => payrollApi.setTimesheet(month, changes));
    }

    /** Wipe the timesheet (one person's, or everyone's) so it can be redone. The pay is not touched. */
    function clearSheets(who: Row | null) {
        const what = who ? `${who.name}'s timesheet` : `everyone's timesheet for ${monthName(month)}`;
        if (!window.confirm(`Delete ${what}? You can fill it in again afterwards. The payroll (days, pay and deductions) is not changed.`)) return;
        queued(async () => {
            await payrollApi.clearTimesheet(month, who?.entry_id);
            toast.success(`${who ? `${who.name}'s` : "The"} timesheet was cleared. Fill it in again whenever you are ready.`);
        });
    }

    /** One box changed on one day. A time means they were there. */
    function change(r: Row, day: number, patch: Partial<DayCell>) {
        const cell: DayCell = { ...sheetOf(r)[day], ...patch };
        if ((patch.in || patch.out) && cell.m !== "P") cell.m = "P";
        save([{ r, day, cell }]);
    }

    /** True if the day may lose its times (it asks when there are some). */
    const mayDrop = (cell: DayCell | undefined) => !(cell?.in || cell?.out || cell?.h) || window.confirm("This day has times filled in. Remove them?");

    function setStatus(r: Row, day: number, mark: string) {
        const cell = sheetOf(r)[day];
        if (mark !== "P" && !mayDrop(cell)) return;
        save([{ r, day, cell: { ...cell, m: mark || undefined } }]);
    }

    /** Puts the usual times on Monday to Saturday. Days with times, leave or absence are left alone. */
    function fillTimes(people: Row[]) {
        if (!start || !end) { toast.error("Type the usual time in and time out first."); return; }
        const list = people.flatMap((r) => {
            const sheet = sheetOf(r);
            return days.filter((d) => {
                const c = sheet[d.n];
                return d.weekday !== 0 && c?.m !== "L" && c?.m !== "A" && !c?.in && !c?.out;
            }).map((d) => ({ r, day: d.n, cell: { ...sheet[d.n], m: "P", in: start, out: end } as DayCell }));
        });
        if (!list.length) { toast("Every working day already has times or is marked away."); return; }
        save(list);
    }

    function tap(r: Row, day: number) {
        const cell = sheetOf(r)[day];
        const mark = pen === "x" || cell?.m === pen ? undefined : pen; // tapping the same mark again clears it
        if (mark !== "P" && !mayDrop(cell)) return;
        save([{ r, day, cell: { ...cell, m: mark } }]);
    }

    function markWeek(people: Row[]) {
        const list = people.flatMap((r) => {
            const sheet = sheetOf(r);
            return days.filter((d) => d.weekday !== 0 && !sheet[d.n]?.m).map((d) => ({ r, day: d.n, cell: { ...sheet[d.n], m: "P" } as DayCell }));
        });
        if (!list.length) { toast("Every working day is already marked."); return; }
        save(list);
    }

    function setRules(patch: { day_hours?: number; break_hours?: number }) {
        const next = { day_hours: saved.day_hours, break_hours: saved.break_hours, ...patch };
        if (!(next.day_hours >= 1 && next.day_hours <= 24 && next.break_hours >= 0 && next.break_hours <= 5)) { toast.error("A normal day is 1 to 24 hours, and a break 0 to 5."); return; }
        queued(() => payrollApi.setTimesheetRules(month, next));
    }

    /** PDF, Excel, print and share for one person, or for the whole month. */
    function sendButtons(who: Row | null, id: string) {
        const base = `printex-timesheet-${month}${who ? `-${who.name.replace(/[^A-Za-z0-9]+/g, "-")}` : ""}`;
        const pdf = async () => { await queue.current; return payrollApi.timesheetPdf(month, who?.entry_id); };
        const file = async (kind: "pdf" | "excel" | "print") => {
            setBusy(id + kind);
            try {
                if (kind === "excel") { await queue.current; downloadBlob(await payrollApi.timesheetExcel(month, who?.entry_id), `${base}.xlsx`); }
                else if (kind === "pdf") downloadBlob(await pdf(), `${base}.pdf`);
                else printPdfBlob(await pdf());
            } catch { toast.error("Couldn't prepare that file. Please try again."); }
            finally { setBusy(""); }
        };
        const spin = (kind: string, icon: React.ReactNode) => (busy === id + kind ? <Loader2 size={13} className="animate-spin" /> : icon);
        return (
            <div className="flex flex-wrap items-center gap-2" data-testid={`timesheet-send-${id}`}>
                <button type="button" onClick={() => file("pdf")} disabled={!!busy} className={pill}>{spin("pdf", <FileText size={13} />)} PDF</button>
                <button type="button" onClick={() => file("excel")} disabled={!!busy} className={pill}>{spin("excel", <FileSpreadsheet size={13} />)} Excel</button>
                <button type="button" onClick={() => file("print")} disabled={!!busy} className={pill}>{spin("print", <Printer size={13} />)} Print</button>
                <SharePdfButton getPdf={pdf} filename={`${base}.pdf`} title={`Printex timesheet - ${who ? `${who.name}, ` : ""}${monthName(month)}`}
                    className={`${pill} !border-[#4ee6b0]/40 !text-[#4ee6b0]`} />
            </div>
        );
    }

    if (!person) return <p className={`${card} text-center text-sm text-white/50`}>Nobody is on this payroll yet.</p>;
    const spinner = (id: string, icon: React.ReactNode) => (busy === id ? <Loader2 size={14} className="animate-spin" /> : icon);
    const sheet = sheetOf(person);
    const total = totalsOf(sheet, days, rules);
    const state = saving ? "Saving…" : editable ? "Saves by itself as you go." : saved.status === "final" ? "Locked with the finalised payroll." : "View only.";

    return (
        <div className="space-y-3" data-testid="timesheet">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex gap-1 rounded-full bg-white/[.06] p-1 text-xs font-semibold sm:text-sm">
                    {([["times", "Time in / out"], ["attendance", "Attendance"]] as const).map(([key, label]) => (
                        <button key={key} type="button" onClick={() => setView(key)} aria-pressed={view === key}
                            className={`rounded-full px-4 py-1.5 ${view === key ? "bg-white text-black" : "text-white/70"}`}>{label}</button>
                    ))}
                </div>
                <p className="text-xs text-white/50" aria-live="polite" data-testid="timesheet-state">{state}</p>
            </div>

            {view === "times" ? (
                <>
                    <Step n={1} title="Choose a person" hint="Each person has their own sheet for the month.">
                        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
                            {rows.map((r) => {
                                const t = totalsOf(sheetOf(r), days, rules);
                                const on = r.entry_id === person.entry_id;
                                return (
                                    <button key={r.entry_id} type="button" data-pick={r.name} onClick={() => setChosen(r.entry_id)} aria-pressed={on}
                                        className={`min-w-0 rounded-2xl border px-3 py-2.5 text-left ${on ? "border-[#4ee6b0] bg-[#4ee6b0]/10" : "border-white/10 hover:bg-white/[.05]"}`}>
                                        <span className="block truncate text-sm font-semibold">{r.name}</span>
                                        <span className="block text-[11px] text-white/45">{t.total ? `${t.total} hrs` : t.days + t.sundays ? `${plural(t.days + t.sundays, "day")}, no times` : "Not started"}</span>
                                    </button>
                                );
                            })}
                        </div>
                    </Step>

                    <Step n={2} title={`Fill in ${person.name}'s days`} hint="Type time in and time out. Hours are worked out for you. Then say what was done.">
                        {editable && (
                            <div className="space-y-3 rounded-2xl bg-white/[.04] p-3">
                                <div className="flex flex-wrap items-end gap-2">
                                    <label className="flex flex-col gap-1 text-[11px] !text-white/70">Usual time in<input type="time" value={start} onChange={(e) => setStart(e.target.value)} className={`${field} !w-32`} /></label>
                                    <label className="flex flex-col gap-1 text-[11px] !text-white/70">Usual time out<input type="time" value={end} onChange={(e) => setEnd(e.target.value)} className={`${field} !w-32`} /></label>
                                    <button type="button" onClick={() => fillTimes([person])} className={mint}><Check size={14} /> Fill Mon–Sat</button>
                                    <button type="button" onClick={() => fillTimes(rows)} className={pill}>Fill for everyone</button>
                                </div>
                                <div className="flex flex-wrap items-end gap-2 text-[11px] text-white/55">
                                    <label className="flex flex-col gap-1 !text-white/70">Normal day (hours)<Entry type="number" min="1" max="24" step="0.5" value={String(saved.day_hours)} onCommit={(v) => setRules({ day_hours: Number(v) })} className={`${field} !w-28`} /></label>
                                    <label className="flex flex-col gap-1 !text-white/70">Break (hours)<Entry type="number" min="0" max="5" step="0.25" value={String(saved.break_hours)} onCommit={(v) => setRules({ break_hours: Number(v) })} className={`${field} !w-28`} /></label>
                                    <p className="min-w-0 flex-1 basis-56 pb-2">Hours past a normal day are overtime, and so are all Sunday hours. The break comes off days longer than {LONG_DAY} hours.</p>
                                </div>
                            </div>
                        )}
                        {narrow
                            ? <DayCards key={person.entry_id} row={person} days={days} sheet={sheet} rules={rules} editable={editable} onChange={change} onStatus={setStatus} />
                            : <DayTable row={person} days={days} sheet={sheet} rules={rules} editable={editable} onChange={change} onStatus={setStatus} />}
                    </Step>

                    <Step n={3} title="Check and send" hint="Check the totals, then download, print or share.">
                        <dl className="grid grid-cols-3 gap-2 sm:grid-cols-4 lg:grid-cols-7" data-testid="timesheet-totals">
                            {([["Days", total.days], ["Sundays", total.sundays], ["Regular hrs", total.regular], ["Overtime", total.overtime], ["Total hrs", total.total], ["Leave", total.leave], ["Absent", total.absent]] as const).map(([label, value]) => (
                                <div key={label} className="rounded-2xl bg-white/[.05] px-3 py-2">
                                    <dt className="text-[11px] text-white/55">{label}</dt>
                                    <dd className="text-lg font-semibold tabular-nums">{value}</dd>
                                </div>
                            ))}
                        </dl>
                        <div className="space-y-1.5">
                            <p className="text-xs font-semibold">{person.name}&apos;s timesheet</p>
                            {sendButtons(person, "one")}
                        </div>
                        <div className="space-y-1.5">
                            <p className="text-xs font-semibold">Everyone on this payroll, with a summary page</p>
                            {sendButtons(null, "all")}
                        </div>
                        {editable && (
                            <div className="space-y-1.5 border-t border-white/10 pt-3 sm:ml-0" data-testid="timesheet-delete">
                                <p className="text-xs font-semibold">Made a mistake? Delete and redo</p>
                                <div className="flex flex-wrap gap-2">
                                    <button type="button" disabled={saving} onClick={() => clearSheets(person)}
                                        className="inline-flex min-h-[40px] items-center gap-1.5 rounded-full border border-red-400/50 px-4 text-xs font-semibold text-red-300 hover:bg-red-500/10 disabled:opacity-50">
                                        <Trash2 size={14} aria-hidden /> Delete {person.name}&apos;s timesheet
                                    </button>
                                    <button type="button" disabled={saving} onClick={() => clearSheets(null)}
                                        className="inline-flex min-h-[40px] items-center gap-1.5 rounded-full border border-red-400/50 px-4 text-xs font-semibold text-red-300 hover:bg-red-500/10 disabled:opacity-50">
                                        <Trash2 size={14} aria-hidden /> Delete everyone&apos;s timesheet
                                    </button>
                                </div>
                                {saving && <p className="text-[11px] text-white/45">Wait for saving to finish first.</p>}
                            </div>
                        )}
                        <p className="border-t border-white/10 pt-3 text-xs text-white/45">The timesheet is kept on its own. It does not change the payroll: fill in days, Sundays, overtime hours and extra hours on each person&apos;s pay.</p>
                    </Step>
                </>
            ) : (
                <>
                    <section className={`${card} space-y-3`}>
                        <p className="text-xs text-white/55">{editable ? "Choose a mark, then tap the days. Times and work done are filled in under Time in / out." : "Who was in, on leave or absent."}</p>
                        {editable && (
                            <div className="flex flex-wrap items-center gap-2">
                                <Pens pen={pen} onPick={setPen} />
                                <button type="button" onClick={() => markWeek(rows)} className={pill}><Check size={13} /> Everyone present Mon–Sat</button>
                            </div>
                        )}
                        {sendButtons(null, "all")}
                    </section>

                    {!narrow ? (
                        <section className={`${card} !p-0`}>
                            <div className="overflow-x-auto rounded-3xl p-3">
                                <table data-nostack className="border-separate border-spacing-0.5 text-center">
                                    <thead>
                                        <tr className="text-[10px] text-white/50">
                                            <th className="sticky left-0 z-10 min-w-[9rem] bg-[#141415] text-left font-semibold">Name</th>
                                            {days.map((d) => <th key={d.n} className={`w-6 font-semibold ${d.weekday === 0 ? "text-[#ffcf80]" : ""}`}>{d.name[0]}<br />{d.n}</th>)}
                                            {["Days", "Sun", "Hrs", "Leave", "Abs"].map((h) => <th key={h} className="px-1.5 font-semibold text-white/70">{h}</th>)}
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {rows.map((r) => {
                                            const marks = sheetOf(r), t = totalsOf(marks, days, rules);
                                            return (
                                                <tr key={r.entry_id} data-person={r.name}>
                                                    <th className="sticky left-0 z-10 bg-[#141415] text-left text-xs font-semibold">
                                                        <button type="button" onClick={() => { setChosen(r.entry_id); setView("times"); }} className="block max-w-[9rem] truncate py-1 hover:underline">{r.name}</button>
                                                    </th>
                                                    {days.map((d) => {
                                                        const cell = marks[d.n];
                                                        const cls = `flex h-8 w-6 items-center justify-center rounded text-xs font-bold ${cell?.m ? TONE[cell.m] : d.weekday === 0 ? "bg-white/[.1]" : "bg-white/[.04]"}`;
                                                        return (
                                                            <td key={d.n} className="p-0">
                                                                {editable
                                                                    ? <button type="button" data-day={d.n} onClick={() => tap(r, d.n)} aria-label={`${r.name}, ${d.name} ${d.n}`} className={`${cls} hover:ring-1 hover:ring-white/50`}>{cell?.m ? SYMBOL[cell.m] : ""}</button>
                                                                    : <span data-day={d.n} className={cls}>{cell?.m ? SYMBOL[cell.m] : ""}</span>}
                                                            </td>
                                                        );
                                                    })}
                                                    {[t.days, t.sundays, t.total, t.leave, t.absent].map((v, i) => <td key={i} data-total={i} className="px-1.5 text-xs font-semibold tabular-nums">{v || "-"}</td>)}
                                                </tr>
                                            );
                                        })}
                                    </tbody>
                                </table>
                            </div>
                        </section>
                    ) : (
                        <section className={card}>
                            <p className="text-xs text-white/50">Tap a person to see their calendar.</p>
                            <ul className="mt-1 divide-y divide-white/[.07]">
                                {rows.map((r) => {
                                    const t = totalsOf(sheetOf(r), days, rules);
                                    return (
                                        <li key={r.entry_id} data-person={r.name}>
                                            <button type="button" onClick={() => setCalendarId(r.entry_id)} className="flex w-full items-center justify-between gap-2 py-3 text-left">
                                                <span className="min-w-0">
                                                    <span className="block truncate text-sm font-semibold">{r.name}</span>
                                                    <span className="block text-xs text-white/45">
                                                        {plural(t.days, "day")} · {plural(t.sundays, "Sunday")}{t.leave ? ` · ${t.leave} leave` : ""}{t.absent ? ` · ${t.absent} absent` : ""}
                                                    </span>
                                                </span>
                                                <span className="shrink-0 rounded-full bg-white/[.07] px-3 py-1.5 text-xs font-semibold">{editable ? "Mark" : "View"}</span>
                                            </button>
                                        </li>
                                    );
                                })}
                            </ul>
                        </section>
                    )}
                </>
            )}

            {calendarId && (() => {
                const r = rows.find((x) => x.entry_id === calendarId);
                if (!r) return null;
                const marks = sheetOf(r);
                const lead = (days[0].weekday + 6) % 7; // blank squares before the 1st, week starting Monday
                return (
                    <Sheet title={`${r.name} · ${monthName(month)}`} onClose={() => setCalendarId(null)}>
                        <div className="space-y-3" data-testid="timesheet-person">
                            {editable && <Pens pen={pen} onPick={setPen} />}
                            <div className="grid grid-cols-7 gap-1 text-center">
                                {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => <span key={d} className="text-[10px] font-semibold text-white/50">{d}</span>)}
                                {Array.from({ length: lead }, (_, i) => <span key={`blank-${i}`} />)}
                                {days.map((d) => {
                                    const cell = marks[d.n];
                                    return (
                                        <button key={d.n} type="button" data-day={d.n} disabled={!editable} onClick={() => tap(r, d.n)} aria-label={`${d.name} ${d.n}`}
                                            className={`flex h-11 flex-col items-center justify-center gap-0.5 rounded-lg ${cell?.m ? TONE[cell.m] : d.weekday === 0 ? "bg-white/[.1]" : "bg-white/[.05]"}`}>
                                            <span className="text-[9px] leading-none text-white/60">{d.n}</span>
                                            <span className="text-xs font-bold leading-none">{cell?.m ? SYMBOL[cell.m] : ""}</span>
                                        </button>
                                    );
                                })}
                            </div>
                            {editable && <button type="button" onClick={() => markWeek([r])} className={`${pill} mx-auto`}><Check size={13} /> Present Mon–Sat</button>}
                        </div>
                    </Sheet>
                );
            })()}
        </div>
    );
}

function Pens({ pen, onPick }: { pen: Pen; onPick: (p: Pen) => void }) {
    return (
        <div className="flex flex-wrap items-center gap-2" data-testid="timesheet-pens">
            <span className="text-xs text-white/55">Mark:</span>
            {([["P", "✓ Present"], ["L", "Leave"], ["A", "Absent"], ["x", "Clear"]] as const).map(([key, label]) => (
                <button key={key} type="button" onClick={() => onPick(key)} aria-pressed={pen === key}
                    className={`rounded-full px-3 py-1.5 text-xs font-semibold ${pen === key ? "bg-white text-black" : "bg-white/[.07] text-white/80"}`}>{label}</button>
            ))}
        </div>
    );
}

type DaysProps = {
    row: Row; days: Day[]; sheet: Record<string, DayCell>; rules: Rules; editable: boolean;
    onChange: (r: Row, day: number, patch: Partial<DayCell>) => void; onStatus: (r: Row, day: number, mark: string) => void;
};

const box = "w-full rounded-xl border border-white/10 px-2.5 py-2 text-sm outline-none focus:border-[#4ee6b0] disabled:opacity-60";

function dayInputs({ row, sheet, editable, onChange, onStatus }: DaysProps, d: Day) {
    const cell = sheet[d.n];
    const away = cell?.m === "L" || cell?.m === "A";
    const label = `${d.name} ${d.n}`;
    return {
        status: (
            <select aria-label={`Status, ${label}`} value={cell?.m ?? ""} disabled={!editable} onChange={(e) => onStatus(row, d.n, e.target.value)} className={box}>
                {STATUS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
        ),
        timeIn: <Entry key={`in-${row.entry_id}-${d.n}`} type="time" aria-label={`Time in, ${label}`} value={cell?.in ?? ""} disabled={!editable || away} onCommit={(v) => onChange(row, d.n, { in: v || undefined })} className={box} />,
        timeOut: <Entry key={`out-${row.entry_id}-${d.n}`} type="time" aria-label={`Time out, ${label}`} value={cell?.out ?? ""} disabled={!editable || away} onCommit={(v) => onChange(row, d.n, { out: v || undefined })} className={box} />,
        work: <Entry key={`work-${row.entry_id}-${d.n}`} multiline rows={1} maxLength={300} aria-label={`Work done, ${label}`} placeholder={editable ? "What was done" : ""} value={cell?.w ?? ""} disabled={!editable} onCommit={(v) => onChange(row, d.n, { w: v.trim() || undefined })} className={`${box} block min-h-[2.75rem] resize-none overflow-hidden !px-4 leading-6`} />,
    };
}

/** Wide screens: one row a day. */
function DayTable(props: DaysProps) {
    const { days, sheet, rules } = props;
    const total = totalsOf(sheet, days, rules);
    const head = "px-1.5 pb-2 font-semibold";
    return (
        <div className="overflow-x-auto">
            <table data-nostack data-testid="timesheet-days" className="w-full min-w-[820px] border-collapse text-sm">
                <thead>
                    <tr className="border-b border-white/10 text-left text-[11px] text-white/55">
                        <th className={`${head} w-16`}>Date</th>
                        <th className={`${head} w-28`}>Status</th>
                        <th className={`${head} w-32`}>Time in</th>
                        <th className={`${head} w-32`}>Time out</th>
                        <th className={`${head} w-16 text-center`}>Regular</th>
                        <th className={`${head} w-16 text-center`}>Overtime</th>
                        <th className={`${head} w-14 text-center`}>Total</th>
                        <th className={`${head} min-w-[16rem] pl-4`}>Work done</th>
                    </tr>
                </thead>
                <tbody>
                    {days.map((d) => {
                        const h = hoursOf(sheet[d.n], d.weekday === 0, rules);
                        const inputs = dayInputs(props, d);
                        return (
                            <tr key={d.n} data-day={d.n} className={`border-b border-white/[.06] align-middle ${d.weekday === 0 ? "bg-white/[.05]" : ""}`}>
                                <td className="whitespace-nowrap px-1.5 py-1.5 text-xs"><b className="text-sm">{d.n}</b> <span className={d.weekday === 0 ? "text-[#ffcf80]" : "text-white/50"}>{d.name}</span></td>
                                <td className="px-1 py-1.5">{inputs.status}</td>
                                <td className="px-1 py-1.5">{inputs.timeIn}</td>
                                <td className="px-1 py-1.5">{inputs.timeOut}</td>
                                <td data-hours="regular" className="px-1 text-center tabular-nums">{h ? h.regular : "-"}</td>
                                <td data-hours="overtime" className={`px-1 text-center tabular-nums ${h?.overtime ? "font-semibold text-[#ffcf80]" : ""}`}>{h ? h.overtime : "-"}</td>
                                <td data-hours="total" className="px-1 text-center font-semibold tabular-nums">{h ? h.total : "-"}</td>
                                <td className="py-1.5 pl-4 pr-1">{inputs.work}</td>
                            </tr>
                        );
                    })}
                </tbody>
                <tfoot>
                    <tr className="font-semibold">
                        <td colSpan={4} className="px-1.5 py-3">Month total</td>
                        <td className="text-center tabular-nums">{total.regular}</td>
                        <td className="text-center tabular-nums text-[#ffcf80]">{total.overtime}</td>
                        <td className="text-center tabular-nums">{total.total}</td>
                        <td />
                    </tr>
                </tfoot>
            </table>
        </div>
    );
}

/** Phones and small tablets: a list of days, one open at a time. */
function DayCards(props: DaysProps) {
    const { days, sheet, rules, editable } = props;
    // Start on the first working day that still needs a time out.
    const [open, setOpen] = useState<number | null>(() => (editable ? days.find((d) => d.weekday !== 0 && !sheet[d.n]?.out && sheet[d.n]?.m !== "L" && sheet[d.n]?.m !== "A")?.n ?? null : null));
    return (
        <ul className="space-y-2" data-testid="timesheet-days">
            {days.map((d) => {
                const cell = sheet[d.n];
                const h = hoursOf(cell, d.weekday === 0, rules);
                const isOpen = open === d.n;
                const inputs = isOpen ? dayInputs(props, d) : null;
                const away = cell?.m === "L" ? "On leave" : cell?.m === "A" ? "Absent" : "";
                const short = away || (cell?.in || cell?.out ? `${cell.in ?? "--:--"} to ${cell.out ?? "--:--"}` : cell?.m === "P" ? "Present" : d.weekday === 0 ? "Sunday" : "Not filled in");
                return (
                    <li key={d.n} data-day={d.n} className={`rounded-2xl border ${isOpen ? "border-[#4ee6b0]/60" : "border-white/10"} ${d.weekday === 0 ? "bg-white/[.05]" : ""}`}>
                        <button type="button" onClick={() => setOpen(isOpen ? null : d.n)} aria-expanded={isOpen} className="flex w-full items-center gap-3 px-3 py-2.5 text-left">
                            <span className="w-9 shrink-0 text-center"><b className="block text-base leading-tight">{d.n}</b><span className="block text-[10px] text-white/50">{d.name}</span></span>
                            <span className="min-w-0 flex-1">
                                <span className="block text-sm">{short}</span>
                                {cell?.w && <span className="block truncate text-xs text-white/45">{cell.w}</span>}
                            </span>
                            {h && <span className="shrink-0 text-sm font-semibold tabular-nums">{h.total} h</span>}
                            <ChevronDown size={16} className={`shrink-0 text-white/40 transition-transform ${isOpen ? "rotate-180" : ""}`} />
                        </button>
                        {inputs && (
                            <div className="space-y-3 border-t border-white/10 p-3">
                                <label className="block text-[11px] !text-white/75">Status{inputs.status}</label>
                                <div className="grid grid-cols-2 gap-2 text-[11px] text-white/55">
                                    <label className="!text-white/75">Time in{inputs.timeIn}</label>
                                    <label className="!text-white/75">Time out{inputs.timeOut}</label>
                                </div>
                                <dl className="grid grid-cols-3 gap-2 text-center">
                                    {([["Regular", h?.regular], ["Overtime", h?.overtime], ["Total", h?.total]] as const).map(([label, value]) => (
                                        <div key={label} className="rounded-xl bg-white/[.05] py-1.5">
                                            <dt className="text-[10px] text-white/50">{label}</dt>
                                            <dd data-hours={label.toLowerCase()} className="text-sm font-semibold tabular-nums">{value ?? "-"}</dd>
                                        </div>
                                    ))}
                                </dl>
                                <label className="block text-[11px] !text-white/75">Work done{inputs.work}</label>
                                {d.n < days.length && <button type="button" onClick={() => setOpen(d.n + 1)} className={`${mint} w-full`}>Next day</button>}
                            </div>
                        )}
                    </li>
                );
            })}
        </ul>
    );
}
