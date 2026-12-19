"use client";
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { Bell, Bike, CalendarDays, ExternalLink, Globe, RefreshCw, ShoppingBag, Tag, Users } from "lucide-react";
import type { WebOrder } from "./types";
import { stage } from "./types";
import OrdersTab from "./OrdersTab";
import CalendarTab from "./CalendarTab";
import CustomersTab from "./CustomersTab";
import PromosTab from "./PromosTab";
import RidersTab from "./RidersTab";

const SALES_URL = process.env.NEXT_PUBLIC_SALES_URL || "https://printex-sales-system.vercel.app";

type Tab = "orders" | "calendar" | "customers" | "promos" | "riders";
const TABS: { id: Tab; label: string; icon: React.ElementType }[] = [
    { id: "orders", label: "Orders", icon: ShoppingBag },
    { id: "riders", label: "Riders", icon: Bike },
    { id: "calendar", label: "Calendar", icon: CalendarDays },
    { id: "customers", label: "Customers", icon: Users },
    { id: "promos", label: "Promotions", icon: Tag },
];

// The Sales website, managed from here: its orders (received -> created -> packaging -> sent -> received),
// the riders who deliver them, a calendar and customer list, and the promotions shown on the home page.
export default function SalesWebsitePage() {
    const [tab, setTab] = useState<Tab>("orders");
    const [alertState, setAlertState] = useState<NotificationPermission | "unsupported">("unsupported");
    useEffect(() => {
        if (typeof Notification !== "undefined") setAlertState(Notification.permission);
    }, []);

    const { data, isLoading, isError, refetch, isFetching } = useQuery<WebOrder[]>({
        queryKey: ["web-orders"],
        queryFn: () => api.get("/web-orders", { params: { limit: 300 } }).then((r) => r.data),
        refetchInterval: 30_000,
    });
    const all = data ?? [];
    const waiting = all.filter((o) => stage(o.status) === 0).length;
    const onTheRoad = all.filter((o) => o.delivery_method === "bike" && stage(o.status) === 3).length;

    return (
        <div className="max-w-5xl space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                    <h1 className="flex items-center gap-2 text-xl font-bold text-gray-900"><Globe size={20} aria-hidden /> Sales website</h1>
                    <p className="text-sm text-gray-500">
                        {waiting > 0 ? `${waiting} ${waiting === 1 ? "order is" : "orders are"} waiting for someone to create it.` : "No orders waiting."}
                        {onTheRoad > 0 ? ` ${onTheRoad} on the road.` : ""}
                    </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    <a href={SALES_URL} target="_blank" rel="noopener noreferrer" className="glass-btn text-sm"><ExternalLink size={14} aria-hidden /> Open the website</a>
                    {alertState === "default" && (
                        <button onClick={() => Notification.requestPermission().then((p) => setAlertState(p))} className="glass-btn text-sm" title="Show a desktop alert when an order arrives, even while you are on another screen">
                            <Bell size={14} aria-hidden /> Turn on desktop alerts
                        </button>
                    )}
                    <button onClick={() => refetch()} disabled={isFetching} className="glass-btn text-sm"><RefreshCw size={14} className={isFetching ? "animate-spin" : ""} aria-hidden /> Refresh</button>
                </div>
            </div>

            <nav className="flex gap-1 overflow-x-auto rounded-2xl bg-white p-1 shadow-sm" aria-label="Sales website sections">
                {TABS.map(({ id, label, icon: Icon }) => (
                    <button
                        key={id}
                        onClick={() => setTab(id)}
                        aria-current={tab === id ? "page" : undefined}
                        className={`inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-xl px-4 py-2.5 text-sm font-semibold ${tab === id ? "bg-gray-900 text-white" : "text-gray-600 hover:bg-gray-100"}`}
                    >
                        <Icon size={15} aria-hidden /> {label}
                        {id === "orders" && waiting > 0 && <span className="rounded-full bg-[#ff3d00] px-1.5 text-[11px] font-bold text-white">{waiting}</span>}
                    </button>
                ))}
            </nav>

            {tab === "orders" && <OrdersTab orders={all} loading={isLoading} error={isError} retry={() => refetch()} />}
            {tab === "riders" && <RidersTab orders={all} />}
            {tab === "calendar" && <CalendarTab orders={all} />}
            {tab === "customers" && <CustomersTab orders={all} />}
            {tab === "promos" && <PromosTab />}
        </div>
    );
}
