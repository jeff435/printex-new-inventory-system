"use client";
/**
 * Payroll — a dark dashboard for one month's pay: headline figures, pay by
 * month, where the gross pay goes, the staff directory / full pay sheet, and
 * the deductions. Every staff role can view, print and share it; only a
 * director or the administrator can change it (the API enforces that too).
 *
 * Pay follows the business's own pay slip: days x day rate, Sundays x day rate
 * x 2, extra-time hours x 150, fare days x 200, less advance, loan, savings and
 * the statutory deductions on a basic figure. The same sums are in
 * backend/app/payroll/models.py, which has the final word on what is saved.
 */
import { useEffect, useMemo, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
    AlertCircle, Banknote, CalendarDays, CheckCheck, CheckCircle2, FileSpreadsheet, FileText, Loader2,
    PiggyBank, Plus, Printer, Search, ShieldCheck, Trash2, TrendingUp, UserPlus, Users, UserX, Wallet, X,
} from "lucide-react";
import toast from "react-hot-toast";
import { payrollApi } from "@/lib/api";
import { downloadBlob, printPdfBlob } from "@/lib/file-export";
import { useAuthStore } from "@/stores";
import SharePdfButton from "@/components/admin/SharePdfButton";

type Money = "et" | "ot" | "wages" | "fare" | "housing_levy" | "nssf" | "shif" | "advance" | "loan" | "savings" | "paye";
type Quantity = "days_worked" | "sundays" | "et_hours" | "fare_days";
type Rate = "daily_rate" | "hour_rate" | "fare_rate" | "statutory_basic";
type Totals = Record<Money | "total" | "deductions" | "amount_due", number>;
type Row = Totals & Record<Rate, number> & Record<Quantity, number | null> & {
    entry_id: string; employee_id: string; period: string; name: string; phone: string | null;
    status: "active" | "on_leave" | "left"; paid_on: string | null; note: string | null;
};
type Month = { period: string; people: number; gross: number; net: number; advance: number; savings: number; statutory: number };
type Payroll = { period: string | null; periods: string[]; rows: Row[]; totals: Totals; history: Month[] };

const EARNINGS: [Money, string][] = [["et", "E.T"], ["ot", "O.T"], ["wages", "Wages"], ["fare", "Fare"]];
const DEDUCTIONS: [Money, string][] = [
    ["housing_levy", "Housing levy"], ["nssf", "NSSF"], ["shif", "SHIF"],
    ["advance", "Advance"], ["loan", "Loan"], ["savings", "Savings"], ["paye", "PAYE"],
];
const MONEY = [...EARNINGS, ...DEDUCTIONS];
const QUANTITIES: Quantity[] = ["days_worked", "sundays", "et_hours", "fare_days"];
const RATES: Rate[] = ["daily_rate", "hour_rate", "fare_rate", "statutory_basic"];
// The four parts of gross pay. Colours checked for colour-blind separation on this dark surface.
const PARTS = [
    { key: "net", label: "Net pay", color: "#1baf7a" },
    { key: "advance", label: "Advance & loan", color: "#c98500" },
    { key: "savings", label: "Savings", color: "#9085e9" },
    { key: "statutory", label: "Statutory", color: "#e0608f" },
] as const;
const HATCH = "repeating-linear-gradient(45deg, rgba(255,255,255,.22) 0 2px, transparent 2px 6px)";
const MINT = "#4ee6b0";

// Amounts arrive in cents; the pay sheet reads in whole shillings.
const whole = (cents: number) => Math.round(cents / 100).toLocaleString("en-KE");
const ksh = (cents: number) => `KSh ${whole(cents)}`;
const short = (cents: number) => new Intl.NumberFormat("en-KE", { notation: "compact", maximumFractionDigits: 1 }).format(cents / 100);
const cell = (cents: number) => (cents ? whole(cents) : "-");
const monthDate = (p: string) => new Date(Number(p.slice(0, 4)), Number(p.slice(5, 7)) - 1, 1);
const monthName = (p: string) => monthDate(p).toLocaleDateString("en-GB", { month: "long", year: "numeric" });
const nextMonth = (p: string) => {
    const d = monthDate(p);
    d.setMonth(d.getMonth() + 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
};
const initials = (name: string) => name.split(" ").map((w) => w[0]).slice(0, 2).join("").toUpperCase();
const errorText = (e: any) => {
    const d = e?.response?.data?.detail ?? e?.response?.data?.message;
    return typeof d === "string" ? d : "Couldn't save. Please try again.";
};

const card = "min-w-0 rounded-3xl border border-white/[.06] bg-[#141415] p-4 sm:p-5";
const pill = "flex items-center gap-1.5 rounded-full border border-white/10 bg-[#1b1c1e] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#26272a] disabled:opacity-50";
const mint = "flex items-center gap-1.5 rounded-full bg-[#4ee6b0] px-4 py-2.5 text-sm font-bold text-[#06231a] hover:bg-[#6ff0c2] disabled:opacity-50";

export default function PayrollPage() {
    const { user } = useAuthStore();
    const canEdit = user?.role === "super_admin" || user?.role === "director";
    const queryClient = useQueryClient();
    const [period, setPeriod] = useState<string>();
    const [openId, setOpenId] = useState<string | null>(null);
    const [dialog, setDialog] = useState<null | "create" | "move" | "person">(null);
    const [busy, setBusy] = useState<"" | "pdf" | "excel" | "print">("");

    const { data, isLoading, isError } = useQuery<Payroll>({
        queryKey: ["payroll", period ?? "latest"],
        queryFn: () => payrollApi.get(period).then((r) => r.data),
        placeholderData: keepPreviousData,
        refetchOnWindowFocus: true,
    });
    const refresh = () => queryClient.invalidateQueries({ queryKey: ["payroll"] });

    const markPaid = useMutation({
        mutationFn: (p: string) => payrollApi.markPaid(p),
        onSuccess: (r) => { toast.success(`${r.data.marked} marked as paid`); refresh(); },
        onError: (e) => toast.error(errorText(e)),
    });

    if (isError) return <div className="rounded-3xl bg-[#141415] p-10 text-center text-sm text-white">Couldn&apos;t load the payroll. Please try again.</div>;
    if (isLoading || !data) return <div className="h-96 animate-pulse rounded-3xl bg-[#141415]" />;

    const month = data.period;
    const rows = data.rows;
    const totals = data.totals;
    const at = data.history.findIndex((m) => m.period === month);
    const now = data.history[at];
    const before = at > 0 ? data.history[at - 1] : undefined;
    // A month with only a few lines entered would make the percentages meaningless.
    const partial = !!before && !!now && before.people < now.people / 2;
    const compare = partial ? undefined : before;
    const gap = partial ? `${monthName(before!.period)} has only ${before!.people} ${before!.people === 1 ? "entry" : "entries"}` : undefined;
    const unpaid = rows.filter((r) => r.total > 0 && !r.paid_on).length;
    const flagged = rows.filter((r) => r.note);
    const open = rows.find((r) => r.entry_id === openId) ?? null;

    async function file(kind: "pdf" | "excel" | "print") {
        if (!month) return;
        setBusy(kind);
        try {
            if (kind === "excel") downloadBlob(await payrollApi.excelBlob(month), `printex-payroll-${month}.xlsx`);
            else if (kind === "pdf") downloadBlob(await payrollApi.pdfBlob(month), `printex-payroll-${month}.pdf`);
            else printPdfBlob(await payrollApi.pdfBlob(month));
        } catch { toast.error("Couldn't prepare that file. Please try again."); }
        finally { setBusy(""); }
    }

    return (
        <div className="payroll-dark mx-auto max-w-[1500px] space-y-3 rounded-[28px] bg-[#0b0b0c] p-3 text-white sm:p-6" data-testid="payroll">
            <header className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                    <h1 className="text-2xl font-semibold sm:text-[28px]">Welcome back, {user?.full_name?.split(" ")[0]}</h1>
                    <p className="text-sm text-white/50">{month ? `Payroll for ${monthName(month)}` : "No payroll yet"}</p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    {month && (
                        <label className="relative">
                            <span className="sr-only">Month</span>
                            <CalendarDays size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-white/60" />
                            <select value={month} onChange={(e) => setPeriod(e.target.value)} aria-label="Month"
                                className="appearance-none rounded-full border border-white/10 py-2.5 pl-9 pr-4 text-sm">
                                {data.periods.map((p) => <option key={p} value={p}>{monthName(p)}</option>)}
                            </select>
                        </label>
                    )}
                    {canEdit && month && (
                        <button type="button" onClick={() => setDialog("create")} className={mint}><Plus size={16} /> Create Payroll</button>
                    )}
                </div>
            </header>

            {month && (
                <div className="flex flex-wrap items-center gap-2" data-testid="payroll-actions">
                    <button type="button" onClick={() => file("pdf")} disabled={!!busy} className={pill}>{busy === "pdf" ? <Loader2 size={13} className="animate-spin" /> : <FileText size={13} />} PDF</button>
                    <button type="button" onClick={() => file("excel")} disabled={!!busy} className={pill}>{busy === "excel" ? <Loader2 size={13} className="animate-spin" /> : <FileSpreadsheet size={13} />} Excel</button>
                    <button type="button" onClick={() => file("print")} disabled={!!busy} className={pill}>{busy === "print" ? <Loader2 size={13} className="animate-spin" /> : <Printer size={13} />} Print</button>
                    <SharePdfButton getPdf={() => payrollApi.pdfBlob(month)} filename={`printex-payroll-${month}.pdf`}
                        title={`Printex payroll - ${monthName(month)}`} className={`${pill} !border-[#4ee6b0]/40 !text-[#4ee6b0]`} />
                    {canEdit && (
                        <>
                            <span className="mx-1 hidden h-5 w-px bg-white/10 sm:block" />
                            <button type="button" onClick={() => setDialog("person")} className={pill}><UserPlus size={13} /> Add person</button>
                            <button type="button" onClick={() => { if (window.confirm(`Mark ${unpaid} people as paid for ${monthName(month)}?`)) markPaid.mutate(month); }}
                                disabled={!unpaid || markPaid.isPending} className={pill}><CheckCheck size={13} /> Mark all paid</button>
                            <button type="button" onClick={() => setDialog("move")} className={pill}><CalendarDays size={13} /> Change month</button>
                        </>
                    )}
                </div>
            )}

            {flagged.length > 0 && (
                <button type="button" onClick={() => setOpenId(flagged[0].entry_id)}
                    className="flex w-full items-start gap-2 rounded-2xl bg-[#c98500]/15 px-4 py-2.5 text-left text-xs text-[#ffd479]">
                    <AlertCircle size={15} className="mt-0.5 shrink-0" />
                    <span><b>{flagged[0].name}:</b> {flagged[0].note}{flagged.length > 1 ? ` (+${flagged.length - 1} more)` : ""}</span>
                </button>
            )}

            {/* Headline figures */}
            <section className="grid grid-cols-2 gap-y-4 border-y border-white/10 py-4 lg:grid-cols-4">
                <Stat icon={Users} label="Total employees" value={String(rows.length)} now={now?.people} before={compare?.people} note={gap} />
                <Stat icon={UserX} label="Employees on leave" value={String(rows.filter((r) => r.status === "on_leave").length)} note={`${rows.filter((r) => r.status === "active").length} active`} />
                <Stat icon={TrendingUp} label="Gross pay" value={ksh(totals.total ?? 0)} now={now?.gross} before={compare?.gross} note={gap} />
                <Stat icon={Wallet} label="Net pay (amount due)" value={ksh(totals.amount_due ?? 0)} now={now?.net} before={compare?.net} note={unpaid ? `${unpaid} not yet paid` : "all paid"} />
            </section>

            <div className="grid gap-3 xl:grid-cols-3 [&>*]:min-w-0">
                <MonthlyChart history={data.history} period={month} onPick={setPeriod} />
                <Split now={now} rows={rows} />
            </div>

            <div className="grid gap-3 xl:grid-cols-3 [&>*]:min-w-0">
                <Directory rows={rows} totals={totals} onOpen={setOpenId} />
                <Deductions rows={rows} totals={totals} />
            </div>

            {open && <Person key={open.entry_id} row={open} canEdit={canEdit} onClose={() => setOpenId(null)} onChanged={refresh} />}
            {dialog === "person" && month && <AddPerson period={month} onClose={() => setDialog(null)} onChanged={refresh} />}
            {(dialog === "create" || dialog === "move") && month && (
                <MonthDialog mode={dialog} current={month} latest={data.periods[0]} onClose={() => setDialog(null)}
                    onDone={(p) => { setPeriod(p); refresh(); setDialog(null); }} />
            )}
        </div>
    );
}

function Stat({ icon: Icon, label, value, now, before, note }: {
    icon: React.ElementType; label: string; value: string; now?: number; before?: number; note?: string;
}) {
    const change = now !== undefined && before ? ((now - before) / before) * 100 : null;
    return (
        <div className="min-w-0 px-1 sm:px-4 lg:border-l lg:border-white/10 lg:first:border-l-0">
            <p className="flex items-center gap-1.5 text-xs text-white/55"><Icon size={13} /> {label}</p>
            <p className="mt-1.5 truncate text-[22px] font-semibold tabular-nums sm:text-3xl" title={value}>{value}</p>
            <p className="mt-0.5 text-[11px] text-white/45">
                {change !== null && (
                    <span className={change >= 0 ? "text-[#4ee6b0]" : "text-[#ff7a6b]"}>{change >= 0 ? "+" : ""}{change.toFixed(1)}% </span>
                )}
                {change !== null ? "vs month before" : note ?? "no earlier month yet"}
            </p>
        </div>
    );
}

function MonthlyChart({ history, period, onPick }: { history: Month[]; period: string | null; onPick: (p: string) => void }) {
    const year = (period ?? new Date().toISOString()).slice(0, 4);
    const [hover, setHover] = useState<string | null>(null);
    const months = Array.from({ length: 12 }, (_, i) => {
        const key = `${year}-${String(i + 1).padStart(2, "0")}`;
        return { key, label: monthDate(key).toLocaleDateString("en-GB", { month: "short" }).slice(0, 3), data: history.find((m) => m.period === key) };
    });
    const max = Math.max(1, ...months.map((m) => m.data?.gross ?? 0));
    const tip = months.find((m) => m.key === (hover ?? period))?.data;
    return (
        <section className={`${card} xl:col-span-2`} data-testid="payroll-chart">
            <div className="flex flex-wrap items-start justify-between gap-2">
                <h2 className="text-base font-semibold">Payroll by month · {year}</h2>
                <ul className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-white/70">
                    {PARTS.map((p) => <li key={p.key} className="flex items-center gap-1.5"><i className="h-2.5 w-2.5 rounded-full" style={{ background: p.color }} />{p.label}</li>)}
                </ul>
            </div>
            <p className="mt-2 min-h-[2.5rem] text-xs text-white/60" aria-live="polite">
                {tip ? (
                    <><b className="text-white">{monthName(tip.period)}:</b> gross {ksh(tip.gross)} · {PARTS.map((p) => `${p.label.toLowerCase()} ${ksh(tip[p.key])}`).join(" · ")}</>
                ) : "No payroll for this month."}
            </p>
            <div className="mt-2 flex h-52 items-end gap-1 sm:gap-2.5">
                {months.map((m) => (
                    <button key={m.key} type="button" disabled={!m.data} onClick={() => onPick(m.key)}
                        onMouseEnter={() => m.data && setHover(m.key)} onMouseLeave={() => setHover(null)}
                        aria-label={m.data ? `${monthName(m.key)}: gross ${ksh(m.data.gross)}` : `${monthName(m.key)}: no payroll`}
                        className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1.5">
                        {m.data ? (
                            <>
                                <span className="text-[10px] font-semibold tabular-nums text-white/80">{short(m.data.gross)}</span>
                                <span className={`flex w-full max-w-[44px] flex-col-reverse gap-[3px] ${m.key === period ? "" : "opacity-60"}`}
                                    style={{ height: `${(m.data.gross / max) * 78}%` }}>
                                    {PARTS.map((p) => m.data![p.key] > 0 && (
                                        <span key={p.key} className="min-h-[6px] w-full rounded-lg" style={{ flexGrow: m.data![p.key], flexBasis: 0, background: `${HATCH}, ${p.color}` }} />
                                    ))}
                                </span>
                            </>
                        ) : <span className="h-1.5 w-full max-w-[44px] rounded-full bg-white/[.07]" />}
                        <span className={`w-full max-w-[44px] truncate rounded-full py-1 text-center text-[10px] ${m.key === period ? "bg-white text-black" : "bg-white/[.06] text-white/60"}`}>{m.label}</span>
                    </button>
                ))}
            </div>
        </section>
    );
}

function Split({ now, rows }: { now?: Month; rows: Row[] }) {
    const gross = now?.gross ?? 0;
    const R = 70, C = 2 * Math.PI * R;
    let start = 0;
    // Deductions entered for people with no pay this month aren't part of gross.
    const outside = rows.filter((r) => r.total <= 0).reduce((s, r) => s + r.deductions, 0);
    return (
        <section className={card} data-testid="payroll-split">
            <h2 className="text-base font-semibold">Where the pay goes</h2>
            <div className="relative mx-auto mt-3 h-44 w-44">
                <svg viewBox="0 0 180 180" className="h-full w-full -rotate-90" role="img" aria-label="Share of gross pay">
                    <circle cx="90" cy="90" r={R} fill="none" stroke="rgba(255,255,255,.07)" strokeWidth="24" />
                    {now && gross > 0 && PARTS.map((p) => {
                        const length = (Math.max(0, now[p.key]) / gross) * C;
                        const dash = Math.max(0, length - 3);
                        const el = <circle key={p.key} cx="90" cy="90" r={R} fill="none" stroke={p.color} strokeWidth="24" strokeDasharray={`${dash} ${C - dash}`} strokeDashoffset={-start} />;
                        start += length;
                        return el;
                    })}
                </svg>
                <div className="absolute inset-0 flex flex-col items-center justify-center">
                    <p className="text-[11px] text-white/50">Gross</p>
                    <p className="text-lg font-semibold tabular-nums">KSh {short(gross)}</p>
                </div>
            </div>
            <ul className="mt-4 space-y-1.5">
                {PARTS.map((p) => (
                    <li key={p.key} className="flex items-center gap-2 text-xs">
                        <i className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: p.color }} />
                        <span className="text-white/70">{p.label}</span>
                        <b className="ml-auto tabular-nums">{ksh(now?.[p.key] ?? 0)}</b>
                        <span className="w-9 text-right tabular-nums text-white/45">{gross ? Math.round(((now?.[p.key] ?? 0) / gross) * 100) : 0}%</span>
                    </li>
                ))}
            </ul>
            {outside >= 100 && <p className="mt-3 text-[11px] text-white/45">Not included: {ksh(outside)} of deductions entered for people with no pay this month.</p>}
        </section>
    );
}

function Avatar({ name }: { name: string }) {
    return <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white/10 text-xs font-bold">{initials(name)}</span>;
}

function StatusPill({ status }: { status: Row["status"] }) {
    const [label, cls] = status === "active" ? ["Active", "bg-[#dff8ec] text-[#06603f]"] : status === "on_leave" ? ["On leave", "bg-[#ffeccc] text-[#8a4b00]"] : ["Left", "bg-white/10 text-white/70"];
    return <span className={`whitespace-nowrap rounded-full px-2.5 py-0.5 text-[11px] font-bold ${cls}`}>{label}</span>;
}

function PayPill({ row }: { row: Row }) {
    if (row.total <= 0) return <span className="whitespace-nowrap text-[11px] text-white/40">No pay</span>;
    return row.paid_on
        ? <span className="flex items-center gap-1 whitespace-nowrap text-[11px] font-semibold text-[#4ee6b0]"><CheckCircle2 size={12} /> Paid</span>
        : <span className="whitespace-nowrap text-[11px] font-semibold text-[#ffd479]">Pending</span>;
}

function Directory({ rows, totals, onOpen }: { rows: Row[]; totals: Totals; onOpen: (id: string) => void }) {
    const [view, setView] = useState<"directory" | "sheet">("directory");
    const [q, setQ] = useState("");
    const needle = q.trim().toLowerCase();
    const list = useMemo(() => rows.filter((r) => !needle || `${r.name} ${r.phone ?? ""}`.toLowerCase().includes(needle)), [rows, needle]);
    return (
        <section className={`${card} xl:col-span-2`}>
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex gap-1 rounded-full bg-white/[.06] p-1 text-xs font-semibold">
                    {(["directory", "sheet"] as const).map((v) => (
                        <button key={v} type="button" onClick={() => setView(v)} aria-pressed={view === v}
                            className={`rounded-full px-3.5 py-1.5 ${view === v ? "bg-white text-black" : "text-white/70"}`}>
                            {v === "directory" ? "Employee directory" : "Pay sheet"}
                        </button>
                    ))}
                </div>
                <label className="relative w-full sm:w-64">
                    <span className="sr-only">Search employees</span>
                    <Search size={14} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-white/40" />
                    <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search employees" className="w-full rounded-full border border-white/10 py-2 pl-9 pr-4 text-sm outline-none focus:border-[#4ee6b0]" />
                </label>
            </div>

            {list.length === 0 ? <p className="py-10 text-center text-sm text-white/50">No one matches that.</p> : view === "directory" ? (
                <>
                    {/* Phones: one card per person */}
                    <ul className="mt-3 divide-y divide-white/[.07] md:hidden">
                        {list.map((r) => (
                            <li key={r.entry_id}>
                                <button type="button" onClick={() => onOpen(r.entry_id)} className="flex w-full items-center gap-3 py-3 text-left">
                                    <Avatar name={r.name} />
                                    <span className="min-w-0 flex-1">
                                        <span className="block truncate text-sm font-semibold">{r.name}</span>
                                        <span className="block text-[11px] text-white/45">{r.phone}</span>
                                    </span>
                                    <span className="flex shrink-0 flex-col items-end gap-0.5">
                                        <b className="text-sm tabular-nums">{ksh(r.amount_due)}</b>
                                        {r.status === "active" ? <PayPill row={r} /> : <StatusPill status={r.status} />}
                                    </span>
                                </button>
                            </li>
                        ))}
                    </ul>
                    <div className="mt-3 hidden overflow-x-auto md:block">
                        <table className="w-full text-sm">
                            <thead>
                                <tr className="text-left text-[11px] text-white/45">
                                    <th className="py-2 pr-3 font-medium">Name</th>
                                    <th className="px-2 py-2 text-right font-medium">Gross</th>
                                    <th className="px-2 py-2 text-right font-medium">Deductions</th>
                                    <th className="px-2 py-2 text-right font-medium">Amount due</th>
                                    <th className="px-3 py-2 font-medium">Status</th>
                                    <th className="py-2 font-medium">Payment</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-white/[.07]">
                                {list.map((r) => (
                                    <tr key={r.entry_id} onClick={() => onOpen(r.entry_id)} className="cursor-pointer hover:bg-white/[.04]">
                                        <td className="py-2.5 pr-3">
                                            <button type="button" className="flex items-center gap-3 text-left">
                                                <Avatar name={r.name} />
                                                <span><span className="block font-semibold">{r.name}</span><span className="block text-[11px] text-white/45">{r.phone}</span></span>
                                            </button>
                                        </td>
                                        <td className="px-2 text-right tabular-nums">{cell(r.total)}</td>
                                        <td className="px-2 text-right tabular-nums text-white/60">{cell(r.deductions)}</td>
                                        <td className="px-2 text-right font-semibold tabular-nums">{cell(r.amount_due)}</td>
                                        <td className="px-3"><StatusPill status={r.status} /></td>
                                        <td><PayPill row={r} /></td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </>
            ) : (
                <>
                    <div className="mt-2 overflow-x-auto" data-testid="pay-sheet">
                        <table className="w-full min-w-[1150px] text-xs">
                            <thead>
                                <tr className="text-right text-white/50">
                                    <th className="sticky left-0 z-10 bg-[#141415] py-2 pr-3 text-left font-medium">Name</th>
                                    {EARNINGS.map(([k, l]) => <th key={k} className="px-2 font-medium">{l}</th>)}
                                    <th className="px-2 font-medium">Total</th>
                                    {DEDUCTIONS.map(([k, l]) => <th key={k} className="px-2 font-medium">{l}</th>)}
                                    <th className="px-2 font-medium">Amount due</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-white/[.07] text-right tabular-nums">
                                {list.map((r) => (
                                    <tr key={r.entry_id} onClick={() => onOpen(r.entry_id)} className="cursor-pointer hover:bg-white/[.04]">
                                        <td className="sticky left-0 z-10 whitespace-nowrap bg-[#141415] py-2.5 pr-3 text-left font-semibold">{r.name}</td>
                                        {EARNINGS.map(([k]) => (
                                            <td key={k} className="px-2">
                                                {cell(r[k])}
                                                {r[k] > 0 && workings(r)[k] && <span className="block whitespace-nowrap text-[10px] text-white/40">{workings(r)[k]}</span>}
                                            </td>
                                        ))}
                                        <td className="px-2 font-semibold">{cell(r.total)}</td>
                                        {DEDUCTIONS.map(([k]) => <td key={k} className="px-2">{cell(r[k])}</td>)}
                                        <td className="px-2 font-semibold" style={{ color: MINT }}>{cell(r.amount_due)}</td>
                                    </tr>
                                ))}
                            </tbody>
                            {!needle && (
                                <tfoot className="border-t border-white/20 text-right font-bold tabular-nums">
                                    <tr>
                                        <td className="sticky left-0 z-10 bg-[#141415] py-2.5 text-left">TOTAL</td>
                                        {EARNINGS.map(([k]) => <td key={k} className="px-2">{cell(totals[k])}</td>)}
                                        <td className="px-2">{cell(totals.total)}</td>
                                        {DEDUCTIONS.map(([k]) => <td key={k} className="px-2">{cell(totals[k])}</td>)}
                                        <td className="px-2" style={{ color: MINT }}>{cell(totals.amount_due)}</td>
                                    </tr>
                                </tfoot>
                            )}
                        </table>
                    </div>
                </>
            )}
        </section>
    );
}

function Deductions({ rows, totals }: { rows: Row[]; totals: Totals }) {
    const icons: Partial<Record<Money, React.ElementType>> = { advance: Banknote, loan: Banknote, savings: PiggyBank };
    return (
        <section className={card}>
            <div className="flex items-baseline justify-between gap-2">
                <h2 className="text-base font-semibold">Deductions</h2>
                <b className="text-sm tabular-nums">{ksh(totals.deductions ?? 0)}</b>
            </div>
            <ul className="mt-2 divide-y divide-white/[.07]">
                {DEDUCTIONS.map(([key, label]) => {
                    const Icon = icons[key] ?? ShieldCheck;
                    const people = rows.filter((r) => r[key] > 0).length;
                    return (
                        <li key={key} className="flex items-center gap-3 py-3">
                            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white/[.07]"><Icon size={15} /></span>
                            <span className="min-w-0 flex-1">
                                <span className="block text-sm font-semibold">{label}</span>
                                <span className="block text-[11px] text-white/45">{people} {people === 1 ? "person" : "people"}</span>
                            </span>
                            <b className="shrink-0 text-sm tabular-nums">{ksh(totals[key] ?? 0)}</b>
                        </li>
                    );
                })}
            </ul>
        </section>
    );
}

function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
    useEffect(() => {
        const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
        window.addEventListener("keydown", esc);
        return () => window.removeEventListener("keydown", esc);
    }, [onClose]);
    return (
        <div className="fixed inset-0 z-[60] flex items-end justify-center bg-black/70 sm:items-center sm:p-4" onClick={onClose}>
            <div role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}
                className="max-h-[92dvh] w-full max-w-lg overflow-y-auto rounded-t-3xl border border-white/10 bg-[#141415] p-4 text-white sm:rounded-3xl sm:p-5">
                <div className="mb-3 flex items-center justify-between gap-3">
                    <h3 className="min-w-0 truncate text-lg font-semibold">{title}</h3>
                    <button type="button" onClick={onClose} aria-label="Close" className="rounded-full bg-white/10 p-1.5"><X size={16} /></button>
                </div>
                {children}
            </div>
        </div>
    );
}

const field = "w-full rounded-xl border border-white/10 px-3 py-2 text-sm outline-none focus:border-[#4ee6b0]";
const toCents = (text: string) => Math.round(Number(text || 0) * 100);
const fromCents = (c: number) => (c ? String(c / 100) : "");

function Field({ label, children }: { label: string; children: React.ReactNode }) {
    return <label className="block"><span className="mb-1 block text-[11px] text-white/55">{label}</span>{children}</label>;
}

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

type Values = Record<string, string>;
const exact = (cents: number) => (cents / 100).toLocaleString("en-KE", { maximumFractionDigits: 2 });
const quantity = (text?: string) => (text === undefined || text === "" ? null : Number(text));

// What the form adds up to. "auto" marks the amounts worked out from other fields.
function work(v: Values) {
    const amount = Object.fromEntries(MONEY.map(([k]) => [k, toCents(v[k])])) as Record<Money, number>;
    const auto = new Set<Money>();
    const put = (k: Money, cents: number) => { amount[k] = Math.round(cents); auto.add(k); };
    const rate = toCents(v.daily_rate);
    const days = quantity(v.days_worked), sundays = quantity(v.sundays), hours = quantity(v.et_hours), fares = quantity(v.fare_days);
    if (rate && days !== null) put("wages", days * rate);
    if (rate && sundays !== null) put("ot", sundays * rate * 2);
    if (hours !== null) put("et", hours * toCents(v.hour_rate));
    if (fares !== null) put("fare", fares * toCents(v.fare_rate));
    const basic = toCents(v.statutory_basic);
    if (basic) Object.entries(statutory(basic)).forEach(([k, c]) => put(k as Money, c));
    const total = EARNINGS.reduce((s, [k]) => s + amount[k], 0);
    const less = DEDUCTIONS.reduce((s, [k]) => s + amount[k], 0);
    return { amount, auto, total, less, due: total ? Math.round((total - less) / 100) * 100 : 0 };
}

// The same sums written out, as on the pay slip.
function workings(r: Row): Partial<Record<Money, string>> {
    const out: Partial<Record<Money, string>> = {};
    if (r.daily_rate && r.days_worked !== null) out.wages = `${r.days_worked} days × ${exact(r.daily_rate)}`;
    if (r.daily_rate && r.sundays !== null) out.ot = `${r.sundays} Sun × ${exact(r.daily_rate)} × 2`;
    if (r.et_hours !== null) out.et = `${r.et_hours} hrs × ${exact(r.hour_rate)}`;
    if (r.fare_days !== null) out.fare = `${r.fare_days} days × ${exact(r.fare_rate)}`;
    if (r.statutory_basic) {
        const basic = exact(r.statutory_basic);
        Object.assign(out, { housing_levy: `1.5% of ${basic}`, nssf: `6% of ${basic}`, shif: `2.75% of ${basic}`, paye: `on ${basic}, less 2,400 relief` });
    }
    return out;
}

const formValues = (row?: Row): Values => ({
    ...Object.fromEntries(MONEY.map(([k]) => [k, fromCents(row?.[k] ?? 0)])),
    ...Object.fromEntries(QUANTITIES.map((k) => [k, row?.[k] == null ? "" : String(row[k])])),
    ...Object.fromEntries(RATES.map((k) => [k, fromCents(row?.[k] ?? 0)])),
    ...(row ? {} : { hour_rate: "150", fare_rate: "200" }),
});

const formPayload = (v: Values) => ({
    ...work(v).amount,
    ...Object.fromEntries(QUANTITIES.map((k) => [k, quantity(v[k])])),
    ...Object.fromEntries(RATES.map((k) => [k, toCents(v[k])])),
});

const STATUTORY: [Money, string][] = [["housing_levy", "Housing levy 1.5%"], ["nssf", "NSSF 6%"], ["shif", "SHIF 2.75%"], ["paye", "PAYE"]];

/** The pay slip as a form: quantity × rate = amount, then what comes off. */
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
    return (
        <div className="space-y-3">
            <fieldset className="space-y-2">
                <legend className={legend}>Earnings (KSh)</legend>
                {line("Days worked × day rate", "wages", "days_worked", "Days", input("daily_rate", "Day rate", "Day rate"))}
                {line("Sundays × day rate × 2 (O.T)", "ot", "sundays", "Sundays",
                    <span className="block truncate px-1 text-center text-sm tabular-nums text-white/60">{exact(toCents(values.daily_rate) * 2)}</span>)}
                {line("Extra-time hours × rate (E.T)", "et", "et_hours", "Hours", input("hour_rate", "Hour rate", "Rate"))}
                {line("Fare days × rate", "fare", "fare_days", "Fare days", input("fare_rate", "Fare rate", "Rate"))}
                <p className="flex justify-between border-t border-white/10 pt-2 text-sm font-semibold"><span>Gross</span><span className="tabular-nums">{exact(w.total)}</span></p>
            </fieldset>
            <fieldset>
                <legend className={legend}>Less</legend>
                <div className="grid grid-cols-3 gap-2">
                    <Field label="Advance">{input("advance", "Advance")}</Field>
                    <Field label="Loan">{input("loan", "Loan")}</Field>
                    <Field label="Savings">{input("savings", "Savings")}</Field>
                </div>
            </fieldset>
            <fieldset className="space-y-2">
                <legend className={legend}>Statutory deductions</legend>
                <Field label="Basic pay they are worked on (empty = type the amounts yourself)">{input("statutory_basic", "Statutory basic")}</Field>
                <div className="grid grid-cols-2 gap-2">
                    {STATUTORY.map(([k, l]) => <Field key={k} label={l}>{result(k, l)}</Field>)}
                </div>
            </fieldset>
        </div>
    );
}

function Person({ row, canEdit, onClose, onChanged }: { row: Row; canEdit: boolean; onClose: () => void; onChanged: () => void }) {
    const [values, setValues] = useState<Values>(() => formValues(row));
    const [name, setName] = useState(row.name);
    const [phone, setPhone] = useState(row.phone ?? "");
    const [status, setStatus] = useState(row.status);
    const [paid, setPaid] = useState(!!row.paid_on);
    const [note, setNote] = useState(row.note ?? "");

    const { total, less, due } = work(values);

    const save = useMutation({
        mutationFn: () => payrollApi.updateEntry(row.entry_id, {
            ...formPayload(values),
            name: name.trim(), phone: phone.trim(), status, paid, note: note.trim(),
        }),
        onSuccess: () => { toast.success("Saved"); onChanged(); onClose(); },
        onError: (e) => toast.error(errorText(e)),
    });
    const remove = useMutation({
        mutationFn: () => payrollApi.removeEntry(row.entry_id),
        onSuccess: () => { toast.success(`${row.name} removed from ${monthName(row.period)}`); onChanged(); onClose(); },
        onError: (e) => toast.error(errorText(e)),
    });

    const slip = `payslip-${row.name.replace(/[^\w]+/g, "-").toLowerCase()}-${row.period}.pdf`;
    const slipButtons = (
        <div className="flex flex-wrap gap-2">
            <button type="button" className={pill} onClick={async () => {
                try { downloadBlob(await payrollApi.payslipBlob(row.entry_id), slip); } catch { toast.error("Couldn't prepare the payslip"); }
            }}><FileText size={13} /> Payslip PDF</button>
            <SharePdfButton getPdf={() => payrollApi.payslipBlob(row.entry_id)} filename={slip} label="Share payslip"
                title={`Payslip - ${row.name} - ${monthName(row.period)}`} className={`${pill} !border-[#4ee6b0]/40 !text-[#4ee6b0]`} />
        </div>
    );

    return (
        <Sheet title={row.name} onClose={onClose}>
            <div className="space-y-4" data-testid="payroll-person">
                <p className="text-xs text-white/50">{row.phone} · {monthName(row.period)}</p>
                {row.note && <p className="rounded-xl bg-[#c98500]/15 px-3 py-2 text-xs text-[#ffd479]">{row.note}</p>}
                <div className="flex items-end justify-between rounded-2xl bg-white/[.06] px-4 py-3">
                    <span className="text-xs text-white/60">Total {ksh(total)}<br />Deductions {ksh(less)}</span>
                    <span className="text-right"><span className="block text-[11px] text-white/50">Amount due</span><b className="text-2xl tabular-nums" style={{ color: MINT }}>{ksh(due)}</b></span>
                </div>
                {slipButtons}
                {canEdit ? (
                    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (!name.trim()) { toast.error("Type the person's name"); return; } save.mutate(); }}>
                        <PayForm values={values} set={(k, v) => setValues((s) => ({ ...s, [k]: v }))} />
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                            <Field label="Name"><input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} className={field} /></Field>
                            <Field label="Phone"><input value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={30} inputMode="tel" className={field} /></Field>
                            <Field label="Status">
                                <select value={status} onChange={(e) => setStatus(e.target.value as Row["status"])} className={field}>
                                    <option value="active">Active</option>
                                    <option value="on_leave">On leave</option>
                                    <option value="left">Left the company</option>
                                </select>
                            </Field>
                        </div>
                        <Field label="Note"><input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} className={field} /></Field>
                        <label className="flex items-center gap-2 !text-sm !text-white"><input type="checkbox" checked={paid} onChange={(e) => setPaid(e.target.checked)} /> Paid</label>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <button type="button" disabled={remove.isPending} className="flex items-center gap-1.5 text-xs font-semibold text-[#ff7a6b]"
                                onClick={() => { if (window.confirm(`Remove ${row.name} from ${monthName(row.period)}?`)) remove.mutate(); }}>
                                <Trash2 size={13} /> Remove from this month
                            </button>
                            <button type="submit" disabled={save.isPending} className={mint}>{save.isPending && <Loader2 size={14} className="animate-spin" />} Save changes</button>
                        </div>
                    </form>
                ) : (
                    <dl className="text-sm">
                        {MONEY.map(([k, l]) => (
                            <div key={k} className="flex items-baseline justify-between gap-3 border-b border-white/[.07] py-1.5">
                                <dt className="min-w-0 text-white/55">{l}{workings(row)[k] && <span className="block text-[11px] text-white/35">{workings(row)[k]}</span>}</dt>
                                <dd className="shrink-0 tabular-nums">{cell(row[k])}</dd>
                            </div>
                        ))}
                    </dl>
                )}
            </div>
        </Sheet>
    );
}

function AddPerson({ period, onClose, onChanged }: { period: string; onClose: () => void; onChanged: () => void }) {
    const [name, setName] = useState("");
    const [phone, setPhone] = useState("");
    const [values, setValues] = useState<Values>(() => formValues());
    const add = useMutation({
        mutationFn: () => payrollApi.addPerson({
            period, name: name.trim(), phone: phone.trim() || null,
            ...formPayload(values),
        }),
        onSuccess: () => { toast.success(`${name.trim()} added`); onChanged(); onClose(); },
        onError: (e) => toast.error(errorText(e)),
    });
    return (
        <Sheet title={`Add a person · ${monthName(period)}`} onClose={onClose}>
            <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (!name.trim()) { toast.error("Type the person's name"); return; } add.mutate(); }}>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <Field label="Name"><input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} className={field} autoFocus /></Field>
                    <Field label="Phone"><input value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={30} inputMode="tel" className={field} /></Field>
                </div>
                <PayForm values={values} set={(k, v) => setValues((s) => ({ ...s, [k]: v }))} />
                <div className="flex justify-end"><button type="submit" disabled={add.isPending} className={mint}><UserPlus size={15} /> Add to payroll</button></div>
            </form>
        </Sheet>
    );
}

function MonthDialog({ mode, current, latest, onClose, onDone }: {
    mode: "create" | "move"; current: string; latest: string; onClose: () => void; onDone: (period: string) => void;
}) {
    const [value, setValue] = useState(mode === "create" ? nextMonth(latest) : current);
    const run = useMutation({
        mutationFn: () => (mode === "create" ? payrollApi.createPeriod(value) : payrollApi.movePeriod(current, value)),
        onSuccess: () => { toast.success(mode === "create" ? `Payroll for ${monthName(value)} created` : `Moved to ${monthName(value)}`); onDone(value); },
        onError: (e) => toast.error(errorText(e)),
    });
    return (
        <Sheet title={mode === "create" ? "Create payroll" : "Change month"} onClose={onClose}>
            <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (value) run.mutate(); }}>
                <p className="text-sm text-white/60">
                    {mode === "create"
                        ? "Day rates, loan, savings and statutory figures are copied from the latest month. Days, Sundays, extra time, fare and advance start at zero: open each person to fill them in."
                        : `File the ${monthName(current)} payroll under a different month.`}
                </p>
                <Field label="Month"><input type="month" value={value} onChange={(e) => setValue(e.target.value)} required className={field} /></Field>
                <div className="flex justify-end">
                    <button type="submit" disabled={run.isPending || !value || (mode === "move" && value === current)} className={mint}>
                        {run.isPending && <Loader2 size={14} className="animate-spin" />} {mode === "create" ? "Create" : "Move"}
                    </button>
                </div>
            </form>
        </Sheet>
    );
}
