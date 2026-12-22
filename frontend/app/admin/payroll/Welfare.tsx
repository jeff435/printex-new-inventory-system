"use client";
/**
 * Welfare: the year's loans and savings together. For the chosen year it shows what was
 * taken off in January, February, March and so on, for loans and for savings, with the
 * year's total for each, and a table of every person for loans and another for savings.
 * Preview, PDF, Excel, print and share all give the same sheet for that year.
 *
 * The figures are what was deducted in the saved payrolls (see Ledger.tsx). Months still
 * in draft are counted but marked as draft, because a draft can still change.
 */
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Eye, FileSpreadsheet, FileText, HandCoins, HeartHandshake, Loader2, PiggyBank, Printer, X } from "lucide-react";
import toast from "react-hot-toast";
import { payrollApi } from "@/lib/api";
import { downloadBlob, printPdfBlob } from "@/lib/file-export";
import SharePdfButton from "@/components/admin/SharePdfButton";
import type { Ledger } from "./Ledger";
import { card, exact, ksh, pill } from "./pay";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const dash = (c: number) => (c ? exact(c) : "-");

type Month = { period: string; name: string; status: "final" | "draft" | null; loan: number; savings: number };
type Kind = { title: string; ledger: Ledger; people: { id: string; name: string; months: number[]; total: number }[]; by_month: number[]; total: number };

/** Twelve months of one ledger, for one year. */
function yearOf(ledger: Ledger, year: string, title: string): Kind {
    const periods = Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, "0")}`);
    const people = ledger.people
        .map((p) => { const months = periods.map((per) => p.months[per] ?? 0); return { id: p.employee_id, name: p.name, months, total: months.reduce((s, c) => s + c, 0) }; })
        .filter((p) => p.total > 0).sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
    const by_month = periods.map((_, m) => people.reduce((s, p) => s + p.months[m], 0));
    return { title, ledger, people, by_month, total: by_month.reduce((s, c) => s + c, 0) };
}

function Tables({ year, loans, savings, paper }: { year: string; loans: Kind; savings: Kind; paper?: boolean }) {
    const th = paper ? "border border-[#d0d3d8] bg-[#17181d] px-2 py-2 text-white" : "border border-white/10 bg-white/[.08] px-2 py-2 text-white";
    const td = paper ? "border border-[#d0d3d8] px-2 py-1.5" : "border border-white/10 px-2 py-1.5";
    const stripe = paper ? "odd:bg-white even:bg-[#f5f6f8]" : "even:bg-white/[.03]";
    const foot = paper ? { background: "#e4f9ef" } : { background: "rgba(78,230,176,.12)" };
    const status = new Map(loans.ledger.periods.map((p) => [p.period, p.status]));
    const months: Month[] = MONTHS.map((name, m) => {
        const period = `${year}-${String(m + 1).padStart(2, "0")}`;
        return { period, name, status: status.get(period) ?? null, loan: loans.by_month[m], savings: savings.by_month[m] };
    });
    const label = (s: Month["status"]) => (s === "final" ? "Finalised" : s === "draft" ? "Draft" : "No payroll");
    const person = (kind: Kind) => (
        <div className="mt-5" data-testid={`welfare-${kind.title.toLowerCase()}`}>
            <h4 className="text-sm font-bold">{kind.title}: each person, {year}</h4>
            {kind.people.length === 0 ? <p className="mt-1 text-xs opacity-70">Nothing was taken off for {kind.title.toLowerCase()} in {year}.</p> : (
                <div className="mt-2 overflow-x-auto">
                    <table data-nostack className="w-full min-w-[820px] border-collapse text-[11px] tabular-nums">
                        <thead><tr className="text-right">
                            <th className={`${th} text-left`}>Name</th>
                            {MONTHS.map((n) => <th key={n} className={th}>{n.slice(0, 3)}</th>)}
                            <th className={th}>Year</th>
                        </tr></thead>
                        <tbody className="text-right">
                            {kind.people.map((p) => (
                                <tr key={p.id} className={stripe}>
                                    <td className={`${td} whitespace-nowrap text-left`}>{p.name}</td>
                                    {p.months.map((c, i) => <td key={i} className={td}>{dash(c)}</td>)}
                                    <td className={`${td} font-bold`}>{dash(p.total)}</td>
                                </tr>
                            ))}
                        </tbody>
                        <tfoot className="text-right font-bold"><tr style={foot}>
                            <td className={`${td} text-left`}>TOTAL</td>
                            {kind.by_month.map((c, i) => <td key={i} className={td}>{dash(c)}</td>)}
                            <td className={td}>{dash(kind.total)}</td>
                        </tr></tfoot>
                    </table>
                </div>
            )}
        </div>
    );
    return (
        <div>
            <h4 className="text-sm font-bold">Month by month, {year}</h4>
            <div className="mt-2 overflow-x-auto">
                <table data-nostack className="w-full min-w-[460px] border-collapse text-[11px] tabular-nums" data-testid="welfare-months">
                    <thead><tr className="text-right">
                        <th className={`${th} text-left`}>Month</th><th className={`${th} text-left`}>Status</th>
                        <th className={th}>Loans</th><th className={th}>Savings</th><th className={th}>Together</th>
                    </tr></thead>
                    <tbody className="text-right">
                        {months.map((r) => (
                            <tr key={r.period} className={stripe}>
                                <td className={`${td} text-left`}>{r.name}</td>
                                <td className={`${td} text-left`}>{label(r.status)}</td>
                                <td className={td}>{dash(r.loan)}</td><td className={td}>{dash(r.savings)}</td><td className={td}>{dash(r.loan + r.savings)}</td>
                            </tr>
                        ))}
                    </tbody>
                    <tfoot className="text-right font-bold"><tr style={foot}>
                        <td className={`${td} text-left`}>YEAR {year}</td><td className={td} />
                        <td className={td}>{dash(loans.total)}</td><td className={td}>{dash(savings.total)}</td><td className={td}>{dash(loans.total + savings.total)}</td>
                    </tr></tfoot>
                </table>
            </div>
            {person(loans)}
            {person(savings)}
        </div>
    );
}

function Paper({ year, loans, savings, onClose }: { year: string; loans: Kind; savings: Kind; onClose: () => void }) {
    useEffect(() => {
        const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
        window.addEventListener("keydown", esc);
        return () => window.removeEventListener("keydown", esc);
    }, [onClose]);
    const pending = loans.ledger.periods.some((p) => p.period.startsWith(`${year}-`) && p.status !== "final");
    return (
        <div className="fixed inset-0 z-[60] overflow-y-auto bg-black/70 p-2 sm:p-6" onClick={onClose}>
            <div role="dialog" aria-modal="true" aria-label={`Welfare ${year} preview`} data-testid="welfare-preview" onClick={(e) => e.stopPropagation()}
                className="payroll-dark mx-auto w-full max-w-5xl rounded-3xl border border-white/10 bg-[#141415] p-3 text-white sm:p-5">
                <div className="mb-2 flex items-center justify-between gap-3">
                    <p className="text-xs text-white/55">This is how the PDF will look. On a phone, swipe sideways to see every column.</p>
                    <button type="button" onClick={onClose} aria-label="Close preview" className="rounded-full bg-white/10 p-1.5"><X size={16} /></button>
                </div>
                <div className="rounded-2xl p-3 sm:p-5" style={{ background: "#fff", color: "#111216" }}>
                    <h3 className="text-lg font-bold">Printex Engineers - Welfare {year}</h3>
                    <p className="text-xs">
                        Loans and savings taken off each person&apos;s pay, month by month.
                        {pending && <b className="text-[#a24a05]"> DRAFT - not yet finalised</b>}
                    </p>
                    <p className="mb-3 mt-1 text-xs">
                        Loans for the year: <b>KSh {exact(loans.total)}</b> · Savings for the year: <b>KSh {exact(savings.total)}</b> · Together: <b>KSh {exact(loans.total + savings.total)}</b>
                    </p>
                    <Tables year={year} loans={loans} savings={savings} paper />
                </div>
            </div>
        </div>
    );
}

export default function Welfare() {
    const loan = useQuery<Ledger>({ queryKey: ["payroll", "ledger", "loan"], queryFn: () => payrollApi.ledger("loan").then((r) => r.data), refetchOnWindowFocus: true });
    const sav = useQuery<Ledger>({ queryKey: ["payroll", "ledger", "savings"], queryFn: () => payrollApi.ledger("savings").then((r) => r.data), refetchOnWindowFocus: true });
    const [picked, setPicked] = useState<string | null>(null);
    const [busy, setBusy] = useState<"" | "pdf" | "excel" | "print">("");
    const [preview, setPreview] = useState(false);

    if (loan.isError || sav.isError) return <div className="rounded-3xl bg-[#141415] p-10 text-center text-sm text-white">Couldn&apos;t load the welfare figures. Please try again.</div>;
    if (!loan.data || !sav.data) return <div className="h-96 animate-pulse rounded-3xl bg-[#141415]" />;

    const found = Array.from(new Set([...loan.data.periods, ...sav.data.periods].map((p) => p.period.slice(0, 4)))).sort();
    const now = String(new Date().getFullYear());
    const years = found.length ? found : [now];
    const year = picked && years.includes(picked) ? picked : years[years.length - 1];
    const loans = yearOf(loan.data, year, "Loans"), savings = yearOf(sav.data, year, "Savings");
    const base = `printex-welfare-${year}`;

    async function run(what: "pdf" | "excel" | "print") {
        setBusy(what);
        try {
            if (what === "excel") downloadBlob(await payrollApi.welfareExcel(year), `${base}.xlsx`);
            else if (what === "pdf") downloadBlob(await payrollApi.welfarePdf(year), `${base}.pdf`);
            else printPdfBlob(await payrollApi.welfarePdf(year));
        } catch { toast.error("Couldn't prepare that file. Please try again."); }
        finally { setBusy(""); }
    }
    const spin = (k: string, icon: React.ReactNode) => (busy === k ? <Loader2 size={13} className="animate-spin" /> : icon);
    const tile = (label: string, value: string, note: string, color: string) => (
        <div className="relative min-w-0 overflow-hidden rounded-2xl border border-white/[.06] bg-[#141415] px-3 py-3 sm:px-4">
            <span className="absolute inset-x-0 top-0 h-1" style={{ background: color }} />
            <p className="mt-1 text-xs text-white/55">{label}</p>
            <p className="break-words text-lg font-semibold tabular-nums sm:text-2xl">{value}</p>
            <p className="text-[11px] text-white/45">{note}</p>
        </div>
    );

    return (
        <div className="space-y-3" data-testid="welfare">
            <header className="flex flex-wrap items-start justify-between gap-3">
                <div>
                    <h1 className="flex items-center gap-2 text-2xl font-semibold sm:text-[28px]"><HeartHandshake size={24} className="text-[#4ee6b0]" aria-hidden /> Welfare</h1>
                    <p className="max-w-prose text-sm text-white/50">The year&apos;s loans and savings together: what was taken off in January, February, March and every month, with the year&apos;s total for each.</p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    <select aria-label="Year" value={year} onChange={(e) => setPicked(e.target.value)} style={{ colorScheme: "dark" }}
                        className="rounded-full border border-white/10 bg-[#1b1c1e] px-3 py-2 text-xs font-semibold text-white">
                        {years.map((y) => <option key={y} value={y}>Year {y}</option>)}
                    </select>
                    <button type="button" onClick={() => setPreview(true)} className={pill}><Eye size={13} /> Preview</button>
                    <button type="button" onClick={() => run("pdf")} disabled={!!busy} className={pill}>{spin("pdf", <FileText size={13} />)} PDF</button>
                    <button type="button" onClick={() => run("excel")} disabled={!!busy} className={pill}>{spin("excel", <FileSpreadsheet size={13} />)} Excel</button>
                    <button type="button" onClick={() => run("print")} disabled={!!busy} className={pill}>{spin("print", <Printer size={13} />)} Print</button>
                    <SharePdfButton getPdf={() => payrollApi.welfarePdf(year)} filename={`${base}.pdf`} title={`Printex welfare - ${year}`}
                        className={`${pill} !border-[#4ee6b0]/40 !text-[#4ee6b0]`} />
                </div>
            </header>
            {preview && <Paper year={year} loans={loans} savings={savings} onClose={() => setPreview(false)} />}

            <section className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {tile(`Loans in ${year}`, ksh(loans.total), `${loans.people.length} ${loans.people.length === 1 ? "person" : "people"}`, "#c98500")}
                {tile(`Savings in ${year}`, ksh(savings.total), `${savings.people.length} ${savings.people.length === 1 ? "person" : "people"}`, "#9085e9")}
                {tile(`Together in ${year}`, ksh(loans.total + savings.total), "loans and savings", "#4ee6b0")}
            </section>

            <section className={card}>
                <p className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-white/55">
                    <span className="flex items-center gap-1.5"><HandCoins size={13} className="text-[#c98500]" aria-hidden /> Loans</span>
                    <span className="flex items-center gap-1.5"><PiggyBank size={13} className="text-[#9085e9]" aria-hidden /> Savings</span>
                    <span>This is what was taken off, not what is still owed. Months still in draft are counted and marked Draft.</span>
                </p>
                <Tables year={year} loans={loans} savings={savings} />
            </section>
        </div>
    );
}
