"use client";
/**
 * Loans and Savings. One page each, the same layout: what was taken off every
 * person's pay, month by month, with graphs, a per-person statement and PDF /
 * Excel / print / share copies of the whole sheet or of one person.
 *
 * The figures are what was deducted in the saved payrolls. Months that are
 * still drafts are counted separately, because a draft can still change.
 * No loan balance is kept anywhere, so this shows what came off, not what is owed.
 */
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { ArrowLeft, Banknote, Eye, FileSpreadsheet, FileText, HandCoins, Loader2, PiggyBank, Printer, Search, Users, X } from "lucide-react";
import toast from "react-hot-toast";
import { payrollApi } from "@/lib/api";
import { downloadBlob, printPdfBlob } from "@/lib/file-export";
import SharePdfButton from "@/components/admin/SharePdfButton";
import { card, exact, ksh, monthName, pill, plural } from "./pay";

export type LedgerKind = "loan" | "savings" | "advance";
export type Person = {
    employee_id: string; name: string; phone: string | null; months: Record<string, number>;
    final: number; draft: number; total: number; active_months: number;
    first: string; last: string; latest: number;
};
export type Ledger = {
    kind: LedgerKind; periods: { period: string; status: "draft" | "final" }[]; people: Person[];
    by_month: Record<string, number>;
    totals: { final: number; draft: number; total: number; people: number; paying_now: number; newest: string | null };
};

const WORDS = {
    loan: { title: "Loans", one: "loan", color: "#c98500", icon: HandCoins, where: "Loan" },
    savings: { title: "Savings", one: "savings", color: "#9085e9", icon: PiggyBank, where: "Savings" },
    advance: { title: "Advances", one: "salary advance", color: "#e0608f", icon: Banknote, where: "Advance" },
} as const;
const FILE_WORD = { loan: "loans", savings: "savings", advance: "advances" } as const;
const DRAFT = "#5b5d63";
const SURFACE = "#141415";
const SLICES = ["#4ee6b0", "#c98500", "#9085e9", "#e0608f", "#4aa8ff", "#8a8d94"];
const axis = { tick: { fill: "#9a9ca2", fontSize: 10 }, tickLine: false, axisLine: false } as const;
const compact = (n: number) => new Intl.NumberFormat("en-KE", { notation: "compact", maximumFractionDigits: 1 }).format(n);
export const short = (p: string) => new Date(Number(p.slice(0, 4)), Number(p.slice(5, 7)) - 1, 1).toLocaleDateString("en-GB", { month: "short", year: "2-digit" });

function Tip({ active, payload, label }: any) {
    if (!active || !payload?.length) return null;
    return (
        <div className="rounded-xl border border-white/10 bg-[#0b0b0c] px-3 py-2 text-xs text-white shadow-xl">
            {label && <p className="mb-1 font-semibold">{label}</p>}
            {payload.map((p: any) => (
                <p key={p.name} className="flex items-center gap-2">
                    <i className="h-2 w-2 rounded-full" style={{ background: p.payload?.fill ?? p.color }} />
                    <span className="text-white/60">{p.name}</span>
                    <b className="ml-auto tabular-nums">{ksh(p.value * 100)}</b>
                </p>
            ))}
        </div>
    );
}

function Tile({ label, value, note, color }: { label: string; value: string; note: string; color: string }) {
    return (
        <div className="relative min-w-0 overflow-hidden rounded-2xl border border-white/[.06] bg-[#141415] px-3 py-3 sm:px-4">
            <span className="absolute inset-x-0 top-0 h-1" style={{ background: color }} />
            <p className="mt-1 text-xs text-white/55">{label}</p>
            <p className="break-words text-lg font-semibold tabular-nums sm:text-2xl">{value}</p>
            <p className="text-[11px] text-white/45">{note}</p>
        </div>
    );
}

function Box({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) {
    return (
        <section className={card}>
            <h3 className="text-sm font-semibold">{title}</h3>
            {note && <p className="text-[11px] text-white/45">{note}</p>}
            <div className="mt-2 h-56">{children}</div>
        </section>
    );
}

/** Month bars (saved vs draft) and the running total, for everyone or for one person. */
function MonthCharts({ ledger, person, color }: { ledger: Ledger; person?: Person; color: string }) {
    const rows = useMemo(() => {
        let run = 0;
        return ledger.periods.map(({ period, status }) => {
            const cents = person ? (person.months[period] ?? 0) : (ledger.by_month[period] ?? 0);
            run += cents;
            return { name: short(period), saved: status === "final" ? cents / 100 : 0, draft: status === "final" ? 0 : cents / 100, running: run / 100 };
        });
    }, [ledger, person]);
    const label = person ? "taken off" : "taken off in total";
    return (
        <div className="grid gap-3 lg:grid-cols-2">
            <Box title="Month by month" note={`Amount ${label} each month. Grey is a month still in draft.`}>
                <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={rows} margin={{ top: 8, right: 4, left: -8, bottom: 0 }}>
                        <CartesianGrid vertical={false} stroke="#ffffff10" />
                        <XAxis dataKey="name" {...axis} interval="preserveStartEnd" />
                        <YAxis {...axis} tickFormatter={compact} width={44} />
                        <Tooltip content={<Tip />} cursor={{ fill: "#ffffff0d" }} />
                        <Bar dataKey="saved" name="Saved payrolls" stackId="a" fill={color} />
                        <Bar dataKey="draft" name="Draft months" stackId="a" fill={DRAFT} radius={[4, 4, 0, 0]} />
                    </BarChart>
                </ResponsiveContainer>
            </Box>
            <Box title="Running total" note="How it adds up over the months.">
                <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={rows} margin={{ top: 8, right: 4, left: -8, bottom: 0 }}>
                        <defs>
                            <linearGradient id={`run-${color.slice(1)}`} x1="0" y1="0" x2="0" y2="1">
                                <stop offset="0%" stopColor={color} stopOpacity={0.45} />
                                <stop offset="100%" stopColor={color} stopOpacity={0} />
                            </linearGradient>
                        </defs>
                        <CartesianGrid vertical={false} stroke="#ffffff10" />
                        <XAxis dataKey="name" {...axis} interval="preserveStartEnd" />
                        <YAxis {...axis} tickFormatter={compact} width={44} />
                        <Tooltip content={<Tip />} />
                        <Area type="monotone" dataKey="running" name="Running total" stroke={color} strokeWidth={2} fill={`url(#run-${color.slice(1)})`} />
                    </AreaChart>
                </ResponsiveContainer>
            </Box>
        </div>
    );
}

function PeopleCharts({ people, color }: { people: Person[]; color: string }) {
    const top = people.slice(0, 8).map((p) => ({ name: p.name.split(" ")[0], full: p.name, value: p.total / 100 }));
    const slices = useMemo(() => {
        const head = people.slice(0, 5).map((p, i) => ({ name: p.name, value: p.total / 100, fill: SLICES[i] }));
        const rest = people.slice(5).reduce((s, p) => s + p.total, 0);
        return rest > 0 ? [...head, { name: "Everyone else", value: rest / 100, fill: SLICES[5] }] : head;
    }, [people]);
    const sum = slices.reduce((s, d) => s + d.value, 0);
    return (
        <div className="grid gap-3 lg:grid-cols-2">
            <Box title="Who has the most" note="The eight biggest totals.">
                <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={top} layout="vertical" margin={{ top: 0, right: 12, left: 0, bottom: 0 }}>
                        <CartesianGrid horizontal={false} stroke="#ffffff10" />
                        <XAxis type="number" {...axis} tickFormatter={compact} />
                        <YAxis type="category" dataKey="name" {...axis} width={64} />
                        <Tooltip content={<Tip />} cursor={{ fill: "#ffffff0d" }} />
                        <Bar dataKey="value" name="Total" fill={color} radius={[0, 4, 4, 0]} />
                    </BarChart>
                </ResponsiveContainer>
            </Box>
            <section className={card}>
                <h3 className="text-sm font-semibold">Share of the total</h3>
                <div className="relative mt-2 h-44">
                    <ResponsiveContainer width="100%" height="100%">
                        <PieChart>
                            <Pie data={slices} dataKey="value" nameKey="name" innerRadius="62%" outerRadius="92%" paddingAngle={2} stroke={SURFACE} startAngle={90} endAngle={-270}>
                                {slices.map((d) => <Cell key={d.name} fill={d.fill} />)}
                            </Pie>
                            <Tooltip content={<Tip />} />
                        </PieChart>
                    </ResponsiveContainer>
                    <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                        <span className="text-[11px] text-white/50">All people</span>
                        <b className="text-lg tabular-nums">{compact(sum)}</b>
                    </div>
                </div>
                <ul className="mt-2 space-y-1">
                    {slices.map((d) => (
                        <li key={d.name} className="flex items-center gap-2 text-xs">
                            <i className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: d.fill }} />
                            <span className="min-w-0 flex-1 truncate text-white/70">{d.name}</span>
                            <b className="tabular-nums">{ksh(d.value * 100)}</b>
                            <span className="w-10 text-right text-white/45">{sum ? Math.round((d.value / sum) * 100) : 0}%</span>
                        </li>
                    ))}
                </ul>
            </section>
        </div>
    );
}

/** "all", "y:2026" (a whole year) or "m:2026-01" (one month): which part of the record to show or download. */
const scopeOf = (sel: string) => (sel.startsWith("m:") ? { period: sel.slice(2) } : sel.startsWith("y:") ? { year: sel.slice(2) } : undefined);

/** The same ledger narrowed to a month or a year, with the totals worked out again. */
function scoped(l: Ledger, sel: string): Ledger {
    const keep = (per: string) => sel === "all" || (sel.startsWith("m:") ? per === sel.slice(2) : per.startsWith(`${sel.slice(2)}-`));
    const periods = l.periods.filter((p) => keep(p.period));
    const done = new Set(periods.filter((p) => p.status === "final").map((p) => p.period));
    const people = l.people.map((p) => {
        const months = Object.fromEntries(Object.entries(p.months).filter(([per]) => keep(per)));
        const final = Object.entries(months).reduce((s, [per, c]) => s + (done.has(per) ? c : 0), 0);
        const draft = Object.values(months).reduce((s, c) => s + c, 0) - final;
        return { ...p, months, final, draft, total: final + draft };
    }).filter((p) => p.total > 0).sort((a, b) => b.total - a.total);
    const by_month = Object.fromEntries(periods.map((p) => [p.period, l.by_month[p.period] ?? 0]));
    const newest = periods.length ? periods[periods.length - 1].period : null;
    return {
        ...l, periods, people, by_month,
        totals: {
            final: people.reduce((s, p) => s + p.final, 0), draft: people.reduce((s, p) => s + p.draft, 0),
            total: people.reduce((s, p) => s + p.total, 0), people: people.length, newest,
            paying_now: newest ? people.filter((p) => (p.months[newest] ?? 0) > 0).length : 0,
        },
    };
}

/** The sheet on white "paper", with the same columns as the PDF (whole sheet, or one person's statement). */
function Paper({ ledger, person, onClose }: { ledger: Ledger; person?: Person; onClose: () => void }) {
    useEffect(() => {
        const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
        window.addEventListener("keydown", esc);
        return () => window.removeEventListener("keydown", esc);
    }, [onClose]);
    const w = WORDS[ledger.kind];
    const status = Object.fromEntries(ledger.periods.map((p) => [p.period, p.status]));
    const pending = ledger.periods.some((p) => p.status !== "final");
    const pers = ledger.periods.map((p) => p.period);
    const shown = pers.slice(-12), earlier = pers.slice(0, -12);
    const th = "border border-[#d0d3d8] bg-[#17181d] px-2 py-2 text-white";
    const td = "border border-[#d0d3d8] px-2 py-1.5";
    const dash = (c: number) => (c ? exact(c) : "-");
    let run = 0;
    return (
        <div className="fixed inset-0 z-[60] overflow-y-auto bg-black/70 p-2 sm:p-6" onClick={onClose}>
            <div role="dialog" aria-modal="true" aria-label={`${w.title} preview`} data-testid="ledger-preview" onClick={(e) => e.stopPropagation()}
                className="payroll-dark mx-auto w-full max-w-5xl rounded-3xl border border-white/10 bg-[#141415] p-3 text-white sm:p-5">
                <div className="mb-2 flex items-center justify-between gap-3">
                    <p className="text-xs text-white/55">This is how the PDF will look. On a phone, swipe sideways to see every column.</p>
                    <button type="button" onClick={onClose} aria-label="Close preview" className="rounded-full bg-white/10 p-1.5"><X size={16} /></button>
                </div>
                <div className="rounded-2xl p-3 sm:p-5" style={{ background: "#fff", color: "#111216" }}>
                    <h3 className="text-lg font-bold">Printex Engineers - {w.title}</h3>
                    <p className="text-xs">
                        {person ? <b>{person.name}{person.phone ? ` · ${person.phone}` : ""}</b> : `${plural(ledger.people.length, "person", "people")} · ${plural(pers.length, "saved month")}`}
                        {pending && <b className="text-[#a24a05]"> · DRAFT - not yet finalised</b>}
                    </p>
                    <p className="mt-1 text-xs">
                        Counted as done (finalised): <b>KSh {exact(person ? person.final : ledger.totals.final)}</b> · Pending (draft): <b>KSh {exact(person ? person.draft : ledger.totals.draft)}</b> · Total: <b>KSh {exact(person ? person.total : ledger.totals.total)}</b>
                    </p>
                    <div className="mt-3 overflow-x-auto">
                        {person ? (
                            <table data-nostack className="w-full min-w-[420px] border-collapse text-[11px] tabular-nums">
                                <thead><tr className="text-right"><th className={`${th} text-left`}>Month</th><th className={`${th} text-left`}>Status</th><th className={th}>Amount (KSh)</th><th className={th}>Running total (KSh)</th></tr></thead>
                                <tbody className="text-right">
                                    {pers.filter((per) => (person.months[per] ?? 0) > 0).map((per) => (
                                        <tr key={per} className="odd:bg-white even:bg-[#f5f6f8]">
                                            <td className={`${td} text-left`}>{monthName(per)}</td>
                                            <td className={`${td} text-left`}>{status[per] === "final" ? "Finalised" : "Draft"}</td>
                                            <td className={td}>{exact(person.months[per])}</td>
                                            <td className={td}>{exact((run += person.months[per]))}</td>
                                        </tr>
                                    ))}
                                </tbody>
                                <tfoot className="text-right font-bold"><tr style={{ background: "#e4f9ef" }}><td className={`${td} text-left`}>TOTAL</td><td className={td} /><td className={td}>{exact(person.total)}</td><td className={td}>{exact(person.total)}</td></tr></tfoot>
                            </table>
                        ) : (
                            <table data-nostack className="w-full min-w-[640px] border-collapse text-[11px] tabular-nums">
                                <thead>
                                    <tr className="text-right">
                                        <th className={`${th} text-left`}>Name</th>
                                        {shown.map((per) => <th key={per} className={th}>{short(per)}{status[per] === "final" ? "" : <><br />draft</>}</th>)}
                                        {earlier.length > 0 && <th className={th}>Earlier</th>}
                                        <th className={th}>Total</th>
                                    </tr>
                                </thead>
                                <tbody className="text-right">
                                    {ledger.people.map((p) => (
                                        <tr key={p.employee_id} className="odd:bg-white even:bg-[#f5f6f8]">
                                            <td className={`${td} whitespace-nowrap text-left`}>{p.name}</td>
                                            {shown.map((per) => <td key={per} className={td}>{dash(p.months[per] ?? 0)}</td>)}
                                            {earlier.length > 0 && <td className={td}>{dash(earlier.reduce((s, per) => s + (p.months[per] ?? 0), 0))}</td>}
                                            <td className={`${td} font-bold`}>{dash(p.total)}</td>
                                        </tr>
                                    ))}
                                </tbody>
                                <tfoot className="text-right font-bold">
                                    <tr style={{ background: "#e4f9ef" }}>
                                        <td className={`${td} text-left`}>TOTAL</td>
                                        {shown.map((per) => <td key={per} className={td}>{dash(ledger.by_month[per] ?? 0)}</td>)}
                                        {earlier.length > 0 && <td className={td}>{dash(earlier.reduce((s, per) => s + (ledger.by_month[per] ?? 0), 0))}</td>}
                                        <td className={td}>{dash(ledger.totals.total)}</td>
                                    </tr>
                                </tfoot>
                            </table>
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
}

/** Preview, PDF, Excel, print and share for the whole sheet (no id) or one person. */
function Copies({ kind, id, name, ledger, person }: { kind: LedgerKind; id?: string; name: string; ledger: Ledger; person?: Person }) {
    const [busy, setBusy] = useState<"" | "pdf" | "excel" | "print">("");
    const [preview, setPreview] = useState(false);
    const [sel, setSel] = useState("all");
    const scope = scopeOf(sel);
    const years = Array.from(new Set(ledger.periods.map((p) => p.period.slice(0, 4))));
    const base = `printex-${FILE_WORD[kind]}${id ? `-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}` : ""}${sel === "all" ? "" : `-${sel.slice(2)}`}`;
    const shown = useMemo(() => scoped(ledger, sel), [ledger, sel]);
    const shownPerson = person ? (shown.people.find((p) => p.employee_id === person.employee_id) ?? { ...person, months: {}, final: 0, draft: 0, total: 0 }) : undefined;
    async function run(what: "pdf" | "excel" | "print") {
        setBusy(what);
        try {
            if (what === "excel") downloadBlob(await payrollApi.ledgerExcel(kind, id, scope), `${base}.xlsx`);
            else if (what === "pdf") downloadBlob(await payrollApi.ledgerPdf(kind, id, scope), `${base}.pdf`);
            else printPdfBlob(await payrollApi.ledgerPdf(kind, id, scope));
        } catch { toast.error("Couldn't prepare that file. Please try again."); }
        finally { setBusy(""); }
    }
    const spin = (k: string, icon: React.ReactNode) => (busy === k ? <Loader2 size={13} className="animate-spin" /> : icon);
    return (
        <div className="flex flex-wrap items-center gap-2">
            <select aria-label="Which months to preview, download, print or share" value={sel} onChange={(e) => setSel(e.target.value)}
                style={{ colorScheme: "dark" }} className="rounded-full border border-white/10 bg-[#1b1c1e] px-3 py-2 text-xs font-semibold text-white">
                <option value="all">All months</option>
                {years.length > 0 && <optgroup label="A whole year">{years.map((y) => <option key={y} value={`y:${y}`}>Year {y}</option>)}</optgroup>}
                {ledger.periods.length > 0 && <optgroup label="One month">{ledger.periods.map((p) => <option key={p.period} value={`m:${p.period}`}>{monthName(p.period)}</option>)}</optgroup>}
            </select>
            <button type="button" onClick={() => setPreview(true)} className={pill}><Eye size={13} /> Preview</button>
            {preview && <Paper ledger={shown} person={shownPerson} onClose={() => setPreview(false)} />}
            <button type="button" onClick={() => run("pdf")} disabled={!!busy} className={pill}>{spin("pdf", <FileText size={13} />)} PDF</button>
            <button type="button" onClick={() => run("excel")} disabled={!!busy} className={pill}>{spin("excel", <FileSpreadsheet size={13} />)} Excel</button>
            <button type="button" onClick={() => run("print")} disabled={!!busy} className={pill}>{spin("print", <Printer size={13} />)} Print</button>
            <SharePdfButton getPdf={() => payrollApi.ledgerPdf(kind, id, scope)} filename={`${base}.pdf`}
                title={`Printex ${FILE_WORD[kind]}${id ? ` - ${name}` : ""}${sel === "all" ? "" : ` - ${sel.startsWith("y:") ? sel.slice(2) : monthName(sel.slice(2))}`}`} className={`${pill} !border-[#4ee6b0]/40 !text-[#4ee6b0]`} />
        </div>
    );
}

function Statement({ ledger, person, onBack }: { ledger: Ledger; person: Person; onBack: () => void }) {
    const w = WORDS[ledger.kind];
    const status = Object.fromEntries(ledger.periods.map((p) => [p.period, p.status]));
    let run = 0;
    const lines = ledger.periods.filter((p) => (person.months[p.period] ?? 0) > 0).map((p) => ({ period: p.period, cents: person.months[p.period], status: p.status, running: (run += person.months[p.period]) }));
    return (
        <div className="space-y-3">
            <button type="button" onClick={onBack} className="flex items-center gap-1.5 text-sm font-semibold text-white/60 hover:text-white"><ArrowLeft size={15} /> Everyone</button>
            <header className="flex flex-wrap items-start justify-between gap-3">
                <div>
                    <h2 className="text-xl font-semibold">{person.name}</h2>
                    <p className="text-sm text-white/50">{w.title} statement{person.phone ? ` · ${person.phone}` : ""}</p>
                </div>
                <Copies kind={ledger.kind} id={person.employee_id} name={person.name} ledger={ledger} person={person} />
            </header>
            <section className="grid grid-cols-2 gap-2 lg:grid-cols-4">
                <Tile label="Taken off so far" value={ksh(person.total)} note="saved and draft months" color={w.color} />
                <Tile label="In saved payrolls" value={ksh(person.final)} note="finalised months" color="#4ee6b0" />
                <Tile label="Months deducted" value={String(person.active_months)} note={`${short(person.first)} to ${short(person.last)}`} color="#4aa8ff" />
                <Tile label="Newest month" value={ksh(person.latest)} note={ledger.totals.newest ? monthName(ledger.totals.newest) : "no month yet"} color="#e0608f" />
            </section>
            <MonthCharts ledger={ledger} person={person} color={w.color} />
            <section className={card}>
                <h3 className="text-sm font-semibold">Statement</h3>
                <ul className="mt-2 divide-y divide-white/[.07]">
                    {lines.map((l) => (
                        <li key={l.period} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2.5 text-sm">
                            <span className="min-w-0 flex-1 basis-32 font-medium">{monthName(l.period)}</span>
                            <span className={`whitespace-nowrap rounded-full px-2.5 py-0.5 text-[11px] font-bold ${status[l.period] === "final" ? "bg-[#dff8ec] text-[#06603f]" : "bg-[#ffeccc] text-[#8a4b00]"}`}>{status[l.period] === "final" ? "Final" : "Draft"}</span>
                            <span className="w-28 text-right tabular-nums">{exact(l.cents)}</span>
                            <span className="w-32 text-right tabular-nums text-white/55">{exact(l.running)}</span>
                        </li>
                    ))}
                </ul>
                <p className="mt-2 flex justify-end gap-4 border-t border-white/10 pt-2 text-xs text-white/50">
                    <span>Amount</span><span className="w-32 text-right">Running total</span>
                </p>
            </section>
        </div>
    );
}

export default function LedgerPage({ kind }: { kind: LedgerKind }) {
    const w = WORDS[kind];
    const Icon = w.icon;
    const [q, setQ] = useState("");
    const [picked, setPicked] = useState<string | null>(null);
    const { data, isLoading, isError } = useQuery<Ledger>({
        queryKey: ["payroll", "ledger", kind],
        queryFn: () => payrollApi.ledger(kind).then((r) => r.data),
        refetchOnWindowFocus: true,
    });

    if (isError) return <div className="rounded-3xl bg-[#141415] p-10 text-center text-sm text-white">Couldn&apos;t load the {w.title.toLowerCase()}. Please try again.</div>;
    if (isLoading || !data) return <div className="h-96 animate-pulse rounded-3xl bg-[#141415]" />;

    const person = data.people.find((p) => p.employee_id === picked);
    if (person) return <Statement ledger={data} person={person} onBack={() => setPicked(null)} />;

    const t = data.totals;
    const needle = q.trim().toLowerCase();
    const list = data.people.filter((p) => !needle || `${p.name} ${p.phone ?? ""}`.toLowerCase().includes(needle));
    const average = t.people ? Math.round(t.total / t.people) : 0;

    return (
        <div className="space-y-3" data-testid={`ledger-${kind}`}>
            <header className="flex flex-wrap items-start justify-between gap-3">
                <div>
                    <h1 className="flex items-center gap-2 text-2xl font-semibold sm:text-[28px]"><Icon size={24} style={{ color: w.color }} aria-hidden /> {w.title}</h1>
                    <p className="max-w-prose text-sm text-white/50">What came off each person&apos;s pay as {w.one}, month by month, from your payrolls. Type an advance on a person&apos;s pay and it shows here with its graphs.</p>
                </div>
                {data.people.length > 0 && <Copies kind={kind} name="Everyone" ledger={data} />}
            </header>

            {data.people.length === 0 ? (
                <div className={`${card} text-center`}>
                    <p className="text-sm font-semibold">No {w.one} recorded yet</p>
                    <p className="mx-auto mt-1 max-w-md text-sm text-white/55">
                        Open a payroll, tap a person, and type the amount in <b>{w.where}</b> under &ldquo;What comes off&rdquo;. It shows up here as soon as you save.
                    </p>
                </div>
            ) : (
                <>
                    <section className="grid grid-cols-2 gap-2 lg:grid-cols-4">
                        <Tile label="Taken off so far" value={ksh(t.total)} note="saved and draft months" color={w.color} />
                        <Tile label="In saved payrolls" value={ksh(t.final)} note={t.draft ? `${ksh(t.draft)} more in drafts` : "no drafts counted"} color="#4ee6b0" />
                        <Tile label="People" value={String(t.people)} note={`average ${ksh(average)} each`} color="#4aa8ff" />
                        <Tile label="Newest month" value={String(t.paying_now)} note={t.newest ? `${plural(t.paying_now, "person", "people")} in ${monthName(t.newest)}` : "no month yet"} color="#e0608f" />
                    </section>
                    <MonthCharts ledger={data} color={w.color} />
                    <PeopleCharts people={data.people} color={w.color} />

                    <section className={card}>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <h2 className="flex items-center gap-2 text-base font-semibold"><Users size={16} aria-hidden /> Each person</h2>
                            <label className="relative block sm:w-64">
                                <span className="sr-only">Search people</span>
                                <Search size={14} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-white/40" />
                                <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search people"
                                    className="w-full rounded-full border border-white/10 py-2 pl-9 pr-4 text-sm outline-none focus:border-[#4ee6b0]" />
                            </label>
                        </div>
                        <ul className="mt-2 divide-y divide-white/[.07]">
                            {list.map((p) => (
                                <li key={p.employee_id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
                                    <div className="min-w-0 flex-1 basis-44">
                                        <p className="truncate text-sm font-semibold">{p.name}</p>
                                        <p className="text-xs text-white/45">{plural(p.active_months, "month")} · {short(p.first)} to {short(p.last)}</p>
                                    </div>
                                    <p className="text-right"><span className="block text-sm font-semibold tabular-nums">{ksh(p.total)}</span>
                                        <span className="block text-[11px] text-white/45">{p.latest > 0 ? `${exact(p.latest)} newest month` : "not in newest month"}</span></p>
                                    <button type="button" onClick={() => setPicked(p.employee_id)} className={pill}>Open statement</button>
                                </li>
                            ))}
                        </ul>
                        {!list.length && <p className="py-8 text-center text-sm text-white/50">No one matches that.</p>}
                    </section>
                    <p className="text-xs text-white/40">This shows what was taken off, not what is still owed. {kind === "advance" ? "Each advance is taken off in the month it is typed." : `No ${w.one} balance is kept in the system.`}</p>
                </>
            )}
        </div>
    );
}
