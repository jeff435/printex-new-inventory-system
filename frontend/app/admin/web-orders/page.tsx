"use client";
import { useEffect, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import toast from "react-hot-toast";
import { Bell, ExternalLink, Globe, Mail, Phone, RefreshCw } from "lucide-react";

type WebOrder = {
    id: string;
    reference: string;
    status: "new" | "contacted" | "quoted" | "closed" | "cancelled";
    created_at: string;
    customer_name: string;
    phone: string;
    email: string | null;
    company: string | null;
    delivery: string | null;
    notes: string | null;
    items: { name: string; part_number: string | null; quantity: number }[];
};

const STATUSES: { id: WebOrder["status"]; label: string; hint: string }[] = [
    { id: "new", label: "New", hint: "Just arrived: nobody has called yet." },
    { id: "contacted", label: "Contacted", hint: "We have spoken to the customer." },
    { id: "quoted", label: "Quoted", hint: "A priced proforma invoice has been sent." },
    { id: "closed", label: "Closed", hint: "Done: paid or delivered." },
    { id: "cancelled", label: "Cancelled", hint: "The customer dropped it." },
];

const badge: Record<WebOrder["status"], string> = {
    new: "bg-orange-100 text-orange-700",
    contacted: "bg-blue-100 text-blue-700",
    quoted: "bg-purple-100 text-purple-700",
    closed: "bg-green-100 text-green-700",
    cancelled: "bg-gray-100 text-gray-600",
};

const SALES_URL = process.env.NEXT_PUBLIC_SALES_URL || "https://printex-sales-system.vercel.app";

export default function WebOrdersPage() {
    const queryClient = useQueryClient();
    const [alertState, setAlertState] = useState<NotificationPermission | "unsupported">("unsupported");
    useEffect(() => {
        if (typeof Notification !== "undefined") setAlertState(Notification.permission);
    }, []);
    const canAlert = alertState === "default";
    const [filter, setFilter] = useState<"" | WebOrder["status"]>("");

    const { data, isLoading, isError, refetch, isFetching } = useQuery<WebOrder[]>({
        queryKey: ["web-orders"],
        queryFn: () => api.get("/web-orders", { params: { limit: 200 } }).then((r) => r.data),
        refetchInterval: 60_000,
    });

    const setStatus = useMutation({
        mutationFn: ({ id, status }: { id: string; status: WebOrder["status"] }) => api.patch(`/web-orders/${id}`, { status }),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ["web-orders"] });
            queryClient.invalidateQueries({ queryKey: ["web-orders-summary"] });
            toast.success("Order updated");
        },
        onError: (err: any) => toast.error(err.response?.data?.detail || "Could not update the order. Try again."),
    });

    const all = data ?? [];
    const shown = filter ? all.filter((o) => o.status === filter) : all;
    const newCount = all.filter((o) => o.status === "new").length;

    return (
        <div className="space-y-4 max-w-5xl">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                    <h1 className="text-xl font-bold text-gray-900 flex items-center gap-2"><Globe size={20} /> Website orders</h1>
                    <p className="text-sm text-gray-500">Orders customers send from the Printex Sales website. Call them, then raise a proforma invoice with prices.</p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    <a href={SALES_URL} target="_blank" rel="noopener noreferrer" className="glass-btn text-sm">
                        <ExternalLink size={14} /> Open the website
                    </a>
                    {canAlert && (
                        <button
                            onClick={() => Notification.requestPermission().then((p) => setAlertState(p))}
                            className="glass-btn text-sm"
                            title="Show a desktop alert when an order arrives, even while you are on another screen"
                        >
                            <Bell size={14} /> Turn on desktop alerts
                        </button>
                    )}
                    <button onClick={() => refetch()} disabled={isFetching} className="glass-btn text-sm">
                        <RefreshCw size={14} className={isFetching ? "animate-spin" : ""} /> Refresh
                    </button>
                </div>
            </div>

            <div className="admin-card p-4 text-sm text-gray-600">
                <p>
                    <span className="font-semibold text-gray-900">{newCount} new</span> · every order is shown to the administrator, directors and secretaries.
                    A red number appears on this menu item, and a pop-up shows, wherever you are in the system.
                </p>
            </div>

            <div className="flex flex-wrap gap-2" role="tablist" aria-label="Filter by status">
                <button onClick={() => setFilter("")} className={`px-3 py-1.5 rounded-full text-sm font-medium border ${filter === "" ? "bg-gray-900 text-white border-gray-900" : "bg-white border-gray-200 text-gray-700"}`}>
                    All ({all.length})
                </button>
                {STATUSES.map((s) => (
                    <button key={s.id} onClick={() => setFilter(s.id)} title={s.hint} className={`px-3 py-1.5 rounded-full text-sm font-medium border ${filter === s.id ? "bg-gray-900 text-white border-gray-900" : "bg-white border-gray-200 text-gray-700"}`}>
                        {s.label}{s.id === "new" && newCount > 0 ? ` (${newCount})` : ""}
                    </button>
                ))}
            </div>

            {isLoading ? (
                <div className="admin-card p-6 text-sm text-gray-500">Loading orders…</div>
            ) : isError ? (
                <div className="admin-card p-6">
                    <p className="font-semibold text-gray-800">The orders could not be loaded.</p>
                    <p className="text-sm text-gray-500 mt-1">The server may be waking up. Wait a few seconds, then try again.</p>
                    <button onClick={() => refetch()} className="glass-btn text-sm mt-3">Try again</button>
                </div>
            ) : shown.length === 0 ? (
                <div className="admin-card p-8 text-center">
                    <p className="font-semibold text-gray-800">{filter ? "No orders with this status." : "No website orders yet."}</p>
                    <p className="text-sm text-gray-500 mt-1">When a customer sends an order from the sales website, it appears here with their phone number.</p>
                </div>
            ) : (
                shown.map((o) => (
                    <div key={o.id} className="admin-card p-5 space-y-3">
                        <div className="flex flex-wrap items-start justify-between gap-3">
                            <div>
                                <p className="font-bold text-gray-900">{o.reference}</p>
                                <p className="text-xs text-gray-500">{new Date(o.created_at).toLocaleString("en-KE", { dateStyle: "medium", timeStyle: "short" })}</p>
                            </div>
                            <div className="flex items-center gap-2">
                                <span className={`px-2.5 py-1 rounded-full text-xs font-semibold ${badge[o.status]}`}>{STATUSES.find((s) => s.id === o.status)?.label}</span>
                                <label className="sr-only" htmlFor={`st-${o.id}`}>Change status</label>
                                <select
                                    id={`st-${o.id}`}
                                    value={o.status}
                                    disabled={setStatus.isPending}
                                    onChange={(e) => setStatus.mutate({ id: o.id, status: e.target.value as WebOrder["status"] })}
                                    className="px-2 py-1.5 text-sm bg-white border border-gray-200 rounded-lg text-gray-800"
                                >
                                    {STATUSES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
                                </select>
                            </div>
                        </div>

                        <div className="text-sm text-gray-700 space-y-1">
                            <p className="font-semibold">{o.customer_name}{o.company ? ` · ${o.company}` : ""}</p>
                            <p className="flex flex-wrap gap-x-4 gap-y-1">
                                <a href={`tel:${o.phone.replace(/[^\d+]/g, "")}`} className="inline-flex items-center gap-1 text-blue-600 hover:underline"><Phone size={13} /> {o.phone}</a>
                                {o.email && <a href={`mailto:${o.email}`} className="inline-flex items-center gap-1 text-blue-600 hover:underline"><Mail size={13} /> {o.email}</a>}
                            </p>
                            {o.delivery && <p><span className="text-gray-500">Delivery:</span> {o.delivery}</p>}
                            {o.notes && <p className="bg-gray-50 rounded-lg p-2.5 text-gray-700"><span className="text-gray-500">Notes:</span> {o.notes}</p>}
                        </div>

                        <table className="w-full text-sm">
                            <thead>
                                <tr className="text-left text-xs uppercase text-gray-500 border-b border-gray-200">
                                    <th className="py-1.5 font-semibold">Part</th>
                                    <th className="py-1.5 font-semibold">Part no.</th>
                                    <th className="py-1.5 font-semibold text-right">Qty</th>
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
                    </div>
                ))
            )}
        </div>
    );
}
