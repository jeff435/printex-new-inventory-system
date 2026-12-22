"use client";
/** The month on white "paper", with the same columns as the PDF. */
import { AFTER, DEDUCTIONS, EARNINGS, cell, monthName, plural, type Row, type Saved, type Totals } from "./pay";
import { monthDays, totalsOf } from "./Timesheet";

export default function Preview({ saved, rows, totals }: { saved: Saved; rows: Row[]; totals: Totals }) {
    const th = "border border-[#d0d3d8] bg-[#17181d] px-2 py-2 text-white";
    const td = "border border-[#d0d3d8] px-2 py-1.5";
    const days = monthDays(saved.period);
    const rules = { normal: saved.day_hours, rest: saved.break_hours };
    const filled = rows.some((r) => Object.keys(r.timesheet).length > 0);
    const hours = filled ? rows.map((r) => ({ id: r.entry_id, name: r.name, t: totalsOf(r.timesheet, days, rules) })) : [];
    const columns = [["days", "Days"], ["sundays", "Sundays"], ["leave", "Leave"], ["absent", "Absent"], ["regular", "Regular hrs"], ["overtime", "Overtime"], ["total", "Total hrs"]] as const;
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
                    <table data-nostack className="w-full min-w-[1300px] border-collapse text-[11px] tabular-nums">
                        <thead>
                            <tr className="text-right">
                                <th className={`${th} text-left`}>Name</th>
                                <th className={`${th} text-left`}>Phone</th>
                                <th className={th}>Leave days</th>
                                {EARNINGS.map(([k, l]) => <th key={k} className={th}>{l}</th>)}
                                <th className={th}>Total</th>
                                {DEDUCTIONS.map(([k, l]) => <th key={k} className={th}>{l}</th>)}
                                {AFTER.map(([k, l]) => <th key={k} className={`${th} font-extrabold ${k === "bonus" ? "!text-[#4ade80]" : "!text-[#fbbf24]"}`}>{l}</th>)}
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
                                    {AFTER.map(([k]) => <td key={k} className={`${td} ${r[k] ? (k === "bonus" ? "font-bold text-[#15803d]" : "font-bold text-[#b45309]") : ""}`}>{cell(r[k])}</td>)}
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
                                {AFTER.map(([k]) => <td key={k} className={`${td} ${totals[k] ? (k === "bonus" ? "font-bold text-[#15803d]" : "font-bold text-[#b45309]") : ""}`}>{cell(totals[k])}</td>)}
                                <td className={td}>{cell(totals.amount_due)}</td>
                            </tr>
                        </tfoot>
                    </table>
                </div>
                {filled && (
                    <div className="mt-5" data-testid="preview-hours">
                        <h4 className="text-sm font-bold">Hours worked (from the timesheet)</h4>
                        <div className="mt-2 overflow-x-auto">
                            <table data-nostack className="min-w-[640px] border-collapse text-[11px] tabular-nums">
                                <thead>
                                    <tr className="text-right">
                                        <th className={`${th} text-left`}>Name</th>
                                        {columns.map(([k, l]) => <th key={k} className={th}>{l}</th>)}
                                    </tr>
                                </thead>
                                <tbody className="text-right">
                                    {hours.map((h) => (
                                        <tr key={h.id} className="even:bg-[#f5f6f8]">
                                            <td className={`${td} whitespace-nowrap text-left`}>{h.name}</td>
                                            {columns.map(([k]) => <td key={k} className={td}>{h.t[k] || "-"}</td>)}
                                        </tr>
                                    ))}
                                </tbody>
                                <tfoot className="text-right font-bold">
                                    <tr style={{ background: "#e4f9ef" }}>
                                        <td className={`${td} text-left`}>TOTAL</td>
                                        {columns.map(([k]) => <td key={k} className={td}>{Math.round(hours.reduce((sum, h) => sum + h.t[k], 0) * 100) / 100 || "-"}</td>)}
                                    </tr>
                                </tfoot>
                            </table>
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
}
