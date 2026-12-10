"use client";
/** The month on white "paper", with the same columns as the PDF. */
import { DEDUCTIONS, EARNINGS, cell, monthName, plural, type Row, type Saved, type Totals } from "./pay";

export default function Preview({ saved, rows, totals }: { saved: Saved; rows: Row[]; totals: Totals }) {
    const th = "border border-[#d0d3d8] bg-[#17181d] px-2 py-2 text-white";
    const td = "border border-[#d0d3d8] px-2 py-1.5";
    return (
        <div data-testid="payroll-preview">
            <p className="mb-2 text-xs text-white/55">This is how the PDF will look. On a phone, swipe sideways to see every column.</p>
            <div className="rounded-2xl p-3 sm:p-5" style={{ background: "#fff", color: "#111216" }}>
                <h3 className="text-lg font-bold">Printex Engineers - Payroll</h3>
                <p className="text-xs">
                    {monthName(saved.period)} · {plural(rows.length, "person", "people")} · amounts in KSh
                    {saved.status !== "final" && <b className="text-[#a24a05]"> · DRAFT - not yet finalised</b>}
                </p>
                <div className="mt-3 overflow-x-auto">
                    <table data-nostack className="w-full min-w-[1100px] border-collapse text-[11px] tabular-nums">
                        <thead>
                            <tr className="text-right">
                                <th className={`${th} text-left`}>Name</th>
                                <th className={`${th} text-left`}>Phone</th>
                                <th className={th}>Leave days</th>
                                {EARNINGS.map(([k, l]) => <th key={k} className={th}>{l}</th>)}
                                <th className={th}>Total</th>
                                {DEDUCTIONS.map(([k, l]) => <th key={k} className={th}>{l}</th>)}
                                <th className={th}>Amount due</th>
                            </tr>
                        </thead>
                        <tbody className="text-right">
                            {rows.map((r) => (
                                <tr key={r.entry_id} className="odd:bg-white even:bg-[#f5f6f8]">
                                    <td className={`${td} whitespace-nowrap text-left`}>{r.name}</td>
                                    <td className={`${td} text-left`}>{r.phone}</td>
                                    <td className={td}>{r.leave_days || "-"}</td>
                                    {EARNINGS.map(([k]) => <td key={k} className={td}>{cell(r[k])}</td>)}
                                    <td className={td}>{cell(r.total)}</td>
                                    {DEDUCTIONS.map(([k]) => <td key={k} className={td}>{cell(r[k])}</td>)}
                                    <td className={`${td} font-bold`}>{cell(r.amount_due)}</td>
                                </tr>
                            ))}
                        </tbody>
                        <tfoot className="text-right font-bold">
                            <tr style={{ background: "#e4f9ef" }}>
                                <td className={`${td} text-left`}>TOTAL</td>
                                <td className={td} />
                                <td className={td}>{totals.leave_days || "-"}</td>
                                {EARNINGS.map(([k]) => <td key={k} className={td}>{cell(totals[k])}</td>)}
                                <td className={td}>{cell(totals.total)}</td>
                                {DEDUCTIONS.map(([k]) => <td key={k} className={td}>{cell(totals[k])}</td>)}
                                <td className={td}>{cell(totals.amount_due)}</td>
                            </tr>
                        </tfoot>
                    </table>
                </div>
            </div>
        </div>
    );
}
