"use client";
/**
 * Payroll. The first screen lists every saved month. Opening one shows the
 * people to fill in, a preview of the sheet, and Finalise / Share. A draft can
 * be changed, started again or deleted; a finalised one is locked until it is
 * reopened. Every staff role can view and share; only a director or the
 * administrator can change anything (the API enforces that too).
 */
import { useCallback, useEffect, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
    ArrowLeft, CalendarDays, CheckCheck, CheckCircle2, ChevronRight, Eye, FileSpreadsheet, FileText, Loader2, Lock,
    LockOpen, Plus, Printer, RotateCcw, Search, Trash2, UserPlus, Users,
} from "lucide-react";
import toast from "react-hot-toast";
import { payrollApi } from "@/lib/api";
import { downloadBlob, printPdfBlob } from "@/lib/file-export";
import { useAuthStore } from "@/stores";
import SharePdfButton from "@/components/admin/SharePdfButton";
import PersonPanel from "./PersonPanel";
import Preview from "./Preview";
import {
    Field, GREEN, Sheet, StatusChip, card, errorText, exact, field, ksh, mint, monthDate, monthKey, monthName, pill,
    plural, type Payroll, type Row, type Saved,
} from "./pay";

const inAddress = () => (typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("month"));

export default function PayrollPage() {
    const { user } = useAuthStore();
    const canEdit = user?.role === "super_admin" || user?.role === "director";
    const queryClient = useQueryClient();
    const [open, setOpen] = useState<string | null>(null);
    const [creating, setCreating] = useState(false);

    // The month stays in the address, so a refresh (or a link from the assistant) opens it.
    useEffect(() => { setOpen(inAddress()); }, []);
    const show = useCallback((period: string | null) => {
        setOpen(period);
        window.history.replaceState(window.history.state, "", period ? `?month=${period}` : window.location.pathname);
    }, []);

    const { data, isLoading, isError } = useQuery<Payroll>({
        queryKey: ["payroll", open ?? "list"],
        queryFn: () => payrollApi.get(open ?? undefined).then((r) => r.data),
        placeholderData: keepPreviousData,
        refetchOnWindowFocus: true,
    });
    const refresh = useCallback(() => { queryClient.invalidateQueries({ queryKey: ["payroll"] }); }, [queryClient]);

    const remove = useMutation({
        mutationFn: (period: string) => payrollApi.deletePeriod(period),
        onSuccess: (_r, period) => { toast.success(`${monthName(period)} payroll deleted`); show(null); refresh(); },
        onError: (e) => toast.error(errorText(e)),
    });
    const askDelete = (s: Saved) => {
        const warning = s.status === "final" ? "It has been finalised. " : "";
        if (window.confirm(`Delete the ${monthName(s.period)} payroll? ${warning}Everything filled in for that month is removed. Staff names stay.`)) remove.mutate(s.period);
    };

    if (isError) return <div className="rounded-3xl bg-[#141415] p-10 text-center text-sm text-white">Couldn&apos;t load the payroll. Please try again.</div>;
    if (isLoading || !data) return <div className="h-96 animate-pulse rounded-3xl bg-[#141415]" />;

    const current = open && data.current?.period === open ? data.current : null;

    return (
        <div className="payroll-dark mx-auto max-w-[1200px] space-y-3 rounded-[28px] bg-[#0b0b0c] p-3 text-white sm:p-6" data-testid="payroll">
            {current ? (
                <OpenPayroll key={current.period} saved={current} data={data} canEdit={canEdit} onBack={() => show(null)} onMoved={show}
                    onDelete={() => askDelete(current)} refresh={refresh} />
            ) : (
                <SavedList payrolls={data.payrolls} canEdit={canEdit} onOpen={show} onDelete={askDelete} onNew={() => setCreating(true)} />
            )}
            {creating && <NewPayroll taken={data.payrolls.map((p) => p.period)} onClose={() => setCreating(false)}
                onDone={(p) => { setCreating(false); refresh(); show(p); }} />}
        </div>
    );
}

function SavedList({ payrolls, canEdit, onOpen, onDelete, onNew }: {
    payrolls: Saved[]; canEdit: boolean; onOpen: (p: string) => void; onDelete: (s: Saved) => void; onNew: () => void;
}) {
    const steps = ["Create the month's payroll", "Fill in days, leave and advance", "Preview, then finalise", "Share, print or download"];
    return (
        <>
            <header className="flex flex-wrap items-center justify-between gap-3">
                <div>
                    <h1 className="text-2xl font-semibold sm:text-[28px]">Payroll</h1>
                    <p className="text-sm text-white/50">Every payroll you create is saved here.</p>
                </div>
                {canEdit && <button type="button" onClick={onNew} className={mint}><Plus size={16} /> New payroll</button>}
            </header>

            <ol className="grid grid-cols-2 gap-2 lg:grid-cols-4">
                {steps.map((s, i) => (
                    <li key={s} className="flex items-center gap-2 rounded-2xl bg-white/[.05] px-3 py-2.5 text-xs text-white/70">
                        <b className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-white/10 text-white">{i + 1}</b>{s}
                    </li>
                ))}
            </ol>

            <section className={card} data-testid="saved-payrolls">
                <h2 className="text-base font-semibold">Saved payrolls</h2>
                {payrolls.length === 0 ? (
                    <div className="mt-3 rounded-2xl border border-dashed border-white/15 px-4 py-10 text-center">
                        <p className="text-sm text-white/70">No payroll saved yet.</p>
                        {canEdit && <button type="button" onClick={onNew} className={`${mint} mx-auto mt-3`}><Plus size={16} /> Create the first one</button>}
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
                                <div className="flex gap-2">
                                    <button type="button" onClick={() => onOpen(s.period)} className={mint}>Open <ChevronRight size={15} /></button>
                                    {canEdit && <button type="button" onClick={() => onDelete(s)} aria-label={`Delete ${monthName(s.period)} payroll`} className={pill}><Trash2 size={14} /></button>}
                                </div>
                            </li>
                        ))}
                    </ul>
                )}
            </section>

            <MonthBars payrolls={payrolls} onOpen={onOpen} />
        </>
    );
}

/** One bar per saved month: what was paid out. */
function MonthBars({ payrolls, onOpen }: { payrolls: Saved[]; onOpen: (p: string) => void }) {
    const months = payrolls.filter((p) => p.net > 0).slice(0, 12).reverse();
    if (!months.length) return null;
    const max = Math.max(...months.map((m) => m.net));
    return (
        <section className={card} data-testid="payroll-months">
            <h2 className="text-base font-semibold">Take-home pay by month</h2>
            <div className="mt-3 flex h-48 items-end gap-2 sm:gap-4">
                {months.map((m) => (
                    <button key={m.period} type="button" onClick={() => onOpen(m.period)} aria-label={`${monthName(m.period)}: ${ksh(m.net)}`}
                        className="flex h-full min-w-0 max-w-[110px] flex-1 flex-col items-center justify-end gap-1">
                        <span className="text-[10px] font-semibold tabular-nums sm:text-xs">{new Intl.NumberFormat("en-KE", { notation: "compact", maximumFractionDigits: 1 }).format(m.net / 100)}</span>
                        <span className="w-full max-w-[56px] rounded-t-md" style={{ height: `${Math.max(2, (m.net / max) * 76)}%`, background: GREEN }} />
                        <span className="w-full truncate text-center text-[10px] text-white/60 sm:text-xs">{monthDate(m.period).toLocaleDateString("en-GB", { month: "short" })}</span>
                    </button>
                ))}
            </div>
        </section>
    );
}

const summary = (r: Row) => {
    const parts: string[] = [];
    if (r.daily_rate) parts.push(r.days_worked ? `${r.days_worked} days × ${exact(r.daily_rate)}` : `Day rate ${exact(r.daily_rate)}, days not filled in`);
    else if (r.wages) parts.push(`Wage ${exact(r.wages)}`);
    else parts.push("No day rate or wage yet");
    if (r.sundays) parts.push(plural(r.sundays, "Sunday"));
    if (r.et_hours) parts.push(`${r.et_hours} extra hrs`);
    if (r.advance) parts.push(`advance ${exact(r.advance)}`);
    return parts.join(" · ");
};

function OpenPayroll({ saved, data, canEdit, onBack, onMoved, onDelete, refresh }: {
    saved: Saved; data: Payroll; canEdit: boolean; onBack: () => void; onMoved: (p: string) => void;
    onDelete: () => void; refresh: () => void;
}) {
    const month = saved.period;
    const { rows, totals } = data;
    const locked = saved.status === "final";
    const editable = canEdit && !locked;
    const [view, setView] = useState<"people" | "preview">("people");
    const [personId, setPersonId] = useState<string | null>(null);
    const [dialog, setDialog] = useState<null | "person" | "move">(null);
    const [busy, setBusy] = useState<"" | "pdf" | "excel" | "print">("");
    const [q, setQ] = useState("");
    const needle = q.trim().toLowerCase();
    const list = rows.filter((r) => !needle || `${r.name} ${r.phone ?? ""}`.toLowerCase().includes(needle));
    const at = rows.findIndex((r) => r.entry_id === personId);
    const person = at >= 0 ? rows[at] : null;
    const empty = rows.filter((r) => r.total <= 0).length;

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
        try {
            if (kind === "excel") downloadBlob(await payrollApi.excelBlob(month), `printex-payroll-${month}.xlsx`);
            else if (kind === "pdf") downloadBlob(await payrollApi.pdfBlob(month), `printex-payroll-${month}.pdf`);
            else printPdfBlob(await payrollApi.pdfBlob(month));
        } catch { toast.error("Couldn't prepare that file. Please try again."); }
        finally { setBusy(""); }
    }
    const spin = (kind: string, icon: React.ReactNode) => (busy === kind ? <Loader2 size={13} className="animate-spin" /> : icon);

    return (
        <>
            <button type="button" onClick={onBack} className="flex items-center gap-1.5 text-sm font-semibold text-white/60 hover:text-white"><ArrowLeft size={15} /> All payrolls</button>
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
                <span className="text-xs text-white/45">Get a copy:</span>
                <button type="button" onClick={() => file("pdf")} disabled={!!busy} className={pill}>{spin("pdf", <FileText size={13} />)} PDF</button>
                <button type="button" onClick={() => file("excel")} disabled={!!busy} className={pill}>{spin("excel", <FileSpreadsheet size={13} />)} Excel</button>
                <button type="button" onClick={() => file("print")} disabled={!!busy} className={pill}>{spin("print", <Printer size={13} />)} Print</button>
                <SharePdfButton getPdf={() => payrollApi.pdfBlob(month)} filename={`printex-payroll-${month}.pdf`}
                    title={`Printex payroll - ${monthName(month)}`} className={`${pill} !border-[#4ee6b0]/40 !text-[#4ee6b0]`} />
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
                <div className="flex gap-1 rounded-full bg-white/[.06] p-1 text-sm font-semibold">
                    {([["people", "People", Users], ["preview", "Preview", Eye]] as const).map(([v, label, Icon]) => (
                        <button key={v} type="button" onClick={() => setView(v)} aria-pressed={view === v}
                            className={`flex items-center gap-1.5 rounded-full px-4 py-1.5 ${view === v ? "bg-white text-black" : "text-white/70"}`}><Icon size={14} /> {label}</button>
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
                        <button type="button" onClick={onDelete} className={`${pill} !text-[#ff7a6b]`}><Trash2 size={13} /> Delete payroll</button>
                    </div>
                )}
            </div>

            {view === "preview" ? <section className={card}><Preview saved={saved} rows={rows} totals={totals} /></section> : (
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
                    <PersonBars rows={rows} onOpen={setPersonId} />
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
                <button type="button" onClick={onOpen} className={pill}>{editable ? (row.total > 0 ? "Edit" : "Fill in") : "View"}</button>
            </div>
            {asking && editable && (
                <form className="mt-2 flex flex-wrap items-center gap-2 rounded-2xl bg-white/[.05] p-3"
                    onSubmit={(e) => { e.preventDefault(); leave.mutate(Number(days || 0)); }}>
                    <label className="flex items-center gap-2 text-xs">Days on leave
                        <input type="number" inputMode="decimal" min="0" max="31" step="0.5" required autoFocus value={days} onChange={(e) => setDays(e.target.value)} className={`${field} !w-24`} />
                    </label>
                    <button type="submit" disabled={leave.isPending} className={mint}>Save leave</button>
                    {row.leave_days > 0 && <button type="button" onClick={() => leave.mutate(0)} className={pill}>Not on leave</button>}
                </form>
            )}
        </li>
    );
}

/** Who takes home what, largest first. */
function PersonBars({ rows, onOpen }: { rows: Row[]; onOpen: (id: string) => void }) {
    const paid = rows.filter((r) => r.amount_due > 0).sort((a, b) => b.amount_due - a.amount_due);
    if (!paid.length) return null;
    const max = paid[0].amount_due;
    return (
        <section className={card} data-testid="payroll-bars">
            <h2 className="text-base font-semibold">Take-home pay per person</h2>
            <ul className="mt-3 space-y-1.5">
                {paid.map((r) => (
                    <li key={r.entry_id}>
                        <button type="button" onClick={() => onOpen(r.entry_id)} className="grid w-full grid-cols-[minmax(0,7.5rem)_1fr_auto] items-center gap-2 text-left text-xs sm:grid-cols-[minmax(0,12rem)_1fr_auto]">
                            <span className="truncate">{r.name}</span>
                            <span className="h-3.5"><span className="block h-full rounded-r-md" style={{ width: `${(r.amount_due / max) * 100}%`, background: GREEN }} /></span>
                            <b className="tabular-nums">{ksh(r.amount_due)}</b>
                        </button>
                    </li>
                ))}
            </ul>
        </section>
    );
}

function NewPayroll({ taken, onClose, onDone }: { taken: string[]; onClose: () => void; onDone: (period: string) => void }) {
    // This month, or the first month after it that has no payroll yet.
    const [value, setValue] = useState(() => {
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
    return (
        <Sheet title="New payroll" onClose={onClose}>
            <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (value && !exists) create.mutate(); }}>
                <Field label="Which month is it for?"><input type="month" value={value} onChange={(e) => setValue(e.target.value)} required className={field} /></Field>
                <p className="text-sm text-white/60">It is saved straight away as a draft with everyone on your staff list. Nothing is final until you press Finalise.</p>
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
