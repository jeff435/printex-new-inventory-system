"use client";
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import toast from "react-hot-toast";
import { Bike, Check, Mail, Phone, Store } from "lucide-react";
import { type WebOrder, PAY_NAMES, isCollectedAndPaid, nextAction, stage, stageLabels, when } from "./types";
import OrderMessages, { EmailBanner } from "./OrderMessages";
import RiderFields from "./RiderFields";
import RiderTracker from "./RiderTracker";

type Filter = "all" | "waiting" | "active" | "done" | "cancelled";

const FILTERS: { id: Filter; label: string }[] = [
    { id: "all", label: "All" },
    { id: "waiting", label: "Waiting for someone" },
    { id: "active", label: "In progress" },
    { id: "done", label: "Done" },
    { id: "cancelled", label: "Cancelled" },
];

function Steps({ order }: { order: WebOrder }) {
    const at = stage(order.status);
    const labels = stageLabels(order.delivery_method);
    return (
        <ol className="flex items-start gap-1" aria-label="Order progress">
            {labels.map((label, i) => {
                const done = at >= i && at !== -1;
                const current = at === i;
                return (
                    <li key={label} className="flex-1 min-w-0">
                        <div className="flex items-center">
                            <span
                                className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-bold ${done ? "bg-[#ff3d00] text-white" : "bg-gray-200 text-gray-500"} ${current ? "ring-2 ring-[#ff3d00]/30" : ""}`}
                                aria-current={current ? "step" : undefined}
                            >
                                {done ? <Check size={13} aria-hidden /> : i + 1}
                            </span>
                            {i < labels.length - 1 && <span className={`h-0.5 flex-1 ${at > i ? "bg-[#ff3d00]" : "bg-gray-200"}`} />}
                        </div>
                        <p className={`mt-1 pr-1 text-[11px] leading-tight ${current ? "font-bold text-gray-900" : "text-gray-500"}`}>{label}</p>
                    </li>
                );
            })}
        </ol>
    );
}

export default function OrdersTab({ orders, loading, error, retry }: { orders: WebOrder[]; loading: boolean; error: boolean; retry: () => void }) {
    const queryClient = useQueryClient();
    const [filter, setFilter] = useState<Filter>("all");
    const [riders, setRiders] = useState<Record<string, { name: string; phone: string; note: string }>>({});

    const move = useMutation({
        mutationFn: ({ id, body }: { id: string; body: Record<string, unknown> }) => api.patch(`/web-orders/${id}`, body).then((r) => r.data as WebOrder),
        onSuccess: (order, vars) => {
            queryClient.invalidateQueries({ queryKey: ["web-orders"] });
            queryClient.invalidateQueries({ queryKey: ["web-orders-summary"] });
            if (vars.body.status === "created" && order.claimed_by) toast.success(`Order created by ${order.claimed_by}`);
            else toast.success("Order updated");
        },
        onError: (err: any) => toast.error(err.response?.data?.detail || "Could not update the order. Try again."),
    });

    const shown = orders.filter((o) => {
        const s = stage(o.status);
        if (filter === "waiting") return s === 0;
        if (filter === "active") return s >= 1 && s <= 3;
        if (filter === "done") return s === 4;
        if (filter === "cancelled") return s === -1;
        return true;
    });
    const count = (f: Filter) => orders.filter((o) => {
        const s = stage(o.status);
        return f === "waiting" ? s === 0 : f === "active" ? s >= 1 && s <= 3 : f === "done" ? s === 4 : f === "cancelled" ? s === -1 : true;
    }).length;

    if (loading) return <div className="admin-card p-6 text-sm text-gray-500">Loading orders…</div>;
    if (error) {
        return (
            <div className="admin-card p-6">
                <p className="font-semibold text-gray-800">The orders could not be loaded.</p>
                <p className="mt-1 text-sm text-gray-500">The server may be waking up. Wait a few seconds, then try again.</p>
                <button onClick={retry} className="glass-btn mt-3 text-sm">Try again</button>
            </div>
        );
    }

    return (
        <div className="space-y-4">
            <EmailBanner />
            <div className="flex flex-wrap gap-2" role="tablist" aria-label="Filter orders">
                {FILTERS.map((f) => (
                    <button
                        key={f.id}
                        onClick={() => setFilter(f.id)}
                        aria-pressed={filter === f.id}
                        className={`rounded-full border px-3 py-1.5 text-sm font-medium ${filter === f.id ? "border-gray-900 bg-gray-900 text-white" : "border-gray-200 bg-white text-gray-700"}`}
                    >
                        {filter === f.id && <Check size={13} className="mr-1 inline" aria-hidden />}
                        {f.label} ({count(f.id)})
                    </button>
                ))}
            </div>

            {shown.length === 0 ? (
                <div className="admin-card p-8 text-center">
                    <p className="font-semibold text-gray-800">{filter === "all" ? "No website orders yet." : "Nothing here."}</p>
                    <p className="mt-1 text-sm text-gray-500">When a customer sends a basket from the website, it appears here and everyone is notified.</p>
                </div>
            ) : (
                shown.map((o) => {
                    const action = nextAction(o);
                    const rider = riders[o.id] ?? { name: o.rider_name ?? "", phone: o.rider_phone ?? "", note: o.rider_note ?? "" };
                    const setRider = (patch: Partial<typeof rider>) => setRiders((r) => ({ ...r, [o.id]: { ...rider, ...patch } }));
                    const needsRider = action?.to === "dispatched" && o.delivery_method === "bike";
                    const blocked = needsRider && !rider.name.trim();
                    return (
                        <div key={o.id} className="admin-card space-y-4 p-5">
                            <div className="flex flex-wrap items-start justify-between gap-3">
                                <div>
                                    <p className="font-bold text-gray-900">{o.reference}</p>
                                    <p className="text-xs text-gray-500">{when(o.created_at)}</p>
                                </div>
                                <div className="flex flex-wrap items-center gap-2 text-xs font-semibold">
                                    <span className="inline-flex items-center gap-1 rounded-full bg-gray-100 px-2.5 py-1 text-gray-700">
                                        {o.delivery_method === "bike" ? <Bike size={13} aria-hidden /> : <Store size={13} aria-hidden />}
                                        {o.delivery_method === "bike" ? "Delivery by bike" : "Customer collects"}
                                    </span>
                                    {o.claimed_by && <span className="rounded-full bg-orange-50 px-2.5 py-1 text-orange-700">Created by {o.claimed_by}</span>}
                                    {stage(o.status) === -1 && <span className="rounded-full bg-gray-200 px-2.5 py-1 text-gray-700">Cancelled</span>}
                                    {isCollectedAndPaid(o) && (
                                        <span className="inline-flex items-center gap-1 rounded-full bg-green-100 px-2.5 py-1 text-green-700">
                                            <Check size={13} aria-hidden /> {o.delivery_method === "bike" ? "Received and paid" : "Collected and paid"}
                                        </span>
                                    )}
                                </div>
                            </div>

                            {stage(o.status) !== -1 && <Steps order={o} />}

                            <div className="space-y-1 text-sm text-gray-700">
                                <p className="font-semibold">{o.customer_name}{o.company ? ` · ${o.company}` : ""}</p>
                                <p className="flex flex-wrap gap-x-4 gap-y-1">
                                    <a href={`tel:${o.phone.replace(/[^\d+]/g, "")}`} className="inline-flex items-center gap-1 text-blue-600 hover:underline"><Phone size={13} aria-hidden /> {o.phone}</a>
                                    {o.email && <a href={`mailto:${o.email}`} className="inline-flex items-center gap-1 text-blue-600 hover:underline"><Mail size={13} aria-hidden /> {o.email}</a>}
                                </p>
                                {o.delivery && <p><span className="text-gray-500">Deliver to:</span> {o.delivery}</p>}
                                {(o.delivery_county || o.delivery_city || o.delivery_area) && <p><span className="text-gray-500">Place:</span> {[o.delivery_area, o.delivery_city, o.delivery_county].filter(Boolean).join(", ")}</p>}
                                {o.paid_method && <p><span className="text-gray-500">Payment:</span> <b>{o.paid_method === "not_paid" ? "Not paid yet" : `KES ${((o.paid_amount ?? 0) / 100).toLocaleString("en-KE")} by ${PAY_NAMES[o.paid_method] ?? o.paid_method}`}</b>{o.paid_note ? ` (${o.paid_note})` : ""}{o.rider_name ? `, recorded by ${o.rider_name}` : ""}</p>}
                                {o.delivery_landmark && <p><span className="text-gray-500">Near:</span> {o.delivery_landmark}</p>}
                                {typeof o.delivery_lat === "number" && typeof o.delivery_lng === "number" && <p><span className="text-gray-500">Map point:</span> <a href={`https://www.google.com/maps?q=${o.delivery_lat},${o.delivery_lng}`} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline">Open the exact spot on the map</a></p>}
                                {o.notes && <p className="rounded-lg bg-gray-50 p-2.5"><span className="text-gray-500">Notes:</span> {o.notes}</p>}
                            </div>

                            <table className="w-full text-sm">
                                <thead>
                                    <tr className="border-b border-gray-200 text-left text-xs uppercase text-gray-500">
                                        <th className="py-1.5 font-semibold">Part</th>
                                        <th className="py-1.5 font-semibold">Part no.</th>
                                        <th className="py-1.5 text-right font-semibold">Qty</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {o.items.map((i, n) => (
                                        <tr key={`${i.name}-${n}`} className="border-b border-gray-100 text-gray-800">
                                            <td className="py-1.5">{i.name}</td>
                                            <td className="py-1.5 text-gray-500">{i.part_number ?? "—"}</td>
                                            <td className="py-1.5 text-right font-semibold">{i.quantity}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>

                            {needsRider && <RiderFields value={rider} onChange={setRider} />}

                            <OrderMessages order={o} />

                            {o.delivery_method === "bike" && stage(o.status) >= 1 && stage(o.status) <= 3 && <RiderTracker order={o} />}

                            <div className="flex flex-wrap items-center justify-between gap-3">
                                <div className="flex flex-wrap items-center gap-3">
                                    {action && (
                                        <button
                                            onClick={() => move.mutate({
                                                id: o.id,
                                                body: needsRider
                                                    ? { status: action.to, rider_name: rider.name, rider_phone: rider.phone, rider_note: rider.note }
                                                    : { status: action.to },
                                            })}
                                            disabled={move.isPending || blocked}
                                            title={blocked ? "Choose the rider first" : undefined}
                                            className="rounded-xl bg-[#ff3d00] px-5 py-2.5 text-sm font-bold text-white hover:bg-[#e03600] disabled:opacity-50"
                                        >
                                            {action.label}
                                        </button>
                                    )}
                                    {blocked && <span className="text-xs text-gray-500">Choose the rider to send it.</span>}
                                </div>
                                {stage(o.status) >= 0 && stage(o.status) < 4 && (
                                    <button
                                        onClick={() => { if (window.confirm(`Cancel order ${o.reference}? The customer will see it as cancelled.`)) move.mutate({ id: o.id, body: { status: "cancelled" } }); }}
                                        className="text-xs font-semibold text-gray-500 hover:text-red-600"
                                    >
                                        Cancel this order
                                    </button>
                                )}
                            </div>
                        </div>
                    );
                })
            )}
        </div>
    );
}
