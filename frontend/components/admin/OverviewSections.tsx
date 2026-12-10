"use client";
/**
 * The original Overview sections, restored inside the new design.
 *
 * Role rules are exactly the ones the Overview page always had:
 *   • Stock status breakdown ........ every role (admin, director, secretary)
 *   • Orders, revenue, recent orders . admin + director (NOT secretary)
 *   • Full analytics summary ........ admin + director
 *   • Customer purchases ............ admin + director
 * Each export card keeps its PDF / print / Excel buttons.
 */
import { useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import toast from "react-hot-toast";
import {
    AlertTriangle, CheckCircle, Clock, Download, FileSpreadsheet, PackageMinus, PackageX, Printer,
    ShoppingBag, TrendingUp, Truck, Users, Wallet, XCircle,
} from "lucide-react";
import { api, analyticsApi } from "@/lib/api";
import { downloadBlob, openPdfBlob, printPdfBlob } from "@/lib/file-export";
import SharePdfButton from "@/components/admin/SharePdfButton";
import { useAdminBranchStore, useAuthStore } from "@/stores";

const INK = "#14151a";

// Analytics endpoints already return whole shillings; raw order fields are cents.
const kes = (n: number | string | null | undefined) =>
    `KSh ${Number(n ?? 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const kesFromCents = (c: number | null | undefined) => kes(Number(c ?? 0) / 100);

const STATUS_CONFIG: Record<string, { label: string; icon: React.ElementType; color: string }> = {
    pending_payment: { label: "Pending Payment", icon: Clock, color: "text-yellow-700 bg-yellow-50" },
    confirmed: { label: "Confirmed", icon: CheckCircle, color: "text-blue-700 bg-blue-50" },
    picking: { label: "Picking", icon: ShoppingBag, color: "text-purple-700 bg-purple-50" },
    packed: { label: "Packed", icon: ShoppingBag, color: "text-indigo-700 bg-indigo-50" },
    dispatched: { label: "Dispatched", icon: Truck, color: "text-orange-700 bg-orange-50" },
    delivered: { label: "Delivered", icon: CheckCircle, color: "text-green-700 bg-green-50" },
    cancelled: { label: "Cancelled", icon: XCircle, color: "text-red-700 bg-red-50" },
};

function Card({ children, className = "" }: { children: React.ReactNode; className?: string }) {
    return <section className={`rounded-[28px] bg-white p-5 shadow-[0_1px_2px_rgba(20,21,26,.04)] ${className}`}>{children}</section>;
}

function ExportRow({ onDownload, onPrint, onExcel, busy, share }: { onDownload: () => void; onPrint: () => void; onExcel: () => void; busy: boolean; share: { getPdf: () => Promise<any>; filename: string; title: string } }) {
    const btn = "rounded-xl p-2 text-[#8b8f97] hover:bg-[#f1f2f4] hover:text-[#14151a] disabled:opacity-40";
    return (
        <div className="flex items-center gap-1">
            <button onClick={onDownload} disabled={busy} title="Open / download PDF" className={btn}><Download size={15} /></button>
            <button onClick={onPrint} disabled={busy} title="Print" className={btn}><Printer size={15} /></button>
            <button onClick={onExcel} disabled={busy} title="Export to Excel" className={btn}><FileSpreadsheet size={15} /></button>
            <SharePdfButton {...share} label={null} iconSize={15} className={btn} />
        </div>
    );
}

/** Wraps the three export actions so every card handles busy state and errors the same way. */
function useExports(pdf: () => Promise<any>, excel: () => Promise<any>, filename: string) {
    const [busy, setBusy] = useState(false);
    const run = (fn: () => Promise<void>, fail: string) => async () => {
        setBusy(true);
        try { await fn(); } catch { toast.error(fail); } finally { setBusy(false); }
    };
    return {
        busy,
        share: {
            getPdf: pdf,
            filename: filename.replace(/\.xlsx$/, ".pdf"),
            title: filename.replace(/\.xlsx$/, "").replace(/-/g, " ").replace(/^printex/, "Printex"),
        },
        onDownload: run(async () => openPdfBlob(await pdf()), "Couldn't load the report"),
        onPrint: run(async () => printPdfBlob(await pdf()), "Couldn't load the report"),
        onExcel: run(async () => downloadBlob(await excel(), filename), "Couldn't export the report"),
    };
}

// ── Stock status — every role ───────────────────────────────────────────────
export function StockStatusCard() {
    const { data, isLoading } = useQuery({
        queryKey: ["admin-stock-status"],
        queryFn: () => analyticsApi.stockStatus().then((r) => r.data),
    });
    const ex = useExports(() => analyticsApi.stockStatusPdfBlob(), () => analyticsApi.stockStatusExcelBlob(), "printex-stock-status.xlsx");
    const categories = data?.categories ?? [];
    const totalOut = data?.total_out_of_stock ?? 0;
    const totalLow = data?.total_low_stock ?? 0;

    return (
        <Card>
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <h2 className="flex items-center gap-2 text-[15px] font-semibold" style={{ color: INK }}>
                    <AlertTriangle size={16} className="text-[#ff3d00]" /> Stock status — out of stock &amp; low stock
                </h2>
                <ExportRow {...ex} />
            </div>
            {isLoading ? (
                <p className="text-sm text-[#8b8f97]">Loading stock status…</p>
            ) : totalOut === 0 && totalLow === 0 ? (
                <p className="py-6 text-center text-sm text-[#8b8f97]">Everything is well stocked. Nothing out of stock or low right now.</p>
            ) : (
                <div className="space-y-4">
                    {categories.map((cat: any) =>
                        (cat.out_of_stock.length > 0 || cat.low_stock.length > 0) && (
                            <div key={cat.category_id ?? "uncategorised"}>
                                <p className="mb-2 text-xs font-semibold text-[#6b7078]">{cat.category_name}</p>
                                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                    {cat.out_of_stock.length > 0 && (
                                        <div className="rounded-2xl border border-red-100 bg-red-50/60 p-3">
                                            <p className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-red-600"><PackageX size={12} /> Out of stock ({cat.out_of_stock.length})</p>
                                            <ul className="space-y-1">
                                                {cat.out_of_stock.map((p: any) => (
                                                    <li key={p.product_id} className="flex justify-between gap-2 text-xs text-[#4b5058]">
                                                        <span className="truncate">{p.name}{p.needs_pricing ? " (unpriced)" : ""}</span>
                                                        {p.price_kes != null && <span className="shrink-0 text-[#9ca0a8]">{kes(p.price_kes)}</span>}
                                                    </li>
                                                ))}
                                            </ul>
                                        </div>
                                    )}
                                    {cat.low_stock.length > 0 && (
                                        <div className="rounded-2xl border border-yellow-100 bg-yellow-50/60 p-3">
                                            <p className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-yellow-700"><PackageMinus size={12} /> Low stock ({cat.low_stock.length})</p>
                                            <ul className="space-y-1">
                                                {cat.low_stock.map((p: any) => (
                                                    <li key={p.product_id} className="flex justify-between gap-2 text-xs text-[#4b5058]">
                                                        <span className="truncate">{p.name}{p.needs_pricing ? " (unpriced)" : ""} · {p.quantity_on_hand} left</span>
                                                        {p.price_kes != null && <span className="shrink-0 text-[#9ca0a8]">{kes(p.price_kes)}</span>}
                                                    </li>
                                                ))}
                                            </ul>
                                        </div>
                                    )}
                                </div>
                            </div>
                        )
                    )}
                </div>
            )}
        </Card>
    );
}

// ── Full analytics summary — admin + director ───────────────────────────────
export function AnalyticsSummaryCard() {
    const { data: summary } = useQuery({
        queryKey: ["admin-analytics-summary"],
        queryFn: () => analyticsApi.summary().then((r) => r.data),
        refetchInterval: 20_000,
        refetchOnWindowFocus: true,
        staleTime: 5_000,
    });
    const ex = useExports(() => analyticsApi.summaryPdfBlob(), () => analyticsApi.summaryExcelBlob(), "printex-analytics-summary.xlsx");
    if (!summary) return null;

    const rows: [string, string][] = [
        ["Total stock value", kes(summary.total_stock_value)],
        ["Goods received", `${summary.goods_received_qty} units · ${kes(summary.goods_received_value)}`],
        ["Sales", `${summary.sales_qty} units · ${kes(summary.sales_value)}`],
        ["Total expenses", kes(summary.total_expenses)],
        ["Total purchases (from suppliers)", kes(summary.total_purchases_value)],
        ["Net movement (sales − goods received − manual stock added)", kes(summary.net_movement_value)],
    ];
    return (
        <Card>
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <h2 className="flex items-center gap-2 text-[15px] font-semibold" style={{ color: INK }}>
                    <TrendingUp size={16} className="text-[#ff3d00]" /> Full analytics — stock, sales &amp; expenses
                </h2>
                <ExportRow {...ex} />
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {rows.map(([label, value]) => (
                    <div key={label} className="flex items-center justify-between gap-3 rounded-2xl bg-[#f7f7f8] px-3.5 py-3">
                        <span className="text-xs text-[#6b7078]">{label}</span>
                        <span className="shrink-0 text-sm font-semibold tabular-nums" style={{ color: INK }}>{value}</span>
                    </div>
                ))}
            </div>
        </Card>
    );
}

// ── Customer purchases — admin + director ───────────────────────────────────
export function CustomerPurchasesCard() {
    const { data, isLoading } = useQuery({
        queryKey: ["admin-customer-purchases"],
        queryFn: () => analyticsApi.customerPurchases().then((r) => r.data),
    });
    const ex = useExports(() => analyticsApi.customerPurchasesPdfBlob(), () => analyticsApi.customerPurchasesExcelBlob(), "printex-customer-purchases.xlsx");
    const rows: any[] = data ?? [];

    return (
        <Card>
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <h2 className="flex items-center gap-2 text-[15px] font-semibold" style={{ color: INK }}>
                    <Users size={16} className="text-[#ff3d00]" /> Customer purchases — who's buying what
                </h2>
                <ExportRow {...ex} />
            </div>
            {isLoading ? (
                <p className="text-sm text-[#8b8f97]">Loading…</p>
            ) : rows.length === 0 ? (
                <p className="py-6 text-center text-sm text-[#8b8f97]">No completed sales yet — this fills in once proforma invoices are marked paid.</p>
            ) : (
                <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                        <thead>
                            <tr className="border-b border-[#eef0f2] text-left text-[#8b8f97]">
                                <th className="pb-2 font-medium">Customer</th><th className="pb-2 font-medium">Part</th>
                                <th className="pb-2 text-right font-medium">Qty</th><th className="pb-2 text-right font-medium">Value</th>
                                <th className="pb-2 text-right font-medium">Orders</th>
                            </tr>
                        </thead>
                        <tbody>
                            {rows.slice(0, 15).map((r, i) => (
                                <tr key={i} className="border-b border-[#f5f6f7] text-[#4b5058]">
                                    <td className="py-2">{r.customer_name}</td><td className="py-2">{r.description}</td>
                                    <td className="py-2 text-right tabular-nums">{r.total_quantity}</td>
                                    <td className="py-2 text-right tabular-nums">{kes(r.total_value_kes)}</td>
                                    <td className="py-2 text-right tabular-nums">{r.purchase_count}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </Card>
    );
}

// ── Orders, revenue & recent orders — admin + director ──────────────────────
export function OrdersSection() {
    const { selectedBranchId } = useAdminBranchStore();
    const { data, isLoading } = useQuery({
        queryKey: ["admin-orders-overview", selectedBranchId],
        queryFn: () => api.get("/orders/admin/queue", { params: { branch_id: selectedBranchId || undefined } }).then((r) => r.data),
        enabled: selectedBranchId !== null,
    });
    const orders: any[] = data ?? [];
    const revenue = orders.filter((o) => o.status === "delivered").reduce((s, o) => s + (o.total_kes ?? 0), 0);
    const counts: Record<string, number> = {};
    orders.forEach((o) => { counts[o.status] = (counts[o.status] || 0) + 1; });

    return (
        <>
            <div className="grid gap-4 sm:grid-cols-2">
                <Card className="flex items-center gap-4">
                    <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[#14151a] text-white"><ShoppingBag size={18} /></span>
                    <div><p className="text-xs text-[#6b7078]">Total orders · all time</p><p className="text-2xl font-bold" style={{ color: INK }}>{isLoading ? "—" : orders.length}</p></div>
                </Card>
                <Card className="flex items-center gap-4">
                    <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[#ff3d00] text-white"><Wallet size={18} /></span>
                    <div><p className="text-xs text-[#6b7078]">Revenue · delivered orders</p><p className="text-2xl font-bold" style={{ color: INK }}>{kesFromCents(revenue)}</p></div>
                </Card>
            </div>

            <Card>
                <h2 className="mb-4 text-[15px] font-semibold" style={{ color: INK }}>Orders by status</h2>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    {Object.entries(STATUS_CONFIG).map(([status, { label, icon: Icon, color }]) => (
                        <div key={status} className={`flex items-center gap-3 rounded-2xl p-3 ${color}`}>
                            <Icon size={16} />
                            <div><p className="text-xs font-medium">{label}</p><p className="text-xl font-bold">{counts[status] || 0}</p></div>
                        </div>
                    ))}
                </div>
            </Card>

            <Card>
                <div className="mb-4 flex items-center justify-between">
                    <h2 className="text-[15px] font-semibold" style={{ color: INK }}>Recent orders</h2>
                    <Link href="/admin/orders" className="text-xs font-semibold text-[#ff3d00] hover:underline">View all</Link>
                </div>
                {isLoading ? (
                    <div className="space-y-2">{[1, 2, 3].map((i) => <div key={i} className="h-12 animate-pulse rounded-2xl bg-black/5" />)}</div>
                ) : orders.length === 0 ? (
                    <p className="py-6 text-center text-sm text-[#8b8f97]">No orders yet.</p>
                ) : (
                    <div className="divide-y divide-[#f0f1f3]">
                        {orders.slice(0, 8).map((o) => {
                            const cfg = STATUS_CONFIG[o.status];
                            return (
                                <div key={o.id} className="flex items-center justify-between py-3">
                                    <div><p className="text-sm font-semibold" style={{ color: INK }}>{o.order_number}</p><p className="text-xs text-[#9ca0a8]">{o.items?.length} items</p></div>
                                    <div className="flex items-center gap-3">
                                        <p className="text-sm font-bold" style={{ color: INK }}>{kesFromCents(o.total_kes)}</p>
                                        {cfg && <span className={`rounded-full px-2 py-1 text-xs font-semibold ${cfg.color}`}>{cfg.label}</span>}
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                )}
            </Card>
        </>
    );
}

/** Everything below the headline cards, gated by role exactly as before. */
export default function OverviewSections() {
    const { user } = useAuthStore();
    const role = user?.role;
    const isSecretary = role === "secretary";
    const canSeeAll = role === "super_admin" || role === "director";

    return (
        <div className="space-y-5">
            {!isSecretary && <OrdersSection />}
            <StockStatusCard />
            {canSeeAll && <AnalyticsSummaryCard />}
            {canSeeAll && <CustomerPurchasesCard />}
        </div>
    );
}
