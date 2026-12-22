"use client";
/**
 * Payroll. The first screen lists every saved month. Opening one shows the
 * people to fill in, a preview of the sheet, and Finalise / Share. A draft can
 * be changed, started again or deleted; a finalised one is locked until it is
 * reopened. Every staff role can view and share; only a director or the
 * administrator can change anything (the API enforces that too).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
    ArrowLeft, BarChart3, CalendarCheck2, CalendarDays, CheckCheck, CheckCircle2, ChevronRight, Eye, FileSpreadsheet, FileText, Loader2, Lock,
    Banknote, HandCoins, HeartHandshake, LockOpen, PiggyBank, Plus, Printer, RotateCcw, Search, Trash2, UserPlus, Users, Wallet,
} from "lucide-react";
import toast from "react-hot-toast";
import { payrollApi } from "@/lib/api";
import { downloadBlob, printPdfBlob } from "@/lib/file-export";
import { useAuthStore } from "@/stores";
import SharePdfButton from "@/components/admin/SharePdfButton";
import LedgerPage from "./Ledger";
import Welfare from "./Welfare";
import PersonPanel from "./PersonPanel";
import TimesheetPage from "./TimesheetPage";
import Preview from "./Preview";
import Statistics, { MonthStatistics } from "./Statistics";
import Timesheet from "./Timesheet";
import {
    Field, NumInput, Sheet, StatusChip, card, errorText, exact, field, ksh, mint, monthKey, monthName, pill,
    plural, type Payroll, type Row, type Saved,
} from "./pay";

const inAddress = (key: string) => (typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get(key));
type View = "people" | "timesheet" | "statistics" | "preview";
// The timesheet is set aside for now: the payroll is worked out from the days,
// overtime hours and extra hours typed on each person, and never needs a timesheet.
// Everything for it is still in the code (Timesheet.tsx and the API) - set this
// to true to bring its tab and buttons back.
const SHOW_TIMESHEET = false;
const asView = (v: string | null): View => ((SHOW_TIMESHEET && v === "timesheet") || v === "statistics" || v === "preview" ? v : "people");

// The payroll area has four pages of its own. The page stays in the address (?section=).
type Section = "payroll" | "timesheet" | "advances" | "loans" | "savings" | "welfare";
const SECTIONS = [["payroll", "Payroll", Wallet], ["timesheet", "Timesheet", CalendarCheck2], ["advances", "Advances", Banknote], ["loans", "Loans", HandCoins], ["savings", "Savings", PiggyBank], ["welfare", "Welfare", HeartHandshake]] as const;
const asSection = (v: string | null): Section => (v === "timesheet" || v === "advances" || v === "loans" || v === "savings" || v === "welfare" ? v : "payroll");

function SectionNav({ section, onPick }: { section: Section; onPick: (s: Section) => void }) {
    return (
        <nav aria-label="Payroll pages" className="grid grid-cols-6 gap-1 rounded-2xl bg-white/[.06] p-1 text-sm font-semibold sm:flex sm:w-fit sm:rounded-full">
            {SECTIONS.map(([key, label, Icon]) => (
                <button key={key} type="button" onClick={() => onPick(key)} aria-current={section === key ? "page" : undefined}
                    className={`flex min-h-[48px] min-w-0 flex-col items-center justify-center gap-0.5 rounded-2xl border-2 px-1 py-1.5 text-[11px] sm:min-h-0 sm:flex-row sm:gap-1.5 sm:rounded-full sm:px-4 sm:text-sm ${section === key ? "border-[#4ee6b0] bg-white text-black" : "border-transparent text-white/70"}`}>
                    <Icon size={15} aria-hidden /> <span className="max-w-full truncate">{section === key && <span aria-hidden="true">✓ </span>}{label}</span>
                </button>
            ))}
        </nav>
    );
}

export default function PayrollPage() {
    const { user } = useAuthStore();
    const role = String(user?.role ?? "").toLowerCase();
    const canEdit = role === "super_admin" || role === "director" || role === "secretary";
    const queryClient = useQueryClient();
    const [open, setOpen] = useState<string | null>(null);
    const [startView, setStartView] = useState<View>("people");
    const [creating, setCreating] = useState<string | null>(null);

    // The month stays in the address, so a refresh (or a link from the assistant) opens it.
    const [section, setSection] = useState<Section>("payroll");
    useEffect(() => { setStartView(asView(inAddress("view"))); setOpen(inAddress("month")); setSection(asSection(inAddress("section"))); }, []);
    const goSection = (next: Section) => {
        setSection(next);
        setOpen(null);
        window.history.replaceState(window.history.state, "", next === "payroll" ? window.location.pathname : `?section=${next}`);
    };
    const show = useCallback((period: string | null, view: View = "people") => {
        setSection("payroll");
        setStartView(view);
        setOpen(period);
        const query = period ? `?month=${period}${view === "people" ? "" : `&view=${view}`}` : window.location.pathname;
        window.history.replaceState(window.history.state, "", query);
    }, []);

    const { data, isLoading, isError } = useQuery<Payroll>({
        queryKey: ["payroll", open ?? "list"],
        queryFn: () => payrollApi.get(open ?? undefined).then((r) => r.data),
        placeholderData: keepPreviousData,
        refetchOnWindowFocus: true,
    });
    const refresh = useCallback(() => queryClient.invalidateQueries({ queryKey: ["payroll"] }), [queryClient]);

    const remove = useMutation({
        mutationFn: (period: string) => payrollApi.deletePeriod(period),
        onSuccess: (_r, period) => { toast.success(`${monthName(period)} payroll deleted`); show(null); refresh(); },
        onError: (e) => toast.error(errorText(e)),
    });
    const askDelete = (s: Saved) => {
        const warning = s.status === "final" ? "It has been finalised. " : "";
        if (window.confirm(`Delete the ${monthName(s.period)} payroll? ${warning}Everything filled in for that month is removed. Staff names stay.`)) remove.mutate(s.period);
    };

    const shell = "payroll-dark mx-auto max-w-[1200px] space-y-3 rounded-[28px] bg-[#0b0b0c] p-3 text-white sm:p-6";
    const nav = <SectionNav section={section} onPick={goSection} />;

    // Loans and Savings read their own figures, so they do not wait for the month list.
    if (section === "welfare") return <div className={shell} data-testid="payroll">{nav}<Welfare /></div>;
    if (section === "advances" || section === "loans" || section === "savings") {
        const kind = section === "advances" ? "advance" : section === "loans" ? "loan" : "savings";
        return <div className={shell} data-testid="payroll">{nav}<LedgerPage key={section} kind={kind} /></div>;
    }

    if (isError) return <div className="rounded-3xl bg-[#141415] p-10 text-center text-sm text-white">Couldn&apos;t load the payroll. Please try again.</div>;
    if (isLoading || !data) return <div className="h-96 animate-pulse rounded-3xl bg-[#141415]" />;

    if (section === "timesheet") {
        return (
            <div className={shell} data-testid="payroll">
                {nav}
                <TimesheetPage payrolls={data.payrolls} canEdit={canEdit} onCreate={() => { goSection("payroll"); setCreating(""); }} />
            </div>
        );
    }

    const current = open && data.current?.period === open ? data.current : null;

    return (
        <div className={shell} data-testid="payroll">
            {nav}
            {current ? (
                <OpenPayroll key={current.period} saved={current} data={data} canEdit={canEdit} startView={startView} onBack={() => show(null)} onMoved={show}
                    onDelete={() => askDelete(current)} refresh={refresh} onNew={() => setCreating(nextFreeMonth(current.period, data.payrolls.map((p) => p.period)))} />
            ) : (
                <SavedList payrolls={data.payrolls} canEdit={canEdit} onOpen={show} onDelete={askDelete} onNew={setCreating} />
            )}
            {creating !== null && <NewPayroll month={creating} taken={data.payrolls.map((p) => p.period)} onClose={() => setCreating(null)}
                onDone={(p) => { setCreating(null); refresh(); show(p); }} />}
        </div>
    );
}

/** The first month after `from` that has no payroll yet, as YYYY-MM. */
function nextFreeMonth(from: string, taken: string[]): string {
    const [y, m] = from.split("-").map(Number);
    const d = new Date(y, m - 1, 1);
    do { d.setMonth(d.getMonth() + 1); } while (taken.includes(monthKey(d)));
    return monthKey(d);
}

function SavedList({ payrolls, canEdit, onOpen, onDelete, onNew }: {
    payrolls: Saved[]; canEdit: boolean; onOpen: (p: string, view?: View) => void; onDelete: (s: Saved) => void; onNew: (month: string) => void;
}) {
    const steps = ["Create the month's payroll", "Fill in days, leave and advance", "Preview, then finalise", "Share, print or download"];
    return (
        <>
            <header className="flex flex-wrap items-center justify-between gap-3">
                <div>
                    <h1 className="text-2xl font-semibold sm:text-[28px]">Payroll</h1>
                    <p className="text-sm text-white/50">Every payroll you create is saved here.</p>
                </div>
                {canEdit && <button type="button" onClick={() => onNew("")} className={mint}><Plus size={16} /> New payroll</button>}
            </header>
            {!canEdit && <p className="rounded-2xl bg-[#ffb648]/15 px-4 py-2.5 text-xs text-[#ffcf80]" role="status">
                This account can only view payrolls. Only a secretary, director or the administrator can create, change or delete one.
            </p>}

            {!payrolls.length && <ol className="grid grid-cols-2 gap-2 lg:grid-cols-4">
                {steps.map((s, i) => (
                    <li key={s} className="flex items-center gap-2 rounded-2xl bg-white/[.05] px-3 py-2.5 text-xs text-white/70">
                        <b className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-white/10 text-white">{i + 1}</b>
                        <span><span className="block text-[10px] uppercase tracking-wide text-white/40">Step {i + 1} of {steps.length}</span>{s}</span>
                    </li>
                ))}
            </ol>}

            <section className={card} data-testid="saved-payrolls">
                <h2 className="text-base font-semibold">Saved payrolls</h2>
                {payrolls.length === 0 ? (
                    <div className="mt-3 rounded-2xl border border-dashed border-white/15 px-4 py-10 text-center">
                        <p className="text-sm text-white/70">No payroll saved yet.</p>
                        {canEdit && <button type="button" onClick={() => onNew("")} className={`${mint} mx-auto mt-3`}><Plus size={16} /> Create the first one</button>}
                    </div>
                ) : (
                    <ul className="mt-2 divide-y divide-white/[.07]">
                        {payrolls.map((s) => (
                            <li key={s.period} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
                                <div className="min-w-0 flex-1 basis-48">
                                    <p className="flex flex-wrap items-center gap-2 font-semibold">{monthName(s.period)} <StatusChip status={s.status} /></p>
                                    <p className="text-xs text-white/45">
                                        {plural(s.people, "person", "people")}{s.on_leave ? ` · ${s.on_leave} on leave (${plural(s.leave_days, "day")})` : ""}
                                        {s.status === "final" && s.finalised_by ? ` · finalised by ${s.finalised_by}` : ""}
                                    </p>
                                </div>
                                <p className="text-right"><span className="block text-[11px] text-white/45">Take-home</span><b className="tabular-nums">{ksh(s.net)}</b></p>
                                <div className="flex w-full flex-wrap gap-2 sm:w-auto">
                                    <button type="button" onClick={() => onOpen(s.period)} className={mint}>Open <ChevronRight size={15} /></button>
                                    {SHOW_TIMESHEET && <button type="button" onClick={() => onOpen(s.period, "timesheet")} aria-label={`${monthName(s.period)} timesheet`} className={pill}><CalendarCheck2 size={14} /> Timesheet</button>}
                                    {canEdit && <button type="button" onClick={() => onDelete(s)} aria-label={`Delete ${monthName(s.period)} payroll`} className={`${pill} !border-[#ff7a6b]/40 !text-[#ff7a6b]`}><Trash2 size={14} /> Delete</button>}
                                </div>
                            </li>
                        ))}
                    </ul>
                )}
            </section>

            <Statistics payrolls={payrolls} canEdit={canEdit} onOpen={onOpen} onCreate={onNew} />
        </>
    );
}

const summary = (r: Row) => {
    const parts: string[] = [];
    if (r.days_worked && r.daily_rate) parts.push(`${r.days_worked} days × ${exact(r.daily_rate)}`);
    else if (r.wages) parts.push(`Wages ${exact(r.wages)}`);
    else parts.push("Nothing filled in yet");
    if (r.ot && !r.sundays && !r.ot_hours) parts.push(`O.T ${exact(r.ot)}`);
    if (r.et && !r.et_hours) parts.push(`E.T ${exact(r.et)}`);
    if (r.holiday) parts.push(`Holiday ${exact(r.holiday)}`);
    if (r.fare && !r.fare_days) parts.push(`fare ${exact(r.fare)}`);
    if (r.rural && !r.rural_days) parts.push(`rural fare ${exact(r.rural)}`);
    if (r.sundays) parts.push(plural(r.sundays, "Sunday"));
    if (r.ot_hours) parts.push(`${r.ot_hours} overtime hrs`);
    if (r.et_hours) parts.push(`${r.et_hours} extra hrs`);
    if (r.advance) parts.push(`advance ${exact(r.advance)}`);
    return parts.join(" · ");
};

function OpenPayroll({ saved, data, canEdit, startView, onBack, onMoved, onDelete, refresh, onNew }: {
    saved: Saved; data: Payroll; canEdit: boolean; startView: View; onBack: () => void; onMoved: (p: string) => void;
    onDelete: () => void; refresh: () => Promise<unknown>; onNew: () => void;
}) {
    const month = saved.period;
    const { user } = useAuthStore();
    const { rows, totals } = data;
    const locked = saved.status === "final";
    const editable = canEdit && !locked;
    const [view, setViewState] = useState<View>(startView);
    // What the "Get a copy" buttons produce. Opening the timesheet picks it.
    const [copy, setCopy] = useState<"payroll" | "timesheet">(startView === "timesheet" ? "timesheet" : "payroll");
    const setView = (v: View) => { setViewState(v); setCopy(v === "timesheet" ? "timesheet" : "payroll"); };
    const flush = useRef<() => Promise<unknown>>(async () => {});
    const sheetPdf = async () => {
        await flush.current();
        return copy === "timesheet" ? payrollApi.timesheetPdf(month) : payrollApi.pdfBlob(month);
    };
    const [personId, setPersonId] = useState<string | null>(null);
    const [dialog, setDialog] = useState<null | "person" | "move">(null);
    const [busy, setBusy] = useState<"" | "pdf" | "excel" | "print">("");
    const [q, setQ] = useState("");
    const needle = q.trim().toLowerCase();
    const list = rows.filter((r) => !needle || `${r.name} ${r.phone ?? ""}`.toLowerCase().includes(needle));
    const at = rows.findIndex((r) => r.entry_id === personId);
    const person = at >= 0 ? rows[at] : null;
    const empty = rows.filter((r) => r.total + r.after <= 0).length;

    const act = useMutation({
        mutationFn: ({ run }: { run: () => Promise<unknown>; done: string }) => run(),
        onSuccess: (_r, v) => { toast.success(v.done); refresh(); },
        onError: (e) => toast.error(errorText(e)),
    });
    const finalise = () => {
        const warning = empty ? `${plural(empty, "person has", "people have")} no pay filled in. ` : "";
        if (window.confirm(`${warning}Finalise the ${monthName(month)} payroll? It is locked until you reopen it.`))
            act.mutate({ run: () => payrollApi.finalise(month), done: "Payroll finalised" });
    };

    async function file(kind: "pdf" | "excel" | "print") {
        setBusy(kind);
        const name = `printex-${copy}-${month}`;
        try {
            if (kind === "excel") {
                await flush.current();
                downloadBlob(await (copy === "timesheet" ? payrollApi.timesheetExcel(month) : payrollApi.excelBlob(month)), `${name}.xlsx`);
            } else if (kind === "pdf") downloadBlob(await sheetPdf(), `${name}.pdf`);
            else printPdfBlob(await sheetPdf());
        } catch { toast.error("Couldn't prepare that file. Please try again."); }
        finally { setBusy(""); }
    }
    const spin = (kind: string, icon: React.ReactNode) => (busy === kind ? <Loader2 size={13} className="animate-spin" /> : icon);

    return (
        <>
            <div className="flex flex-wrap items-center justify-between gap-2">
                <button type="button" onClick={onBack} className="flex items-center gap-1.5 text-sm font-semibold text-white/60 hover:text-white"><ArrowLeft size={15} /> All payrolls</button>
                {canEdit && <button type="button" onClick={onNew} className={mint} data-testid="new-payroll-next"><Plus size={15} /> New payroll</button>}
            </div>
            {/* Every month at a glance: tap one to switch, or add the next */}
            <nav aria-label="Payroll months" className="no-scrollbar -mx-1 flex gap-2 overflow-x-auto px-1 pb-1" data-testid="payroll-months">
                {[...data.payrolls].sort((a, b) => (a.period < b.period ? 1 : -1)).map((p) => (
                    <button key={p.period} type="button" onClick={() => onMoved(p.period)} aria-current={p.period === month ? "true" : undefined}
                        className={`shrink-0 rounded-full border-2 px-3.5 py-1.5 text-xs font-semibold ${p.period === month ? "border-[#4ee6b0] bg-white text-black" : "border-white/10 text-white/70 hover:bg-white/[.06]"}`}>
                        {p.period === month ? "✓ " : ""}{monthName(p.period)}{p.status === "final" ? " 🔒" : ""}
                    </button>
                ))}
                {canEdit && <button type="button" onClick={onNew} className="shrink-0 rounded-full border-2 border-dashed border-[#4ee6b0]/60 px-3.5 py-1.5 text-xs font-semibold text-[#4ee6b0]"><Plus size={12} className="mr-1 inline" />Add a month</button>}
            </nav>
            {!canEdit && <p className="rounded-2xl bg-[#ffb648]/15 px-4 py-2.5 text-xs text-[#ffcf80]" role="status">
                You are signed in as {String(user?.role ?? "a viewer").replace(/_/g, " ")}. Only a secretary, director or the administrator can create, change or delete a payroll, so this is view only.
            </p>}
            <header className="flex flex-wrap items-center justify-between gap-3">
                <div>
                    <h1 className="flex flex-wrap items-center gap-2 text-2xl font-semibold sm:text-[28px]">{monthName(month)} <StatusChip status={saved.status} /></h1>
                    <p className="text-sm text-white/50">
                        {locked ? `Finalised${saved.finalised_by ? ` by ${saved.finalised_by}` : ""}. Ready to share.` : canEdit ? "Saved as a draft. Tap a person to fill in their pay." : "Not finalised yet."}
                    </p>
                </div>
                <div className="flex flex-wrap gap-2">
                    {editable && <button type="button" onClick={finalise} disabled={act.isPending} className={mint}><Lock size={15} /> Finalise payroll</button>}
                    {canEdit && locked && (
                        <>
                            <button type="button" onClick={() => act.mutate({ run: () => payrollApi.reopen(month), done: "Reopened. You can change it now." })} className={pill}><LockOpen size={14} /> Reopen to edit</button>
                            <button type="button" disabled={!saved.unpaid || act.isPending} className={mint}
                                onClick={() => { if (window.confirm(`Mark ${plural(saved.unpaid, "person", "people")} as paid?`)) act.mutate({ run: () => payrollApi.markPaid(month), done: "Marked as paid" }); }}>
                                <CheckCheck size={15} /> {saved.unpaid ? "Mark all paid" : "All paid"}
                            </button>
                        </>
                    )}
                </div>
            </header>

            <div className="flex flex-wrap items-center gap-2" data-testid="payroll-actions">
                <span className="text-xs text-white/45">Get a copy of the pay sheet</span>
                {SHOW_TIMESHEET && <span className="flex gap-1 rounded-full bg-white/[.06] p-1 text-xs font-semibold">
                    {([["payroll", "Pay sheet"], ["timesheet", "Timesheet"]] as const).map(([key, label]) => (
                        <button key={key} type="button" onClick={() => setCopy(key)} aria-pressed={copy === key}
                            className={`rounded-full border-2 px-3 py-1 ${copy === key ? "border-[#4ee6b0] bg-white text-black" : "border-transparent text-white/70"}`}>{copy === key ? "✓ " : ""}{label}</button>
                    ))}
                </span>}
                <button type="button" onClick={() => file("pdf")} disabled={!!busy} className={pill}>{spin("pdf", <FileText size={13} />)} PDF</button>
                <button type="button" onClick={() => file("excel")} disabled={!!busy} className={pill}>{spin("excel", <FileSpreadsheet size={13} />)} Excel</button>
                <button type="button" onClick={() => file("print")} disabled={!!busy} className={pill}>{spin("print", <Printer size={13} />)} Print</button>
                <SharePdfButton key={copy} getPdf={sheetPdf} filename={`printex-${copy}-${month}.pdf`}
                    title={`Printex ${copy} - ${monthName(month)}`} className={`${pill} !border-[#4ee6b0]/40 !text-[#4ee6b0]`} />
            </div>

            <section className="grid grid-cols-2 gap-2 lg:grid-cols-4" data-testid="payroll-stats">
                {([
                    ["Take-home pay", ksh(totals.amount_due), saved.unpaid && saved.net ? `${saved.unpaid} not yet paid` : saved.net ? "all paid" : "nothing filled in yet"],
                    ["Gross pay", ksh(totals.total), plural(rows.length, "person", "people")],
                    ["Taken off", ksh(saved.deducted), "advance, loan, savings, statutory"],
                    ["On leave", plural(saved.on_leave, "person", "people"), `${plural(saved.leave_days, "day")} in total`],
                ] as const).map(([label, value, note]) => (
                    <div key={label} className="min-w-0 rounded-2xl bg-white/[.05] px-4 py-3">
                        <p className="text-xs text-white/55">{label}</p>
                        <p className="mt-1 break-words text-lg font-semibold tabular-nums sm:text-2xl">{value}</p>
                        <p className="text-[11px] text-white/45">{note}</p>
                    </div>
                ))}
            </section>

            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className={`grid w-full ${SHOW_TIMESHEET ? "grid-cols-4" : "grid-cols-3"} gap-1 rounded-2xl bg-white/[.06] p-1 text-sm font-semibold sm:flex sm:w-auto sm:rounded-full`} role="group" aria-label="Payroll views">
                    {([["people", "People", Users], ["timesheet", "Timesheet", CalendarCheck2], ["statistics", "Statistics", BarChart3], ["preview", "Preview", Eye]] as const)
                        .filter(([v]) => SHOW_TIMESHEET || v !== "timesheet").map(([v, label, Icon]) => (
                        <button key={v} type="button" onClick={() => setView(v)} aria-pressed={view === v}
                            className={`flex min-h-[48px] min-w-0 flex-col items-center justify-center gap-0.5 rounded-2xl border-2 px-1 py-1.5 text-[11px] sm:min-h-0 sm:flex-row sm:gap-1.5 sm:rounded-full sm:px-4 sm:text-sm ${view === v ? "border-[#4ee6b0] bg-white text-black" : "border-transparent text-white/70"}`}><Icon size={15} aria-hidden /> <span className="max-w-full truncate">{view === v && <span aria-hidden="true">✓ </span>}{label}</span></button>
                    ))}
                </div>
                {canEdit && (
                    <div className="flex flex-wrap gap-2">
                        {editable && (
                            <>
                                <button type="button" onClick={() => setDialog("person")} className={pill}><UserPlus size={13} /> Add person</button>
                                <button type="button" className={pill} onClick={() => { if (window.confirm(`Start ${monthName(month)} again? What you filled in for this month is cleared.`)) act.mutate({ run: () => payrollApi.resetPeriod(month), done: "Started again" }); }}><RotateCcw size={13} /> Start again</button>
                                <button type="button" onClick={() => setDialog("move")} className={pill}><CalendarDays size={13} /> Change month</button>
                            </>
                        )}
                        <button type="button" onClick={onDelete} className={`${pill} !border-[#ff7a6b]/40 !text-[#ff7a6b] sm:ml-6`}><Trash2 size={13} /> Delete payroll</button>
                    </div>
                )}
            </div>

            {SHOW_TIMESHEET && view === "timesheet" ? <Timesheet saved={saved} rows={rows} canEdit={canEdit} refresh={refresh} flush={flush} />
                : view === "statistics" ? <MonthStatistics saved={saved} rows={rows} onOpen={setPersonId} />
                : view === "preview" ? <section className={card}><Preview saved={saved} rows={rows} totals={totals} /></section> : (
                <>
                    <section className={card} data-testid="payroll-people">
                        <label className="relative block sm:max-w-xs">
                            <span className="sr-only">Search people</span>
                            <Search size={14} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-white/40" />
                            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search people" className="w-full rounded-full border border-white/10 py-2 pl-9 pr-4 text-sm outline-none focus:border-[#4ee6b0]" />
                        </label>
                        <ul className="mt-2 divide-y divide-white/[.07]">
                            {list.map((r) => <PersonRow key={r.entry_id} row={r} editable={editable} onOpen={() => setPersonId(r.entry_id)} refresh={refresh} />)}
                        </ul>
                        {!list.length && <p className="py-8 text-center text-sm text-white/50">{rows.length ? "No one matches that." : "Nobody is on this payroll yet."}</p>}
                    </section>
                </>
            )}

            {person && <PersonPanel key={person.entry_id} row={person} locked={locked} canEdit={canEdit}
                position={`person ${at + 1} of ${rows.length}`} onClose={() => setPersonId(null)} onChanged={refresh}
                onNext={at + 1 < rows.length ? () => setPersonId(rows[at + 1].entry_id) : undefined} />}
            {dialog === "person" && <AddPerson period={month} onClose={() => setDialog(null)}
                onDone={(id) => { setDialog(null); refresh(); setPersonId(id); }} />}
            {dialog === "move" && <MoveMonth current={month} onClose={() => setDialog(null)}
                onDone={(p) => { setDialog(null); refresh(); onMoved(p); }} />}
        </>
    );
}

/** One person: what is filled in, their leave, their take-home pay. */
function PersonRow({ row, editable, onOpen, refresh }: { row: Row; editable: boolean; onOpen: () => void; refresh: () => void }) {
    const [asking, setAsking] = useState(false);
    const [days, setDays] = useState("");
    const leave = useMutation({
        mutationFn: (value: number) => payrollApi.updateEntry(row.entry_id, { leave_days: value }),
        onSuccess: (_r, value) => { toast.success(value ? `${row.name}: ${plural(value, "day")} on leave` : `${row.name} is not on leave`); setAsking(false); refresh(); },
        onError: (e) => toast.error(errorText(e)),
    });
    const badge = row.leave_days > 0 ? `On leave · ${plural(row.leave_days, "day")}` : "Leave";
    const badgeClass = `whitespace-nowrap rounded-full px-3 py-1.5 text-xs font-semibold ${row.leave_days > 0 ? "bg-[#ffb648]/20 text-[#ffcf80]" : "border border-white/10 text-white/60"}`;

    return (
        <li className="py-3" data-person={row.name}>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <button type="button" onClick={onOpen} className="min-w-0 flex-1 basis-52 text-left">
                    <span className="block text-sm font-semibold">{row.name}</span>
                    <span className="block text-xs text-white/45">{summary(row)}</span>
                    {row.bonus > 0 && <span className="mr-1 mt-1 inline-flex items-center gap-1 rounded-full bg-[#22c55e]/15 px-2.5 py-0.5 text-[11px] font-extrabold uppercase tracking-wide text-[#4ade80]">Bonus {exact(row.bonus)}</span>}
                    {row.spare > 0 && <span className="mt-1 inline-flex items-center gap-1 rounded-full bg-[#f59e0b]/15 px-2.5 py-0.5 text-[11px] font-extrabold uppercase tracking-wide text-[#fbbf24]">Spare parts {exact(row.spare)}</span>}
                </button>
                {editable ? (
                    <button type="button" aria-expanded={asking} className={badgeClass} onClick={() => { setDays(row.leave_days ? String(row.leave_days) : ""); setAsking(!asking); }}>{badge}</button>
                ) : row.leave_days > 0 && <span className={badgeClass}>{badge}</span>}
                <span className="ml-auto text-right">
                    <span className="block text-sm font-semibold tabular-nums">{ksh(row.amount_due)}</span>
                    {row.paid_on
                        ? <span className="flex items-center justify-end gap-1 text-[11px] font-semibold text-[#4ee6b0]"><CheckCircle2 size={11} /> Paid</span>
                        : <span className="block text-[11px] text-white/40">take-home</span>}
                </span>
                <button type="button" onClick={onOpen} className={pill}>{editable ? (row.total + row.after > 0 ? "Edit" : "Fill in") : "View"}</button>
            </div>
            {asking && editable && (
                <form className="mt-2 flex flex-wrap items-center gap-2 rounded-2xl bg-white/[.05] p-3"
                    onSubmit={(e) => {
                        e.preventDefault();
                        const n = Number(days || 0);
                        if (n < 0 || n > 31) { toast.error("Days on leave must be between 0 and 31."); return; }
                        leave.mutate(n);
                    }}>
                    <label className="flex items-center gap-2 text-xs">Days on leave
                        <NumInput autoFocus decimals={1} placeholder="0" aria-label="Days on leave" value={days} onValue={setDays} className={`${field} !w-24`} />
                    </label>
                    <button type="submit" disabled={leave.isPending} className={mint}>Save leave</button>
                    {row.leave_days > 0 && <button type="button" onClick={() => leave.mutate(0)} className={pill}>Not on leave</button>}
                </form>
            )}
        </li>
    );
}

function NewPayroll({ month, taken, onClose, onDone }: { month: string; taken: string[]; onClose: () => void; onDone: (period: string) => void }) {
    // The month asked for, else this month or the first one after it with no payroll yet.
    const [value, setValue] = useState(() => {
        if (month) return month;
        const d = new Date();
        d.setDate(1);
        while (taken.includes(monthKey(d))) d.setMonth(d.getMonth() + 1);
        return monthKey(d);
    });
    const exists = taken.includes(value);
    const create = useMutation({
        mutationFn: () => payrollApi.createPeriod(value),
        onSuccess: () => { toast.success(`${monthName(value)} payroll saved as a draft`); onDone(value); },
        onError: (e) => toast.error(errorText(e)),
    });
    // Month and year are picked from lists (a month box does not work in every browser).
    const [year, mon] = value.split("-");
    const thisYear = new Date().getFullYear();
    const years = Array.from(new Set([...Array.from({ length: 6 }, (_, i) => thisYear - 1 + i), Number(year) || thisYear])).sort();
    const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
    const setPart = (y: string, m: string) => setValue(`${y}-${m}`);
    // The next twelve months, to pick in one tap.
    const upcoming = Array.from({ length: 12 }, (_, i) => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() + i); return monthKey(d); });
    return (
        <Sheet title="New payroll" onClose={onClose}>
            <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (value && !exists) create.mutate(); }}>
                <div className="grid grid-cols-2 gap-3">
                    <Field label="Month">
                        <select value={mon} onChange={(e) => setPart(year, e.target.value)} className={field}>
                            {MONTHS.map((m, i) => <option key={m} value={String(i + 1).padStart(2, "0")}>{m}{taken.includes(`${year}-${String(i + 1).padStart(2, "0")}`) ? " (created)" : ""}</option>)}
                        </select>
                    </Field>
                    <Field label="Year">
                        <select value={year} onChange={(e) => setPart(e.target.value, mon)} className={field}>
                            {years.map((y) => <option key={y} value={String(y)}>{y}</option>)}
                        </select>
                    </Field>
                </div>
                <div>
                    <p className="mb-1.5 text-[11px] text-white/55">Or tap a month</p>
                    <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-4">
                        {upcoming.map((p) => {
                            const done = taken.includes(p);
                            const on = p === value;
                            return (
                                <button key={p} type="button" onClick={() => setValue(p)} aria-pressed={on}
                                    className={`min-h-[40px] rounded-xl border-2 px-1.5 py-1 text-[11px] font-semibold ${on ? "border-[#4ee6b0] bg-[#4ee6b0]/10" : "border-white/10 text-white/70"} ${done ? "opacity-60" : ""}`}>
                                    {on ? "✓ " : ""}{monthName(p)}{done ? " (made)" : ""}
                                </button>
                            );
                        })}
                    </div>
                </div>
                <p className="text-sm text-white/60">Create as many months as you need - December, then January, February and on. Each is saved straight away as its own draft with everyone on your staff list. Rates carry over from the month before. Nothing is final until you press Finalise.</p>
                {exists && <p className="text-sm text-[#ffd479]">{monthName(value)} already has a payroll. Close this and open it from the list.</p>}
                <button type="submit" disabled={create.isPending || !value || exists} className={`${mint} w-full`}>
                    {create.isPending && <Loader2 size={14} className="animate-spin" />} Create payroll
                </button>
            </form>
        </Sheet>
    );
}

function AddPerson({ period, onClose, onDone }: { period: string; onClose: () => void; onDone: (entryId: string) => void }) {
    const [name, setName] = useState("");
    const [phone, setPhone] = useState("");
    const add = useMutation({
        mutationFn: () => payrollApi.addPerson({ period, name: name.trim(), phone: phone.trim() || null }),
        onSuccess: (r) => { toast.success(`${name.trim()} added. Now fill in their pay.`); onDone(r.data.entry_id); },
        onError: (e) => toast.error(errorText(e)),
    });
    return (
        <Sheet title={`Add a person · ${monthName(period)}`} onClose={onClose}>
            <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (!name.trim()) { toast.error("Type the person's name"); return; } add.mutate(); }}>
                <Field label="Name"><input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} className={field} autoFocus /></Field>
                <Field label="Phone"><input value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={30} inputMode="tel" className={field} /></Field>
                <button type="submit" disabled={add.isPending} className={`${mint} w-full`}><UserPlus size={15} /> Add to payroll</button>
            </form>
        </Sheet>
    );
}

function MoveMonth({ current, onClose, onDone }: { current: string; onClose: () => void; onDone: (period: string) => void }) {
    const [value, setValue] = useState(current);
    const move = useMutation({
        mutationFn: () => payrollApi.movePeriod(current, value),
        onSuccess: () => { toast.success(`Moved to ${monthName(value)}`); onDone(value); },
        onError: (e) => toast.error(errorText(e)),
    });
    return (
        <Sheet title="Change month" onClose={onClose}>
            <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (value) move.mutate(); }}>
                <Field label={`Move the ${monthName(current)} payroll to`}><input type="month" value={value} onChange={(e) => setValue(e.target.value)} required className={field} /></Field>
                <button type="submit" disabled={move.isPending || !value || value === current} className={`${mint} w-full`}>Move</button>
            </form>
        </Sheet>
    );
}
