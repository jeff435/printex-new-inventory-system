"use client";
/**
 * The timesheet as a page of its own in the payroll area, like Loans and Savings.
 * Pick a month, fill in the days each person worked, and get a copy of the whole
 * month's timesheet. The grid itself is Timesheet.tsx.
 */
import { useRef, useState } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarCheck2, FileSpreadsheet, FileText, Loader2, Printer } from "lucide-react";
import toast from "react-hot-toast";
import { payrollApi } from "@/lib/api";
import { downloadBlob, printPdfBlob } from "@/lib/file-export";
import SharePdfButton from "@/components/admin/SharePdfButton";
import Timesheet from "./Timesheet";
import { StatusChip, card, mint, monthName, pill, type Payroll, type Saved } from "./pay";

export default function TimesheetPage({ payrolls, canEdit, onCreate }: { payrolls: Saved[]; canEdit: boolean; onCreate: () => void }) {
    const months = [...payrolls].sort((a, b) => (a.period < b.period ? 1 : -1));
    const [chosen, setChosen] = useState<string | null>(null);
    const month = chosen && months.some((m) => m.period === chosen) ? chosen : months[0]?.period ?? null;
    const queryClient = useQueryClient();
    const flush = useRef<() => Promise<unknown>>(async () => {});
    const [busy, setBusy] = useState<"" | "pdf" | "excel" | "print">("");

    const { data, isLoading, isError } = useQuery<Payroll>({
        queryKey: ["payroll", month],
        queryFn: () => payrollApi.get(month ?? undefined).then((r) => r.data),
        enabled: !!month,
        placeholderData: keepPreviousData,
        refetchOnWindowFocus: true,
    });
    const refresh = () => queryClient.invalidateQueries({ queryKey: ["payroll"] });

    if (!month) {
        return (
            <section className={`${card} text-center`}>
                <CalendarCheck2 size={22} className="mx-auto text-white/50" aria-hidden />
                <p className="mt-2 text-sm font-semibold">No month to keep a timesheet for yet</p>
                <p className="mx-auto mt-1 max-w-md text-sm text-white/55">A timesheet belongs to a month. Create that month&apos;s payroll first, then come back here to fill in the days.</p>
                {canEdit && <button type="button" onClick={onCreate} className={`${mint} mx-auto mt-3`}>Create a payroll</button>}
            </section>
        );
    }

    const saved = data?.current?.period === month ? data.current : null;
    const base = `printex-timesheet-${month}`;
    async function file(kind: "pdf" | "excel" | "print") {
        setBusy(kind);
        try {
            await flush.current();
            if (kind === "excel") downloadBlob(await payrollApi.timesheetExcel(month!), `${base}.xlsx`);
            else if (kind === "pdf") downloadBlob(await payrollApi.timesheetPdf(month!), `${base}.pdf`);
            else printPdfBlob(await payrollApi.timesheetPdf(month!));
        } catch { toast.error("Couldn't prepare that file. Please try again."); }
        finally { setBusy(""); }
    }
    const spin = (k: string, icon: React.ReactNode) => (busy === k ? <Loader2 size={13} className="animate-spin" /> : icon);

    return (
        <div className="space-y-3" data-testid="timesheet-page">
            <header className="flex flex-wrap items-start justify-between gap-3">
                <div>
                    <h1 className="flex items-center gap-2 text-2xl font-semibold sm:text-[28px]"><CalendarCheck2 size={24} className="text-[#4ee6b0]" aria-hidden /> Timesheet</h1>
                    <p className="max-w-prose text-sm text-white/50">Who came in, on which day, and for how long. Pick the month, then tap a person.</p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    <button type="button" onClick={() => file("pdf")} disabled={!!busy || !saved} className={pill}>{spin("pdf", <FileText size={13} />)} PDF</button>
                    <button type="button" onClick={() => file("excel")} disabled={!!busy || !saved} className={pill}>{spin("excel", <FileSpreadsheet size={13} />)} Excel</button>
                    <button type="button" onClick={() => file("print")} disabled={!!busy || !saved} className={pill}>{spin("print", <Printer size={13} />)} Print</button>
                    <SharePdfButton key={month} getPdf={async () => { await flush.current(); return payrollApi.timesheetPdf(month); }}
                        filename={`${base}.pdf`} title={`Printex timesheet - ${monthName(month)}`} disabled={!saved} className={`${pill} !border-[#4ee6b0]/40 !text-[#4ee6b0]`} />
                </div>
            </header>

            <nav aria-label="Timesheet months" className="no-scrollbar -mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
                {months.map((p) => (
                    <button key={p.period} type="button" onClick={() => setChosen(p.period)} aria-current={p.period === month ? "true" : undefined}
                        className={`shrink-0 whitespace-nowrap rounded-full border-2 px-3.5 py-1.5 text-xs font-semibold ${p.period === month ? "border-[#4ee6b0] bg-white text-black" : "border-white/10 text-white/70 hover:bg-white/[.06]"}`}>
                        {p.period === month ? "✓ " : ""}{monthName(p.period)}{p.status === "final" ? " 🔒" : ""}
                    </button>
                ))}
            </nav>

            {isError ? <div className="rounded-3xl bg-[#141415] p-10 text-center text-sm text-white">Couldn&apos;t load this timesheet. Please try again.</div>
                : isLoading || !data || !saved ? <div className="h-96 animate-pulse rounded-3xl bg-[#141415]" />
                : (
                    <>
                        <p className="flex flex-wrap items-center gap-2 text-sm text-white/60">{monthName(month)} <StatusChip status={saved.status} /></p>
                        <Timesheet saved={saved} rows={data.rows} canEdit={canEdit} refresh={refresh} flush={flush} />
                    </>
                )}
        </div>
    );
}
