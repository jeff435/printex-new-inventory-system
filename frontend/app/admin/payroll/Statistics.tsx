"use client";
/**
 * Payroll statistics, drawn only from payrolls that have been saved. Every
 * graph renders even with nothing in it, so the shape of the year is always
 * visible and fills in as payrolls are created and pay is entered.
 */
import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Banknote, CalendarCheck2, CheckCircle2, ChevronLeft, ChevronRight, Lock, MinusCircle, Palmtree, PencilLine, Plus, Wallet } from "lucide-react";
import { payrollApi } from "@/lib/api";
import { StatusChip, card, exact, ksh, mint, monthKey, monthName, plural, type Payroll, type Row, type Saved } from "./pay";

// The four parts of gross pay. Checked for colour-blind separation on this dark surface.
const PARTS = [
    { key: "net", label: "Take-home", color: "#1baf7a" },
    { key: "advance", label: "Advance & loan", color: "#c98500" },
    { key: "savings", label: "Savings", color: "#9085e9" },
    { key: "statutory", label: "Statutory", color: "#e0608f" },
] as const;
const LEAVE = "#ffb648";
const SURFACE = "#141415";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const compact = (n: number) => new Intl.NumberFormat("en-KE", { notation: "compact", maximumFractionDigits: 1 }).format(n);
const axis = { tick: { fill: "#9a9ca2", fontSize: 10 }, tickLine: false, axisLine: false } as const;

/** True on phones, where twelve month names do not fit side by side. */
function useNarrow() {
    const [narrow, setNarrow] = useState(() => typeof window !== "undefined" && window.matchMedia("(max-width: 639px)").matches);
    useEffect(() => {
        const q = window.matchMedia("(max-width: 639px)");
        const on = () => setNarrow(q.matches);
        q.addEventListener("change", on);
        return () => q.removeEventListener("change", on);
    }, []);
    return narrow;
}

/** Counts up to the new value, unless the device asks for less motion. */
function useCountUp(target: number) {
    const [value, setValue] = useState(0);
    const at = useRef(0);
    useEffect(() => {
        const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        const from = at.current, start = performance.now();
        let frame = 0;
        const step = (now: number) => {
            const p = still ? 1 : Math.min(1, Math.max(0, (now - start) / 800));
            at.current = from + (target - from) * (1 - (1 - p) ** 3);
            setValue(at.current);
            if (p < 1) frame = requestAnimationFrame(step);
        };
        frame = requestAnimationFrame(step);
        return () => cancelAnimationFrame(frame);
    }, [target]);
    return value;
}

function Tile({ icon: Icon, label, value, format, note, color }: {
    icon: React.ElementType; label: string; value: number; format: (n: number) => string; note: string; color: string;
}) {
    const shown = useCountUp(value);
    return (
        <div className="relative min-w-0 overflow-hidden rounded-2xl border border-white/[.06] bg-[#141415] px-2.5 py-3 sm:px-4">
            <span className="absolute inset-x-0 top-0 h-1" style={{ background: color }} />
            <span className="mb-1 flex h-8 w-8 items-center justify-center rounded-full" style={{ background: `${color}26`, color }}><Icon size={16} /></span>
            <p className="text-xs text-white/55">{label}</p>
            <p className="break-words text-lg font-semibold tabular-nums sm:text-2xl">{format(shown)}</p>
            <p className="text-[11px] text-white/45">{note}</p>
        </div>
    );
}

function Tip({ active, payload, label, money = true }: any) {
    if (!active || !payload?.length) return null;
    return (
        <div className="rounded-xl border border-white/10 bg-[#0b0b0c] px-3 py-2 text-xs text-white shadow-xl">
            {label && <p className="mb-1 font-semibold">{label}</p>}
            {payload.map((p: any) => (
                <p key={p.name} className="flex items-center gap-2">
                    <i className="h-2 w-2 rounded-full" style={{ background: p.payload?.fill ?? p.color }} />
                    <span className="text-white/60">{p.name}</span>
                    <b className="ml-auto tabular-nums">{money ? ksh(p.value * 100) : p.value}</b>
                </p>
            ))}
        </div>
    );
}

function Legend() {
    return (
        <ul className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-white/70">
            {PARTS.map((p) => <li key={p.key} className="flex items-center gap-1.5"><i className="h-2.5 w-2.5 rounded-full" style={{ background: p.color }} />{p.label}</li>)}
        </ul>
    );
}

/** Where gross pay goes. An empty ring until there is pay. */
function Donut({ title, values }: { title: string; values: Record<(typeof PARTS)[number]["key"], number> }) {
    const data = PARTS.map((p) => ({ name: p.label, value: Math.max(0, values[p.key]) / 100, fill: p.color }));
    const total = data.reduce((s, d) => s + d.value, 0);
    return (
        <section className={card} data-testid="payroll-donut">
            <h3 className="text-sm font-semibold">{title}</h3>
            <div className="relative h-48">
                <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                        <Pie data={total ? data : [{ name: "No pay yet", value: 1, fill: "#2a2b2f" }]} dataKey="value" nameKey="name"
                            innerRadius="64%" outerRadius="92%" paddingAngle={total ? 2 : 0} stroke="none" startAngle={90} endAngle={-270}>
                            {(total ? data : [{ name: "No pay yet", fill: "#2a2b2f" }]).map((d) => <Cell key={d.name} fill={d.fill} />)}
                        </Pie>
                        {total > 0 && <Tooltip content={<Tip />} />}
                    </PieChart>
                </ResponsiveContainer>
                <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                    <span className="text-[11px] text-white/50">{total ? "Gross" : "No pay yet"}</span>
                    {total > 0 && <b className="text-lg tabular-nums">{compact(total)}</b>}
                </div>
            </div>
            <ul className="mt-2 space-y-1.5">
                {data.map((d) => (
                    <li key={d.name} className="flex items-center gap-2 text-xs">
                        <i className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: d.fill }} />
                        <span className="text-white/70">{d.name}</span>
                        <b className="ml-auto tabular-nums">{total ? ksh(d.value * 100) : "-"}</b>
                        <span className="w-9 text-right tabular-nums text-white/45">{total ? `${Math.round((d.value / total) * 100)}%` : ""}</span>
                    </li>
                ))}
            </ul>
        </section>
    );
}

const ARROW = "flex h-8 w-8 items-center justify-center rounded-full bg-white/[.07] hover:bg-white/15";
const ATTENDANCE = [
    { key: "present", label: "Present", color: "#1baf7a" },
    { key: "leave", label: "On leave", color: LEAVE },
    { key: "absent", label: "Absent", color: "#ff6b5e" },
] as const;

/** How many were present, on leave or absent each day, from the timesheet. */
function Attendance({ period, rows }: { period: string; rows: Row[] }) {
    const [y, m] = period.split("-").map(Number);
    const days = Array.from({ length: new Date(y, m, 0).getDate() }, (_, i) => {
        const marks = rows.map((r) => r.timesheet?.[String(i + 1)]?.m);
        return { label: String(i + 1), present: marks.filter((x) => x === "P").length, leave: marks.filter((x) => x === "L").length, absent: marks.filter((x) => x === "A").length };
    });
    const any = days.some((d) => d.present || d.leave || d.absent);
    // The timesheet is set aside for now, so with nothing marked this card stays out of the way.
    if (!any) return null;
    return (
        <section className={card} data-testid="payroll-attendance">
            <div className="flex flex-wrap items-start justify-between gap-2">
                <h3 className="text-sm font-semibold">Attendance day by day</h3>
                <ul className="flex flex-wrap gap-x-3 text-[11px] text-white/70">
                    {ATTENDANCE.map((a) => <li key={a.key} className="flex items-center gap-1.5"><i className="h-2.5 w-2.5 rounded-full" style={{ background: a.color }} />{a.label}</li>)}
                </ul>
            </div>
            {!any && <p className="mt-1 text-xs text-white/45">The bars appear as the timesheet is marked.</p>}
            <div className="mt-2 h-48">
                <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={days} margin={{ top: 8, right: 4, left: -22, bottom: 0 }}>
                        <CartesianGrid vertical={false} stroke="rgba(255,255,255,.07)" />
                        <XAxis dataKey="label" {...axis} />
                        <YAxis width={52} allowDecimals={false} domain={[0, any ? Math.max(rows.length, 1) : 1]} {...axis} tick={any ? axis.tick : false} />
                        <Tooltip content={<Tip money={false} />} cursor={{ fill: "rgba(255,255,255,.05)" }} />
                        {ATTENDANCE.map((a) => <Bar key={a.key} dataKey={a.key} name={a.label} stackId="day" fill={a.color} maxBarSize={22} />)}
                    </BarChart>
                </ResponsiveContainer>
            </div>
        </section>
    );
}

type Common = { payrolls: Saved[]; canEdit: boolean; onOpen: (period: string) => void; onCreate: (period: string) => void };

/** Statistics for one month or for a whole year. */
export default function Statistics(props: Common) {
    const [mode, setMode] = useState<"month" | "year">("month");
    return (
        <div className="space-y-3" data-testid="payroll-statistics">
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                <h2 className="text-lg font-semibold">Statistics</h2>
                <div className="flex gap-1 rounded-full bg-white/[.06] p-1 text-xs font-semibold sm:text-sm">
                    {([["month", "Monthly"], ["year", "Yearly"]] as const).map(([key, label]) => (
                        <button key={key} type="button" onClick={() => setMode(key)} aria-pressed={mode === key}
                            className={`rounded-full px-4 py-1.5 ${mode === key ? "bg-white text-black" : "text-white/70"}`}>{label}</button>
                    ))}
                </div>
            </div>
            {mode === "month" ? <MonthlyStatistics {...props} /> : <YearStatistics {...props} />}
        </div>
    );
}

/** One month at a time, compared with the month before. */
function MonthlyStatistics({ payrolls, canEdit, onOpen, onCreate }: Common) {
    const [period, setPeriod] = useState(() => payrolls[0]?.period ?? monthKey(new Date()));
    const step = (by: number) => { const [y, m] = period.split("-").map(Number); return monthKey(new Date(y, m - 1 + by, 1)); };
    const saved = payrolls.find((p) => p.period === period);
    const before = payrolls.find((p) => p.period === step(-1));
    const { data } = useQuery<Payroll>({ queryKey: ["payroll", period], queryFn: () => payrollApi.get(period).then((r) => r.data), enabled: !!saved });
    const rows = saved && data?.current?.period === period ? data.rows : [];
    const compare = (now: number, then: number | undefined, format: (n: number) => string) => {
        if (!saved || then === undefined) return "no payroll the month before";
        const name = monthName(step(-1)).split(" ")[0];
        return now === then ? `same as ${name}` : `${format(Math.abs(now - then))} ${now > then ? "more" : "less"} than ${name}`;
    };
    const money = (n: number) => ksh(n);
    const count = (n: number) => String(Math.round(n * 10) / 10);

    return (
        <div className="space-y-3" data-testid="monthly-statistics">
            <div className={`${card} flex flex-wrap items-center justify-between gap-2 !py-3`}>
                <div className="flex items-center gap-2">
                    <button type="button" onClick={() => setPeriod(step(-1))} aria-label="Previous month" className={ARROW}><ChevronLeft size={16} /></button>
                    <b className="min-w-[8.5rem] text-center" aria-live="polite">{monthName(period)}</b>
                    <button type="button" onClick={() => setPeriod(step(1))} aria-label="Next month" className={ARROW}><ChevronRight size={16} /></button>
                </div>
                {saved ? (
                    <div className="flex flex-wrap items-center gap-2 text-xs text-white/50">
                        <StatusChip status={saved.status} />
                        <span>Created {new Date(saved.created_at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}</span>
                        <button type="button" onClick={() => onOpen(period)} className={mint}>Open payroll</button>
                    </div>
                ) : (
                    <div className="flex flex-wrap items-center gap-2 text-xs text-white/50">
                        <span>No payroll for this month.</span>
                        {canEdit && <button type="button" onClick={() => onCreate(period)} className={mint}><Plus size={14} /> Create it</button>}
                    </div>
                )}
            </div>

            <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
                <Tile icon={Wallet} color="#1baf7a" label="Take-home pay" value={(saved?.net ?? 0) / 100} format={(n) => ksh(n * 100)} note={compare(saved?.net ?? 0, before?.net, money)} />
                <Tile icon={Banknote} color="#4ea8ff" label="Gross pay" value={(saved?.gross ?? 0) / 100} format={(n) => ksh(n * 100)} note={compare(saved?.gross ?? 0, before?.gross, money)} />
                <Tile icon={MinusCircle} color="#e0608f" label="Taken off" value={(saved?.deducted ?? 0) / 100} format={(n) => ksh(n * 100)} note={compare(saved?.deducted ?? 0, before?.deducted, money)} />
                <Tile icon={Palmtree} color={LEAVE} label="Days of leave" value={saved?.leave_days ?? 0} format={count} note={compare(saved?.leave_days ?? 0, before?.leave_days, count)} />
            </div>

            {saved && rows.length
                ? <MonthStatistics key={period} saved={saved} rows={rows} onOpen={() => onOpen(period)} />
                : (
                    <div className="grid gap-3 lg:grid-cols-3 [&>*]:min-w-0">
                        <div className="lg:col-span-2"><Attendance period={period} rows={[]} /></div>
                        <Donut title="Where this month's pay goes" values={{ net: 0, advance: 0, savings: 0, statutory: 0 }} />
                    </div>
                )}
        </div>
    );
}

/** The whole year: which months have a payroll, and what they came to. */
function YearStatistics({ payrolls, canEdit, onOpen, onCreate }: Common) {
    const thisYear = new Date().getFullYear();
    // Start on the newest year that has a payroll.
    const [year, setYear] = useState(() => (payrolls[0] ? Number(payrolls[0].period.slice(0, 4)) : thisYear));
    const months = MONTHS.map((label, i) => {
        const period = `${year}-${String(i + 1).padStart(2, "0")}`;
        const saved = payrolls.find((p) => p.period === period);
        return {
            label, period, saved,
            net: (saved?.net ?? 0) / 100, advance: (saved?.advance ?? 0) / 100, savings: (saved?.savings ?? 0) / 100,
            statutory: (saved?.statutory ?? 0) / 100, leave: saved?.leave_days ?? 0,
        };
    });
    const made = months.flatMap((m) => (m.saved ? [m.saved] : []));
    const sum = (k: "net" | "advance" | "savings" | "statutory" | "leave_days" | "gross") => made.reduce((s, p) => s + p[k], 0);
    const final = made.filter((p) => p.status === "final").length;
    const hasPay = made.some((p) => p.gross > 0);
    const hasLeave = made.some((p) => p.leave_days > 0);
    const narrow = useNarrow();
    const monthTick = (m: string) => (narrow ? m[0] : m);

    return (
        <div className="space-y-3" data-testid="yearly-statistics">
            <div className="flex items-center justify-end gap-2">
                <button type="button" onClick={() => setYear(year - 1)} aria-label="Previous year" className={ARROW}><ChevronLeft size={16} /></button>
                <b className="w-12 text-center tabular-nums" aria-live="polite">{year}</b>
                <button type="button" onClick={() => setYear(year + 1)} aria-label="Next year" className={ARROW}><ChevronRight size={16} /></button>
            </div>

            <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
                <Tile icon={CalendarCheck2} color="#4ea8ff" label="Payrolls created" value={made.length} format={(n) => String(Math.round(n))} note={`of 12 months in ${year}`} />
                <Tile icon={Lock} color="#9085e9" label="Finalised" value={final} format={(n) => String(Math.round(n))} note={made.length - final ? `${plural(made.length - final, "draft")} still open` : "no open drafts"} />
                <Tile icon={Wallet} color="#1baf7a" label="Take-home paid out" value={sum("net")} format={(n) => ksh(n)} note={`gross ${ksh(sum("gross"))}`} />
                <Tile icon={Palmtree} color={LEAVE} label="Days of leave" value={sum("leave_days")} format={(n) => String(Math.round(n * 10) / 10)} note={`across ${plural(made.length, "payroll")}`} />
            </div>

            <section className={card} data-testid="payroll-calendar">
                <h3 className="text-sm font-semibold">Payrolls month by month</h3>
                <ol className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
                    {months.map((m, i) => {
                        const s = m.saved;
                        const style = !s ? "border-dashed border-white/10" : s.status === "final" ? "border-[#1baf7a]/60 bg-[#1baf7a]/10" : "border-[#ffb648]/60 bg-[#ffb648]/10";
                        const body = (
                            <>
                                <span className="flex items-center justify-between text-xs font-bold">
                                    {m.label}
                                    {s && (s.status === "final" ? <CheckCircle2 size={14} className="text-[#4ee6b0]" /> : <PencilLine size={14} className="text-[#ffcf80]" />)}
                                    {!s && canEdit && <Plus size={14} className="text-white/40" />}
                                </span>
                                <span className={`text-[11px] font-semibold ${!s ? "text-white/35" : s.status === "final" ? "text-[#4ee6b0]" : "text-[#ffcf80]"}`}>
                                    {!s ? "Not created" : s.status === "final" ? "Final" : "Draft"}
                                </span>
                                <span className="text-[10px] text-white/45">
                                    {s ? `Created ${new Date(s.created_at).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}` : canEdit ? "Tap to create" : " "}
                                </span>
                                <span className="text-xs font-semibold tabular-nums">{s?.net ? ksh(s.net) : " "}</span>
                            </>
                        );
                        const cls = `flex h-full w-full flex-col gap-0.5 rounded-2xl border p-2.5 text-left ${style}`;
                        return (
                            <li key={m.period} data-month={m.period} className="motion-safe:animate-[payrollRise_.45s_ease-out_both]" style={{ animationDelay: `${i * 40}ms` }}>
                                {s || canEdit ? (
                                    <button type="button" onClick={() => (s ? onOpen(m.period) : onCreate(m.period))}
                                        aria-label={s ? `Open the ${monthName(m.period)} payroll` : `Create the ${monthName(m.period)} payroll`}
                                        className={`${cls} transition-transform hover:-translate-y-0.5 hover:bg-white/[.06]`}>{body}</button>
                                ) : <div className={cls}>{body}</div>}
                            </li>
                        );
                    })}
                </ol>
            </section>

            <div className="grid gap-3 lg:grid-cols-3 [&>*]:min-w-0">
                <section className={`${card} lg:col-span-2`} data-testid="payroll-pay-chart">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                        <h3 className="text-sm font-semibold">Pay by month</h3>
                        <Legend />
                    </div>
                    {!hasPay && <p className="mt-1 text-xs text-white/45">The bars appear as pay is filled in.</p>}
                    <div className="mt-2 h-64">
                        <ResponsiveContainer width="100%" height="100%">
                            <BarChart data={months} margin={{ top: 8, right: 4, left: -14, bottom: 0 }}>
                                <CartesianGrid vertical={false} stroke="rgba(255,255,255,.07)" />
                                <XAxis dataKey="label" interval={0} {...axis} tickFormatter={monthTick} />
                                <YAxis width={52} tickFormatter={compact} domain={[0, hasPay ? "auto" : 1]} {...axis} tick={hasPay ? axis.tick : false} />
                                <Tooltip content={<Tip />} cursor={{ fill: "rgba(255,255,255,.05)" }} />
                                {PARTS.map((p) => <Bar key={p.key} dataKey={p.key} name={p.label} stackId="pay" fill={p.color} stroke={SURFACE} strokeWidth={1} maxBarSize={36} />)}
                            </BarChart>
                        </ResponsiveContainer>
                    </div>
                </section>
                <Donut title={`Where ${year}'s pay went`} values={{ net: sum("net"), advance: sum("advance"), savings: sum("savings"), statutory: sum("statutory") }} />
            </div>

            <section className={card} data-testid="payroll-leave-chart">
                <h3 className="text-sm font-semibold">Leave days by month</h3>
                {!hasLeave && <p className="mt-1 text-xs text-white/45">The bars appear when someone is marked on leave.</p>}
                <div className="mt-2 h-44">
                    <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={months} margin={{ top: 8, right: 4, left: -14, bottom: 0 }}>
                            <CartesianGrid vertical={false} stroke="rgba(255,255,255,.07)" />
                            <XAxis dataKey="label" interval={0} {...axis} tickFormatter={monthTick} />
                            <YAxis width={52} allowDecimals={false} domain={[0, hasLeave ? "auto" : 1]} {...axis} tick={hasLeave ? axis.tick : false} />
                            <Tooltip content={<Tip money={false} />} cursor={{ fill: "rgba(255,255,255,.05)" }} />
                            <Bar dataKey="leave" name="Leave days" fill={LEAVE} radius={[4, 4, 0, 0]} maxBarSize={36} />
                        </BarChart>
                    </ResponsiveContainer>
                </div>
            </section>
        </div>
    );
}

/** One month: how far it is filled in, who gets what, and who was away. */
export function MonthStatistics({ saved, rows, onOpen }: { saved: Saved; rows: Row[]; onOpen: (entryId: string) => void }) {
    const filled = rows.filter((r) => r.total + r.after > 0).length;
    const share = rows.length ? filled / rows.length : 0;
    const pay = [...rows].sort((a, b) => b.amount_due - a.amount_due);
    const maxPay = Math.max(1, ...pay.map((r) => r.amount_due));
    const away = rows.filter((r) => r.leave_days > 0).sort((a, b) => b.leave_days - a.leave_days);
    const maxLeave = Math.max(1, ...away.map((r) => r.leave_days));
    const [grown, setGrown] = useState(false);
    // Bars start empty and grow to their length.
    useEffect(() => { const t = setTimeout(() => setGrown(true), 60); return () => clearTimeout(t); }, []);

    const bar = (r: Row, width: number, color: string, label: string) => (
        <li key={r.entry_id}>
            <button type="button" onClick={() => onOpen(r.entry_id)} className="grid w-full grid-cols-[minmax(0,7.5rem)_1fr_auto] items-center gap-2 rounded-lg py-0.5 text-left text-xs hover:bg-white/[.05] sm:grid-cols-[minmax(0,12rem)_1fr_auto]">
                <span className="truncate">{r.name}</span>
                <span className="h-3.5 rounded-r-md bg-white/[.04]"><span className="block h-full rounded-r-md transition-[width] duration-700 ease-out motion-reduce:transition-none" style={{ width: grown ? `${width * 100}%` : 0, background: color }} /></span>
                <b className="tabular-nums">{label}</b>
            </button>
        </li>
    );

    return (
        <div className="space-y-3" data-testid="month-statistics">
            <section className={card}>
                <div className="flex items-baseline justify-between gap-2">
                    <h3 className="text-sm font-semibold">Filled in</h3>
                    <b className="text-sm tabular-nums">{filled} of {rows.length}</b>
                </div>
                <div className="mt-2 h-3 overflow-hidden rounded-full bg-white/[.07]" role="progressbar" aria-valuenow={filled} aria-valuemin={0} aria-valuemax={rows.length}>
                    <div className="h-full rounded-full bg-[#4ee6b0] transition-[width] duration-700 ease-out motion-reduce:transition-none" style={{ width: grown ? `${share * 100}%` : 0 }} />
                </div>
            </section>

            <div className="grid gap-3 lg:grid-cols-3 [&>*]:min-w-0">
                <section className={`${card} lg:col-span-2`} data-testid="payroll-bars">
                    <h3 className="text-sm font-semibold">Take-home pay per person (KSh)</h3>
                    <ul className="mt-3 space-y-1">{pay.map((r) => bar(r, Math.max(0, r.amount_due) / maxPay, "#1baf7a", r.amount_due ? exact(r.amount_due) : "-"))}</ul>
                </section>
                <Donut title="Where this month's pay goes"
                    values={{ net: saved.net, advance: saved.advance, savings: saved.savings, statutory: saved.statutory }} />
            </div>

            <Attendance period={saved.period} rows={rows} />

            <section className={card}>
                <h3 className="text-sm font-semibold">Who was on leave</h3>
                {away.length
                    ? <ul className="mt-3 space-y-1">{away.map((r) => bar(r, r.leave_days / maxLeave, LEAVE, plural(r.leave_days, "day")))}</ul>
                    : <p className="mt-2 text-xs text-white/45">Nobody has been marked on leave this month.</p>}
            </section>
        </div>
    );
}
