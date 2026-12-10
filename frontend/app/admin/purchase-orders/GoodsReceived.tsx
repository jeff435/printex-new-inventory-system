"use client";
/**
 * Goods received — two things in one place:
 *   • book a part in directly: search its part number, see its photo, type how
 *     many came in, and the stock is updated;
 *   • the record of everything received, downloadable as PDF / Excel / print
 *     so there is a hard copy to file and a soft copy kept for tracking.
 * Receipts from purchase orders show up here too.
 */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FileSpreadsheet, FileText, Loader2, PackagePlus, Printer, X } from "lucide-react";
import toast from "react-hot-toast";
import { purchasesApi } from "@/lib/api";
import { downloadBlob, openPdfBlob, printPdfBlob } from "@/lib/file-export";
import SharePdfButton from "@/components/admin/SharePdfButton";
import PartThumb from "@/components/admin/PartThumb";
import { Card, SectionTitle, PartSearch, inputCls, nf, useSuppliers } from "./shared";

const RANGES: [number, string][] = [[7, "Last 7 days"], [30, "Last 30 days"], [90, "Last 3 months"], [365, "Last year"], [0, "All time"]];

export default function GoodsReceived({ branchId, supplierId }: { branchId: string; supplierId: string }) {
    const qc = useQueryClient();
    const suppliers = useSuppliers();
    const [picked, setPicked] = useState<any | null>(null);
    const [qty, setQty] = useState("1");
    const [from, setFrom] = useState("");
    const [note, setNote] = useState("");
    const [days, setDays] = useState(30);
    const [busy, setBusy] = useState<"" | "pdf" | "xlsx" | "print">("");

    const log = useQuery({
        queryKey: ["goods-received", days, branchId],
        queryFn: () => purchasesApi.goodsReceived({ days, branch_id: branchId || undefined }).then((r) => r.data as any[]),
        refetchInterval: 60_000,
    });

    const receive = useMutation({
        mutationFn: () => purchasesApi.receiveDirect({
            product_id: picked.id, branch_id: branchId, quantity: parseInt(qty, 10),
            supplier_id: from || undefined, note: note.trim() || undefined,
        }).then((r) => r.data),
        onSuccess: (r: any) => {
            ["goods-received", "po-report", "admin-inventory", "admin-analytics-summary"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
            toast.success(`+${r.added} ${r.name} — now ${r.quantity_on_hand} on hand`);
            setPicked(null); setQty("1"); setNote("");
        },
        onError: (e: any) => toast.error(e?.response?.data?.detail || e?.response?.data?.message || "Couldn't update the stock"),
    });

    async function file(kind: "pdf" | "xlsx" | "print") {
        setBusy(kind);
        const params = { days, branch_id: branchId || undefined };
        try {
            if (kind === "xlsx") downloadBlob(await purchasesApi.goodsReceivedExcelBlob(params), "goods_received.xlsx");
            else if (kind === "pdf") openPdfBlob(await purchasesApi.goodsReceivedPdfBlob(params));
            else printPdfBlob(await purchasesApi.goodsReceivedPdfBlob(params));
        } catch { toast.error("Couldn't prepare that file"); }
        finally { setBusy(""); }
    }

    const rows = log.data ?? [];
    const units = rows.reduce((s, r) => s + r.quantity, 0);
    const okQty = parseInt(qty, 10) > 0;

    return (
        <Card>
            <SectionTitle step={3} title="Goods received" hint="Book in a part that has come back, then keep the record. Search the part number, check the photo, type how many arrived — the inventory updates by itself." />

            {/* Book in a part */}
            <div className="mt-4 rounded-2xl bg-gray-50 p-4">
                {!picked ? (
                    <>
                        <p className="mb-1.5 text-sm font-semibold text-gray-900">Search the part that came in</p>
                        <PartSearch onPick={(p) => { setPicked(p); setQty("1"); if (supplierId) setFrom(supplierId); }} placeholder="Part number or name…" />
                    </>
                ) : (
                    <div className="flex flex-wrap items-center gap-4">
                        <PartThumb src={picked.thumbnail_url} alt={picked.name} className="h-20 w-20 rounded-2xl" />
                        <div className="min-w-[180px] flex-1">
                            <p className="font-semibold text-gray-900">{picked.name}</p>
                            <p className="font-mono text-xs text-gray-500">{picked.part_number ?? picked.sku}</p>
                            <button onClick={() => setPicked(null)} className="mt-1 flex items-center gap-1 text-xs font-semibold text-gray-500 hover:text-red-600"><X size={12} /> Choose a different part</button>
                        </div>
                        <label className="text-xs font-semibold text-gray-600">Quantity received
                            <input type="number" min="1" autoFocus value={qty} onChange={(e) => setQty(e.target.value)}
                                onKeyDown={(e) => e.key === "Enter" && okQty && branchId && receive.mutate()}
                                className={`${inputCls} mt-1 block w-28 text-center text-base font-bold`} />
                        </label>
                        <label className="text-xs font-semibold text-gray-600">From (optional)
                            <select value={from} onChange={(e) => setFrom(e.target.value)} className={`${inputCls} mt-1 block w-44`}>
                                <option value="">—</option>
                                {(suppliers.data ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                            </select>
                        </label>
                        <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note (optional)" className={`${inputCls} w-44 self-end`} />
                        <button onClick={() => receive.mutate()} disabled={!okQty || !branchId || receive.isPending}
                            className="flex items-center gap-2 self-end rounded-2xl bg-[#ff3d00] px-5 py-3 text-sm font-semibold text-white disabled:opacity-50">
                            {receive.isPending ? <Loader2 size={15} className="animate-spin" /> : <PackagePlus size={15} />} Add to stock
                        </button>
                    </div>
                )}
            </div>

            {/* Record */}
            <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
                <p className="text-sm font-semibold text-gray-900">Record of goods received <span className="font-normal text-gray-400">· {rows.length} receipt{rows.length === 1 ? "" : "s"} · {nf.format(units)} unit{units === 1 ? "" : "s"}</span></p>
                <div className="flex flex-wrap items-center gap-2">
                    <select value={days} onChange={(e) => setDays(parseInt(e.target.value, 10))} aria-label="Period" className={`${inputCls} !py-1.5 text-xs`}>
                        {RANGES.map(([d, l]) => <option key={d} value={d}>{l}</option>)}
                    </select>
                    <button onClick={() => file("pdf")} className="flex items-center gap-1 rounded-full bg-gray-900 px-3.5 py-1.5 text-xs font-semibold text-white">
                        {busy === "pdf" ? <Loader2 size={12} className="animate-spin" /> : <FileText size={12} />} Save as PDF
                    </button>
                    <button onClick={() => file("xlsx")} className="flex items-center gap-1 rounded-full bg-gray-100 px-3.5 py-1.5 text-xs font-semibold text-gray-700 hover:bg-gray-200">
                        {busy === "xlsx" ? <Loader2 size={12} className="animate-spin" /> : <FileSpreadsheet size={12} />} Excel
                    </button>
                    <button onClick={() => file("print")} className="flex items-center gap-1 rounded-full bg-gray-100 px-3.5 py-1.5 text-xs font-semibold text-gray-700 hover:bg-gray-200">
                        {busy === "print" ? <Loader2 size={12} className="animate-spin" /> : <Printer size={12} />} Print
                    </button>
                    <SharePdfButton getPdf={() => purchasesApi.goodsReceivedPdfBlob({ days, branch_id: branchId || undefined })}
                        filename={`printex-goods-received-${new Date().toISOString().slice(0, 10)}.pdf`} title="Printex goods received" iconSize={12} />
                </div>
            </div>
            <div className="mt-3 overflow-x-auto">
                <table className="w-full min-w-[620px] text-sm">
                    <thead>
                        <tr className="text-left text-[11px] text-gray-500">
                            <th className="py-2 font-medium">Part</th><th className="py-2 font-medium">Date</th>
                            <th className="py-2 text-right font-medium">Qty in</th><th className="py-2 pl-4 font-medium">From / reference</th><th className="py-2 font-medium">By</th>
                        </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                        {log.isLoading && <tr><td colSpan={5} className="py-3"><div className="h-12 animate-pulse rounded-2xl bg-black/5" /></td></tr>}
                        {!log.isLoading && rows.length === 0 && <tr><td colSpan={5} className="py-10 text-center text-gray-400">Nothing received in this period yet.</td></tr>}
                        {rows.slice(0, 40).map((r) => (
                            <tr key={r.id}>
                                <td className="py-2">
                                    <span className="flex items-center gap-3">
                                        <PartThumb src={r.thumbnail_url} alt={r.name} className="h-10 w-10 rounded-lg" />
                                        <span className="min-w-0"><span className="block truncate font-medium text-gray-900">{r.name}</span><span className="block font-mono text-[11px] text-gray-400">{r.part_number ?? r.sku}</span></span>
                                    </span>
                                </td>
                                <td className="py-2 text-xs text-gray-500">{new Date(r.received_at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</td>
                                <td className="py-2 text-right font-semibold text-emerald-600">+{r.quantity}</td>
                                <td className="py-2 pl-4 text-xs text-gray-600">{r.supplier ? `${r.supplier} · ` : ""}{r.reference}</td>
                                <td className="py-2 text-xs text-gray-500">{r.received_by ?? "—"}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
                {rows.length > 40 && <p className="pt-2 text-center text-xs text-gray-400">Showing the latest 40 — the PDF and Excel contain all {rows.length}.</p>}
            </div>
        </Card>
    );
}
