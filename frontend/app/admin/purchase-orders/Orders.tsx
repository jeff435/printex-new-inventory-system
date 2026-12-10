"use client";
/**
 * Purchase orders grouped by supplier. For every order still on its way you
 * can download it (PDF / Excel / print), and when the goods come back tick
 * the parts that arrived and press Receive — the stock is added to the
 * inventory straight away. Parts that did not arrive stay on a new "balance"
 * order, so nothing is lost.
 */
import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronDown, ChevronUp, FileSpreadsheet, FileText, Loader2, PackageCheck, Printer, XCircle } from "lucide-react";
import toast from "react-hot-toast";
import { purchasesApi } from "@/lib/api";
import { downloadBlob, openPdfBlob, printPdfBlob } from "@/lib/file-export";
import SharePdfButton from "@/components/admin/SharePdfButton";
import { Card, SectionTitle, nf } from "./shared";

function when(iso?: string) {
    if (!iso) return "";
    return new Date(iso).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric" });
}

export default function Orders() {
    const qc = useQueryClient();
    const orders = useQuery({
        queryKey: ["purchases"],
        queryFn: () => purchasesApi.list().then((r) => r.data as any[]),
        refetchInterval: 60_000,
    });
    const [open, setOpen] = useState<string | null>(null);
    const [ticks, setTicks] = useState<Record<string, Set<string>>>({});
    const [busy, setBusy] = useState<string>("");

    const drafts = useMemo(() => (orders.data ?? []).filter((p) => p.status === "draft"), [orders.data]);
    const bySupplier = useMemo(() => {
        const m = new Map<string, any[]>();
        drafts.forEach((p) => { const k = p.supplier_name ?? "Supplier"; m.set(k, [...(m.get(k) ?? []), p]); });
        return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]));
    }, [drafts]);

    const refresh = () => {
        ["purchases", "goods-received", "po-report", "admin-inventory", "admin-analytics-summary", "supplier-spend-summary"].forEach((k) =>
            qc.invalidateQueries({ queryKey: [k] }));
    };

    const receive = useMutation({
        mutationFn: ({ id, items }: { id: string; items: string[] | undefined }) => purchasesApi.receive(id, items).then((r) => r.data),
        onSuccess: (po, vars) => {
            refresh();
            const all = drafts.find((d) => d.id === vars.id)?.items?.length ?? 0;
            const got = vars.items?.length ?? all;
            toast.success(got < all
                ? `${po.purchase_number}: ${got} part${got === 1 ? "" : "s"} received into stock. The rest moved to a new balance order.`
                : `${po.purchase_number} received — stock updated.`);
            setOpen(null);
            setTicks((t) => { const n = { ...t }; delete n[vars.id]; return n; });
        },
        onError: (e: any) => toast.error(e?.response?.data?.detail || e?.response?.data?.message || "Couldn't receive that order"),
    });
    const cancel = useMutation({
        mutationFn: (id: string) => purchasesApi.cancel(id),
        onSuccess: () => { refresh(); toast.success("Order cancelled"); },
        onError: () => toast.error("Couldn't cancel that order"),
    });

    async function file(p: any, kind: "pdf" | "xlsx" | "print") {
        setBusy(`${p.id}:${kind}`);
        try {
            if (kind === "xlsx") downloadBlob(await purchasesApi.excelBlob(p.id), `${p.purchase_number}.xlsx`);
            else if (kind === "pdf") openPdfBlob(await purchasesApi.pdfBlob(p.id));
            else printPdfBlob(await purchasesApi.pdfBlob(p.id));
        } catch { toast.error("Couldn't prepare that file"); }
        finally { setBusy(""); }
    }

    const toggleTick = (po: any, itemId: string) =>
        setTicks((t) => {
            const set = new Set(t[po.id] ?? []);
            set.has(itemId) ? set.delete(itemId) : set.add(itemId);
            return { ...t, [po.id]: set };
        });
    const tickAll = (po: any) => setTicks((t) => ({ ...t, [po.id]: new Set((po.items ?? []).map((i: any) => i.id)) }));

    return (
        <Card>
            <SectionTitle step={2} title="Orders by supplier" hint="Download the order and send it to the supplier. When the goods come back, open the order, tick each part that arrived and press Receive — your stock updates by itself." />

            {orders.isLoading ? (
                <div className="mt-4 h-24 animate-pulse rounded-2xl bg-black/5" />
            ) : bySupplier.length === 0 ? (
                <p className="mt-4 rounded-2xl border border-dashed border-gray-200 px-4 py-8 text-center text-sm text-gray-500">
                    No orders waiting for delivery. Create one above and it will appear here under its supplier.
                </p>
            ) : (
                <div className="mt-4 space-y-5">
                    {bySupplier.map(([name, list]) => (
                        <div key={name}>
                            <p className="mb-2 text-sm font-semibold text-gray-900">{name} <span className="font-normal text-gray-400">· {list.length} waiting</span></p>
                            <ul className="space-y-2">
                                {list.map((po) => {
                                    const isOpen = open === po.id;
                                    const t = ticks[po.id] ?? new Set<string>();
                                    const total = (po.items ?? []).length;
                                    return (
                                        <li key={po.id} className="rounded-2xl border border-gray-200">
                                            <div className="flex flex-wrap items-center gap-2 px-4 py-3">
                                                <div className="min-w-[160px] flex-1">
                                                    <p className="text-sm font-semibold text-gray-900">{po.purchase_number}</p>
                                                    <p className="text-xs text-gray-500">{when(po.created_at)} · {total} part{total === 1 ? "" : "s"}{Number(po.total_amount) > 0 ? ` · KES ${nf.format(Number(po.total_amount))}` : ""}</p>
                                                    {po.notes && <p className="mt-0.5 text-[11px] text-gray-400">{po.notes}</p>}
                                                </div>
                                                <button onClick={() => file(po, "pdf")} className="flex items-center gap-1 rounded-full bg-gray-100 px-3 py-1.5 text-xs font-semibold text-gray-700 hover:bg-gray-200">
                                                    {busy === `${po.id}:pdf` ? <Loader2 size={12} className="animate-spin" /> : <FileText size={12} />} PDF
                                                </button>
                                                <button onClick={() => file(po, "xlsx")} className="flex items-center gap-1 rounded-full bg-gray-100 px-3 py-1.5 text-xs font-semibold text-gray-700 hover:bg-gray-200">
                                                    {busy === `${po.id}:xlsx` ? <Loader2 size={12} className="animate-spin" /> : <FileSpreadsheet size={12} />} Excel
                                                </button>
                                                <button onClick={() => file(po, "print")} className="flex items-center gap-1 rounded-full bg-gray-100 px-3 py-1.5 text-xs font-semibold text-gray-700 hover:bg-gray-200">
                                                    {busy === `${po.id}:print` ? <Loader2 size={12} className="animate-spin" /> : <Printer size={12} />} Print
                                                </button>
                                                <SharePdfButton getPdf={() => purchasesApi.pdfBlob(po.id)} filename={`${po.purchase_number}.pdf`}
                                                    title={`Purchase order ${po.purchase_number} - Printex Engineers`} iconSize={12} />
                                                <button onClick={() => setOpen(isOpen ? null : po.id)} className="flex items-center gap-1.5 rounded-full bg-[#ff3d00] px-4 py-1.5 text-xs font-semibold text-white">
                                                    <PackageCheck size={13} /> Goods arrived {isOpen ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                                                </button>
                                            </div>
                                            {isOpen && (
                                                <div className="border-t border-gray-100 px-4 py-3">
                                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                                        <p className="text-xs font-semibold text-gray-600">Tick the parts that have come back</p>
                                                        <button onClick={() => tickAll(po)} className="text-xs font-semibold text-blue-600 hover:underline">Tick all</button>
                                                    </div>
                                                    <ul className="mt-2 divide-y divide-gray-100">
                                                        {(po.items ?? []).map((it: any) => (
                                                            <li key={it.id}>
                                                                <label className="flex cursor-pointer items-center gap-3 py-2">
                                                                    <input type="checkbox" checked={t.has(it.id)} onChange={() => toggleTick(po, it.id)} className="h-4 w-4" />
                                                                    <span className="min-w-0 flex-1">
                                                                        <span className="block truncate text-sm text-gray-900">{it.product_name}</span>
                                                                        <span className="block font-mono text-[11px] text-gray-400">{it.product_part_number ?? it.product_sku}</span>
                                                                    </span>
                                                                    <span className="text-sm font-semibold text-gray-900">× {it.quantity}</span>
                                                                </label>
                                                            </li>
                                                        ))}
                                                    </ul>
                                                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                                                        <button onClick={() => { if (confirm(`Cancel ${po.purchase_number}? Nothing will be added to stock.`)) cancel.mutate(po.id); }}
                                                            className="flex items-center gap-1 text-xs font-semibold text-red-600 hover:underline"><XCircle size={13} /> Cancel this order</button>
                                                        <div className="flex items-center gap-2">
                                                            {t.size > 0 && t.size < total && <span className="text-[11px] text-gray-500">{total - t.size} not ticked will stay on a balance order</span>}
                                                            <button
                                                                disabled={t.size === 0 || receive.isPending}
                                                                onClick={() => receive.mutate({ id: po.id, items: t.size === total ? undefined : [...t] })}
                                                                className="flex items-center gap-1.5 rounded-2xl bg-gray-900 px-5 py-2.5 text-sm font-semibold text-white disabled:opacity-50"
                                                            >
                                                                {receive.isPending ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />} Receive {t.size || ""} into stock
                                                            </button>
                                                        </div>
                                                    </div>
                                                </div>
                                            )}
                                        </li>
                                    );
                                })}
                            </ul>
                        </div>
                    ))}
                </div>
            )}
        </Card>
    );
}
